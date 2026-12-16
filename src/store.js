import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const TRACKING_DIR = path.join(rootDir, "data", "seguimiento");
export const DATA_DIR = path.join(rootDir, "data", "datos");
export const TEMP_MEDIA_DIR = path.join(rootDir, ".tmp", "media");
export const RESPONSIVA_PDF_DIR = path.join(rootDir, ".tmp", "pdf");

const locks = new Map();

export async function withPhoneLock(phone, operation) {
	const previous = locks.get(phone) ?? Promise.resolve();
	let release;
	const current = new Promise((resolve) => { release = resolve; });
	const queued = previous.then(() => current);
	locks.set(phone, queued);
	await previous;
	try {
		return await operation();
	} finally {
		release();
		if (locks.get(phone) === queued) locks.delete(phone);
	}
}

function identity(session) {
	const digits = String(session.telefono ?? "").replace(/\D/g, "");
	const id = String(session.id ?? "");
	if (!/^\d{7,15}$/.test(digits) || !/^[0-9a-f-]{36}$/i.test(id)) {
		throw new Error("Identificadores de sesión no válidos");
	}
	return { digits, id };
}

function trackingFilename(session) {
	const { digits, id } = identity(session);
	return `seguimiento-${digits}-${id}.json`;
}

function dataFilename(session) {
	const { digits, id } = identity(session);
	return `datos-${digits}-${id}.json`;
}

function trackingPath(session) {
	return path.join(TRACKING_DIR, trackingFilename(session));
}

function dataPath(session) {
	return path.join(DATA_DIR, dataFilename(session));
}

async function atomicWriteJson(directory, filename, document) {
	await fs.mkdir(directory, { recursive: true });
	const destination = path.join(directory, filename);
	const temporary = `${destination}.${process.pid}.${randomUUID()}.tmp`;
	try {
		await fs.writeFile(temporary, `${JSON.stringify(document, null, 2)}\n`, {
			encoding: "utf8",
			flag: "wx",
			mode: 0o600
		});
		await fs.rename(temporary, destination);
	} catch (error) {
		await fs.rm(temporary, { force: true }).catch(() => {});
		throw error;
	}
	return destination;
}

async function atomicWriteBuffer(directory, filename, buffer) {
	await fs.mkdir(directory, { recursive: true });
	const destination = path.join(directory, filename);
	const temporary = `${destination}.${process.pid}.${randomUUID()}.tmp`;
	try {
		await fs.writeFile(temporary, buffer, { flag: "wx", mode: 0o600 });
		await fs.rename(temporary, destination);
	} catch (error) {
		await fs.rm(temporary, { force: true }).catch(() => {});
		throw error;
	}
	return destination;
}

function responsivaPdfFilename(session) {
	const { id } = identity(session);
	return `responsiva-${id}.pdf`;
}

export function responsivaPdfPath(session) {
	return path.join(RESPONSIVA_PDF_DIR, responsivaPdfFilename(session));
}

export function responsivaPdfPathById(id) {
	if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(id ?? ""))) {
		throw new Error("ID de PDF no válido");
	}
	return path.join(RESPONSIVA_PDF_DIR, `responsiva-${id}.pdf`);
}

export async function saveResponsivaPdf(session, buffer) {
	if (!Buffer.isBuffer(buffer) || buffer.length < 8 || buffer.subarray(0, 5).toString("ascii") !== "%PDF-") {
		throw new Error("El renderizador no produjo un PDF válido");
	}
	return atomicWriteBuffer(RESPONSIVA_PDF_DIR, responsivaPdfFilename(session), buffer);
}

export async function deleteResponsivaPdf(session) {
	await fs.rm(responsivaPdfPath(session), { force: true });
}

export function createDataDocument(session) {
	return {
		version: 1,
		id_unico: session.id,
		telefono: session.telefono,
		creadoEn: session.creadoEn,
		actualizadoEn: new Date().toISOString(),
		vendedor: { temporal: null, validado: null },
		comprador: { temporal: null, validado: null },
		ocra: { temporal: null, validado: null },
		operacion: {
			monto: null,
			monto_letra: null,
			forma_pago: null,
			saldo: null,
			saldo_monto: null,
			saldo_letra: null,
			saldo_clausula: null,
			factura: null,
			fecha_entrega: null,
			hora_entrega: null,
			llaves: null,
			documentos: null,
			tenencias: null,
			verificacion: null,
			cambio_propietario_dias: null,
			km: null,
			tarjeta: null,
			numero_tarjeta: null,
			ciudad_estado: null,
			entregables: [],
			validadoEn: null
		},
		documentoResponsiva: { archivo: null, sha256: null, generadoEn: null, enviadoEn: null }
	};
}

