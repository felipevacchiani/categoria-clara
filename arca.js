// Factura electrónica C con los webservices de ARCA (WSAA + WSFEv1), sin dependencias externas.
// La clave privada se genera y queda en el servidor; ARCA firma el certificado a partir del pedido (CSR).
import { createHash, createSign, generateKeyPairSync, createPublicKey, X509Certificate } from 'node:crypto';

// ---- DER mínimo ----
const len = n => n < 128 ? Buffer.from([n]) : (b => Buffer.concat([Buffer.from([0x80 | b.length]), b]))(Buffer.from(n.toString(16).padStart(n.toString(16).length + (n.toString(16).length % 2), '0'), 'hex'));
const tlv = (tag, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([Buffer.from([tag]), len(body.length), body]); };
const seq = (...p) => tlv(0x30, ...p);
const set = (...p) => tlv(0x31, ...p);
const ctx = (n, ...p) => tlv(0xa0 + n, ...p);
const int = n => tlv(0x02, Buffer.from([n]));
const nul = () => Buffer.from([0x05, 0x00]);
const oct = b => tlv(0x04, b);
const utf8 = s => tlv(0x0c, Buffer.from(s, 'utf8'));
const printable = s => tlv(0x13, Buffer.from(s, 'ascii'));
const oid = s => {
  const [a, b, ...rest] = s.split('.').map(Number);
  const bytes = [a * 40 + b];
  for (const n of rest) { const out = [n & 0x7f]; let v = n >>> 7; while (v) { out.unshift((v & 0x7f) | 0x80); v >>>= 7; } bytes.push(...out); }
  return tlv(0x06, Buffer.from(bytes));
};
const utcTime = d => tlv(0x17, Buffer.from(d.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z'));
const OID = { sha256: '2.16.840.1.101.3.4.2.1', rsa: '1.2.840.113549.1.1.1', sha256rsa: '1.2.840.113549.1.1.11', data: '1.2.840.113549.1.7.1', signedData: '1.2.840.113549.1.7.2', contentType: '1.2.840.113549.1.9.3', messageDigest: '1.2.840.113549.1.9.4', signingTime: '1.2.840.113549.1.9.5', C: '2.5.4.6', O: '2.5.4.10', CN: '2.5.4.3', serialNumber: '2.5.4.5' };

// Lector DER: devuelve {tag, start, header, end} de cada elemento.
function read(buf, pos = 0) {
  const tag = buf[pos]; let l = buf[pos + 1], h = 2;
  if (l & 0x80) { const n = l & 0x7f; l = 0; for (let i = 0; i < n; i++) l = l * 256 + buf[pos + 2 + i]; h = 2 + n; }
  return { tag, start: pos, header: h, end: pos + h + l };
}
const children = (buf, el) => { const out = []; let p = el.start + el.header; while (p < el.end) { const c = read(buf, p); out.push(c); p = c.end; } return out; };
const raw = (buf, el) => buf.subarray(el.start, el.end);

// Emisor y número de serie del certificado, tal cual están en el DER (para el SignerInfo).
function issuerAndSerial(certDer) {
  const tbs = children(certDer, read(certDer))[0];
  const f = children(certDer, tbs);
  const i = f[0].tag === 0xa0 ? 1 : 0; // versión explícita opcional
  return seq(raw(certDer, f[i + 2]), raw(certDer, f[i]));
}

const pemBody = pem => Buffer.from(pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64');
const toPem = (der, label) => `-----BEGIN ${label}-----\n${der.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END ${label}-----\n`;

export function newKey() {
  return generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
}

// Pedido de certificado (PKCS#10) con el formato que exige ARCA: C=AR, O=razón social, CN=alias, serialNumber=CUIT nnnnnnnnnnn.
export function csr(keyPem, { cuit, org, alias }) {
  const spki = createPublicKey(keyPem).export({ type: 'spki', format: 'der' });
  const rdn = (o, v) => set(seq(oid(o), v));
  const subject = seq(rdn(OID.C, printable('AR')), rdn(OID.O, utf8(org)), rdn(OID.CN, utf8(alias)), rdn(OID.serialNumber, printable('CUIT ' + String(cuit).replace(/\D/g, ''))));
  const info = seq(int(0), subject, spki, ctx(0));
  const sig = createSign('sha256').update(info).sign(keyPem);
  return toPem(seq(info, seq(oid(OID.sha256rsa), nul()), tlv(0x03, Buffer.concat([Buffer.from([0]), sig]))), 'CERTIFICATE REQUEST');
}

// CMS SignedData con el contenido incluido (lo que pide LoginCms), firmado con RSA-SHA256.
export function cmsSign(content, certPem, keyPem, now = new Date()) {
  const certDer = pemBody(certPem);
  const data = Buffer.from(content, 'utf8');
  const attrs = [
    seq(oid(OID.contentType), set(oid(OID.data))),
    seq(oid(OID.signingTime), set(utcTime(now))),
    seq(oid(OID.messageDigest), set(oct(createHash('sha256').update(data).digest())))
  ];
  const signedAttrs = set(...attrs); // para firmar va con tag SET; dentro del SignerInfo, con [0] implícito
  const signature = createSign('sha256').update(signedAttrs).sign(keyPem);
  const signerInfo = seq(int(1), issuerAndSerial(certDer), seq(oid(OID.sha256), nul()), Buffer.concat([Buffer.from([0xa0]), signedAttrs.subarray(1)]), seq(oid(OID.rsa), nul()), oct(signature));
  const signedData = seq(int(1), set(seq(oid(OID.sha256), nul())), seq(oid(OID.data), ctx(0, oct(data))), ctx(0, certDer), set(signerInfo));
  return seq(oid(OID.signedData), ctx(0, signedData)).toString('base64');
}

export const ENDPOINTS = {
  homo: { wsaa: 'https://wsaahomo.afip.gov.ar/ws/services/LoginCms', wsfe: 'https://wswhomo.afip.gov.ar/wsfev1/service.asmx' },
  prod: { wsaa: 'https://wsaa.afip.gov.ar/ws/services/LoginCms', wsfe: 'https://servicios1.afip.gov.ar/wsfev1/service.asmx' }
};
const tag = (xml, name) => (xml.match(new RegExp(`<(?:\\w+:)?${name}>([\\s\\S]*?)</(?:\\w+:)?${name}>`)) || [])[1];
const unescape = s => s?.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');

async function soap(url, action, body, fetcher) {
  const r = await fetcher(url, { method: 'POST', signal: AbortSignal.timeout(30000), headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: action }, body: `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>${body}</soap:Body></soap:Envelope>` });
  const text = await r.text();
  const fault = tag(text, 'faultstring');
  if (!r.ok || fault) throw Error('ARCA: ' + (fault || 'HTTP ' + r.status));
  return text;
}

// Ticket de acceso del WSAA (dura ~12 h). `cache` = {get(), set(ticket)} para no pedir uno por factura.
export async function ticket({ cert, key, env = 'homo', cache, fetcher = fetch, now = new Date() }) {
  const saved = cache?.get();
  if (saved && Date.parse(saved.expires) - now.getTime() > 10 * 60000) return saved;
  const gen = new Date(now.getTime() - 5 * 60000), exp = new Date(now.getTime() + 10 * 3600000);
  const tra = `<?xml version="1.0" encoding="UTF-8"?><loginTicketRequest version="1.0"><header><uniqueId>${Math.floor(now.getTime() / 1000)}</uniqueId><generationTime>${gen.toISOString()}</generationTime><expirationTime>${exp.toISOString()}</expirationTime></header><service>wsfe</service></loginTicketRequest>`;
  const xml = await soap(ENDPOINTS[env].wsaa, '', `<loginCms xmlns="http://wsaa.view.sua.dvadac.desein.afip.gov"><in0>${cmsSign(tra, cert, key, now)}</in0></loginCms>`, fetcher);
  const ta = unescape(tag(xml, 'loginCmsReturn'));
  const out = { token: tag(ta, 'token'), sign: tag(ta, 'sign'), expires: tag(ta, 'expirationTime') };
  if (!out.token) throw Error('ARCA: el WSAA no devolvió el ticket');
  cache?.set(out);
  return out;
}

const NS = 'http://ar.gov.afip.dif.FEV1/';
const auth = (t, cuit) => `<Auth><Token>${t.token}</Token><Sign>${t.sign}</Sign><Cuit>${String(cuit).replace(/\D/g, '')}</Cuit></Auth>`;
const errors = xml => [...xml.matchAll(/<(?:Err|Obs)>[\s\S]*?<Code>(\d+)<\/Code>[\s\S]*?<Msg>([\s\S]*?)<\/Msg>/g)].map(m => `${m[1]}: ${unescape(m[2])}`);
const ymd = d => new Date(d.getTime() - 3 * 3600000).toISOString().slice(0, 10).replace(/-/g, ''); // fecha de Argentina (UTC-3)

export async function ultimo({ t, cuit, ptoVta, env = 'homo', fetcher = fetch, tipo = 11 }) {
  const xml = await soap(ENDPOINTS[env].wsfe, NS + 'FECompUltimoAutorizado', `<FECompUltimoAutorizado xmlns="${NS}">${auth(t, cuit)}<PtoVta>${ptoVta}</PtoVta><CbteTipo>${tipo}</CbteTipo></FECompUltimoAutorizado>`, fetcher);
  const n = tag(xml, 'CbteNro');
  if (n === undefined) throw Error('ARCA: ' + (errors(xml).join('; ') || 'sin número'));
  return Number(n);
}

// Factura C (tipo 11) a consumidor final por un servicio. Devuelve {nro, cae, vto}.
export async function facturaC({ t, cuit, ptoVta, env = 'homo', fetcher = fetch, total, fecha = new Date() }) {
  const tipo = 11;
  const nro = await ultimo({ t, cuit, ptoVta, env, fetcher, tipo }) + 1;
  const f = ymd(fecha), imp = (Math.round(total * 100) / 100).toFixed(2);
  const det = `<FECAEDetRequest><Concepto>2</Concepto><DocTipo>99</DocTipo><DocNro>0</DocNro><CbteDesde>${nro}</CbteDesde><CbteHasta>${nro}</CbteHasta><CbteFch>${f}</CbteFch><ImpTotal>${imp}</ImpTotal><ImpTotConc>0</ImpTotConc><ImpNeto>${imp}</ImpNeto><ImpOpEx>0</ImpOpEx><ImpTrib>0</ImpTrib><ImpIVA>0</ImpIVA><FchServDesde>${f}</FchServDesde><FchServHasta>${f}</FchServHasta><FchVtoPago>${f}</FchVtoPago><MonId>PES</MonId><MonCotiz>1</MonCotiz><CondicionIVAReceptorId>5</CondicionIVAReceptorId></FECAEDetRequest>`;
  const xml = await soap(ENDPOINTS[env].wsfe, NS + 'FECAESolicitar', `<FECAESolicitar xmlns="${NS}">${auth(t, cuit)}<FeCAEReq><FeCabReq><CantReg>1</CantReg><PtoVta>${ptoVta}</PtoVta><CbteTipo>${tipo}</CbteTipo></FeCabReq><FeDetReq>${det}</FeDetReq></FeCAEReq></FECAESolicitar>`, fetcher);
  const cae = tag(xml, 'CAE'), resultado = tag(xml, 'Resultado');
  if (resultado !== 'A' || !cae) throw Error('ARCA rechazó la factura: ' + (errors(xml).join('; ') || resultado || 'sin respuesta'));
  return { nro, cae, vto: tag(xml, 'CAEFchVto'), fecha: f };
}

export const certInfo = pem => { const c = new X509Certificate(pem); return { subject: c.subject, validTo: c.validTo, serial: c.serialNumber }; };
