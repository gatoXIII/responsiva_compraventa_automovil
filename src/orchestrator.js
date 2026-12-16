import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { messages } from "./messages.js";
import { amountToWords, parseClosedAmount } from "./amount.js";
import {
	DOCUMENT_OPTIONS,
	INVOICE_TYPES,
	KEY_OPTIONS,
	OWNER_DEADLINES,
	PAYMENT_METHODS,
	menuChoice,
	currentMexicoDateTime,
	parseMexicoDateTime,
	saleBalanceClause,
	tenureOptions,
	verificationOptions
} from "./operation.js";
import { extractOcraReport, extractSellerIne, mapOcraFields } from "./mindee.js";
import {
	createSessionFiles,
	deleteSession,
	deleteTemporaryMedia,
	findActiveSession,
	loadData,
	purgeExpiredSessions,
	saveData,
	saveResponsivaPdf,
	saveSession,
	TEMP_MEDIA_DIR,
	withPhoneLock
} from "./store.js";
import { downloadWhatsAppMedia, sendWhatsAppMedia, sendWhatsAppMessage } from "./twilio.js";
import { renderResponsivaPdf } from "./pdf/render.js";
import { createSignedPdfUrl } from "./pdf/link.js";

const SESSION_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_EVENTS = 250;
const ACCEPTED_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const ACCEPTED_OCRA_MIME_TYPES = new Set([...ACCEPTED_MIME_TYPES, "application/pdf"]);
const START_WORDS = new Set(["RESPONSIVA", "INICIAR"]);

const transitions = Object.freeze({
	INICIADO: new Set(["ESPERANDO_INE_VENDEDOR"]),
	ESPERANDO_INE_VENDEDOR: new Set(["INE_VENDEDOR_RECIBIDA"]),
	INE_VENDEDOR_RECIBIDA: new Set(["ENVIANDO_MINDEE_VENDEDOR", "ESPERANDO_INE_VENDEDOR"]),
	ENVIANDO_MINDEE_VENDEDOR: new Set(["DATOS_VENDEDOR_TEMPORALES", "ESPERANDO_INE_VENDEDOR"]),
	DATOS_VENDEDOR_TEMPORALES: new Set(["VALIDANDO_INE_VENDEDOR"]),
	VALIDANDO_INE_VENDEDOR: new Set(["EDITANDO_INE_VENDEDOR", "VENDEDOR_VALIDADO"]),
	EDITANDO_INE_VENDEDOR: new Set(["VALIDANDO_INE_VENDEDOR"]),
	VENDEDOR_VALIDADO: new Set(["ESPERANDO_INE_COMPRADOR"]),
	ESPERANDO_INE_COMPRADOR: new Set(["INE_COMPRADOR_RECIBIDA"]),
	INE_COMPRADOR_RECIBIDA: new Set(["ENVIANDO_MINDEE_COMPRADOR", "ESPERANDO_INE_COMPRADOR"]),
	ENVIANDO_MINDEE_COMPRADOR: new Set(["DATOS_COMPRADOR_TEMPORALES", "ESPERANDO_INE_COMPRADOR"]),
	DATOS_COMPRADOR_TEMPORALES: new Set(["VALIDANDO_INE_COMPRADOR"]),
	VALIDANDO_INE_COMPRADOR: new Set(["EDITANDO_INE_COMPRADOR", "COMPRADOR_VALIDADO"]),
	EDITANDO_INE_COMPRADOR: new Set(["VALIDANDO_INE_COMPRADOR"]),
	COMPRADOR_VALIDADO: new Set(["ESPERANDO_REPORTE_OCRA"]),
	ESPERANDO_REPORTE_OCRA: new Set(["REPORTE_OCRA_RECIBIDO"]),
	REPORTE_OCRA_RECIBIDO: new Set(["ENVIANDO_MINDEE_OCRA", "ESPERANDO_REPORTE_OCRA"]),
	ENVIANDO_MINDEE_OCRA: new Set(["DATOS_OCRA_TEMPORALES", "ESPERANDO_REPORTE_OCRA"]),
	DATOS_OCRA_TEMPORALES: new Set(["CAPTURANDO_DATOS_OCRA"]),
	CAPTURANDO_DATOS_OCRA: new Set(["VALIDANDO_OCRA"]),
	EDITANDO_OCRA: new Set(["VALIDANDO_OCRA"]),
	VALIDANDO_OCRA: new Set(["EDITANDO_OCRA", "OCRA_VALIDADO"]),
	OCRA_VALIDADO: new Set(["CAPTURANDO_MONTO"]),
	CAPTURANDO_MONTO: new Set(["CONFIRMANDO_MONTO"]),
	CONFIRMANDO_MONTO: new Set(["CAPTURANDO_FORMA_PAGO"]),
	CAPTURANDO_FORMA_PAGO: new Set(["CAPTURANDO_SALDO"]),
	CAPTURANDO_SALDO: new Set(["CONFIRMANDO_SALDO", "CAPTURANDO_FACTURA"]),
	CONFIRMANDO_SALDO: new Set(["CAPTURANDO_FACTURA"]),
	CAPTURANDO_FACTURA: new Set(["CAPTURANDO_FECHA_ENTREGA"]),
	CAPTURANDO_FECHA_ENTREGA: new Set(["CAPTURANDO_FECHA_MANUAL_ENTREGA", "CAPTURANDO_LLAVES"]),
	CAPTURANDO_FECHA_MANUAL_ENTREGA: new Set(["CAPTURANDO_LLAVES"]),
	CAPTURANDO_LLAVES: new Set(["CAPTURANDO_DOCUMENTOS"]),
	CAPTURANDO_DOCUMENTOS: new Set(["CAPTURANDO_DOCUMENTOS_MANUAL", "CAPTURANDO_TENENCIAS"]),
	CAPTURANDO_DOCUMENTOS_MANUAL: new Set(["CAPTURANDO_TENENCIAS"]),
	CAPTURANDO_TENENCIAS: new Set(["CAPTURANDO_TENENCIAS_MANUAL", "CAPTURANDO_VERIFICACION"]),
	CAPTURANDO_TENENCIAS_MANUAL: new Set(["CAPTURANDO_VERIFICACION"]),
	CAPTURANDO_VERIFICACION: new Set(["CAPTURANDO_CAMBIO_PROPIETARIO"]),
	CAPTURANDO_CAMBIO_PROPIETARIO: new Set(["CAPTURANDO_KM"]),
	CAPTURANDO_KM: new Set(["CAPTURANDO_TARJETA"]),
	CAPTURANDO_TARJETA: new Set(["CAPTURANDO_NUMERO_TARJETA", "CAPTURANDO_CIUDAD_ESTADO"]),
	CAPTURANDO_NUMERO_TARJETA: new Set(["CAPTURANDO_CIUDAD_ESTADO"]),
	CAPTURANDO_CIUDAD_ESTADO: new Set(["REVISION_OPERACION"]),
	REVISION_OPERACION: new Set(["EDITANDO_OPERACION", "OPERACION_VALIDADA", "CAPTURANDO_TARJETA", "CAPTURANDO_NUMERO_TARJETA", "CAPTURANDO_CIUDAD_ESTADO"]),
	EDITANDO_OPERACION: new Set(["REVISION_OPERACION"]),
	OPERACION_VALIDADA: new Set(["REVISION_OPERACION", "CAPTURANDO_KM", "CAPTURANDO_TARJETA", "CAPTURANDO_NUMERO_TARJETA", "CAPTURANDO_CIUDAD_ESTADO", "GENERANDO_PDF"]),
	GENERANDO_PDF: new Set(["PDF_GENERADO", "OPERACION_VALIDADA"]),
	PDF_GENERADO: new Set(["ENVIANDO_PDF"]),
	ENVIANDO_PDF: new Set(["ESPERANDO_CONFIRMACION_CIERRE", "PDF_GENERADO"]),
	ESPERANDO_CONFIRMACION_CIERRE: new Set(["REVISION_OPERACION", "PDF_GENERADO", "FINALIZADO"]),
	FINALIZADO: new Set(),
	CANCELADO: new Set(),
	EXPIRADO: new Set()
});

const INE_FIELDS = Object.freeze({
	1: { key: "nombre", label: "Vendedor", min: 2, max: 160 },
	2: { key: "direccion", label: "Dirección", min: 5, max: 260 },
	3: { key: "folio", label: "INE", min: 4, max: 40 }
});

const PARTY_FLOW = Object.freeze({
	vendedor: {
		label: "vendedor", received: "INE_VENDEDOR_RECIBIDA", processing: "ENVIANDO_MINDEE_VENDEDOR",
		temporary: "DATOS_VENDEDOR_TEMPORALES", review: "VALIDANDO_INE_VENDEDOR", editing: "EDITANDO_INE_VENDEDOR",
		validated: "VENDEDOR_VALIDADO", expected: "ESPERANDO_INE_VENDEDOR", fields: INE_FIELDS
	},
	comprador: {
		label: "comprador", received: "INE_COMPRADOR_RECIBIDA", processing: "ENVIANDO_MINDEE_COMPRADOR",
		temporary: "DATOS_COMPRADOR_TEMPORALES", review: "VALIDANDO_INE_COMPRADOR", editing: "EDITANDO_INE_COMPRADOR",
		validated: "COMPRADOR_VALIDADO", expected: "ESPERANDO_INE_COMPRADOR", fields: Object.freeze({
			1: { key: "nombre", label: "Comprador", min: 2, max: 160 },
			2: { key: "direccion", label: "Dirección", min: 5, max: 260 },
			3: { key: "folio", label: "INE", min: 4, max: 40 }
		})
	}
});

const OCRA_FIELDS = Object.freeze({
	1: { key: "marca", label: "Marca", min: 2, max: 50 },
	2: { key: "submarca", label: "Submarca", min: 2, max: 60 },
	3: { key: "modelo", label: "Modelo o año", min: 2, max: 30 },
	4: { key: "numero_serie", label: "Número de serie (NIV)", min: 11, max: 30 },
	5: { key: "entidad", label: "Entidad", min: 2, max: 60 },
	6: { key: "km", label: "Kilometraje", min: 1, max: 12 },
	7: { key: "color", label: "Color", min: 2, max: 40 },
	8: { key: "placas", label: "Placas", min: 3, max: 12 }
});