function normalizeDataDocument(session, data) {
	const empty = createDataDocument(session);
	return {
		...empty,
		...data,
		version: 1,
		id_unico: session.id,
		telefono: session.telefono,
		creadoEn: session.creadoEn,
		actualizadoEn: new Date().toISOString(),
		vendedor: { ...empty.vendedor, ...(data.vendedor ?? {}) },
		comprador: { ...empty.comprador, ...(data.comprador ?? {}) },
		ocra: { ...empty.ocra, ...(data.ocra ?? {}) },
		operacion: { ...empty.operacion, ...(data.operacion ?? {}) }
	};
}

function upgradeSellerReviewState(session, data) {
	if (session.estado !== "DATOS_VENDEDOR_TEMPORALES" || !data.vendedor?.temporal) return false;
	session.estado = "VALIDANDO_INE_VENDEDOR";
	session.edicionPendiente = { campos: [], indice: 0 };
	session.resumenVendedorPendiente = true;
	session.eventos = [
		...(session.eventos ?? []),
		{
			fecha: new Date().toISOString(),
			tipo: "CAMBIO_ESTADO",
			estado: session.estado,
			desde: "DATOS_VENDEDOR_TEMPORALES",
			hacia: "VALIDANDO_INE_VENDEDOR"
		}
	].slice(-250);
	return true;
}

async function recoverInterruptedIne(session) {
	const anterior = session.estado;
	let parte;
	let siguiente;
	const ineMatch = /^(?:INE|ENVIANDO_MINDEE)_(VENDEDOR|COMPRADOR)(?:_RECIBIDA)?$/.exec(anterior ?? "");
	if (ineMatch) {
		parte = ineMatch[1].toLowerCase();
		siguiente = `ESPERANDO_INE_${ineMatch[1]}`;
	} else if (["REPORTE_OCRA_RECIBIDO", "ENVIANDO_MINDEE_OCRA"].includes(anterior)) {
		parte = "ocra";
		siguiente = "ESPERANDO_REPORTE_OCRA";
	} else if (anterior === "DATOS_OCRA_TEMPORALES") {
		parte = "ocra";
		siguiente = "CAPTURANDO_DATOS_OCRA";
		session.edicionPendiente = { campos: ["color", "placas"], indice: 0 };
	} else if (anterior === "GENERANDO_PDF") {
		parte = "documento";
		siguiente = "OPERACION_VALIDADA";
	} else if (anterior === "ENVIANDO_PDF") {
		parte = "documento";
		siguiente = "ESPERANDO_CONFIRMACION_CIERRE";
	} else {
		return false;
	}
	await deleteTemporaryMedia(session.archivoTemporal).catch(() => {});
	session.archivoTemporal = null;
	session.estado = siguiente;
	session.eventos = [
		...(session.eventos ?? []),
		{
			fecha: new Date().toISOString(), tipo: parte === "documento" ? "PROCESO_PDF_INTERRUMPIDO_RECUPERADO" : "PROCESAMIENTO_INE_INTERRUMPIDO_RECUPERADO",
			estado: session.estado, desde: anterior, hacia: session.estado,
			etapa: anterior, parte, actor: "sistema"
		}
	].slice(-250);
	return true;
}

export async function saveData(session, data) {
	const document = normalizeDataDocument(session, data);
	return atomicWriteJson(DATA_DIR, dataFilename(session), document);
}

export async function loadData(session) {
	try {
		const raw = await fs.readFile(dataPath(session), "utf8");
		const data = JSON.parse(raw);
		if (data.id_unico !== session.id || data.telefono !== session.telefono) {
			throw new Error("El archivo de datos no coincide con la sesión");
		}
		return data;
	} catch (error) {
		if (error?.code !== "ENOENT") throw error;
		const empty = createDataDocument(session);
		await saveData(session, empty);
		return empty;
	}
}

