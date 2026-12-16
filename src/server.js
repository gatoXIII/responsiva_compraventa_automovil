import "dotenv/config";
import fs from "node:fs/promises";
import express from "express";
import morgan from "morgan";
import { handleInbound, cleanupExpiredSessions } from "./orchestrator.js";
import { migrateStoredSessions } from "./store.js";
import { validateTwilioWebhook } from "./twilio.js";
import { verifySignedPdfRequest } from "./pdf/link.js";
import { responsivaPdfPathById } from "./store.js";
import { closePdfBrowser } from "./pdf/render.js";

const app = express();
app.disable("x-powered-by");
app.use(morgan("combined"));
app.use(express.urlencoded({ extended: false, limit: "64kb" }));

app.get("/", (_req, res) => res.status(200).send("ok"));
app.get("/health", (_req, res) => res.status(200).json({ ok: true }));
app.get("/files/:id.pdf", async (req, res) => {
	const { id } = req.params;
	if (!verifySignedPdfRequest({ id, expires: req.query.expires, signature: req.query.signature })) {
		return res.status(403).send("Enlace de PDF inválido o vencido");
	}
	let pdfPath;
	try {
		pdfPath = responsivaPdfPathById(id);
		await fs.access(pdfPath);
	} catch {
		return res.status(404).send("PDF no disponible");
	}
	res.set({
		"Content-Type": "application/pdf",
		"Content-Disposition": `attachment; filename="responsiva-${id}.pdf"`,
		"Cache-Control": "private, no-store, max-age=0",
		"X-Content-Type-Options": "nosniff"
	});
	return res.sendFile(pdfPath, (error) => {
		if (error && !res.headersSent) res.status(404).end();
	});
});

app.post("/twilio/whatsapp", (req, res) => {
	const publicUrl = process.env.PUBLIC_WEBHOOK_URL;
	if (!publicUrl) return res.status(500).send("Webhook configuration error");
	if (!validateTwilioWebhook({ req, publicUrl })) return res.status(403).send("Invalid Twilio signature");

	const body = req.body && typeof req.body === "object" ? req.body : {};
	const messageSid = typeof body.MessageSid === "string" ? body.MessageSid : "";
	const from = typeof body.From === "string" ? body.From : "";
	if (!/^(SM|MM)[0-9a-f]{32}$/i.test(messageSid) || !/^whatsapp:\+\d{7,15}$/.test(from)) {
		return res.status(400).send("Invalid Twilio payload");
	}

	const input = {
		From: from,
		MessageSid: messageSid,
		...(typeof body.Body === "string" ? { Body: body.Body.slice(0, 4000) } : {}),
		...(typeof body.NumMedia === "string" ? { NumMedia: body.NumMedia } : {}),
		...(typeof body.MediaUrl0 === "string" ? { MediaUrl0: body.MediaUrl0 } : {}),
		...(typeof body.MediaContentType0 === "string" ? { MediaContentType0: body.MediaContentType0 } : {}),
		...(typeof body.ProfileName === "string" ? { ProfileName: body.ProfileName.slice(0, 120) } : {})
	};

	res.status(200).send("ok");
	setImmediate(() => {
		handleInbound(input).catch((error) => {
			console.error("Error procesando webhook de WhatsApp:", error instanceof Error ? error.message : "error desconocido");
		});
	});
});

const port = Number(process.env.PORT || 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT debe ser un entero entre 1 y 65535");

let server = null;
let cleanupTimer = null;

function listen() {
	return new Promise((resolve, reject) => {
		const instance = app.listen(port);
		instance.once("error", reject);
		instance.once("listening", () => resolve(instance));
	});
}

async function start() {
	await cleanupExpiredSessions();
	const migratedCount = await migrateStoredSessions();
	if (migratedCount > 0) console.log(`Seguimientos migrados a archivos de datos: ${migratedCount}`);
	server = await listen();
	console.log(`BOT_RESPONSIVA escuchando en :${port}`);
	cleanupTimer = setInterval(() => {
		cleanupExpiredSessions().catch((error) => {
			console.error("Error al purgar seguimientos vencidos:", error instanceof Error ? error.message : "error desconocido");
		});
	}, 5 * 60 * 1000);
	cleanupTimer.unref();
}

async function shutdown(signal) {
	console.log(`Cerrando por ${signal}`);
	if (cleanupTimer) clearInterval(cleanupTimer);
	if (server?.listening) await new Promise((resolve) => server.close(resolve));
	await closePdfBrowser().catch((error) => {
		console.error("No se pudo cerrar Chromium para PDF:", error instanceof Error ? error.message : "error desconocido");
	});
	process.exitCode = 0;
}

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

void start().catch((error) => {
	if (error?.code === "EADDRINUSE") {
		console.error(`El puerto ${port} ya está ocupado. Cierra el proceso que lo usa o configura otro PORT.`);
	} else {
		console.error("No se pudo iniciar BOT_RESPONSIVA:", error instanceof Error ? error.message : "error desconocido");
	}
	process.exitCode = 1;
});
