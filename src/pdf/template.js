function escapeHtml(value) {
	return String(value ?? "")
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

function fieldValue(fields, key, fallback = "NO INDICADO") {
	const field = fields?.[key];
	const value = field && typeof field === "object" && "value" in field ? field.value : field;
	const text = String(value ?? "").trim();
	return text || fallback;
}

function formatDate(value) {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? ""));
	if (!match) return "";
	const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
	if (date.getUTCFullYear() !== Number(match[1]) || date.getUTCMonth() !== Number(match[2]) - 1 || date.getUTCDate() !== Number(match[3])) return "";
	return `${match[3]}/${match[2]}/${match[1]}`;
}

function isMissingValue(value) {
	return !String(value ?? "").trim() || new Set(["NO DETECTADO", "NO DETECTADA", "NO INDICADO", "NO INDICADA", "NO CAPTURADO", "NO CAPTURADA"]).has(String(value).trim().toLocaleUpperCase("es-MX"));
}

export function responsivaViewModel(data) {
	const seller = data?.vendedor?.validado?.campos;
	const buyer = data?.comprador?.validado?.campos;
	const car = data?.ocra?.validado?.campos;
	const operation = data?.operacion;
	if (!seller || !buyer || !car || !operation?.validadoEn) {
		throw new Error("Faltan secciones confirmadas para generar la responsiva");
	}
	for (const [section, fields] of [["vendedor", seller], ["comprador", buyer], ["vehículo", car]]) {
		for (const key of section === "vehículo"
			? ["marca", "submarca", "modelo", "numero_serie", "entidad", "color", "placas"]
			: ["nombre", "direccion", "folio"]) {
			if (isMissingValue(fieldValue(fields, key, ""))) throw new Error(`Falta el campo obligatorio ${section}.${key}`);
		}
	}
	const amount = operation.monto;
	if (!Number.isSafeInteger(amount) || amount <= 0 || !operation.monto_letra || operation.monto_letra !== operation.monto_letra.toLocaleUpperCase("es-MX")) {
		throw new Error("Monto de compraventa inválido o sin importe en letra");
	}
	if (!Number.isSafeInteger(operation.saldo_monto) || operation.saldo_monto < 0 || operation.saldo_monto > amount || !operation.saldo_clausula) {
		throw new Error("Saldo pendiente inválido o sin cláusula legal");
	}
	for (const key of ["forma_pago", "factura", "fecha_entrega", "hora_entrega", "llaves", "documentos", "tarjeta", "km", "tenencias", "verificacion", "cambio_propietario_dias", "ciudad_estado"]) {
		if (operation[key] === null || operation[key] === undefined || String(operation[key]).trim() === "") {
			throw new Error(`Falta el dato obligatorio para PDF: ${key}`);
		}
	}
	if (!/^\d{1,9}$/.test(String(operation.km))) throw new Error("El kilometraje debe contener de 1 a 9 dígitos");
	if (operation.tarjeta === "SÍ SE ENTREGA" && !String(operation.numero_tarjeta ?? "").trim()) {
		throw new Error("Falta el número de la tarjeta de circulación");
	}
	if (operation.tarjeta === "SÍ SE ENTREGA" && !/^[A-Za-z0-9 -]{4,24}$/.test(String(operation.numero_tarjeta))) {
		throw new Error("El número de tarjeta de circulación no tiene un formato válido");
	}
	if (!formatDate(operation.fecha_entrega)) {
		throw new Error("La fecha de entrega debe tener formato AAAA-MM-DD");
	}
	const [hour, minute] = String(operation.hora_entrega).split(":").map(Number);
	if (!/^\d{2}:\d{2}$/.test(operation.hora_entrega) || hour > 23 || minute > 59 || !Number.isSafeInteger(operation.cambio_propietario_dias)) {
		throw new Error("La hora de entrega o el plazo de cambio de propietario no son válidos");
	}

	return {
		ciudadEstado: operation.ciudad_estado,
		fecha: formatDate(operation.fecha_entrega),
		hora: operation.hora_entrega,
		vendedor: {
			nombre: fieldValue(seller, "nombre"),
			folioIne: fieldValue(seller, "folio"),
			direccion: fieldValue(seller, "direccion")
		},
		comprador: {
			nombre: fieldValue(buyer, "nombre"),
			folioIne: fieldValue(buyer, "folio"),
			direccion: fieldValue(buyer, "direccion")
		},
		vehiculo: {
			marca: fieldValue(car, "marca"),
			submarca: fieldValue(car, "submarca"),
			modelo: fieldValue(car, "modelo"),
			color: fieldValue(car, "color"),
			km: String(operation.km),
			niv: fieldValue(car, "numero_serie"),
			placas: fieldValue(car, "placas"),
			entidad: fieldValue(car, "entidad")
		},
		operacion: {
			monto: String(amount),
			montoLetra: operation.monto_letra,
			pago: operation.forma_pago,
			factura: operation.factura,
			saldo: operation.saldo_clausula,
			llaves: operation.llaves,
			documentos: operation.documentos,
			tarjeta: operation.tarjeta,
			numeroTarjeta: operation.tarjeta === "SÍ SE ENTREGA" ? operation.numero_tarjeta : "",
			tenencias: operation.tenencias,
			verificacion: operation.verificacion,
			cambioPropietario: String(operation.cambio_propietario_dias)
		}
	};
}