export async function saveSession(session) {
	const filename = trackingFilename(session);
	const document = {
		version: 1,
		id: session.id,
		telefono: session.telefono,
		estado: session.estado,
		creadoEn: session.creadoEn,
		actualizadoEn: session.actualizadoEn,
		expiraEn: session.expiraEn,
		mensajesProcesados: session.mensajesProcesados,
		eventos: session.eventos,
		edicionPendiente: {
			campos: Array.isArray(session.edicionPendiente?.campos) ? session.edicionPendiente.campos : [],
			indice: Number.isInteger(session.edicionPendiente?.indice) ? session.edicionPendiente.indice : 0
		},
		resumenVendedorPendiente: session.resumenVendedorPendiente === true,
		pdfGeneradoEn: session.pdfGeneradoEn ?? null,
		pdfEnviadoEn: session.pdfEnviadoEn ?? null,
		archivoTemporal: session.archivoTemporal ?? null,
		archivoDatos: dataFilename(session)
	};
	return atomicWriteJson(TRACKING_DIR, filename, document);
}

export async function createSessionFiles(session) {
	await saveData(session, createDataDocument(session));
	try {
		await saveSession(session);
	} catch (error) {
		await deleteData(session).catch(() => {});
		throw error;
	}
}

export async function deleteData(session) {
	await fs.rm(dataPath(session), { force: true });
}

export async function deleteSession(session) {
	await deleteResponsivaPdf(session);
	if (session.archivoTemporal) await deleteTemporaryMedia(session.archivoTemporal);
	await deleteData(session);
	await fs.rm(trackingPath(session), { force: true });
}

export async function deleteTemporaryMedia(filePath) {
	if (!filePath) return;
	const resolved = path.resolve(filePath);
	if (!resolved.startsWith(`${TEMP_MEDIA_DIR}${path.sep}`)) {
		throw new Error("La ruta temporal está fuera del directorio permitido");
	}
	await fs.rm(resolved, { force: true });
}

async function migrateLegacyData(session, legacyData) {
	const data = await loadData(session);
	if (legacyData && typeof legacyData === "object") {
		for (const party of ["vendedor", "comprador", "ocra"]) {
			if (legacyData[party] && data[party].temporal === null) {
				data[party].temporal = legacyData[party];
			}
		}
		if (legacyData.operacion && typeof legacyData.operacion === "object") {
			data.operacion = { ...data.operacion, ...legacyData.operacion };
		}
		await saveData(session, data);
	}
	delete session.datosTemporales;
	upgradeSellerReviewState(session, data);
	session.eventos = [
		...(session.eventos ?? []),
		{
			fecha: new Date().toISOString(),
			tipo: "DATOS_MIGRADOS_A_ARCHIVO",
			estado: session.estado,
			archivo: dataFilename(session)
		}
	].slice(-250);
	await saveSession(session);
}

export async function findActiveSession(phone) {
	await fs.mkdir(TRACKING_DIR, { recursive: true });
	const entries = await fs.readdir(TRACKING_DIR, { withFileTypes: true });
	const sessions = [];
	for (const entry of entries) {
		if (!entry.isFile() || !/^seguimiento-\d{7,15}-[0-9a-f-]{36}\.json$/i.test(entry.name)) continue;
		try {
			const candidate = JSON.parse(await fs.readFile(path.join(TRACKING_DIR, entry.name), "utf8"));
			if (candidate.telefono !== phone || ["CANCELADO", "FINALIZADO"].includes(candidate.estado)) continue;
			if (Object.prototype.hasOwnProperty.call(candidate, "datosTemporales")) {
				await migrateLegacyData(candidate, candidate.datosTemporales);
			} else {
				const data = await loadData(candidate);
				if (upgradeSellerReviewState(candidate, data)) await saveSession(candidate);
			}
			sessions.push(candidate);
		} catch (error) {
			if (error instanceof SyntaxError) continue;
			throw error;
		}
	}
	sessions.sort((a, b) => b.creadoEn.localeCompare(a.creadoEn));
	return sessions[0] ?? null;
}