const OPERATION_REVIEW_FIELDS = Object.freeze({
	1: "monto",
	2: "forma_pago",
	3: "saldo",
	4: "factura",
	5: "entrega",
	6: "llaves",
	7: "documentos",
	8: "tenencias",
	9: "verificacion",
	10: "cambio_propietario_dias",
	11: "km",
	12: "tarjeta",
	13: "numero_tarjeta",
	14: "ciudad_estado"
});

function normalizePhone(value) {
	const phone = String(value ?? "").trim();
	if (!/^whatsapp:\+\d{7,15}$/.test(phone)) throw new Error("Número de WhatsApp no válido");
	return phone;
}

function normalizeCommand(value) {
	return String(value ?? "")
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.trim()
		.toLocaleUpperCase("es-MX");
}

function addEvent(session, tipo, details = {}) {
	const parte = details.parte ?? (String(session.estado).includes("COMPRADOR") ? "comprador" : String(session.estado).includes("VENDEDOR") ? "vendedor" : String(session.estado).includes("OCRA") || String(session.estado).includes("REPORTE") ? "ocra" : undefined);
	session.eventos.push({
		fecha: new Date().toISOString(),
		tipo,
		estado: session.estado,
		etapa: details.etapa ?? session.estado,
		actor: details.actor ?? "sistema",
		...(parte ? { parte } : {}),
		...details
	});
	session.eventos = session.eventos.slice(-MAX_EVENTS);
	session.actualizadoEn = new Date().toISOString();
	session.expiraEn = new Date(Date.now() + SESSION_TTL_MS).toISOString();
}

function setState(session, nextState) {
	const previous = session.estado;
	if (!transitions[previous]?.has(nextState)) {
		throw new Error(`Transición de estado no permitida: ${previous} -> ${nextState}`);
	}
	session.estado = nextState;
	addEvent(session, "CAMBIO_ESTADO", { desde: previous, hacia: nextState });
}

function mindeeFieldValue(field) {
	if (field && typeof field === "object" && Object.prototype.hasOwnProperty.call(field, "value")) {
		return String(field.value ?? "");
	}
	return String(field ?? "");
}

async function sendIneReview(session, party) {
	const data = await loadData(session);
	const fields = data[party].temporal?.campos ?? {};
	await notify(session.telefono, messages.ineReview(party, {
		nombre: mindeeFieldValue(fields.nombre),
		direccion: mindeeFieldValue(fields.direccion),
		folio: mindeeFieldValue(fields.folio)
	}), { session, party });
}

function parseFieldSelection(text, maxField) {
	const input = String(text ?? "").trim();
	if (!/^\d+(?:[\s,]+\d+)*$/.test(input)) return null;
	const selections = input.split(/[\s,]+/).map(Number);
	if (selections.some((number) => !Number.isInteger(number) || number < 1 || number > maxField)) return null;
	return [...new Set(selections.map(String))];
}

function validFieldCorrection(field, value) {
	const normalized = String(value ?? "").trim();
	if (normalized.length < field.min || normalized.length > field.max) return false;
	if (["folio", "numero_serie", "placas"].includes(field.key)) return /^[A-Za-z0-9 -]+$/.test(normalized);
	return true;
}

function newSession(phone, messageSid, profileName) {
	const now = new Date();
	return {
		version: 1,
		id: randomUUID(),
		telefono: phone,
		nombreContacto: String(profileName ?? "").trim().slice(0, 120),
		estado: "INICIADO",
		creadoEn: now.toISOString(),
		actualizadoEn: now.toISOString(),
		expiraEn: new Date(now.getTime() + SESSION_TTL_MS).toISOString(),
		mensajesProcesados: [messageSid],
		edicionPendiente: { campos: [], indice: 0 },
		resumenVendedorPendiente: false,
		pdfGeneradoEn: null,
		pdfEnviadoEn: null,
		archivoTemporal: null,
		eventos: [{ fecha: now.toISOString(), tipo: "CONVERSACION_INICIADA", estado: "INICIADO", messageSid }]
	};
}

async function notify(to, body, context = {}) {
	try {
		await sendWhatsAppMessage({ to, body });
	} catch (error) {
		const { session, party } = context;
		if (session) {
			addEvent(session, "ERROR_ENVIO_TWILIO", {
				codigo: "TWILIO_SEND_MESSAGE_FAILED", actor: "twilio", etapa: "ENVIO_MENSAJE",
				...(party ? { parte: party } : {}), nombreError: error instanceof Error ? error.name : "UnknownError"
			});
			await save(session).catch(() => {});
		}
		console.error("No se pudo enviar mensaje de WhatsApp:", {
			step: "TWILIO_SEND_MESSAGE", actor: "twilio", parte: party,
			estado: session?.estado,
			message: error instanceof Error ? error.message : "error desconocido"
		});
	}
}

async function save(session) {
	await saveSession(session);
}

async function handleStart(phone, input, current) {
	if (current) {
		await notify(phone, messages.concurrency);
		return;
	}
	const session = newSession(phone, input.MessageSid, input.ProfileName);
	setState(session, "ESPERANDO_INE_VENDEDOR");
	addEvent(session, "MENSAJE_INICIAL_ENVIADO", { messageSid: input.MessageSid });
	await createSessionFiles(session);
	await notify(phone, messages.start);
}

async function recordInbound(session, sid, eventType, details = {}) {
	if (session.mensajesProcesados.includes(sid)) return false;
	session.mensajesProcesados.push(sid);
	session.mensajesProcesados = session.mensajesProcesados.slice(-100);
	addEvent(session, eventType, { messageSid: sid, actor: "usuario", etapa: session.estado, ...details });
	await save(session);
	return true;
}

async function cancelSession(phone, session, sid) {
	session.estado = "CANCELADO";
	addEvent(session, "CONVERSACION_CANCELADA", { messageSid: sid });
	await save(session);
	let mediaDeleted = true;
	if (session.archivoTemporal) {
		try {
			await deleteTemporaryMedia(session.archivoTemporal);
		} catch (error) {
			mediaDeleted = false;
			console.error("No se pudo eliminar el medio cancelado:", error instanceof Error ? error.message : "error desconocido");
		}
	}
	await deleteSession(session);
	await notify(phone, mediaDeleted ? messages.cancelled : messages.cancelledCleanupError);
}

async function saveInboundMedia(session, input, party) {
	const flow = PARTY_FLOW[party];
	const mediaUrl = String(input.MediaUrl0 ?? "");
	if (!mediaUrl || !ACCEPTED_MIME_TYPES.has(String(input.MediaContentType0 ?? "").toLowerCase())) {
		await recordInbound(session, input.MessageSid, "MEDIO_RECHAZADO", {
			motivo: mediaUrl ? "tipo_no_permitido" : "url_ausente", actor: "twilio", etapa: "VALIDACION_MEDIA", parte: party
		});
		await notify(session.telefono, party === "comprador" ? messages.invalidBuyerMedia : messages.invalidMedia, { session, party });
		return;
	}

	if (session.archivoTemporal) {
		await deleteTemporaryMedia(session.archivoTemporal);
		session.archivoTemporal = null;
	}
	session.mensajesProcesados.push(input.MessageSid);
	session.mensajesProcesados = session.mensajesProcesados.slice(-100);
	setState(session, flow.received);
	addEvent(session, `${party.toUpperCase()}_INE_RECIBIDA`, {
		messageSid: input.MessageSid,
		mimeDeclarado: String(input.MediaContentType0).toLowerCase(), actor: "usuario", etapa: flow.received, parte: party
	});
	await save(session);
	await notify(session.telefono, party === "comprador" ? messages.buyerMediaReceived : messages.mediaReceived, { session, party });

	let processingStep = "TWILIO_MEDIA_DOWNLOAD";
	try {
		const downloaded = await downloadWhatsAppMedia({ url: mediaUrl });
		if (downloaded.mime !== String(input.MediaContentType0).toLowerCase()) {
			throw new Error("El tipo descargado no coincide con el tipo de medio recibido en Twilio");
		}
		await fs.mkdir(TEMP_MEDIA_DIR, { recursive: true });
		const filename = `${session.id}-${randomUUID()}.bin`;
		const filePath = path.join(TEMP_MEDIA_DIR, filename);
		await fs.writeFile(filePath, downloaded.buffer, { flag: "wx", mode: 0o600 });
		session.archivoTemporal = filePath;
		addEvent(session, "IMAGEN_GUARDADA_TEMPORALMENTE", { messageSid: input.MessageSid, mime: downloaded.mime, actor: "twilio", etapa: "TWILIO_MEDIA_DOWNLOAD", parte: party });
		setState(session, flow.processing);
		await save(session);
		await notify(session.telefono, messages.processingIne, { session, party });

		processingStep = `MINDEE_REQUEST_${party.toUpperCase()}`;
		const extracted = await extractSellerIne(downloaded.buffer, downloaded.mime);
		processingStep = "PERSISTENCIA_DATOS_EXTRAIDOS";
		const data = await loadData(session);
		data[party].temporal = {
			modelId: extracted.modelId,
			inferenceId: extracted.inferenceId,
			campos: extracted.fields,
			camposOriginales: structuredClone(extracted.fields),
			correcciones: [],
			extraidoEn: new Date().toISOString()
		};
		await saveData(session, data);
		addEvent(session, "EXTRACCION_MINDEE_COMPLETADA", {
			messageSid: input.MessageSid,
			inferenceId: extracted.inferenceId,
			cantidadCampos: Object.keys(extracted.fields).length, actor: "mindee", etapa: processingStep, parte: party
		});
		setState(session, flow.temporary);
		setState(session, flow.review);
		session.resumenVendedorPendiente = false;
		await save(session);
		try {
			await deleteTemporaryMedia(filePath);
			session.archivoTemporal = null;
			addEvent(session, "IMAGEN_TEMPORAL_ELIMINADA", { messageSid: input.MessageSid });
			await save(session);
		} catch (cleanupError) {
			addEvent(session, "ERROR_LIMPIEZA_IMAGEN", { codigo: "TEMP_MEDIA_DELETE_FAILED" });
			await save(session);
			console.error("No se pudo eliminar la imagen temporal:", cleanupError instanceof Error ? cleanupError.message : "error desconocido");
		}
		await sendIneReview(session, party);
	} catch (error) {
		if ([flow.received, flow.processing].includes(session.estado)) {
			setState(session, flow.expected);
		}
		const directCause = error instanceof Error ? error.cause : undefined;
		const cause = directCause instanceof Error && directCause.cause ? directCause.cause : directCause;
		const errorCode = cause && typeof cause === "object" && "code" in cause ? String(cause.code) : undefined;
		addEvent(session, "ERROR_PROCESAMIENTO_INE", {
			codigo: `${processingStep}_FAILED`,
			actor: processingStep.startsWith("MINDEE") ? "mindee" : processingStep.startsWith("TWILIO") ? "twilio" : "sistema",
			etapa: processingStep,
			parte: party,
			...(errorCode ? { codigoRed: errorCode } : {})
		});
		await save(session);
		console.error("Falló el procesamiento de INE:", {
			step: processingStep,
			name: error instanceof Error ? error.name : "UnknownError",
			message: error instanceof Error ? error.message : "error desconocido",
			causeCode: errorCode,
			causeName: cause instanceof Error ? cause.name : undefined
		});
		await notify(session.telefono, messages.ineExtractionFailed);
	}
}

