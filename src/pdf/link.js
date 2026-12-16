import { createHmac, timingSafeEqual } from "node:crypto";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_LINK_TTL_SECONDS = 2 * 60 * 60;

function signature(id, expires) {
	const secret = process.env.TWILIO_AUTH_TOKEN;
	if (!secret) throw new Error("Falta TWILIO_AUTH_TOKEN para firmar el enlace del PDF");
	return createHmac("sha256", secret).update(`${id}:${expires}`).digest("hex");
}

export function createSignedPdfUrl(session) {
	if (!UUID_PATTERN.test(String(session.id ?? ""))) throw new Error("ID de sesión no válido para el enlace PDF");
	const publicWebhook = process.env.PUBLIC_WEBHOOK_URL;
	if (!publicWebhook) throw new Error("Falta PUBLIC_WEBHOOK_URL para entregar el PDF a Twilio");
	const base = new URL(publicWebhook);
	if (base.protocol !== "https:") throw new Error("PUBLIC_WEBHOOK_URL debe usar HTTPS para enviar el PDF");
	const expires = Math.floor(Date.now() / 1000) + MAX_LINK_TTL_SECONDS;
	const url = new URL(`/files/${session.id}.pdf`, base.origin);
	url.searchParams.set("expires", String(expires));
	url.searchParams.set("signature", signature(session.id, expires));
	return url.toString();
}

export function verifySignedPdfRequest({ id, expires, signature: provided }) {
	if (!UUID_PATTERN.test(String(id ?? "")) || !/^\d{10}$/.test(String(expires ?? "")) || !/^[0-9a-f]{64}$/i.test(String(provided ?? ""))) return false;
	const expiry = Number(expires);
	const now = Math.floor(Date.now() / 1000);
	if (expiry <= now || expiry > now + MAX_LINK_TTL_SECONDS + 60) return false;
	const expected = Buffer.from(signature(id, expiry), "hex");
	const actual = Buffer.from(provided, "hex");
	return expected.length === actual.length && timingSafeEqual(expected, actual);
}
