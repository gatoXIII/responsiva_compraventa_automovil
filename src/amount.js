const UNITS = [
	"CERO", "UN", "DOS", "TRES", "CUATRO", "CINCO", "SEIS", "SIETE", "OCHO", "NUEVE",
	"DIEZ", "ONCE", "DOCE", "TRECE", "CATORCE", "QUINCE", "DIECISÉIS", "DIECISIETE",
	"DIECIOCHO", "DIECINUEVE", "VEINTE", "VEINTIÚN", "VEINTIDÓS", "VEINTITRÉS",
	"VEINTICUATRO", "VEINTICINCO", "VEINTISÉIS", "VEINTISIETE", "VEINTIOCHO", "VEINTINUEVE"
];

const TENS = ["", "", "", "TREINTA", "CUARENTA", "CINCUENTA", "SESENTA", "SETENTA", "OCHENTA", "NOVENTA"];
const HUNDREDS = ["", "CIENTO", "DOSCIENTOS", "TRESCIENTOS", "CUATROCIENTOS", "QUINIENTOS", "SEISCIENTOS", "SETECIENTOS", "OCHOCIENTOS", "NOVECIENTOS"];

function underThousand(value) {
	if (value < 30) return UNITS[value];
	if (value < 100) {
		const tens = Math.floor(value / 10);
		const unit = value % 10;
		return unit ? `${TENS[tens]} Y ${UNITS[unit]}` : TENS[tens];
	}
	if (value === 100) return "CIEN";
	const hundreds = Math.floor(value / 100);
	const remainder = value % 100;
	return remainder ? `${HUNDREDS[hundreds]} ${underThousand(remainder)}` : HUNDREDS[hundreds];
}

function group(value, singular, plural) {
	if (value === 0) return "";
	return `${underThousand(value)} ${value === 1 ? singular : plural}`;
}

export function amountToWords(amount) {
	if (!Number.isSafeInteger(amount) || amount < 0 || amount > 999_999_999_999) {
		throw new RangeError("El monto debe ser un entero entre 0 y 999999999999");
	}
	if (amount === 0) return "CERO PESOS 00/100 M.N.";

	let remaining = amount;
	const billions = Math.floor(remaining / 1_000_000_000);
	remaining %= 1_000_000_000;
	const millions = Math.floor(remaining / 1_000_000);
	remaining %= 1_000_000;
	const thousands = Math.floor(remaining / 1_000);
	const units = remaining % 1_000;
	const parts = [];

	if (billions) parts.push(group(billions, "MIL MILLONES", "MIL MILLONES"));
	if (millions) parts.push(group(millions, "MILLÓN", "MILLONES"));
	if (thousands === 1) parts.push("MIL");
	else if (thousands) parts.push(`${underThousand(thousands)} MIL`);
	if (units) parts.push(underThousand(units));

	const millionMultiple = amount >= 1_000_000 && amount % 1_000_000 === 0;
	const currency = amount === 1 ? "PESO" : "PESOS";
	return `${parts.join(" ")} ${millionMultiple ? "DE " : ""}${currency} 00/100 M.N.`;
}

export function parseClosedAmount(value) {
	const input = String(value ?? "").trim();
	if (!/^\d{1,12}$/.test(input)) return null;
	const amount = Number(input);
	return Number.isSafeInteger(amount) && amount > 0 && amount <= 999_999_999_999 ? amount : null;
}