async function handleIneReview(session, input, text, party) {
	const flow = PARTY_FLOW[party];
	const command = normalizeCommand(text);
	if (["0", "ACEPTAR", "CONFIRMAR", "SI"].includes(command)) {
		await recordInbound(session, input.MessageSid, `DATOS_${party.toUpperCase()}_ACEPTADOS`, { actor: "usuario", parte: party });
		const data = await loadData(session);
		if (!data[party].temporal) {
			await notify(session.telefono, messages.ineExtractionFailed);
			return;
		}
		data[party].validado = {
			...structuredClone(data[party].temporal),
			validadoEn: new Date().toISOString()
		};
		await saveData(session, data);
		session.edicionPendiente = { campos: [], indice: 0 };
		setState(session, flow.validated);
		addEvent(session, `DATOS_${party.toUpperCase()}_CONFIRMADOS`, { actor: "usuario", parte: party });
		if (party === "vendedor") setState(session, PARTY_FLOW.comprador.expected);
		if (party === "comprador") setState(session, "ESPERANDO_REPORTE_OCRA");
		await save(session);
		await notify(session.telefono, party === "vendedor" ? messages.sellerAccepted : messages.buyerAccepted, { session, party });
		return;
	}

	const selection = parseFieldSelection(text, 3);
	if (!selection) {
		await recordInbound(session, input.MessageSid, "RESPUESTA_REVISION_INVALIDA");
		await notify(session.telefono, messages.invalidSellerReview);
		return;
	}

	const data = await loadData(session);
	const fields = data[party].temporal?.campos ?? {};
	const selectedFields = selection.map((number) => ({ number, ...flow.fields[number] }));
	await recordInbound(session, input.MessageSid, "CAMPOS_CORRECCION_SELECCIONADOS", {
		campos: selectedFields.map((field) => field.key), actor: "usuario", parte: party
	});
	session.edicionPendiente = {
		campos: selectedFields.map((field) => field.key),
		indice: 0
	};
	setState(session, flow.editing);
	await save(session);
	const first = selectedFields[0];
	await notify(session.telefono, messages.ineCorrectionPrompt(
		first.number,
		first.label,
		mindeeFieldValue(fields[first.key])
	), { session, party });
}

async function handleIneCorrection(session, input, text, party) {
	const flow = PARTY_FLOW[party];
	const { campos, indice } = session.edicionPendiente ?? { campos: [], indice: 0 };
	const key = campos[indice];
	const field = Object.values(flow.fields).find((item) => item.key === key);
	if (!field) {
		session.edicionPendiente = { campos: [], indice: 0 };
		setState(session, flow.review);
		await save(session);
		await sendIneReview(session, party);
		return;
	}

	await recordInbound(session, input.MessageSid, "CORRECCION_INE_RECIBIDA", { campo: field.key, actor: "usuario", parte: party });
	const correctedValue = String(text ?? "").replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim();
	if (!validFieldCorrection(field, correctedValue)) {
		await notify(session.telefono, messages.invalidSellerCorrection(field.label, field.min, field.max));
		return;
	}

	const data = await loadData(session);
	const record = data[party].temporal;
	if (!record?.campos || typeof record.campos !== "object") {
		await notify(session.telefono, messages.ineExtractionFailed);
		return;
	}
	const existing = record.campos[field.key];
	const originalValue = mindeeFieldValue(record.camposOriginales?.[field.key] ?? existing);
	if (existing && typeof existing === "object" && Object.prototype.hasOwnProperty.call(existing, "value")) {
		record.campos[field.key] = { ...existing, value: correctedValue };
	} else {
		record.campos[field.key] = { value: correctedValue };
	}
	if (!Array.isArray(record.correcciones)) record.correcciones = [];
	const priorCorrection = record.correcciones.find((correction) => correction.campo === field.key);
	if (priorCorrection) {
		priorCorrection.valorCorregido = correctedValue;
		priorCorrection.actualizadoEn = new Date().toISOString();
	} else {
		record.correcciones.push({
			campo: field.key,
			valorOriginal: originalValue,
			valorCorregido: correctedValue,
			actualizadoEn: new Date().toISOString()
		});
	}
	await saveData(session, data);
	addEvent(session, "CORRECCION_INE_GUARDADA", { campo: field.key, actor: "sistema", parte: party });

	const nextIndex = indice + 1;
	if (nextIndex < campos.length) {
		session.edicionPendiente.indice = nextIndex;
		await save(session);
		const nextKey = campos[nextIndex];
		const nextField = Object.values(flow.fields).find((item) => item.key === nextKey);
		await notify(session.telefono, `${messages.sellerCorrectionSaved}\n\n${messages.ineCorrectionPrompt(
			Object.entries(flow.fields).find(([, item]) => item.key === nextKey)?.[0],
			nextField.label,
			mindeeFieldValue(record.campos[nextKey])
		)}`, { session, party });
		return;
	}

	session.edicionPendiente = { campos: [], indice: 0 };
	setState(session, flow.review);
	await save(session);
	await notify(session.telefono, `${messages.sellerCorrectionSaved}\n\n${messages.ineReview(party, {
		nombre: mindeeFieldValue(record.campos.nombre),
		direccion: mindeeFieldValue(record.campos.direccion),
		folio: mindeeFieldValue(record.campos.folio)
	})}`, { session, party });
}

function ocraValues(record) {
	const fields = record?.campos ?? {};
	return Object.fromEntries(Object.values(OCRA_FIELDS).map(({ key }) => [key, mindeeFieldValue(fields[key])]));
}

async function sendOcraReview(session) {
	const data = await loadData(session);
	await notify(session.telefono, messages.ocraReview(ocraValues(data.ocra.temporal)), { session, party: "ocra" });
}

