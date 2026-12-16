import * as mindee from "mindee";

let client;

function getClient() {
	if (client) return client;
	const apiKey = process.env.MINDEE_V2_API_KEY || process.env.MINDEE_API_KEY;
	if (!apiKey) throw new Error("Falta configurar MINDEE_V2_API_KEY");
	client = new mindee.Client({ apiKey });
	return client;
}

function toPlainValue(value) {
	if (value === null || value === undefined || typeof value !== "object") return value ?? null;
	if (value instanceof Map) {
		return Object.fromEntries([...value.entries()].map(([key, field]) => [key, toPlainValue(field)]));
	}
	if (Array.isArray(value)) return value.map(toPlainValue);

	if ("value" in value) {
		return {
			value: toPlainValue(value.value),
			...(value.confidence ? { confidence: String(value.confidence) } : {})
		};
	}
	if ("fields" in value && value.fields instanceof Map) {
		return {
			fields: toPlainValue(value.fields),
			...(value.confidence ? { confidence: String(value.confidence) } : {})
		};
	}
	if ("items" in value && Array.isArray(value.items)) {
		return {
			items: toPlainValue(value.items),
			...(value.confidence ? { confidence: String(value.confidence) } : {})
		};
	}

	return Object.fromEntries(
		Object.entries(value)
			.filter(([key]) => !key.startsWith("_"))
			.map(([key, nested]) => [key, toPlainValue(nested)])
	);
}

async function extractWithModel(buffer, mime, modelId, filenamePrefix, configKey) {
	if (!modelId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(modelId)) {
		throw new Error(`${configKey} debe contener el UUID válido del modelo Mindee`);
	}

	const extension = mime === "image/jpeg" ? "jpg" : mime === "image/png" ? "png" : mime === "application/pdf" ? "pdf" : "webp";
	const inputSource = new mindee.BufferInput({ buffer, filename: `${filenamePrefix}.${extension}` });
	const response = await getClient().enqueueAndGetResult(
		mindee.product.Extraction,
		inputSource,
		{ modelId }
	);
	const inference = response?.inference;
	const fields = inference?.result?.fields;
	if (!(fields instanceof Map)) {
		throw new Error("Mindee completó el procesamiento sin devolver campos de extracción");
	}
	return {
		modelId,
		inferenceId: inference.id,
		fields: toPlainValue(fields)
	};
}

export async function extractSellerIne(buffer, mime) {
	return extractWithModel(buffer, mime, process.env.MINDEE_MODEL_ID, "ine", "MINDEE_MODEL_ID");
}

export async function extractOcraReport(buffer, mime) {
	const modelId = process.env.MINDEE_MODEL_OCRA || process.env.MINDEE_OCRA_MODEL_ID;
	return extractWithModel(buffer, mime, modelId, "reporte-ocra", "MINDEE_MODEL_OCRA");
}

export function mapOcraFields(fields = {}) {
	const pick = (...keys) => {
		for (const key of keys) {
			const field = fields[key];
			const value = field && typeof field === "object" && "value" in field ? field.value : field;
			if (value !== null && value !== undefined && String(value).trim()) return String(value).trim();
		}
		return "";
	};
	return {
		marca: pick("marca", "brand", "make"),
		submarca: pick("submarca", "subbrand", "model", "modelo"),
		modelo: pick("modelo", "model_year", "year", "anio", "año"),
		numero_serie: pick("numero_serie", "vin", "serial_number", "niv"),
		entidad: pick("entidad", "state", "issuing_entity", "estado"),
		km: pick("km", "mileage", "odometer", "kilometraje")
	};
}