export function renderResponsivaHtml(data) {
	const model = responsivaViewModel(data);
	const e = escapeHtml;
	const html = `<!doctype html>
<html lang="es-MX"><head><meta charset="utf-8"><title>Carta Responsiva de Compraventa de Vehículo</title>
<style>
@page{size:letter portrait;margin:18mm 19mm 20mm}
*{box-sizing:border-box}body{margin:0;color:#111;font-family:Arial,Helvetica,sans-serif;font-size:10.3pt;line-height:1.42}
h1{font-size:14pt;text-align:center;margin:0 0 20px;border-bottom:2px solid #222;padding:0 0 10px}
p{margin:0 0 12px;text-align:justify}.clause{font-weight:700}.vehicle{margin:8px 0 14px;padding:10px 14px;border:1px solid #999;background:#fafafa;page-break-inside:avoid}
.vehicle p{margin:0 0 4px}.vehicle p:last-child{margin-bottom:0}.value{font-weight:600}.signatures{width:100%;margin-top:34px;display:flex;gap:28px;page-break-inside:avoid}
.signature{width:50%;padding-top:45px;border-top:1px solid #222;text-align:center;font-weight:700}.signature small{display:block;font-weight:400;margin-top:4px}
</style></head><body>
<h1>CARTA RESPONSIVA DE COMPRAVENTA DE VEHÍCULO</h1>
<p>En la ciudad de <span class="value">${e(model.ciudadEstado)}</span>, siendo las <span class="value">${e(model.hora)}</span> horas del día <span class="value">${e(model.fecha)}</span>, comparecen por una parte <span class="value">${e(model.vendedor.nombre)}</span>, a quien en lo sucesivo se le denominará "EL VENDEDOR", identificándose con INE número <span class="value">${e(model.vendedor.folioIne)}</span> y con domicilio en <span class="value">${e(model.vendedor.direccion)}</span>; y por otra parte <span class="value">${e(model.comprador.nombre)}</span>, a quien en lo sucesivo se le denominará "EL COMPRADOR", identificándose con INE número <span class="value">${e(model.comprador.folioIne)}</span> y con domicilio en <span class="value">${e(model.comprador.direccion)}</span>.</p>
<p><span class="clause">PRIMERA (VEHÍCULO).</span> "EL VENDEDOR" vende y entrega a "EL COMPRADOR" el vehículo con las siguientes características:</p>
<section class="vehicle">
<p><span class="clause">Marca / Submarca / Modelo (Año):</span> ${e(model.vehiculo.marca)} / ${e(model.vehiculo.submarca)} / ${e(model.vehiculo.modelo)}</p>
<p><span class="clause">Color:</span> ${e(model.vehiculo.color)} &nbsp; <span class="clause">Kilometraje:</span> ${e(model.vehiculo.km)}</p>
<p><span class="clause">Número de serie (NIV / VIN):</span> ${e(model.vehiculo.niv)}</p>
<p><span class="clause">Placas:</span> ${e(model.vehiculo.placas)} &nbsp; <span class="clause">Entidad:</span> ${e(model.vehiculo.entidad)}</p>
<p><span class="clause">Factura / Documento de origen:</span> ${e(model.operacion.factura)}</p>
</section>
<p><span class="clause">SEGUNDA (PRECIO Y PAGO).</span> El precio acordado es de <span class="value">$${e(model.operacion.monto)} MXN</span> (<span class="value">${e(model.operacion.montoLetra)}</span>), pagados mediante <span class="value">${e(model.operacion.pago)}</span>, ${e(model.operacion.saldo)}</p>
<p><span class="clause">TERCERA (ENTREGA Y RESPONSABILIDADES).</span> A partir del día <span class="value">${e(model.fecha)}</span> a las <span class="value">${e(model.hora)}</span>, "EL COMPRADOR" recibe el vehículo en el estado físico y mecánico en que se encuentra, junto con <span class="value">${e(model.operacion.llaves)}</span>, factura endosada y documentos adicionales (<span class="value">${e(model.operacion.documentos)}</span>), tarjeta de circulación (<span class="value">${e(model.operacion.tarjeta)}${model.operacion.numeroTarjeta ? `, número ${e(model.operacion.numeroTarjeta)}` : ""}</span>), comprobantes de pago de tenencia/refrendo (<span class="value">${e(model.operacion.tenencias)}</span>) y verificación vehicular (<span class="value">${e(model.operacion.verificacion)}</span>), asumiendo desde ese momento toda responsabilidad civil, penal, laboral, administrativa y de tránsito (multas, fotomultas, corralón o accidentes) que ocurra con posterioridad a la entrega. "EL VENDEDOR" responde por los hechos o adeudos anteriores a dicha hora.</p>
<p><span class="clause">CUARTA (CAMBIO DE PROPIETARIO).</span> "EL COMPRADOR" se compromete a realizar el trámite de cambio de propietario ante la autoridad correspondiente en un plazo máximo de <span class="value">${e(model.operacion.cambioPropietario)}</span> días naturales.</p>
<p>Leído que fue el presente documento, lo firman de conformidad las partes y testigos presentes.</p>
<section class="signatures"><div class="signature">EL VENDEDOR: ${e(model.vendedor.nombre)}<small>Nombre y firma</small></div><div class="signature">EL COMPRADOR: ${e(model.comprador.nombre)}<small>Nombre y firma</small></div></section>
</body></html>`;
	if (/{{[^}]+}}/.test(html)) throw new Error("La plantilla PDF contiene marcadores sin sustituir");
	return html;
}