async function handleOcraUpload(session, input) {
	const mediaUrl = String(input.MediaUrl0 ?? "");
	const declaredMime = String(input.MediaContentType0 ?? "").toLowerCase();
	if (!mediaUrl || !ACCEPTED_OCRA_MIME_TYPES.has(declaredMime)) {
		await recordInbound(session, input.MessageSid, "MEDIO_OCRA_RECHAZADO", {
			motivo: mediaUrl ? "tipo_no_permitido" : "url_ausente", actor: "twilio", etapa: "VALIDACION_MEDIA_OCRA", parte: "ocra"
		});
		await notify(session.telefono, messages.invalidOcraMedia, { session, party: "ocra" });
		return;
	}

	session.mensajesProcesados.push(input.MessageSid);
	session.mensajesProcesados = session.mensajesProcesados.slice(-100);
	setState(session, "REPORTE_OCRA_RECIBIDO");
	addEvent(session, "REPORTE_OCRA_RECIBIDO", {
		messageSid: input.MessageSid, mimeDeclarado: declaredMime, actor: "usuario", parte: "ocra"
	});
	await save(session);
	await notify(session.telefono, messages.ocraMediaReceived, { session, party: "ocra" });

	let step = "TWILIO_MEDIA_DOWNLOAD_OCRA";
	let filePath = null;
	try {
		const downloaded = await downloadWhatsAppMedia({ url: mediaUrl });
		if (downloaded.mime !== declaredMime) throw new Error("El tipo descargado no coincide con el tipo declarado por Twilio");
		await fs.mkdir(TEMP_MEDIA_DIR, { recursive: true });
		filePath = path.join(TEMP_MEDIA_DIR, `${session.id}-${randomUUID()}.bin`);
		await fs.writeFile(filePath, downloaded.buffer, { flag: "wx", mode: 0o600 });
		session.archivoTemporal = filePath;
		setState(session, "ENVIANDO_MINDEE_OCRA");
		addEvent(session, "REPORTE_OCRA_GUARDADO_TEMPORALMENTE", {
			messageSid: input.MessageSid, mime: downloaded.mime, actor: "twilio", etapa: "TWILIO_MEDIA_DOWNLOAD_OCRA", parte: "ocra"
		});
		await save(session);
		await notify(session.telefono, messages.processingOcra, { session, party: "ocra" });

		step = "MINDEE_REQUEST_OCRA";
		const extracted = await extractOcraReport(downloaded.buffer, downloaded.mime);
		step = "MAPEO_CAMPOS_OCRA";
		const mapped = mapOcraFields(extracted.fields);
		const campos = Object.fromEntries(Object.entries(mapped).map(([key, value]) => [key, { value }]));
		campos.color = { value: "" };
		campos.placas = { value: "" };
		const data = await loadData(session);
		data.ocra.temporal = {
			modelId: extracted.modelId,
			inferenceId: extracted.inferenceId,
			campos,
			camposOriginales: structuredClone(campos),
			correcciones: [],
			extraidoEn: new Date().toISOString()
		};
		step = "PERSISTENCIA_DATOS_OCRA";
		await saveData(session, data);
		addEvent(session, "EXTRACCION_MINDEE_OCRA_COMPLETADA", {
			messageSid: input.MessageSid, inferenceId: extracted.inferenceId,
			camposExtraidos: Object.entries(mapped).filter(([, value]) => value).map(([key]) => key),
			actor: "mindee", etapa: "MINDEE_REQUEST_OCRA", parte: "ocra"
		});
		setState(session, "DATOS_OCRA_TEMPORALES");
		setState(session, "CAPTURANDO_DATOS_OCRA");
		session.edicionPendiente = { campos: ["color", "placas"], indice: 0 };
		await save(session);

		try {
			await deleteTemporaryMedia(filePath);
			session.archivoTemporal = null;
			addEvent(session, "ARCHIVO_OCRA_TEMPORAL_ELIMINADO", { actor: "sistema", etapa: "LIMPIEZA_MEDIA", parte: "ocra" });
			await save(session);
		} catch (cleanupError) {
			addEvent(session, "ERROR_LIMPIEZA_ARCHIVO_OCRA", {
				codigo: "TEMP_MEDIA_DELETE_FAILED", actor: "sistema", etapa: "LIMPIEZA_MEDIA", parte: "ocra"
			});
			await save(session);
			console.error("No se pudo eliminar el reporte OCRA temporal:", cleanupError instanceof Error ? cleanupError.message : "error desconocido");
		}
		await notify(session.telefono, messages.ocraFieldsPrompt(mapped), { session, party: "ocra" });
		await notify(session.telefono, messages.ocraManualPrompt("color"), { session, party: "ocra" });
	} catch (error) {
		if (["REPORTE_OCRA_RECIBIDO", "ENVIANDO_MINDEE_OCRA"].includes(session.estado)) setState(session, "ESPERANDO_REPORTE_OCRA");
		if (filePath) await deleteTemporaryMedia(filePath).catch(() => {});
		session.archivoTemporal = null;
		const cause = error instanceof Error ? error.cause : undefined;
		const errorCode = cause && typeof cause === "object" && "code" in cause ? String(cause.code) : undefined;
		addEvent(session, "ERROR_PROCESAMIENTO_OCRA", {
			codigo: `${step}_FAILED`, actor: step.startsWith("MINDEE") ? "mindee" : step.startsWith("TWILIO") ? "twilio" : "sistema",
			etapa: step, parte: "ocra", ...(errorCode ? { codigoRed: errorCode } : {}),
			nombreError: error instanceof Error ? error.name : "UnknownError"
		});
		await save(session);
		console.error("Falló el procesamiento del reporte OCRA:", {
			step, actor: step.startsWith("MINDEE") ? "mindee" : step.startsWith("TWILIO") ? "twilio" : "sistema",
			parte: "ocra", estado: session.estado,
			name: error instanceof Error ? error.name : "UnknownError",
			message: error instanceof Error ? error.message : "error desconocido", causeCode: errorCode
		});
		await notify(session.telefono, messages.ocraExtractionFailed, { session, party: "ocra" });
	}
}

async function handleOcraInput(session, input, text, initialCapture = false) {
	if (initialCapture && session.estado === "CAPTURANDO_DATOS_OCRA") {
		const { campos, indice } = session.edicionPendiente ?? { campos: [], indice: 0 };
		const key = campos[indice];
		const field = Object.values(OCRA_FIELDS).find((item) => item.key === key);
		if (!field) throw new Error("No hay campo OCRA pendiente de captura manual");
		await recordInbound(session, input.MessageSid, "CAPTURA_MANUAL_OCRA_RECIBIDA", { campo: key, actor: "usuario", parte: "ocra" });
		const value = String(text ?? "").replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim();
		if (!validFieldCorrection(field, value)) {
			await notify(session.telefono, messages.invalidOcraCorrection(field.label, field.min, field.max), { session, party: "ocra" });
			return;
		}
		const data = await loadData(session);
		const record = data.ocra.temporal;
		record.campos[key] = { value };
		record.correcciones.push({ campo: key, valorOriginal: "", valorCorregido: value, actor: "usuario", actualizadoEn: new Date().toISOString() });
		await saveData(session, data);
		addEvent(session, "CAPTURA_MANUAL_OCRA_GUARDADA", { campo: key, actor: "usuario", parte: "ocra" });
		const nextIndex = indice + 1;
		if (nextIndex < campos.length) {
			session.edicionPendiente.indice = nextIndex;
			await save(session);
			await notify(session.telefono, messages.ocraManualPrompt(campos[nextIndex]), { session, party: "ocra" });
			return;
		}
		session.edicionPendiente = { campos: [], indice: 0 };
		setState(session, "VALIDANDO_OCRA");
		await save(session);
		await sendOcraReview(session);
		return;
	}

	const command = normalizeCommand(text);
	if (["0", "ACEPTAR", "CONFIRMAR", "SI"].includes(command)) {
		const data = await loadData(session);
		if (!data.ocra.temporal?.campos) throw new Error("No hay datos OCRA temporales para validar");
		const values = ocraValues(data.ocra.temporal);
		const requiredKeys = ["marca", "submarca", "modelo", "numero_serie", "color", "placas"];
		const missingKeys = requiredKeys.filter((key) => !String(values[key] ?? "").trim());
		if (missingKeys.length) {
			const missingFields = missingKeys.map((key) => ({ key, field: Object.values(OCRA_FIELDS).find((item) => item.key === key) }));
			await recordInbound(session, input.MessageSid, "CONFIRMACION_OCRA_INCOMPLETA", {
				campos: missingKeys, actor: "usuario", parte: "ocra"
			});
			session.edicionPendiente = { campos: missingKeys, indice: 0 };
			setState(session, "EDITANDO_OCRA");
			await save(session);
			const [{ key, field }] = missingFields;
			const [number] = Object.entries(OCRA_FIELDS).find(([, item]) => item.key === key);
			await notify(session.telefono, messages.ocraCorrectionPrompt(number, field.label, ""), { session, party: "ocra" });
			return;
		}
		await recordInbound(session, input.MessageSid, "DATOS_OCRA_ACEPTADOS", { actor: "usuario", parte: "ocra" });
		data.ocra.validado = { ...structuredClone(data.ocra.temporal), validadoEn: new Date().toISOString() };
		await saveData(session, data);
		setState(session, "OCRA_VALIDADO");
		addEvent(session, "DATOS_OCRA_CONFIRMADOS", { actor: "usuario", parte: "ocra" });
		setState(session, "CAPTURANDO_MONTO");
		await save(session);
		await notify(session.telefono, `${messages.ocraAccepted}\n\n${messages.askAmount}`, { session, party: "operacion" });
		return;
	}

	const selection = parseFieldSelection(text, 8);
	if (!selection) {
		await recordInbound(session, input.MessageSid, "RESPUESTA_REVISION_OCRA_INVALIDA", { actor: "usuario", parte: "ocra" });
		await notify(session.telefono, messages.invalidOcraReview, { session, party: "ocra" });
		return;
	}
	const data = await loadData(session);
	const selected = selection.map((number) => ({ number, ...OCRA_FIELDS[number] }));
	session.edicionPendiente = { campos: selected.map(({ key }) => key), indice: 0 };
	await recordInbound(session, input.MessageSid, "CAMPOS_OCRA_POR_CORREGIR", {
		campos: selected.map(({ key }) => key), actor: "usuario", parte: "ocra"
	});
	setState(session, "EDITANDO_OCRA");
	await save(session);
	const first = selected[0];
	await notify(session.telefono, messages.ocraCorrectionPrompt(first.number, first.label, mindeeFieldValue(data.ocra.temporal.campos[first.key])), { session, party: "ocra" });
}

async function handleOcraCorrection(session, input, text) {
	const { campos, indice } = session.edicionPendiente ?? { campos: [], indice: 0 };
	const key = campos[indice];
	const [number, field] = Object.entries(OCRA_FIELDS).find(([, item]) => item.key === key) ?? [];
	if (!field) throw new Error("El seguimiento no identifica el campo OCRA que se debe corregir");
	await recordInbound(session, input.MessageSid, "CORRECCION_OCRA_RECIBIDA", { campo: key, actor: "usuario", parte: "ocra" });
	const value = String(text ?? "").replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim();
	if (!validFieldCorrection(field, value)) {
		await notify(session.telefono, messages.invalidOcraCorrection(field.label, field.min, field.max), { session, party: "ocra" });
		return;
	}
	const data = await loadData(session);
	const record = data.ocra.temporal;
	const existing = record.campos[key];
	const original = mindeeFieldValue(record.camposOriginales?.[key] ?? existing);
	record.campos[key] = { ...(existing && typeof existing === "object" ? existing : {}), value };
	const prior = record.correcciones.find((item) => item.campo === key);
	if (prior) { prior.valorCorregido = value; prior.actualizadoEn = new Date().toISOString(); }
	else record.correcciones.push({ campo: key, valorOriginal: original, valorCorregido: value, actor: "usuario", actualizadoEn: new Date().toISOString() });
	await saveData(session, data);
	addEvent(session, "CORRECCION_OCRA_GUARDADA", { campo: key, actor: "sistema", parte: "ocra" });
	const nextIndex = indice + 1;
	if (nextIndex < campos.length) {
		session.edicionPendiente.indice = nextIndex;
		await save(session);
		const nextKey = campos[nextIndex];
		const [nextNumber, nextField] = Object.entries(OCRA_FIELDS).find(([, item]) => item.key === nextKey);
		await notify(session.telefono, messages.ocraCorrectionPrompt(nextNumber, nextField.label, mindeeFieldValue(record.campos[nextKey])), { session, party: "ocra" });
		return;
	}
	session.edicionPendiente = { campos: [], indice: 0 };
	setState(session, "VALIDANDO_OCRA");
	await save(session);
	await sendOcraReview(session);
}

async function loadOperation(session) {
	const data = await loadData(session);
	return { data, operation: data.operacion };
}

async function saveOperation(session, operation) {
	const data = await loadData(session);
	data.operacion = operation;
	await saveData(session, data);
}

