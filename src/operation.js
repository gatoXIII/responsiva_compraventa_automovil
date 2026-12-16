import { amountToWords } from "./amount.js";

export const PAYMENT_METHODS = Object.freeze([
	"EFECTIVO",
	"DEPÓSITO BANCARIO",
	"TOMAR UN AUTO A CAMBIO",
	"TRANSFERENCIA BANCARIA",
	"TARJETA DE DÉBITO O CRÉDITO",
	"CRÉDITO AUTOMOTRIZ O AUTOFINANCIAMIENTO"
]);

export const INVOICE_TYPES = Object.freeze([
	"FACTURA ORIGINAL",
	"REFACTURA",
	"PEDIMENTO DE IMPORTACIÓN DEFINITIVA",
	"TÍTULO DE PROPIEDAD (VEHÍCULO EXTRANJERO)",
	"RESOLUCIÓN JUDICIAL (ACTA O FALLO DE ADJUDICACIÓN)",
	"TÍTULO Y PEDIMENTO",
	"FACTURA DE ASEGURADORA",
	"REFACTURA ACOMPAÑADA DE COPIA DE LA FACTURA DE ORIGEN"
]);

export const KEY_OPTIONS = Object.freeze([
	"SIN JUEGOS DE LLAVES",
	"1 JUEGO DE LLAVES",
	"2 JUEGOS DE LLAVES",
	"3 O MÁS JUEGOS DE LLAVES"
]);

export const DOCUMENT_OPTIONS = Object.freeze([
	"NINGÚN DOCUMENTO ADICIONAL",
	"CONTRATOS ANTERIORES",
	"PEDIMENTO DE IMPORTACIÓN",
	"CONTRATOS ANTERIORES Y PEDIMENTO",
	"OTROS DOCUMENTOS"
]);

export const OWNER_DEADLINES = Object.freeze([
	{ days: 15, text: "15 DÍAS NATURALES" },
	{ days: 30, text: "30 DÍAS NATURALES" },
	{ days: 5, text: "5 DÍAS NATURALES" }
]);

export function menu(items, { zeroOption = false } = {}) {
	const offset = zeroOption ? 0 : 1;
	return items.map((item, index) => `${index + offset}. ${typeof item === "string" ? item : item.text}`).join("\n");
}

export function menuChoice(value, count, { zeroOption = false } = {}) {
	const input = String(value ?? "").trim();
	if (!/^\d{1,2}$/.test(input)) return null;
	const choice = Number(input);
	const minimum = zeroOption ? 0 : 1;
	const maximum = zeroOption ? count - 1 : count;
	return choice >= minimum && choice <= maximum ? choice : null;
}

function mexicoParts(date = new Date()) {
	const parts = new Intl.DateTimeFormat("en-CA", {
		timeZone: "America/Mexico_City", year: "numeric", month: "2-digit", day: "2-digit",
		hour: "2-digit", minute: "2-digit", hourCycle: "h23"
	}).formatToParts(date);
	return Object.fromEntries(parts.filter(({ type }) => type !== "literal").map(({ type, value }) => [type, value]));
}

export function currentMexicoDateTime() {
	const p = mexicoParts();
	return {
		fecha: `${p.year}-${p.month}-${p.day}`,
		hora: `${p.hour}:${p.minute}`,
		fechaVisible: `${p.day}/${p.month}/${p.year}`,
		fechaHoraVisible: `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}`
	};
}

export function parseMexicoDateTime(input) {
	const value = String(input ?? "").trim();
	const match = /^(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2})$/.exec(value);
	if (!match) return null;
	const [, dayText, monthText, yearText, hourText, minuteText] = match;
	const day = Number(dayText), month = Number(monthText), year = Number(yearText);
	const hour = Number(hourText), minute = Number(minuteText);
	if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
	const date = new Date(Date.UTC(year, month - 1, day, hour, minute));
	if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
	const fecha = `${yearText}-${monthText}-${dayText}`;
	const hora = `${hourText}:${minuteText}`;
	const now = currentMexicoDateTime();
	if (`${fecha}T${hora}` < `${now.fecha}T${now.hora}`) return null;
	return { fecha, hora, fechaHoraVisible: `${dayText}/${monthText}/${yearText} ${hora}` };
}

export function saleBalanceClause(amount) {
	if (amount === 0) {
		return "quedando liquidado en su totalidad, sin adeudo o saldo pendiente alguno, sirviendo este instrumento como el recibo más eficaz que en derecho proceda.";
	}
	return `quedando un saldo pendiente por pagar de $${amount} (${amountToWords(amount)}), a cargo de EL COMPRADOR.`;
}

export function tenureOptions(year = Number(mexicoParts().year)) {
	const first = year - 4;
	return [
		"NO SE ENTREGAN COMPROBANTES DE TENENCIA/REFRENDO",
		`ÚLTIMO AÑO PAGADO: ${year}`,
		`ÚLTIMOS CINCO AÑOS PAGADOS: ${first} A ${year}`,
		"OTRO PERIODO"
	];
}

export function verificationOptions(date = new Date()) {
	const p = mexicoParts(date);
	const semester = Number(p.month) <= 6 ? "PRIMER" : "SEGUNDO";
	return [
		"PENDIENTE",
		`VIGENTE, ${semester} SEMESTRE ${p.year}, HOLOGRAMA 00`,
		`VIGENTE, ${semester} SEMESTRE ${p.year}, HOLOGRAMA 0`,
		`VIGENTE, ${semester} SEMESTRE ${p.year}, HOLOGRAMA 1`,
		`VIGENTE, ${semester} SEMESTRE ${p.year}, HOLOGRAMA 2`,
		"NO SE ENTREGA / NO APLICA"
	];
}