export async function migrateStoredSessions() {
	await fs.mkdir(TRACKING_DIR, { recursive: true });
	const entries = await fs.readdir(TRACKING_DIR, { withFileTypes: true });
	let migrated = 0;
	for (const entry of entries) {
		if (!entry.isFile() || !/^seguimiento-\d{7,15}-[0-9a-f-]{36}\.json$/i.test(entry.name)) continue;
		const file = path.join(TRACKING_DIR, entry.name);
		let candidate;
		try {
			candidate = JSON.parse(await fs.readFile(file, "utf8"));
		} catch (error) {
			if (error instanceof SyntaxError) continue;
			throw error;
		}
		if (!candidate.telefono) continue;
		await withPhoneLock(candidate.telefono, async () => {
			let current;
			try {
				current = JSON.parse(await fs.readFile(file, "utf8"));
			} catch (error) {
				if (error?.code === "ENOENT" || error instanceof SyntaxError) return;
				throw error;
			}
			let changed = false;
			const legacy = Object.prototype.hasOwnProperty.call(current, "datosTemporales");
			if (legacy) {
				await migrateLegacyData(current, current.datosTemporales);
				changed = true;
			} else {
				const dataExists = await fs.access(dataPath(current)).then(() => true).catch((error) => {
					if (error?.code === "ENOENT") return false;
					throw error;
				});
				const data = await loadData(current);
				if (upgradeSellerReviewState(current, data)) changed = true;
				if (await recoverInterruptedIne(current)) changed = true;
				if (!dataExists || current.archivoDatos !== dataFilename(current) || changed) {
					await saveSession(current);
					changed = true;
				}
			}
			if (changed) migrated += 1;
		});
	}
	return migrated;
}

export async function purgeExpiredSessions(now = Date.now()) {
	await fs.mkdir(TRACKING_DIR, { recursive: true });
	await fs.mkdir(TEMP_MEDIA_DIR, { recursive: true });
	await fs.mkdir(RESPONSIVA_PDF_DIR, { recursive: true });
	const entries = await fs.readdir(TRACKING_DIR, { withFileTypes: true });
	let removed = 0;
	for (const entry of entries) {
		if (!entry.isFile() || !/^seguimiento-\d{7,15}-[0-9a-f-]{36}\.json$/i.test(entry.name)) continue;
		const file = path.join(TRACKING_DIR, entry.name);
		let session;
		try {
			session = JSON.parse(await fs.readFile(file, "utf8"));
		} catch (error) {
			if (error instanceof SyntaxError) continue;
			throw error;
		}
		if (!session.telefono || !Number.isFinite(Date.parse(session.expiraEn))) continue;
		await withPhoneLock(session.telefono, async () => {
			let current;
			try {
				current = JSON.parse(await fs.readFile(file, "utf8"));
			} catch (error) {
				if (error?.code === "ENOENT" || error instanceof SyntaxError) return;
				throw error;
			}
			if (Date.parse(current.expiraEn) > now) return;
			await deleteTemporaryMedia(current.archivoTemporal).catch(() => {});
			await deleteSession(current);
			removed += 1;
		});
	}
	const mediaEntries = await fs.readdir(TEMP_MEDIA_DIR, { withFileTypes: true });
	for (const entry of mediaEntries) {
		if (!entry.isFile() || !/^[0-9a-f-]{36}-[0-9a-f-]{36}\.bin$/i.test(entry.name)) continue;
		const file = path.join(TEMP_MEDIA_DIR, entry.name);
		const stats = await fs.stat(file).catch((error) => error?.code === "ENOENT" ? null : Promise.reject(error));
		if (stats && stats.mtimeMs + 2 * 60 * 60 * 1000 <= now) {
			await fs.rm(file, { force: true });
		}
	}
	const pdfEntries = await fs.readdir(RESPONSIVA_PDF_DIR, { withFileTypes: true });
	for (const entry of pdfEntries) {
		if (!entry.isFile() || !/^responsiva-[0-9a-f-]{36}\.pdf$/i.test(entry.name)) continue;
		const file = path.join(RESPONSIVA_PDF_DIR, entry.name);
		const stats = await fs.stat(file).catch((error) => error?.code === "ENOENT" ? null : Promise.reject(error));
		if (stats && stats.mtimeMs + 2 * 60 * 60 * 1000 <= now) await fs.rm(file, { force: true });
	}
	return removed;
}
