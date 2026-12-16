import { amountToWords } from "./amount.js";
import { DOCUMENT_OPTIONS, INVOICE_TYPES, KEY_OPTIONS, OWNER_DEADLINES, PAYMENT_METHODS, menu, tenureOptions, verificationOptions } from "./operation.js";

const MAX_NAME_LENGTH = 160;

function safeText(value, maxLength = MAX_NAME_LENGTH) {
	return String(value ?? "")
		.replace(/[\r\n\t]+/g, " ")
		.replace(/\s{2,}/g, " ")
		.trim()
		.slice(0, maxLength);
}

export const messages = Object.freeze({
	welcomeNoSession:
		"Para iniciar tu trámite de carta responsiva de compraventa vehicular, escribe RESPONSIVA.",

	start:
		[
			"Iniciemos tu carta responsiva de compraventa vehicular.",
			"Paso 1: envía una foto clara, completa y legible del frente de la INE del vendedor.",
			"Evita reflejos, sombras y partes cortadas."
		].join("\n"),

	cancelled:
		"Trámite cancelado y datos temporales eliminados. Cuando quieras comenzar de nuevo, escribe RESPONSIVA.",

	cancelledCleanupError:
		"El trámite fue cancelado, pero no pude confirmar la eliminación del archivo temporal. El sistema volverá a intentar limpiarlo automáticamente.",

	concurrency:
		"Ya tienes un trámite activo. Continúa enviando la INE del vendedor o escribe CANCELAR para eliminarlo e iniciar después.",

	awaitingSellerIne:
		"Estoy esperando la foto del frente de la INE del vendedor. Envíala como imagen JPG, PNG o WebP, clara y completa.",

	invalidMedia:
		"No recibí una imagen válida. Envía la foto del frente de la INE del vendedor en formato JPG, PNG o WebP.",

	invalidBuyerMedia:
		"No recibí una imagen válida. Envía la foto del frente de la INE del comprador en formato JPG, PNG o WebP.",

	mediaReceived:
		"Recibí la imagen de la INE del vendedor. Estoy verificando el archivo.",

	buyerMediaReceived:
		"Recibí la imagen de la INE del comprador. Estoy verificando el archivo.",

	processingIne:
		"La imagen fue recibida correctamente y se está procesando. Te avisaré cuando termine la extracción.",

	ineExtractionFailed:
		"No pude procesar la INE en este momento. Tu trámite sigue guardado; espera un momento e intenta enviar la imagen nuevamente.",

	ineExtractionIncomplete:
		"No logré leer todos los datos necesarios de la INE. Envía otra foto clara, sin reflejos y con la credencial completa.",

	ineReview: (party, { nombre, direccion, folio } = {}) => [
		`La extracción de la INE del ${party} terminó.`,
		"",
		`Los datos extraídos de la INE del ${party} son:`,
		`1. ${party === "comprador" ? "Comprador" : "Vendedor"}: ${safeText(nombre) || "No detectado"}`,
		`2. Dirección: ${safeText(direccion, 300) || "No detectada"}`,
		`3. INE: ${safeText(folio) || "No detectado"}`,
		"",
		"Si todo es correcto, responde 0 o ACEPTAR.",
		"Para corregir, responde con el número del campo. Puedes indicar varios separados por coma; por ejemplo: 1,3."
	].join("\n"),

	ineCorrectionPrompt: (number, label, value) =>
		`Corrección ${number}: ${label}\nValor detectado: ${safeText(value) || "No detectado"}\nEscribe el valor correcto.`,

	sellerCorrectionSaved: "Corrección guardada.",

	sellerAccepted:
		"Datos de la INE del vendedor confirmados y guardados. Ahora envía una foto clara, completa y legible del frente de la INE del comprador.",

	awaitingBuyerIne:
		"Estoy esperando la foto del frente de la INE del comprador. Envíala como imagen JPG, PNG o WebP, clara y completa.",

	buyerAccepted:
		"Datos de la INE del comprador confirmados y guardados. Ahora adjunta el reporte OCRA del vehículo en PDF o como imagen clara.",

	awaitingOcra:
		"Adjunta el reporte OCRA del vehículo en PDF o como imagen JPG, PNG o WebP clara y completa.",

	invalidOcraMedia:
		"No recibí un PDF o imagen válida del reporte OCRA. Envíalo como PDF, JPG, PNG o WebP legible.",

	ocraMediaReceived:
		"Recibí el reporte OCRA. Estoy verificando el archivo.",

	processingOcra:
		"El reporte OCRA se está procesando. Te avisaré cuando termine la extracción.",

	ocraFieldsPrompt: ({ marca, submarca, modelo, numero_serie, entidad, km } = {}) => [
		"Extraje estos datos del reporte OCRA:",
		`1. Marca: ${safeText(marca) || "No detectada"}`,
		`2. Submarca: ${safeText(submarca) || "No detectada"}`,
		`3. Modelo/año: ${safeText(modelo) || "No detectado"}`,
		`4. Número de serie (NIV): ${safeText(numero_serie) || "No detectado"}`,
		`5. Entidad: ${safeText(entidad) || "No detectada"}`,
		`6. Kilometraje: ${safeText(km) || "No detectado"}`,
		"",
		"El documento no proporciona color ni placas. Primero te pediré esos dos datos para capturarlos manualmente."
	].join("\n"),

	ocraCorrectionPrompt: (number, label, value) =>
		`Corrección ${number}: ${label}\nValor registrado: ${safeText(value) || "No capturado"}\nEscribe el valor correcto.`,

	ocraManualPrompt: (key) => key === "color"
		? "Escribe el color del vehículo."
		: "Escribe las placas del vehículo tal como aparecen físicamente. Si están vencidas, escríbelas igualmente.",

	ocraReview: ({ marca, submarca, modelo, numero_serie, entidad, km, color, placas } = {}) => [
		"Revisa los datos del vehículo:",
		`1. Marca: ${safeText(marca) || "No detectada"}`,
		`2. Submarca: ${safeText(submarca) || "No detectada"}`,
		`3. Modelo/año: ${safeText(modelo) || "No detectado"}`,
		`4. Número de serie (NIV): ${safeText(numero_serie) || "No detectado"}`,
		`5. Entidad: ${safeText(entidad) || "No detectada"}`,
		`6. Kilometraje: ${safeText(km) || "No detectado"}`,
		`7. Color: ${safeText(color) || "No capturado"}`,
		`8. Placas: ${safeText(placas) || "No capturadas"}`,
		"",
		"Si todo es correcto, responde 0 o ACEPTAR. Para corregir, responde los números de los campos (ejemplo: 1,7)."
	].join("\n"),

	ocraAccepted:
		"Datos del vehículo del reporte OCRA confirmados y guardados.",

	invalidOcraReview:
		"Respuesta no reconocida. Responde 0 o ACEPTAR si los datos son correctos, o indica los campos a corregir del 1 al 8 (por ejemplo: 1,7).",

	invalidOcraCorrection: (label, min, max) =>
		`El valor de ${label} no es válido. Envíalo nuevamente con entre ${min} y ${max} caracteres.`,

	askAmount:
		"Escribe el monto total de la compraventa en pesos enteros, solo con dígitos, sin comas ni centavos. Ejemplo: 150000 significa ciento cincuenta mil; 150 significa ciento cincuenta.",

	amountConfirmation: (amount) =>
		`Confirma el monto: $${amount} (${amountToWords(amount)}).\nResponde 0 para confirmar o escribe el monto correcto, solo con dígitos.`,

	invalidAmount:
		"Monto no válido. Escribe un entero positivo, solo con dígitos, sin comas, puntos ni centavos.",

	askPayment:
		`Selecciona la forma de pago escribiendo su número:\n${menu(PAYMENT_METHODS)}`,

	invalidPaymentChoice:
		"Opción inválida. Responde con un número del 1 al 6.",

	askBalance:
		"¿Queda algún saldo pendiente? Responde 0 si no queda saldo, o escribe el monto pendiente en pesos enteros, solo con dígitos.",

	balanceConfirmation: (amount) =>
		`Confirma el saldo pendiente: $${amount} (${amountToWords(amount)}).\nResponde 0 para confirmar o escribe el saldo correcto, solo con dígitos.`,

	invalidBalanceAmount:
		"Saldo no válido. Responde 0 si no hay saldo o escribe un monto pendiente positivo, solo con dígitos.",

	askInvoice:
		`Selecciona el documento de origen de la propiedad escribiendo su número:\n${menu(INVOICE_TYPES)}`,

	invalidInvoiceChoice:
		"Opción inválida. Responde con un número del 1 al 8.",

	askDeliveryTime: (visibleNow) =>
		`¿Cuándo se entregará el vehículo?\n1. Usar fecha y hora actual del sistema (Ciudad de México): ${visibleNow}\n2. Capturar otra fecha y hora.`,

	invalidDeliveryTimeChoice:
		"Opción inválida. Responde 1 para usar la fecha y hora mostradas o 2 para capturar otra.",

	askManualDeliveryTime:
		"Escribe la fecha y hora exactas en formato DD/MM/AAAA HH:MM, usando la hora de Ciudad de México. Ejemplo: 15/12/2026 14:30.",

	invalidManualDeliveryTime:
		"Fecha u hora no válida o anterior al momento actual. Usa DD/MM/AAAA HH:MM, hora de Ciudad de México.",

	askKeys:
		`¿Cuántos juegos de llaves se entregan? Responde el número:\n${menu(KEY_OPTIONS, { zeroOption: true })}`,

	invalidKeysChoice:
		"Opción inválida. Responde 0, 1, 2 o 3.",

	askDocuments:
		`Además de la factura, ¿qué otros documentos se entregan? Responde el número:\n${menu(DOCUMENT_OPTIONS, { zeroOption: true })}`,

	invalidDocumentsChoice:
		"Opción inválida. Responde un número del 0 al 4.",

	askDocumentDescription:
		"Escribe cuáles son los otros documentos que se entregan.",

	askTenure: (year) =>
		`¿Qué años de tenencia/refrendo se entregan pagados? Responde el número:\n${menu(tenureOptions(year), { zeroOption: true })}`,

	invalidTenureChoice:
		"Opción inválida. Responde un número del 0 al 3.",

	askManualTenure:
		"Escribe el periodo pagado (ejemplo: 2022 a 2026) o responde NINGUNO.",

	askVerification: (options = verificationOptions()) =>
		`Selecciona el estatus de verificación vehicular:\n${menu(options)}`,

	invalidVerificationChoice:
		"Opción inválida. Responde un número del 1 al 6.",

	askOwnerChange:
		`¿En qué plazo máximo realizará el comprador el cambio de propietario?\n1. 15 días naturales (recomendado)\n2. 30 días naturales\n3. 5 días naturales (inmediato)`,

	invalidOwnerChangeChoice:
		"Opción inválida. Responde 1, 2 o 3.",

	operationReview: (operation = {}) => [
		"Revisa los datos generales de la operación:",
		`1. Monto: $${operation.monto ?? ""} (${operation.monto_letra ?? ""})`,
		`2. Forma de pago: ${safeText(operation.forma_pago) || "No capturada"}`,
		`3. Saldo: ${safeText(operation.saldo) || "No capturado"}`,
		`4. Documento de origen: ${safeText(operation.factura) || "No capturado"}`,
		`5. Entrega: ${safeText(String(operation.fecha_entrega ?? "").split("-").reverse().join("/"))} ${safeText(operation.hora_entrega)}`,
		`6. Llaves: ${safeText(operation.llaves) || "No capturadas"}`,
		`7. Documentos adicionales: ${safeText(operation.documentos) || "No capturados"}`,
		`8. Tenencia/refrendo: ${safeText(operation.tenencias) || "No capturado"}`,
		`9. Verificación: ${safeText(operation.verificacion) || "No capturada"}`,
		`10. Plazo para cambio de propietario: ${operation.cambio_propietario_dias ?? "No capturado"} días naturales`,
		`11. Kilometraje: ${safeText(operation.km) || "No capturado"}`,
		`12. Tarjeta de circulación: ${safeText(operation.tarjeta) || "No capturada"}`,
		`13. Número de tarjeta: ${safeText(operation.numero_tarjeta) || "No capturado"}`,
		`14. Ciudad y estado de firma: ${safeText(operation.ciudad_estado) || "No capturada"}`,
		"",
		"Responde 0 para confirmar todo, o los números de los datos que deseas corregir (ejemplo: 1,3)."
	].join("\n"),

	operationCorrectionPrompt: (field) => {
		const prompts = {
			monto: "Monto correcto en pesos enteros, solo dígitos y sin comas:",
			forma_pago: `Selecciona la forma de pago:\n${menu(PAYMENT_METHODS)}`,
			saldo: "Saldo correcto en pesos enteros, solo dígitos; escribe 0 si no queda saldo:",
			factura: `Selecciona el documento de origen:\n${menu(INVOICE_TYPES)}`,
			entrega: "Nueva fecha y hora exactas en formato DD/MM/AAAA HH:MM:",
			llaves: `Juegos de llaves que se entregan:\n${menu(KEY_OPTIONS, { zeroOption: true })}`,
			documentos: "Escribe los documentos adicionales que se entregan, o NINGUNO.",
			tenencias: "Escribe los años/periodo pagado, o NINGUNO.",
			verificacion: `Selecciona el estatus de verificación:\n${menu(verificationOptions())}`,
		cambio_propietario_dias: "Plazo para cambio de propietario: 1) 15 días  2) 30 días  3) 5 días.",
		km: "Escribe el kilometraje actual del odómetro, solo con dígitos (ejemplo: 85000).",
			tarjeta: "¿Se entrega tarjeta de circulación? Responde 1 para sí o 0 para no.",
		numero_tarjeta: "Escribe el número o folio de la tarjeta de circulación.",
			ciudad_estado: "Escribe la ciudad y el estado donde se firmará la responsiva."
		};
		return prompts[field] ?? "Escribe el dato correcto.";
	},

	invalidOperationReview:
		"Respuesta no reconocida. Responde 0 para confirmar o selecciona uno o más campos del 1 al 14.",

	invalidOperationCorrection:
		"El dato no es válido. Revisa el formato solicitado y vuelve a enviarlo.",

	operationAccepted:
		"Datos generales de la operación confirmados y guardados.",

	askVehicleCardNumber:
		"Escribe el número o folio impreso en la tarjeta de circulación.",

	invalidVehicleCardNumber:
		"El número de tarjeta debe tener entre 4 y 24 letras o números. Puedes incluir espacios o guiones.",

	askOdometer:
		"Escribe el kilometraje actual que muestra el odómetro, solo con dígitos (ejemplo: 85000).",

	invalidOdometer:
		"Kilometraje no válido. Escribe solo dígitos, hasta 9 cifras.",

	askVehicleCard:
		"¿Se entrega la tarjeta de circulación?\n1. Sí\n0. No",

	invalidVehicleCard:
		"Respuesta inválida. Responde 1 para sí o 0 para no.",

	askSigningCity:
		"¿En qué ciudad y estado se firma la carta responsiva? Escribe ciudad y estado para integrarlos al documento.",

	invalidSigningCity:
		"Indica ciudad y estado (de 4 a 100 caracteres).",

	pdfGenerationInProgress:
		"Generando tu carta responsiva en PDF. Te la enviaré en este chat.",

	pdfGenerationFailed:
		"No pude generar la carta responsiva en este momento. Tus datos siguen guardados; escribe REENVIAR para volver a intentarlo.",

	pdfSent:
		"Adjunto está tu carta responsiva. Revísala.\nResponde CONFIRMAR cuando la hayas recibido y quieras cerrar el trámite y borrar sus archivos. Si necesitas corregir datos, responde CORREGIR.",

	pdfDeliveryRetry:
		"No pude entregar el PDF en este intento. El documento y tus datos se conservaron; escribe REENVIAR para intentarlo de nuevo.",

	pdfResent:
		"Te reenvío la carta responsiva. Revísala y responde CONFIRMAR para cerrar el trámite y borrar los archivos, o CORREGIR para modificar datos.",

	pdfWaitingConfirmation:
		"El trámite sigue abierto. Responde CONFIRMAR cuando hayas recibido el PDF, REENVIAR si no lo recibiste, o CORREGIR para revisar los datos.",

	filesDeleted:
		"Trámite cerrado. Se eliminaron el seguimiento, los datos temporales y el PDF generado.",

	cleanupPending:
		"Recibí tu confirmación, pero no pude completar la eliminación de todos los archivos. El sistema volverá a intentarlo automáticamente.",

	ocraExtractionFailed:
		"No pude procesar el reporte OCRA. El trámite sigue guardado; verifica el archivo e intenta enviarlo nuevamente.",

	invalidSellerReview:
		"Respuesta no reconocida. Responde 0 o ACEPTAR si los datos son correctos, o indica los campos a corregir: 1, 2 y/o 3 (por ejemplo: 1,3).",

	invalidSellerCorrection: (label, min, max) =>
		`El valor de ${label} no es válido. Envíalo nuevamente con entre ${min} y ${max} caracteres.`,

	temporaryError:
		"Ocurrió un problema temporal al procesar tu mensaje. Tu trámite se conserva; intenta de nuevo en unos momentos."
});
