import puppeteer from "puppeteer";
import { renderResponsivaHtml } from "./template.js";

let browserPromise;

async function browser() {
	if (!browserPromise) {
		const pending = puppeteer.launch({
			...(process.env.PUPPETEER_EXECUTABLE_PATH ? { executablePath: process.env.PUPPETEER_EXECUTABLE_PATH } : {}),
			headless: true,
			args: ["--no-sandbox", "--disable-setuid-sandbox"]
		});
		browserPromise = pending;
		void pending.catch(() => { if (browserPromise === pending) browserPromise = undefined; });
	}
	return browserPromise;
}

export async function closePdfBrowser() {
	const pending = browserPromise;
	browserPromise = undefined;
	if (!pending) return;
	const instance = await pending.catch(() => null);
	if (instance) await instance.close();
}

export async function renderResponsivaPdf(data) {
	const html = renderResponsivaHtml(data);
	const instance = await browser();
	const page = await instance.newPage();
	try {
		await page.setContent(html, { waitUntil: "load", timeout: 20_000 });
		const result = await page.pdf({
			format: "Letter",
			printBackground: true,
			preferCSSPageSize: true,
			margin: { top: "18mm", right: "19mm", bottom: "20mm", left: "19mm" },
			timeout: 30_000
		});
		const pdf = Buffer.from(result);
		if (pdf.length < 1000 || pdf.subarray(0, 5).toString("ascii") !== "%PDF-") {
			throw new Error("Chromium devolvió un archivo PDF vacío o inválido");
		}
		return pdf;
	} finally {
		await page.close().catch(() => {});
	}
}