async function operationPrompt(session, nextState, message) {
	setState(session, nextState);
	await save(session);
	await notify(session.telefono, message, { session, party: "operacion" });
}

async function operationReviewMessage(session) {
	const data = await loadData(session);
	return messages.operationReview({ ...data.operacion, km: data.operacion.km });
}

async function enterInvoiceStep(session) {
	await operationPrompt(session, "CAPTURANDO_FACTURA", messages.askInvoice);
}

async function enterTenureStep(session) {
	const year = Number(currentMexicoDateTime().fecha.slice(0, 4));
	await operationPrompt(session, "CAPTURANDO_TENENCIAS", messages.askTenure(year));
}

async function enterVerificationStep(session) {
	await operationPrompt(session, "CAPTURANDO_VERIFICACION", messages.askVerification(verificationOptions()));
}

async function handleOperationStep(session, input, text) {
	const state = session.estado;
	const command = normalizeCommand(text);
	await recordInbound(session, input.MessageSid, "RESPUESTA_OPERACION_RECIBIDA", {
		actor: "usuario", etapa: state, parte: "operacion"
	});

	if (state === "CAPTURANDO_MONTO" || state === "CONFIRMANDO_MONTO") {
		if (state === "CONFIRMANDO_MONTO" && ["0", "SI", "CONFIRMAR", "ACEPTAR"].includes(command)) {
			await operationPrompt(session, "CAPTURANDO_FORMA_PAGO", messages.askPayment);
			return;
		}
		const amount = parseClosedAmount(text);
		if (amount === null) {
			await notify(session.telefono, messages.invalidAmount, { session, party: "operacion" });
			if (state === "CONFIRMANDO_MONTO") {
				const { operation } = await loadOperation(session);
				await notify(session.telefono, messages.amountConfirmation(operation.monto), { session, party: "operacion" });
			}
			return;
		}
		const { operation } = await loadOperation(session);
		operation.monto = amount;
		operation.monto_letra = amountToWords(amount);
		await saveOperation(session, operation);
		if (state === "CAPTURANDO_MONTO") setState(session, "CONFIRMANDO_MONTO");
		await save(session);
		await notify(session.telefono, messages.amountConfirmation(amount), { session, party: "operacion" });
		return;
	}

	if (state === "CAPTURANDO_FORMA_PAGO") {
		const choice = menuChoice(text, PAYMENT_METHODS.length);
		if (choice === null) { await notify(session.telefono, messages.invalidPaymentChoice, { session, party: "operacion" }); return; }
		const { operation } = await loadOperation(session);
		operation.forma_pago = PAYMENT_METHODS[choice - 1];
		await saveOperation(session, operation);
		await operationPrompt(session, "CAPTURANDO_SALDO", messages.askBalance);
		return;
	}

	if (state === "CAPTURANDO_SALDO" || state === "CONFIRMANDO_SALDO") {
		if (state === "CONFIRMANDO_SALDO" && ["0", "SI", "CONFIRMAR", "ACEPTAR"].includes(command)) {
			await enterInvoiceStep(session);
			return;
		}
		if (state === "CONFIRMANDO_SALDO" && ["NO", "NINGUNO", "NINGUNA", "SIN SALDO"].includes(command)) {
			const { operation } = await loadOperation(session);
			operation.saldo_monto = 0;
			operation.saldo_letra = amountToWords(0);
			operation.saldo_clausula = saleBalanceClause(0);
			operation.saldo = operation.saldo_clausula;
			await saveOperation(session, operation);
			await enterInvoiceStep(session);
			return;
		}
		const noBalance = ["0", "NO", "NINGUNO", "NINGUNA", "SIN SALDO"].includes(command);
		const amount = noBalance ? 0 : parseClosedAmount(text);
		if (amount === null) {
			await notify(session.telefono, messages.invalidBalanceAmount, { session, party: "operacion" });
			if (state === "CONFIRMANDO_SALDO") {
				const { operation } = await loadOperation(session);
				await notify(session.telefono, messages.balanceConfirmation(operation.saldo_monto), { session, party: "operacion" });
			}
			return;
		}
		const { operation } = await loadOperation(session);
		if (amount > operation.monto) {
			await notify(session.telefono, "El saldo pendiente no puede superar el monto total de la compraventa. Vuelve a escribirlo.", { session, party: "operacion" });
			return;
		}
		operation.saldo_monto = amount;
		operation.saldo_letra = amountToWords(amount);
		operation.saldo_clausula = saleBalanceClause(amount);
		operation.saldo = operation.saldo_clausula;
		await saveOperation(session, operation);
		if (amount === 0) { await enterInvoiceStep(session); return; }
		if (state === "CAPTURANDO_SALDO") setState(session, "CONFIRMANDO_SALDO");
		await save(session);
		await notify(session.telefono, messages.balanceConfirmation(amount), { session, party: "operacion" });
		return;
	}

	if (state === "CAPTURANDO_FACTURA") {
		const choice = menuChoice(text, INVOICE_TYPES.length);
		if (choice === null) { await notify(session.telefono, messages.invalidInvoiceChoice, { session, party: "operacion" }); return; }
		const { operation } = await loadOperation(session);
		operation.factura = INVOICE_TYPES[choice - 1];
		await saveOperation(session, operation);
		const now = currentMexicoDateTime();
		await operationPrompt(session, "CAPTURANDO_FECHA_ENTREGA", messages.askDeliveryTime(now.fechaHoraVisible));
		return;
	}

	if (state === "CAPTURANDO_FECHA_ENTREGA") {
		const choice = menuChoice(text, 2);
		if (choice === null) { await notify(session.telefono, messages.invalidDeliveryTimeChoice, { session, party: "operacion" }); return; }
		if (choice === 1) {
			const now = currentMexicoDateTime();
			const { operation } = await loadOperation(session);
			operation.fecha_entrega = now.fecha;
			operation.hora_entrega = now.hora;
			await saveOperation(session, operation);
			await operationPrompt(session, "CAPTURANDO_LLAVES", messages.askKeys);
		} else {
			await operationPrompt(session, "CAPTURANDO_FECHA_MANUAL_ENTREGA", messages.askManualDeliveryTime);
		}
		return;
	}

	if (state === "CAPTURANDO_FECHA_MANUAL_ENTREGA") {
		const parsed = parseMexicoDateTime(text);
		if (!parsed) { await notify(session.telefono, messages.invalidManualDeliveryTime, { session, party: "operacion" }); return; }
		const { operation } = await loadOperation(session);
		operation.fecha_entrega = parsed.fecha;
		operation.hora_entrega = parsed.hora;
		await saveOperation(session, operation);
		await operationPrompt(session, "CAPTURANDO_LLAVES", messages.askKeys);
		return;
	}

	if (state === "CAPTURANDO_LLAVES") {
		const choice = menuChoice(text, KEY_OPTIONS.length, { zeroOption: true });
		if (choice === null) { await notify(session.telefono, messages.invalidKeysChoice, { session, party: "operacion" }); return; }
		const { operation } = await loadOperation(session);
		operation.llaves = KEY_OPTIONS[choice];
		await saveOperation(session, operation);
		await operationPrompt(session, "CAPTURANDO_DOCUMENTOS", messages.askDocuments);
		return;
	}

	if (state === "CAPTURANDO_DOCUMENTOS") {
		const choice = menuChoice(text, DOCUMENT_OPTIONS.length, { zeroOption: true });
		if (choice === null) { await notify(session.telefono, messages.invalidDocumentsChoice, { session, party: "operacion" }); return; }
		const { operation } = await loadOperation(session);
		operation.documentos = DOCUMENT_OPTIONS[choice];
		await saveOperation(session, operation);
		if (choice === 4) await operationPrompt(session, "CAPTURANDO_DOCUMENTOS_MANUAL", messages.askDocumentDescription);
		else await enterTenureStep(session);
		return;
	}

	if (state === "CAPTURANDO_DOCUMENTOS_MANUAL") {
		const description = String(text ?? "").replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim();
		if (description.length < 2 || description.length > 200) {
			await notify(session.telefono, "Escribe una descripción de documentos de 2 a 200 caracteres.", { session, party: "operacion" });
			return;
		}
		const { operation } = await loadOperation(session);
		operation.documentos = description.toLocaleUpperCase("es-MX");
		await saveOperation(session, operation);
		await enterTenureStep(session);
		return;
	}

	if (state === "CAPTURANDO_TENENCIAS") {
		const choice = menuChoice(text, 4, { zeroOption: true });
		if (choice === null) { await notify(session.telefono, messages.invalidTenureChoice, { session, party: "operacion" }); return; }
		const year = Number(currentMexicoDateTime().fecha.slice(0, 4));
		const options = tenureOptions(year);
		const { operation } = await loadOperation(session);
		if (choice === 0) {
			operation.tenencias = "NINGUNO";
			await saveOperation(session, operation);
			await enterVerificationStep(session);
		} else if (choice === 3) {
			await saveOperation(session, operation);
			await operationPrompt(session, "CAPTURANDO_TENENCIAS_MANUAL", messages.askManualTenure);
		} else {
			operation.tenencias = options[choice];
			await saveOperation(session, operation);
			await enterVerificationStep(session);
		}
		return;
	}

	if (state === "CAPTURANDO_TENENCIAS_MANUAL") {
		const period = String(text ?? "").replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim();
		if (period.length < 2 || period.length > 100) { await notify(session.telefono, messages.invalidOperationCorrection, { session, party: "operacion" }); return; }
		const { operation } = await loadOperation(session);
		operation.tenencias = period.toLocaleUpperCase("es-MX");
		await saveOperation(session, operation);
		await enterVerificationStep(session);
		return;
	}

	if (state === "CAPTURANDO_VERIFICACION") {
		const options = verificationOptions();
		const choice = menuChoice(text, options.length);
		if (choice === null) { await notify(session.telefono, messages.invalidVerificationChoice, { session, party: "operacion" }); return; }
		const { operation } = await loadOperation(session);
		operation.verificacion = options[choice - 1];
		await saveOperation(session, operation);
		await operationPrompt(session, "CAPTURANDO_CAMBIO_PROPIETARIO", messages.askOwnerChange);
		return;
	}

	if (state === "CAPTURANDO_CAMBIO_PROPIETARIO") {
		const choice = menuChoice(text, OWNER_DEADLINES.length);
		if (choice === null) { await notify(session.telefono, messages.invalidOwnerChangeChoice, { session, party: "operacion" }); return; }
		const { operation } = await loadOperation(session);
		operation.cambio_propietario_dias = OWNER_DEADLINES[choice - 1].days;
		await saveOperation(session, operation);
		await operationPrompt(session, "CAPTURANDO_KM", messages.askOdometer);
		return;
	}

	throw new Error(`Estado de captura de operación sin manejador: ${state}`);
}

