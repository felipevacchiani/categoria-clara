import test from 'node:test';
import assert from 'node:assert/strict';
import { createPublicKey } from 'node:crypto';
import * as arca from '../arca.js';

test('ARCA: CSR, ticket de acceso y factura C con respuestas simuladas', async () => {
  const key = arca.newKey();
  const csr = arca.csr(key, { cuit: '20-12345678-9', org: 'Titular Prueba', alias: 'categoriaclara' });
  assert.match(csr, /^-----BEGIN CERTIFICATE REQUEST-----\n/);
  const der = Buffer.from(csr.replace(/-----[^-]+-----|\s/g, ''), 'base64');
  assert.ok(der.includes(Buffer.from('CUIT 20123456789')));
  assert.ok(der.includes(createPublicKey(key).export({ type: 'spki', format: 'der' })));

  const calls = [];
  const reply = body => new Response(`<?xml version="1.0"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>${body}</soap:Body></soap:Envelope>`, { status: 200 });
  const fetcher = async (url, opts) => {
    calls.push({ url, action: opts.headers.SOAPAction, body: opts.body });
    if (/LoginCms/.test(url)) return reply(`<loginCmsResponse><loginCmsReturn>&lt;loginTicketResponse&gt;&lt;header&gt;&lt;expirationTime&gt;2099-01-01T00:00:00-03:00&lt;/expirationTime&gt;&lt;/header&gt;&lt;credentials&gt;&lt;token&gt;TOK&lt;/token&gt;&lt;sign&gt;SIG&lt;/sign&gt;&lt;/credentials&gt;&lt;/loginTicketResponse&gt;</loginCmsReturn></loginCmsResponse>`);
    if (/FECompUltimoAutorizado/.test(opts.headers.SOAPAction)) return reply('<FECompUltimoAutorizadoResponse><FECompUltimoAutorizadoResult><PtoVta>3</PtoVta><CbteTipo>11</CbteTipo><CbteNro>41</CbteNro></FECompUltimoAutorizadoResult></FECompUltimoAutorizadoResponse>');
    return reply('<FECAESolicitarResponse><FECAESolicitarResult><FeCabResp><Resultado>A</Resultado></FeCabResp><FeDetResp><FECAEDetResponse><Resultado>A</Resultado><CAE>76123456789012</CAE><CAEFchVto>20261213</CAEFchVto></FECAEDetResponse></FeDetResp></FECAESolicitarResult></FECAESolicitarResponse>');
  };
  // Un ticket vigente en caché se reutiliza sin llamar al WSAA (la firma CMS se verificó aparte con openssl).
  const saved = { token: 'TOK', sign: 'SIG', expires: '2099-01-01T00:00:00-03:00' };
  assert.equal(await arca.ticket({ cert: '', key, cache: { get: () => saved }, fetcher }), saved);
  assert.equal(calls.length, 0);

  const f = await arca.facturaC({ t: saved, cuit: '20-12345678-9', ptoVta: 3, fetcher, total: 4900, fecha: new Date('2026-12-03T15:00:00Z') });
  assert.deepEqual(f, { nro: 42, cae: '76123456789012', vto: '20261213', fecha: '20261203' });
  const req = calls.at(-1).body;
  for (const part of ['<Cuit>20123456789</Cuit>', '<CbteTipo>11</CbteTipo>', '<Concepto>2</Concepto>', '<DocTipo>99</DocTipo>', '<CbteDesde>42</CbteDesde>', '<ImpTotal>4900.00</ImpTotal>', '<ImpNeto>4900.00</ImpNeto>', '<ImpIVA>0</ImpIVA>', '<CondicionIVAReceptorId>5</CondicionIVAReceptorId>', '<FchServDesde>20261203</FchServDesde>'])
    assert.ok(req.includes(part), part);

  const rechazo = async (url, opts) => /Ultimo/.test(opts.headers.SOAPAction) ? fetcher(url, opts) : reply('<FECAESolicitarResponse><FECAESolicitarResult><FeCabResp><Resultado>R</Resultado></FeCabResp><Errors><Err><Code>10016</Code><Msg>Fecha inválida</Msg></Err></Errors></FECAESolicitarResult></FECAESolicitarResponse>');
  await assert.rejects(arca.facturaC({ t: saved, cuit: '20123456789', ptoVta: 3, fetcher: rechazo, total: 4900 }), /10016: Fecha inválida/);
});
