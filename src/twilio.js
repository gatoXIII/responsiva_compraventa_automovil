import twilio from "twilio";

export function getTwilioClient() {
	const { TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN } = process.env;
	if (!TWILIO_ACCOUNT_SID || !TWILIO_AUTH_TOKEN) {
		throw new Error("Missing TWILIO_ACCOUNT_SID or TWILIO_AUTH_TOKEN");
	}
	return twilio(TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN);
}

/**
 * Validate Twilio webhook signature to prevent spoofed requests.
 * publicUrl must match EXACTLY what Twilio calls (scheme/host/path).
 */
export function validateTwilioWebhook({ req, publicUrl }) {
	const signature = req.headers["x-twilio-signature"];
	if (!signature || typeof publicUrl !== "string" || !publicUrl || !req.body) return false;

	const authToken = process.env.TWILIO_AUTH_TOKEN;
	if (!authToken) return false;
	try {
		return twilio.validateRequest(authToken, signature, publicUrl, req.body);
	} catch {
		return false;
	}
}

/**
 * Send a WhatsApp message via Twilio REST API.
 */
export async function sendWhatsAppMessage({ to, body }) {
	const client = getTwilioClient();
	const from = process.env.TWILIO_WHATSAPP_FROM;
	if (!from) throw new Error("Missing TWILIO_WHATSAPP_FROM");

	return client.messages.create({
		from,
		to,
		body
	});
}

export async function sendWhatsAppMedia({ to, body, mediaUrl }) {
	const client = getTwilioClient();
	const from = process.env.TWILIO_WHATSAPP_FROM;
	if (!from) throw new Error("Missing TWILIO_WHATSAPP_FROM");
	const url = new URL(mediaUrl);
	if (url.protocol !== "https:" || !url.pathname.startsWith("/files/") || url.username || url.password) {
		throw new Error("URL de PDF no válida para enviar por Twilio");
	}
	return client.messages.create({ from, to, body, mediaUrl: [url.toString()] });
}

/** Descarga un medio del dominio autenticado de Twilio con límite de tamaño. */
export async function downloadWhatsAppMedia({ url, maxBytes = 10 * 1024 * 1024 }) {
	const { TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN } = process.env;
	if (!TWILIO_ACCOUNT_SID || !TWILIO_AUTH_TOKEN) {
		throw new Error("Falta la configuración de autenticación de Twilio");
	}

	const firstUrl = new URL(url);
	const mediaPath = new RegExp(
		`^/2010-04-01/Accounts/${TWILIO_ACCOUNT_SID}/Messages/(?:SM|MM)[0-9a-f]{32}/Media/ME[0-9a-f]{32}/?$`,
		"i"
	);
	if (
		firstUrl.protocol !== "https:" || firstUrl.hostname !== "api.twilio.com" ||
		firstUrl.port || firstUrl.username || firstUrl.password || firstUrl.search ||
		firstUrl.hash || !mediaPath.test(firstUrl.pathname)
	) {
		throw new Error("La URL del medio no pertenece al recurso de mensaje esperado en Twilio");
	}

	const authorization = Buffer.from(`${TWILIO_ACCOUNT_SID}:${TWILIO_AUTH_TOKEN}`).toString("base64");
	let currentUrl = firstUrl;
	let response;
	for (let redirects = 0; redirects <= 2; redirects += 1) {
		const headers = currentUrl.hostname === "api.twilio.com"
			? { Authorization: `Basic ${authorization}` }
			: undefined;
		response = await fetch(currentUrl, {
			...(headers ? { headers } : {}),
			signal: AbortSignal.timeout(30_000),
			redirect: "manual"
		});
		if (![301, 302, 303, 307, 308].includes(response.status)) break;

		const location = response.headers.get("location");
		await response.body?.cancel();
		if (!location || redirects === 2) throw new Error("Twilio excedió el límite de redirecciones de medios");
		const redirectedUrl = new URL(location, currentUrl);
		const validRedirect =
			redirectedUrl.protocol === "https:" &&
			!redirectedUrl.port && !redirectedUrl.username && !redirectedUrl.password &&
			!redirectedUrl.hash &&
			(redirectedUrl.hostname === "api.twilio.com" || redirectedUrl.hostname === "mms.twiliocdn.com");
		if (!validRedirect) throw new Error("Twilio redirigió el medio a un host no permitido");
		currentUrl = redirectedUrl;
	}
	if (!response) throw new Error("Twilio no devolvió respuesta para el medio");
	if (!response.ok) throw new Error(`Twilio media respondió HTTP ${response.status}`);

	const contentLength = Number(response.headers.get("content-length"));
	if (Number.isFinite(contentLength) && contentLength > maxBytes) {
		throw new Error("El archivo supera el tamaño máximo permitido de 10 MB");
	}
	if (!response.body) throw new Error("Twilio devolvió una respuesta sin archivo");
	const reader = response.body.getReader();
	const chunks = [];
	let totalBytes = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			totalBytes += value.byteLength;
			if (totalBytes > maxBytes) {
				await reader.cancel();
				throw new Error("El archivo supera el tamaño máximo permitido de 10 MB");
			}
			chunks.push(Buffer.from(value));
		}
	} finally {
		reader.releaseLock();
	}
	const bytes = Buffer.concat(chunks, totalBytes);
	if (bytes.length === 0) {
		throw new Error("El archivo recibido está vacío o supera el tamaño máximo permitido");
	}

	const declaredMime = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
	const mimeBySignature =
		bytes.length >= 5 && bytes.toString("ascii", 0, 5) === "%PDF-" ? "application/pdf" :
		bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff ? "image/jpeg" :
		bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? "image/png" :
		bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP" ? "image/webp" :
		"";

	if (!mimeBySignature || declaredMime !== mimeBySignature) {
		throw new Error("El tipo real del archivo no coincide con un PDF o una imagen JPG, PNG o WebP permitida");
	}
	return { buffer: bytes, mime: mimeBySignature };
}