async function applyOperationCorrection(operation, field, input) {
	const text = String(input ?? "").trim();
	if (field === "monto") {
		const amount = parseClosedAmount(text);
		if (amount === null) return false;
		operation.monto = amount;
		operation.monto_letra = amountToWords(amount);
		return true;
	}
	if (field === "forma_pago") {
		const choice = menuChoice(text, PAYMENT_METHODS.length);
		if (choice === null) return false;
		operation.forma_pago = PAYMENT_METHODS[choice - 1];
		return true;
	}
	if (field === "saldo") {
		const noBalance = ["0", "NO", "NINGUNO", "NINGUNA", "SIN SALDO"].includes(normalizeCommand(text));
		const amount = noBalance ? 0 : parseClosedAmount(text);
		if (amount === null || amount > operation.monto) return false;
		operation.saldo_monto = amount;
		operation.saldo_letra = amountToWords(amount);
		operation.saldo_clausula = saleBalanceClause(amount);
		operation.saldo = operation.saldo_clausula;
		return true;
	}
	if (field === "factura") {
		const choice = menuChoice(text, INVOICE_TYPES.length);
		if (choice === null) return false;
		operation.factura = INVOICE_TYPES[choice - 1];
		return true;
	}
	if (field === "entrega") {
		const parsed = parseMexicoDateTime(text);
		if (!parsed) return false;
		operation.fecha_entrega = parsed.fecha;
		operation.hora_entrega = parsed.hora;
		return true;
	}
	if (field === "llaves") {
		const choice = menuChoice(text, KEY_OPTIONS.length, { zeroOption: true });
		if (choice === null) return false;
		operation.llaves = KEY_OPTIONS[choice];
		return true;
	}
	if (["documentos", "tenencias"].includes(field)) {
		const value = text.replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim();
		if (value.length < 2 || value.length > 200) return false;
		operation[field] = ["NINGUNO", "NINGUNA", "NO SE ENTREGAN"].includes(normalizeCommand(value))
			? "NINGUNO" : value.toLocaleUpperCase("es-MX");
		return true;
	}
	if (field === "verificacion") {
		const options = verificationOptions();
		const choice = menuChoice(text, options.length);
		if (choice === null) return false;
		operation.verificacion = options[choice - 1];
		return true;
	}
	if (field === "cambio_propietario_dias") {
		const choice = menuChoice(text, OWNER_DEADLINES.length);
		if (choice === null) return false;
		operation.cambio_propietario_dias = OWNER_DEADLINES[choice - 1].days;
		return true;
	}
	if (field === "km") {
		if (!/^\d{1,9}$/.test(text)) return false;
		operation.km = text;
		return true;
	}
	if (field === "tarjeta") {
		const choice = menuChoice(text, 2, { zeroOption: true });
		if (choice === null) return false;
		operation.tarjeta = choice === 1 ? "SÍ SE ENTREGA" : "NO SE ENTREGA";
		operation.numero_tarjeta = choice === 1 ? null : "NO APLICA";
		return true;
	}
	if (field === "numero_tarjeta") {
		const value = text.replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim();
		if (value.length < 4 || value.length > 24 || !/^[A-Za-z0-9 -]+$/.test(value)) return false;
		operation.numero_tarjeta = value.toLocaleUpperCase("es-MX");
		return true;
	}
	if (field === "ciudad_estado") {
		const value = text.replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim();
		if (value.length < 4 || value.length > 100) return false;
		operation.ciudad_estado = value.toLocaleUpperCase("es-MX");
		return true;
	}
	return false;
}

async function handleOperationReview(session, input, text) {
	const command = normalizeCommand(text);
	if (["0", "ACEPTAR", "CONFIRMAR", "SI"].includes(command)) {
		const { operation } = await loadOperation(session);
		if (!/^\d{1,9}$/.test(String(operation.km ?? ""))) {
			await recordInbound(session, input.MessageSid, "REVISION_FINAL_KM_FALTANTE", { actor: "usuario", parte: "operacion" });
			setState(session, "CAPTURANDO_KM");
			await save(session);
			await notify(session.telefono, messages.askOdometer, { session, party: "operacion" });
			return;
		}
		if (operation.tarjeta === "SÍ SE ENTREGA" && !operation.numero_tarjeta) {
			await recordInbound(session, input.MessageSid, "REVISION_FINAL_NUMERO_TARJETA_FALTANTE", { actor: "usuario", parte: "operacion" });
			setState(session, "CAPTURANDO_NUMERO_TARJETA");
			await save(session);
			await notify(session.telefono, messages.askVehicleCardNumber, { session, party: "operacion" });
			return;
		}
		if (!operation.tarjeta) {
			await recordInbound(session, input.MessageSid, "REVISION_FINAL_TARJETA_FALTANTE", { actor: "usuario", parte: "operacion" });
			setState(session, "CAPTURANDO_TARJETA");
			await save(session);
			await notify(session.telefono, messages.askVehicleCard, { session, party: "operacion" });
			return;
		}
		if (!operation.ciudad_estado) {
			await recordInbound(session, input.MessageSid, "REVISION_FINAL_CIUDAD_FALTANTE", { actor: "usuario", parte: "operacion" });
			setState(session, "CAPTURANDO_CIUDAD_ESTADO");
			await save(session);
			await notify(session.telefono, messages.askSigningCity, { session, party: "operacion" });
			return;
		}
		if (operation.saldo_monto > operation.monto) {
			session.edicionPendiente = { campos: ["saldo"], indice: 0 };
			await recordInbound(session, input.MessageSid, "REVISION_OPERACION_SALDO_INVALIDO", { actor: "sistema", parte: "operacion" });
			setState(session, "EDITANDO_OPERACION");
			await save(session);
			await notify(session.telefono, messages.operationCorrectionPrompt("saldo"), { session, party: "operacion" });
			return;
		}
		await recordInbound(session, input.MessageSid, "OPERACION_CONFIRMADA", { actor: "usuario", parte: "operacion" });
		operation.validadoEn = new Date().toISOString();
		await saveOperation(session, operation);
		setState(session, "OPERACION_VALIDADA");
		addEvent(session, "DATOS_GENERALES_CONFIRMADOS", { actor: "usuario", parte: "operacion" });
		setState(session, "GENERANDO_PDF");
		await save(session);
		await notify(session.telefono, messages.operationAccepted, { session, party: "operacion" });
		await generateAndDeliverResponsiva(session);
		return;
	}
		const selection = parseFieldSelection(text, 14);
	if (!selection) {
		await recordInbound(session, input.MessageSid, "REVISION_OPERACION_INVALIDA", { actor: "usuario", parte: "operacion" });
		await notify(session.telefono, messages.invalidOperationReview, { session, party: "operacion" });
		return;
	}
	const selected = selection.map((number) => OPERATION_REVIEW_FIELDS[number]);
	session.edicionPendiente = { campos: selected, indice: 0 };
	await recordInbound(session, input.MessageSid, "CORRECCIONES_OPERACION_SELECCIONADAS", { campos: selected, actor: "usuario", parte: "operacion" });
	setState(session, "EDITANDO_OPERACION");
	await save(session);
	await notify(session.telefono, messages.operationCorrectionPrompt(selected[0]), { session, party: "operacion" });
}

async function handleOperationCorrection(session, input, text) {
	const { campos, indice } = session.edicionPendiente ?? { campos: [], indice: 0 };
	const field = campos[indice];
	if (!field || !Object.values(OPERATION_REVIEW_FIELDS).includes(field)) throw new Error("Seguimiento sin campo de operación pendiente");
	await recordInbound(session, input.MessageSid, "CORRECCION_OPERACION_RECIBIDA", { campo: field, actor: "usuario", parte: "operacion" });
	const { operation } = await loadOperation(session);
	if (!await applyOperationCorrection(operation, field, text)) {
		await notify(session.telefono, messages.invalidOperationCorrection, { session, party: "operacion" });
		await notify(session.telefono, messages.operationCorrectionPrompt(field), { session, party: "operacion" });
		return;
	}
	await saveOperation(session, operation);
	if (field === "km") {
		const data = await loadData(session);
		if (data.ocra?.validado?.campos) data.ocra.validado.campos.km = { ...(data.ocra.validado.campos.km ?? {}), value: operation.km };
		if (data.ocra?.temporal?.campos) data.ocra.temporal.campos.km = { ...(data.ocra.temporal.campos.km ?? {}), value: operation.km };
		await saveData(session, data);
	}
	addEvent(session, "CORRECCION_OPERACION_GUARDADA", { campo: field, actor: "usuario", parte: "operacion" });
	const nextIndex = indice + 1;
	if (nextIndex < campos.length) {
		session.edicionPendiente.indice = nextIndex;
		await save(session);
		await notify(session.telefono, messages.operationCorrectionPrompt(campos[nextIndex]), { session, party: "operacion" });
		return;
	}
	session.edicionPendiente = { campos: [], indice: 0 };
	setState(session, "REVISION_OPERACION");
	await save(session);
	await notify(session.telefono, await operationReviewMessage(session), { session, party: "operacion" });
}

async function deliverResponsivaPdf(session, body = messages.pdfSent) {
	if (session.estado === "ESPERANDO_CONFIRMACION_CIERRE") setState(session, "PDF_GENERADO");
	if (session.estado !== "PDF_GENERADO") throw new Error(`No se puede enviar el PDF desde el estado ${session.estado}`);
	setState(session, "ENVIANDO_PDF");
	await save(session);
	try {
		const mediaUrl = createSignedPdfUrl(session);
		await sendWhatsAppMedia({ to: session.telefono, body, mediaUrl });
	} catch (error) {
		setState(session, "PDF_GENERADO");
		addEvent(session, "ERROR_ENVIO_PDF", {
			codigo: "TWILIO_SEND_PDF_FAILED", actor: "twilio", etapa: "ENVIO_PDF", parte: "documento",
			nombreError: error instanceof Error ? error.name : "UnknownError"
		});
		await save(session);
		console.error("No se pudo entregar el PDF por WhatsApp:", {
			step: "TWILIO_SEND_PDF", actor: "twilio", estado: session.estado,
			message: error instanceof Error ? error.message : "error desconocido"
		});
		await notify(session.telefono, messages.pdfDeliveryRetry, { session, party: "documento" });
		return false;
	}

	const sentAt = new Date().toISOString();
	session.pdfEnviadoEn = sentAt;
	setState(session, "ESPERANDO_CONFIRMACION_CIERRE");
	addEvent(session, "PDF_ENTREGADO_POR_WHATSAPP", { actor: "twilio", etapa: "ENVIO_PDF", parte: "documento" });
	await save(session);
	try {
		const data = await loadData(session);
		data.documentoResponsiva = { ...(data.documentoResponsiva ?? {}), enviadoEn: sentAt };
		await saveData(session, data);
	} catch (error) {
		addEvent(session, "ERROR_GUARDADO_ENVIO_PDF", { codigo: "PDF_DELIVERY_METADATA_FAILED", actor: "sistema", etapa: "PERSISTENCIA_PDF" });
		await save(session).catch(() => {});
		console.error("No se pudo guardar la fecha de entrega del PDF:", error instanceof Error ? error.message : "error desconocido");
	}
	return true;
}

async function generateAndDeliverResponsiva(session) {
	if (session.estado !== "GENERANDO_PDF") setState(session, "GENERANDO_PDF");
	await save(session);
	await notify(session.telefono, messages.pdfGenerationInProgress, { session, party: "documento" });
	let step = "VALIDACION_DATOS_PDF";
	try {
		const data = await loadData(session);
		step = "RENDER_PDF";
		const pdf = await renderResponsivaPdf(data);
		step = "PERSISTENCIA_PDF";
		const pdfPath = await saveResponsivaPdf(session, pdf);
		const generatedAt = new Date().toISOString();
		data.documentoResponsiva = {
			archivo: path.basename(pdfPath),
			sha256: createHash("sha256").update(pdf).digest("hex"),
			generadoEn: generatedAt,
			enviadoEn: null
		};
		await saveData(session, data);
		session.pdfGeneradoEn = generatedAt;
		setState(session, "PDF_GENERADO");
		addEvent(session, "PDF_RESPONSIVA_GENERADO", {
			actor: "sistema", etapa: step, parte: "documento", bytes: pdf.length,
			sha256: data.documentoResponsiva.sha256
		});
		await save(session);
		await deliverResponsivaPdf(session);
	} catch (error) {
		if (session.estado === "GENERANDO_PDF") setState(session, "OPERACION_VALIDADA");
		addEvent(session, "ERROR_GENERACION_PDF", {
			codigo: `${step}_FAILED`, actor: step === "RENDER_PDF" ? "pdf" : "sistema",
			etapa: step, parte: "documento", nombreError: error instanceof Error ? error.name : "UnknownError"
		});
		await save(session);
		console.error("No se pudo generar la carta responsiva:", {
			step, actor: step === "RENDER_PDF" ? "pdf" : "sistema", estado: session.estado,
			name: error instanceof Error ? error.name : "UnknownError",
			message: error instanceof Error ? error.message : "error desconocido"
		});
		await notify(session.telefono, messages.pdfGenerationFailed, { session, party: "documento" });
	}
}


async function handleFinalDocumentFields(session, input, text) {
	if (session.estado === "CAPTURANDO_KM") {
		await recordInbound(session, input.MessageSid, "KILOMETRAJE_RECIBIDO", { actor: "usuario", parte: "operacion" });
		const km = String(text ?? "").trim();
		if (!/^\d{1,9}$/.test(km)) {
			await notify(session.telefono, messages.invalidOdometer, { session, party: "operacion" });
			return;
		}
		const data = await loadData(session);
		data.operacion.km = km;
		if (data.ocra?.validado?.campos) data.ocra.validado.campos.km = { ...(data.ocra.validado.campos.km ?? {}), value: km };
		if (data.ocra?.temporal?.campos) data.ocra.temporal.campos.km = { ...(data.ocra.temporal.campos.km ?? {}), value: km };
		await saveData(session, data);
		setState(session, "CAPTURANDO_TARJETA");
		await save(session);
		await notify(session.telefono, messages.askVehicleCard, { session, party: "operacion" });
		return;
	}
	if (session.estado === "CAPTURANDO_TARJETA") {
		const choice = menuChoice(text, 2, { zeroOption: true });
		await recordInbound(session, input.MessageSid, "RESPUESTA_TARJETA_CIRCULACION", { actor: "usuario", parte: "operacion" });
		if (choice === null) {
			await notify(session.telefono, messages.invalidVehicleCard, { session, party: "operacion" });
			return;
		}
		const { operation } = await loadOperation(session);
		operation.tarjeta = choice === 1 ? "SÍ SE ENTREGA" : "NO SE ENTREGA";
		operation.numero_tarjeta = choice === 1 ? null : "NO APLICA";
		await saveOperation(session, operation);
		if (choice === 1) {
			setState(session, "CAPTURANDO_NUMERO_TARJETA");
			await save(session);
			await notify(session.telefono, messages.askVehicleCardNumber, { session, party: "operacion" });
			return;
		}
		setState(session, "CAPTURANDO_CIUDAD_ESTADO");
		await save(session);
		await notify(session.telefono, messages.askSigningCity, { session, party: "operacion" });
		return;
	}
	if (session.estado === "CAPTURANDO_NUMERO_TARJETA") {
		await recordInbound(session, input.MessageSid, "NUMERO_TARJETA_CIRCULACION_RECIBIDO", { actor: "usuario", parte: "operacion" });
		const number = String(text ?? "").replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim();
		if (number.length < 4 || number.length > 24 || !/^[A-Za-z0-9 -]+$/.test(number)) {
			await notify(session.telefono, messages.invalidVehicleCardNumber, { session, party: "operacion" });
			return;
		}
		const { operation } = await loadOperation(session);
		operation.numero_tarjeta = number.toLocaleUpperCase("es-MX");
		await saveOperation(session, operation);
		setState(session, "CAPTURANDO_CIUDAD_ESTADO");
		await save(session);
		await notify(session.telefono, messages.askSigningCity, { session, party: "operacion" });
		return;
	}
	const city = String(text ?? "").replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim();
	await recordInbound(session, input.MessageSid, "CIUDAD_ESTADO_FIRMA_RECIBIDA", { actor: "usuario", parte: "operacion" });
	if (city.length < 4 || city.length > 100) {
		await notify(session.telefono, messages.invalidSigningCity, { session, party: "operacion" });
		return;
	}
	const { operation } = await loadOperation(session);
	operation.ciudad_estado = city.toLocaleUpperCase("es-MX");
	await saveOperation(session, operation);
	setState(session, "REVISION_OPERACION");
	await save(session);
	await notify(session.telefono, await operationReviewMessage(session), { session, party: "operacion" });
}

async function handlePdfConfirmation(session, input, text) {
	const command = normalizeCommand(text);
	if (["CONFIRMAR", "CONFIRMO", "RECIBIDO", "RECIBI", "ACEPTAR", "0", "TERMINAR"].includes(command)) {
		await recordInbound(session, input.MessageSid, "CONFIRMACION_RECEPCION_PDF", { actor: "usuario", parte: "documento" });
		setState(session, "FINALIZADO");
		session.expiraEn = new Date(0).toISOString();
		addEvent(session, "CIERRE_SEGUIMIENTO_SOLICITADO", { actor: "usuario", etapa: "CIERRE", parte: "documento" });
		await save(session);
		try {
			await deleteSession(session);
			await notify(session.telefono, messages.filesDeleted);
		} catch (error) {
			addEvent(session, "ERROR_LIMPIEZA_FINAL", {
				codigo: "SESSION_FILES_DELETE_FAILED", actor: "sistema", etapa: "CIERRE", parte: "documento",
				nombreError: error instanceof Error ? error.name : "UnknownError"
			});
			session.expiraEn = new Date(0).toISOString();
			await save(session).catch(() => {});
			console.error("No se pudieron eliminar todos los archivos de la sesión:", error instanceof Error ? error.message : "error desconocido");
			await notify(session.telefono, messages.cleanupPending);
		}
		return;
	}
	if (["CORREGIR", "CAMBIAR"].includes(command)) {
		await recordInbound(session, input.MessageSid, "CORRECCION_SOLICITADA_POST_PDF", { actor: "usuario", parte: "documento" });
		setState(session, "REVISION_OPERACION");
		await save(session);
		await notify(session.telefono, await operationReviewMessage(session), { session, party: "operacion" });
		return;
	}
	if (["REENVIAR", "REINTENTAR"].includes(command)) {
		await recordInbound(session, input.MessageSid, "REENVIO_PDF_SOLICITADO", { actor: "usuario", parte: "documento" });
		setState(session, "PDF_GENERADO");
		await save(session);
		await deliverResponsivaPdf(session, messages.pdfResent);
		return;
	}
	await recordInbound(session, input.MessageSid, "RESPUESTA_CONFIRMACION_PDF_INVALIDA", { actor: "usuario", parte: "documento" });
	await notify(session.telefono, messages.pdfWaitingConfirmation, { session, party: "documento" });
}

async function handleActiveSession(phone, session, input) {
	const text = String(input.Body ?? "");
	if (session.mensajesProcesados.includes(input.MessageSid)) return;
	if (normalizeCommand(input.Body) === "CANCELAR") {
		await cancelSession(phone, session, input.MessageSid);
		return;
	}
	if (START_WORDS.has(normalizeCommand(input.Body))) {
		await recordInbound(session, input.MessageSid, "INICIO_DUPLICADO");
		await notify(phone, messages.concurrency);
		return;
	}
	for (const party of ["vendedor", "comprador"]) {
		const flow = PARTY_FLOW[party];
		if (session.estado === flow.temporary) {
			setState(session, flow.review);
			await save(session);
		}
		if (session.estado === flow.review) {
		if (session.resumenVendedorPendiente) {
			await recordInbound(session, input.MessageSid, "RESUMEN_VENDEDOR_REENVIADO");
			session.resumenVendedorPendiente = false;
			await save(session);
			await sendIneReview(session, party);
			return;
		}
		await handleIneReview(session, input, text, party);
		return;
		}
		if (session.estado === flow.editing) {
			await handleIneCorrection(session, input, text, party);
		return;
		}
	}
	if (session.estado === "VENDEDOR_VALIDADO") {
		setState(session, PARTY_FLOW.comprador.expected);
		await save(session);
		await notify(phone, messages.sellerAccepted);
		return;
	}
	if (session.estado === "COMPRADOR_VALIDADO") {
		setState(session, "ESPERANDO_REPORTE_OCRA");
		await save(session);
		await notify(phone, messages.buyerAccepted);
		return;
	}
	if (session.estado === "DATOS_OCRA_TEMPORALES") {
		setState(session, "CAPTURANDO_DATOS_OCRA");
		session.edicionPendiente = { campos: ["color", "placas"], indice: 0 };
		await save(session);
		await notify(phone, messages.ocraManualPrompt("color"), { session, party: "ocra" });
		return;
	}
	if (session.estado === "ESPERANDO_REPORTE_OCRA") {
		if (Number(input.NumMedia ?? 0) < 1) {
			await recordInbound(session, input.MessageSid, "MENSAJE_RECIBIDO_ESPERANDO_OCRA", { actor: "usuario", parte: "ocra" });
			await notify(phone, messages.awaitingOcra, { session, party: "ocra" });
			return;
		}
		await handleOcraUpload(session, input);
		return;
	}
	if (session.estado === "CAPTURANDO_DATOS_OCRA") {
		await handleOcraInput(session, input, text, true);
		return;
	}
	if (session.estado === "VALIDANDO_OCRA") {
		await handleOcraInput(session, input, text);
		return;
	}
	if (session.estado === "EDITANDO_OCRA") {
		await handleOcraCorrection(session, input, text);
		return;
	}
	if (session.estado === "OCRA_VALIDADO") {
		setState(session, "CAPTURANDO_MONTO");
		await save(session);
		await notify(phone, messages.askAmount, { session, party: "operacion" });
		return;
	}
	if (session.estado === "REVISION_OPERACION") {
		await handleOperationReview(session, input, text);
		return;
	}
	if (session.estado === "EDITANDO_OPERACION") {
		await handleOperationCorrection(session, input, text);
		return;
	}
	if (session.estado === "OPERACION_VALIDADA") {
		await recordInbound(session, input.MessageSid, "REANUDACION_OPERACION_VALIDADA", { actor: "usuario", parte: "operacion" });
		const { operation } = await loadOperation(session);
		if (!/^\d{1,9}$/.test(String(operation.km ?? ""))) {
			setState(session, "CAPTURANDO_KM");
			await save(session);
			await notify(phone, messages.askOdometer, { session, party: "operacion" });
		} else if (!operation.tarjeta) {
			setState(session, "CAPTURANDO_TARJETA");
			await save(session);
			await notify(phone, messages.askVehicleCard, { session, party: "operacion" });
		} else if (operation.tarjeta === "SÍ SE ENTREGA" && !operation.numero_tarjeta) {
			setState(session, "CAPTURANDO_NUMERO_TARJETA");
			await save(session);
			await notify(phone, messages.askVehicleCardNumber, { session, party: "operacion" });
		} else if (!operation.ciudad_estado) {
			setState(session, "CAPTURANDO_CIUDAD_ESTADO");
			await save(session);
			await notify(phone, messages.askSigningCity, { session, party: "operacion" });
		} else if (["REENVIAR", "REINTENTAR"].includes(normalizeCommand(text))) {
			setState(session, "GENERANDO_PDF");
			await save(session);
			await generateAndDeliverResponsiva(session);
		} else {
			setState(session, "REVISION_OPERACION");
			await save(session);
			await notify(phone, await operationReviewMessage(session), { session, party: "operacion" });
		}
		return;
	}
	if (["CAPTURANDO_KM", "CAPTURANDO_TARJETA", "CAPTURANDO_NUMERO_TARJETA", "CAPTURANDO_CIUDAD_ESTADO"].includes(session.estado)) {
		await handleFinalDocumentFields(session, input, text);
		return;
	}
	if (session.estado === "GENERANDO_PDF") {
		await recordInbound(session, input.MessageSid, "REINTENTO_GENERACION_PDF_SOLICITADO", { actor: "usuario", parte: "documento" });
		await generateAndDeliverResponsiva(session);
		return;
	}
	if (session.estado === "PDF_GENERADO") {
		if (["REENVIAR", "REINTENTAR"].includes(normalizeCommand(text))) {
			await recordInbound(session, input.MessageSid, "REENVIO_PDF_SOLICITADO", { actor: "usuario", parte: "documento" });
			await deliverResponsivaPdf(session, messages.pdfResent);
		} else {
			await recordInbound(session, input.MessageSid, "PDF_PENDIENTE_DE_ENVIO", { actor: "usuario", parte: "documento" });
			await notify(phone, messages.pdfDeliveryRetry, { session, party: "documento" });
		}
		return;
	}
	if (session.estado === "ENVIANDO_PDF") {
		await recordInbound(session, input.MessageSid, "PDF_EN_ENVIO_PENDIENTE_CONFIRMAR", { actor: "usuario", parte: "documento" });
		setState(session, "ESPERANDO_CONFIRMACION_CIERRE");
		await save(session);
		await notify(phone, messages.pdfWaitingConfirmation, { session, party: "documento" });
		return;
	}
	if (session.estado === "ESPERANDO_CONFIRMACION_CIERRE") {
		await handlePdfConfirmation(session, input, text);
		return;
	}
	if ([
		"CAPTURANDO_MONTO", "CONFIRMANDO_MONTO", "CAPTURANDO_FORMA_PAGO", "CAPTURANDO_SALDO",
		"CONFIRMANDO_SALDO", "CAPTURANDO_FACTURA", "CAPTURANDO_FECHA_ENTREGA",
		"CAPTURANDO_FECHA_MANUAL_ENTREGA", "CAPTURANDO_LLAVES", "CAPTURANDO_DOCUMENTOS",
		"CAPTURANDO_DOCUMENTOS_MANUAL", "CAPTURANDO_TENENCIAS", "CAPTURANDO_TENENCIAS_MANUAL",
		"CAPTURANDO_VERIFICACION", "CAPTURANDO_CAMBIO_PROPIETARIO"
	].includes(session.estado)) {
		await handleOperationStep(session, input, text);
		return;
	}
	if (session.estado === "FINALIZADO") return;
	const party = session.estado === PARTY_FLOW.comprador.expected ? "comprador" : "vendedor";
	if (![PARTY_FLOW.vendedor.expected, PARTY_FLOW.comprador.expected].includes(session.estado)) {
		await recordInbound(session, input.MessageSid, "MENSAJE_RECIBIDO_PROCESANDO");
		await notify(phone, messages.processingIne);
		return;
	}
	if (Number(input.NumMedia ?? 0) < 1) {
		await recordInbound(session, input.MessageSid, "MENSAJE_RECIBIDO_ESPERANDO_INE");
		await notify(phone, party === "comprador" ? messages.awaitingBuyerIne : messages.awaitingSellerIne);
		return;
	}
	await saveInboundMedia(session, input, party);
}

export async function handleInbound(input) {
	const phone = normalizePhone(input.From);
	if (!input.MessageSid) throw new Error("El webhook no contiene MessageSid");
	await withPhoneLock(phone, async () => {
		let session = null;
		try {
		session = await findActiveSession(phone);
		if (session && Date.parse(session.expiraEn) <= Date.now()) {
			if (session.archivoTemporal) await deleteTemporaryMedia(session.archivoTemporal).catch(() => {});
			await deleteSession(session);
			if (START_WORDS.has(normalizeCommand(input.Body))) await handleStart(phone, input, null);
			else await notify(phone, messages.welcomeNoSession);
			return;
		}
		if (!session) {
			if (START_WORDS.has(normalizeCommand(input.Body))) {
				await handleStart(phone, input, null);
			} else {
				await notify(phone, messages.welcomeNoSession);
			}
			return;
		}
		await handleActiveSession(phone, session, input);
		} catch (error) {
			const etapa = session?.estado ?? "BUSQUEDA_SESION";
			const parte = String(etapa).includes("COMPRADOR") ? "comprador" : String(etapa).includes("VENDEDOR") ? "vendedor" : String(etapa).includes("OCRA") || String(etapa).includes("REPORTE") ? "ocra" : undefined;
			if (session) {
				addEvent(session, "ERROR_ORQUESTADOR", {
					codigo: "ORQUESTADOR_INBOUND_FAILED", actor: "sistema", etapa,
					...(parte ? { parte } : {}), messageSid: input.MessageSid,
					nombreError: error instanceof Error ? error.name : "UnknownError"
				});
				await save(session).catch((saveError) => {
					console.error("No se pudo guardar el evento de error del seguimiento:", saveError instanceof Error ? saveError.message : "error desconocido");
				});
			}
			console.error("Error procesando mensaje de WhatsApp:", {
				step: "ORQUESTADOR_INBOUND", etapa, actor: "sistema", parte,
				messageSid: input.MessageSid,
				name: error instanceof Error ? error.name : "UnknownError",
				message: error instanceof Error ? error.message : "error desconocido"
			});
			await notify(phone, messages.temporaryError);
		}
	});
}

export async function cleanupExpiredSessions() {
	return purgeExpiredSessions();
}
