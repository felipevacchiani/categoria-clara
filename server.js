import {TABLE as MONO_TABLE,RECATEGORIZACION} from './monotributo.js';
import {control, portada, encuesta, panelControl, comparador, planes, senal, variante} from './control.js';
import {NORMAS,detalleLiquidacion,revisarInformeAnterior} from './laboral.js';
import * as arca from './arca.js';
import {createServer} from 'node:http';
import {AsyncLocalStorage} from 'node:async_hooks';
import {createHash,randomBytes,randomUUID,scrypt,timingSafeEqual,createHmac,createCipheriv,createDecipheriv,X509Certificate,createPrivateKey} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {promisify} from 'node:util';
import {openDatabase,atomic} from './db.js';
import {startIndices} from './indices.js';
import {services,listed as catalog,retired,getService,evaluate,amount} from './services.js';
import {pitch,cases,site} from './marketing.js';
import {CONSUMO,ENVIO,VUELO} from './reclamos.js';
import {matchesPayment,mp,validSignature} from './payments.js';
import {sources} from './sources.js';
import {pdf} from './pdf.js';

const env=process.env;
const origin=new URL(env.PUBLIC_ORIGIN||'http://localhost:3000').origin;
const secure=origin.startsWith('https:');
const live=env.MP_MODE==='live';
const token=env.MP_ACCESS_TOKEN;
const mode=live?'live':'test';
const adminEmail=env.ADMIN_EMAIL?.toLowerCase();
const release=env.RELEASE_FILE?JSON.parse(readFileSync(env.RELEASE_FILE,'utf8')):{};
const legacyDbPath='data/resolveya.sqlite';
const dbPath=env.DB_PATH||(existsSync(legacyDbPath)?legacyDbPath:'data/gestion-clara.sqlite');
if(env.DATA_KEY&&!/^[a-f0-9]{64}$/i.test(env.DATA_KEY)) throw Error('DATA_KEY debe contener 64 caracteres hexadecimales');
const key=env.DATA_KEY?Buffer.from(env.DATA_KEY,'hex'):null;
const retention=Number(env.RETENTION_DAYS||0);
if(env.RETENTION_DAYS&&!(Number.isInteger(retention)&&retention>=30)) throw Error('RETENTION_DAYS debe ser un entero de 30 o más.');
// La política de privacidad promete borrar el contenido de los informes: en modo comercial la depuración es obligatoria.
if(env.MP_MODE==='live'&&!retention) throw Error('MP_MODE=live exige RETENTION_DAYS (la política vigente promete 365).');
if(live&&(!secure||!key||!token||!env.MP_WEBHOOK_SECRET||!env.MP_COLLECTOR_ID||!release.policyVersion||!release.terms||!release.privacy||!release.business||!release.support||!env.RESEND_KEY||!env.MAIL_FROM)) throw Error('Configuración comercial incompleta. Consultá README.md.');
if(dbPath!==':memory:') mkdirSync(dirname(dbPath),{recursive:true,mode:0o700});
process.umask(0o077);
const db=openDatabase(dbPath);
db.exec(`CREATE TABLE IF NOT EXISTS deliveries(order_id TEXT PRIMARY KEY REFERENCES orders(id),attempts INTEGER DEFAULT 0,next INTEGER DEFAULT 0,state TEXT DEFAULT 'pending');`);
const sql=(query,...args)=>db.prepare(query).run(...args);
const one=(query,...args)=>db.prepare(query).get(...args);
const all=(query,...args)=>db.prepare(query).all(...args);
const time=()=>new Date().toISOString();
const hash=text=>createHash('sha256').update(text).digest('hex');
const adapt=promisify(scrypt);
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const ars=cents=>new Intl.NumberFormat('es-AR',{style:'currency',currency:'ARS'}).format(cents/100);
const pathFor=s=>'/servicios/'+s.slug;
const policy=release.policyVersion||'local-v1';
const failures=new Map();
const statuses={pending:'Pendiente de pago',ready:'Informe disponible',refunded:'Devuelto',disputed:'Pago en revisión'};
// Precio de lista: el de release.json, salvo que el administrador lo haya cambiado desde el panel.
// La aprobación del motor (versión) sigue saliendo de release.json: el panel cambia el precio, no habilita servicios.
// Versión de los recursos estáticos: cambia con su contenido, así el navegador no usa un CSS o JS viejo tras un despliegue.
const ASSET_V=createHash('sha256').update(readFileSync(new URL('./public/style.css',import.meta.url))).update(readFileSync(new URL('./public/site.js',import.meta.url))).digest('hex').slice(0,10);
const validCents=c=>Number.isSafeInteger(c)&&c>=100&&c<=100000000;
const price=s=>{
  const entry=release.products?.[s.slug];
  if(!s.sellable||!token||!env.MP_COLLECTOR_ID||!env.MP_WEBHOOK_SECRET||!secure||!key) return 0;
  if(!validCents(entry?.cents)) return 0;
  if(live&&(entry.version!==s.version||!entry.approval||!entry.approvedBy)) return 0;
  const override=db.prepare('SELECT cents FROM price_overrides WHERE slug=?').get(s.slug)?.cents;
  return validCents(override)?override:entry.cents;
};
// Cupón válido para un servicio: activo, sin vencer y con usos disponibles. Devuelve el registro o null.
const couponFor=(code,slug)=>{
  const c=db.prepare('SELECT * FROM coupons WHERE code=?').get(String(code||'').trim().toUpperCase());
  if(!c||!c.active||(c.slug&&c.slug!==slug)||(c.expires&&c.expires<new Date().toISOString().slice(0,10))||(c.max_uses!=null&&c.used>=c.max_uses)) return null;
  return c;
};
const discounted=(cents,c)=>Math.max(100,Math.round(cents*(100-c.pct)/100));
// Un servicio pago sin precio habilitado (credenciales o aprobación faltantes) no se muestra: nunca se entrega gratis.
const isReclamo=s=>['consumo-defensa','envio-reclamo','vuelo-reclamo'].includes(s?.slug);
const shown=()=>catalog.filter(s=>!s.sellable||price(s));
const vidriera=()=>(site.vidriera||[]).map(getService).filter(s=>s&&shown().includes(s));
// Canal de llegada (primer contacto): utm_source o el sitio de origen. Cookie propia de 30 días, sin datos personales.
const reqStore=new AsyncLocalStorage();
// Sal diaria de la sesión: deriva de la clave de datos (o de una aleatoria por proceso) y cambia cada día: no se puede seguir a nadie entre días.
const processSalt=randomBytes(32);
const sessionSalt=()=>createHash('sha256').update(key||processSalt).update(new Date().toISOString().slice(0,10)).digest();
const channelNow=()=>reqStore.getStore()?.channel||'directo';
// Clic de Google Ads (gclid): cookie propia de 90 días, se guarda con la compra y se informa a Google Ads
// solo con fecha e importe (sin correo ni datos del informe) para medir qué anuncios venden. Ver /privacidad.
const GCLID=/^[A-Za-z0-9_-]{10,200}$/;
const gclidNow=()=>reqStore.getStore()?.gclid||null;
const adsFeedToken=()=>key?createHmac('sha256',key).update('ads-conversions-feed').digest('hex').slice(0,32):null;
const CHANNELS=[[/(^|\.)google\./,'google'],[/(^|\.)bing\.com$/,'bing'],[/instagram\.com$/,'instagram'],[/(facebook\.com|fb\.com|fb\.me)$/,'facebook'],[/(chatgpt\.com|openai\.com)$/,'chatgpt'],[/duckduckgo\.com$/,'duckduckgo'],[/(t\.co|twitter\.com|x\.com)$/,'x'],[/linkedin\.com$/,'linkedin'],[/(wa\.me|whatsapp\.com)$/,'whatsapp']];
function channelFor(req,url){
  const cookie=(req.headers.cookie||'').match(/(?:^|;\s*)cc_src=([a-z0-9_-]{1,30})/)?.[1];
  const utm=(url.searchParams.get('utm_source')||'').toLowerCase().replace(/[^a-z0-9_-]/g,'').slice(0,30);
  if(utm) return {channel:utm,set:utm!==cookie};
  if(cookie) return {channel:cookie,set:false};
  let host='';try{host=new URL(req.headers.referer||'').host.toLowerCase();}catch{}
  if(!host||host===new URL(origin).host) return {channel:'directo',set:false};
  const hit=CHANNELS.find(([re])=>re.test(host));
  const ch=hit?hit[1]:host.replace(/^www\./,'').split('.').slice(0,-1).join('-').replace(/[^a-z0-9_-]/g,'').slice(0,30)||'otro';
  return {channel:ch,set:true};
}
// Medición: cada evento lleva la sesión (sin cookie: hash diario de IP y navegador, la IP no se guarda) y si es tráfico interno.
// Una vista previa sin inicio de formulario en la misma sesión registra antes el inicio (el aviso del navegador puede no llegar:
// formulario autocompletado, "Editar los datos" o un bloqueador), así el embudo respeta el orden.
const sessionNow=()=>reqStore.getStore()?.session||null;
const internalNow=()=>reqStore.getStore()?.internal?1:0;
// Robots y rastreadores (buscadores, previsualizadores, monitores, scripts): no cuentan en las métricas.
const BOT_UA=/bot|crawl|spider|slurp|preview|fetch|monitor|scan|curl|wget|python|go-http|java\/|okhttp|axios|node|headless|lighthouse|pingdom|uptime|facebookexternalhit|whatsapp|telegram|discord|semrush|ahrefs|mj12|dataprovider|bytespider|gptbot|claudebot|perplexity|ccbot/i;
const botNow=()=>!!reqStore.getStore()?.bot;
const event=(kind,slug,id=randomUUID(),source=null,channel=channelNow(),internal=internalNow(),session=sessionNow())=>{
  if(botNow()&&['view_item','start_form','preview','preview_falta','cta_click'].includes(kind)) return;
  if(kind==='preview'&&session&&!one("SELECT 1 FROM events WHERE session=? AND slug=? AND kind='start_form'",session,slug)) sql('INSERT OR IGNORE INTO events(id,kind,slug,created,source,channel,session,internal) VALUES (?,?,?,?,?,?,?,?)',randomUUID(),'start_form',slug,time(),source,channel||'directo',session,internal);
  return sql('INSERT OR IGNORE INTO events(id,kind,slug,created,source,channel,session,internal) VALUES (?,?,?,?,?,?,?,?)',id,kind,slug,time(),source,channel||'directo',session,internal);
};
// Correos internos (Felipe, equipo y soporte): sus pedidos no cuentan en las métricas. Gmail ignora puntos y "+algo".
const INTERNAL_EMAILS=['avacchiani@gmail.com','somos.bruck@gmail.com','soporte@categoriaclara.com.ar','yamilacravero@hotmail.com',...String(env.INTERNAL_EMAILS||'').split(',')].map(e=>e.trim().toLowerCase()).filter(Boolean);
const normEmail=e=>{const [u,d]=String(e).toLowerCase().split('@');return d==='gmail.com'?u.split('+')[0].replace(/\./g,'')+'@'+d:String(e).toLowerCase();};
const isInternalEmail=e=>/^felipevacchiani[^@]*@gmail\.com$/.test(normEmail(e))||INTERNAL_EMAILS.some(x=>normEmail(x)===normEmail(e));
// Al arrancar: pedidos ya existentes de correos internos quedan marcados (y sus inicios de pago y compras dejan de contar).
for(const o of db.prepare('SELECT o.id,u.email FROM orders o JOIN users u ON u.id=o.user_id WHERE o.internal=0').all()) if(isInternalEmail(o.email)){
  db.prepare('UPDATE orders SET internal=1 WHERE id=?').run(o.id);
  db.prepare('UPDATE events SET internal=1 WHERE id IN (?,?,?,?)').run('submit:'+o.id,'checkout:'+o.id,'purchase:'+o.id,'report:'+o.id);
}
// Puentes entre servicios (por ejemplo, del aguinaldo a la liquidación final): se miden como página de entrada propia.
const BRIDGES=['desde-aguinaldo'];
const sourceOf=value=>value==='ficha'||BRIDGES.includes(value)||cases.some(c=>c.path===value)?value:'ficha';
const nextBox=(info,origen)=>info?.next&&shown().some(x=>pathFor(x)===info.next[2])?`<section class="panel note-box bridge"><h2>${esc(info.next[0])}</h2><p>${esc(info.next[1])}</p><a class="button" data-cta="${esc(origen)}" href="${esc(info.next[2])}?origen=desde-${esc(origen)}">${esc(info.next[3])}</a></section>`:'';
function seal(value) {
  if(!key) return Buffer.concat([Buffer.from('0'),Buffer.from(value)]);
  const nonce=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',key,nonce);
  const bytes=Buffer.concat([cipher.update(value),cipher.final()]);
  return Buffer.concat([Buffer.from('1'),nonce,cipher.getAuthTag(),bytes]);
}
function unseal(value) {
  const bytes=Buffer.from(value);
  if(bytes[0]===48&&!live) return bytes.subarray(1);
  if(bytes[0]!==49||!key) throw Error('Datos cifrados sin clave');
  const decipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(1,13));
  decipher.setAuthTag(bytes.subarray(13,29));
  return Buffer.concat([decipher.update(bytes.subarray(29)),decipher.final()]);
}
async function password(value,salt=randomBytes(16).toString('hex')) {
  return salt+':'+(await adapt(value,salt,64)).toString('hex');
}
function identity(req) {
  const raw=req.headers.cookie?.match(/(?:^|;\s*)ry=([a-f0-9]{64})(?:;|$)/)?.[1];
  return raw?one('SELECT users.*,sessions.token FROM sessions JOIN users ON users.id=sessions.user_id WHERE sessions.token=? AND expires>?',hash(raw),Date.now()):null;
}
const cookie=(value,age)=>`ry=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secure?'; Secure':''}`;
const admin=user=>Boolean(user&&one('SELECT 1 FROM admins WHERE user_id=?',user.id));
const link=(href,label)=>`<a class="button" href="${esc(href)}">${esc(label)}</a>`;
const post=(url,inner)=>`<form method="post" action="${esc(url)}">${inner}</form>`;
async function jsonBody(req,max=1048576){
  if(req.headers.origin!==origin||!req.headers['content-type']?.startsWith('application/json')) fail(403,'Solicitud inválida.');
  const chunks=[];let size=0;
  for await(const chunk of req){size+=chunk.length;if(size>max) fail(413,'Demasiados datos de una vez.');chunks.push(chunk);}
  try {return JSON.parse(Buffer.concat(chunks).toString()||'{}');} catch {fail(400,'Datos inválidos.');}
}
const sendJson=(res,data,code=200)=>{res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data));};
const EMAIL=/^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
async function startSession(res,account,days=30){
  const session=randomBytes(32).toString('hex');
  sql('DELETE FROM sessions WHERE expires<=?',Date.now());
  sql('INSERT INTO sessions VALUES (?,?,?)',hash(session),account.id,Date.now()+days*86400000);
  res.setHeader('Set-Cookie',cookie(session,days*86400));
}
async function checkPassword(account,candidatePlain){
  const usable=account&&account.password&&account.password!=='!';
  const stored=usable?account.password:'0'.repeat(32)+':'+'0'.repeat(128);
  const candidate=await password(String(candidatePlain||'').slice(0,128),stored.split(':')[0]);
  return usable&&stored.length===candidate.length&&timingSafeEqual(Buffer.from(stored),Buffer.from(candidate));
}
async function sendAccountLink(account,purpose){
  const raw=randomBytes(32).toString('hex');
  sql('DELETE FROM account_tokens WHERE expires<=? OR (user_id=? AND purpose=?)',Date.now(),account.id,purpose);
  sql('INSERT INTO account_tokens VALUES (?,?,?,?)',hash(raw),account.id,purpose,Date.now()+(purpose==='reset'?3600000:7*86400000));
  const url=`${origin}/cuenta/${purpose==='reset'?'restablecer':'verificar'}?t=${raw}`;
  const [subject,text]=purpose==='reset'
    ?['Restablecer tu contraseña · Categoría Clara','Pediste cambiar la contraseña de tu cuenta de Categoría Clara. Entrá a este enlace dentro de la próxima hora. Si no fuiste vos, ignorá este correo: tu contraseña no cambia.']
    :['Confirmá tu correo · Categoría Clara','Bienvenido a Categoría Clara. Confirmá tu correo entrando a este enlace (vale 7 días). Así podés recuperar tu cuenta si olvidás la contraseña.'];
  try {await mailLink(account.email,subject,text,url);} catch {console.error('Error al enviar correo de cuenta');}
}
function takeToken(raw,purpose,consume=true){
  if(!/^[a-f0-9]{64}$/.test(String(raw||''))) return null;
  const row=one('SELECT * FROM account_tokens WHERE digest=? AND purpose=? AND expires>?',hash(raw),purpose,Date.now());
  if(row&&consume) sql('DELETE FROM account_tokens WHERE digest=?',row.digest);
  return row?one('SELECT * FROM users WHERE id=?',row.user_id):null;
}
// El portal exige haber probado el control del correo: una contraseña creada sin verificar no abre comprobantes.
// Acceso al portal: lo da MonotributoCheck (sin vencimiento, como se ofreció) o Mi facturación (12 meses desde la compra).
// Una compra devuelta no da acceso.
const PORTAL_DAYS=365;
const portalUntil=account=>{
  if(!account) return null;
  if(admin(account)) return 'siempre';
  const paid="approved_payment IS NOT NULL AND state NOT IN ('refunded','charged_back') AND user_id=?";
  if(one(`SELECT 1 FROM orders WHERE slug='monotributocheck' AND ${paid}`,account.id)) return 'siempre';
  const last=one(`SELECT created FROM orders WHERE slug='mi-facturacion' AND ${paid} ORDER BY created DESC LIMIT 1`,account.id);
  if(!last) return null;
  const until=new Date(Date.parse(last.created)+PORTAL_DAYS*86400000).toISOString().slice(0,10);
  return until>=today()?until:null;
};
const hasPortal=account=>Boolean(account&&(admin(account)||(verified(account)&&portalUntil(account))));
function portalInvite(order){
  const owner=one('SELECT email,password FROM users WHERE id=?',order.user_id);
  if(!owner) return '';
  const active=owner.password!=='!';
  return `<div class="portal-invite"><h2>Tu portal para gestionar el Monotributo</h2><p>Con tu compra tenés acceso a <b>Mi facturación</b>: cargá tus facturas durante el año y seguí en tiempo real tu categoría y cuánto te falta para el tope.</p><a class="button" href="/mi-facturacion?email=${encodeURIComponent(owner.email)}#${active?'ingresar':'crear'}">${active?'Ir a mi portal':'Activar mi portal'}</a></div>`;
}
const verified=account=>Boolean(one('SELECT 1 FROM verified_emails WHERE user_id=?',account.id));
function portalData(account){
  const perfil=one('SELECT actividad,categoria FROM portal_profiles WHERE user_id=?',account.id)||{actividad:'servicios',categoria:''};
  const facturas=all('SELECT id,fecha,tipo,cents,detail FROM invoices WHERE user_id=? ORDER BY fecha DESC,created DESC',account.id).map(r=>{
    let d={};try{d=JSON.parse(unseal(r.detail).toString());}catch{}
    return {id:r.id,fecha:r.fecha,tipo:r.tipo,monto:r.cents/100,numero:d.numero||'',cliente:d.cliente||''};
  });
  return {email:account.email,perfil,facturas};
}
const ISO=/^\d{4}-\d{2}-\d{2}$/;
function cleanInvoice(f){
  const fecha=String(f?.fecha||'');
  const cents=Math.round(Number(f?.monto)*100);
  if(!ISO.test(fecha)||!Number.isFinite(Date.parse(fecha))||fecha<'2015-01-01'||fecha>'2100-01-01') return null;
  if(!Number.isSafeInteger(cents)||cents<=0||cents>100000000000) return null;
  return {fecha,tipo:f.tipo==='NC'?'NC':'F',cents,numero:String(f.numero||'').slice(0,40),cliente:String(f.cliente||'').slice(0,80),key:f.key?String(f.key).slice(0,200):null};
}

const button=label=>`<button type="submit">${esc(label)}</button>`;
function page(res, title, body, {user,docTitle,status=200,canonical,description='Calculá tu categoría del Monotributo, sabé si te tenés que recategorizar y llevá tu facturación al día. Tabla oficial de ARCA.',jsonld}={}) {
  res.writeHead(status,{'Content-Type':'text/html; charset=utf-8','Cache-Control':canonical&&!user?'public, max-age=60':'private, no-store','Vary':'Cookie'});
  res.end(`<!doctype html><html lang="es-AR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="theme-color" content="#16181d"><link rel="icon" href="/favicon.ico" sizes="any"><link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><link rel="manifest" href="/manifest.webmanifest"><title>${esc(docTitle||title)} · Categoría Clara</title><meta name="description" content="${esc(description)}">${canonical?`<link rel="canonical" href="${esc(origin+canonical)}"><meta property="og:title" content="${esc(title+' · Categoría Clara')}"><meta property="og:description" content="${esc(description)}"><meta property="og:url" content="${esc(origin+canonical)}"><meta property="og:type" content="website"><meta property="og:locale" content="es_AR"><meta property="og:site_name" content="Categoría Clara"><meta property="og:image" content="${esc(origin)}/og.png"><meta name="twitter:card" content="summary_large_image">${jsonld?`<script type="application/ld+json">${JSON.stringify(jsonld).replace(/</g,'\\u003c')}</script>`:''}`:'<meta name="robots" content="noindex,nofollow">'}<link rel="stylesheet" href="/style.css?v=${ASSET_V}"><script defer src="/site.js?v=${ASSET_V}"></script></head>
  <body><header><nav aria-label="Principal"><a class="brand" href="/">Categoría <b>Clara</b></a>${user&&user.password!=='!'?'<a href="/mi-facturacion">Mi facturación</a>':''}<a href="/#servicios">Servicios</a><a href="/guias">Guías</a><a href="/arrepentimiento">Botón de arrepentimiento</a><a href="/mis-reclamos">Mis informes</a>${admin(user)?'<a href="/admin">Administración</a>':''}${user&&user.password!=='!'?'':'<a class="nav-cta" href="/mi-facturacion">Ingresar</a>'}</nav></header>
  <main>${body}</main><footer><span>Categoría Clara</span><a href="/guias">Guías</a><a href="/terminos">Términos</a><a href="/privacidad">Privacidad</a><button type="button" class="linkish" data-cookies hidden>Cookies</button>${release.support?`<a href="mailto:${esc(release.support)}">Soporte</a>`:''}</footer></body></html>`);
}
function plain(res,code,message,type='text/plain; charset=utf-8') {
  res.writeHead(code,{'Content-Type':type}); res.end(message);
}
function redirect(res,location) {res.writeHead(303,{Location:location,'Cache-Control':'no-store'});res.end();}
function fail(status,message) {throw Object.assign(Error(message),{status});}
async function form(req) {
  if(req.headers.origin!==origin || !req.headers['content-type']?.startsWith('application/x-www-form-urlencoded')) fail(403,'Solicitud de formulario inválida.');
  const chunks=[];let size=0;
  for await(const chunk of req) {size+=chunk.length;if(size>16384) fail(413,'Formulario demasiado extenso.');chunks.push(chunk);}
  return Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString()));
}
function limit(req,route,max) {
  const address=env.TRUST_PROXY==='1'?req.headers['x-real-ip']||req.socket.remoteAddress:req.socket.remoteAddress;
  const id=route+':'+address;
  const now=Date.now();
  const row=failures.get(id)??{reset:0,hits:0};
  if(row.reset<now){row.hits=0;row.reset=now+600000;}
  row.hits++;
  failures.set(id,row);
  if(row.hits>max) fail(429,'Demasiados intentos. Probá más tarde.');
}
setInterval(()=>{for(const [id,row] of failures) if(row.reset<Date.now()) failures.delete(id);},600000).unref();
const resultLines=(service,lines,id)=>[
  `Servicio: ${service.name} · Motor ${service.version}`,
  `Referencia: ${id} · ${time().slice(0,10)} UTC`,
  'Informe privado basado en datos ingresados por el cliente.',
  service.description,'',...lines
];
function acceptPayment(payment, order) {
  atomic(db,()=>{
    const current=one('SELECT * FROM orders WHERE id=?',order.id);
    const paymentId=String(payment.id);
    const old=one('SELECT * FROM payments WHERE id=?',paymentId);
    if(old&&old.order_id!==order.id) return;
    if(old&&['refunded','charged_back'].includes(old.status)&&payment.status==='approved') return;
    sql('INSERT INTO payments VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status',paymentId,order.id,payment.status);
    const partial=Number(payment.transaction_amount_refunded||0)>0;
    if(payment.status==='approved'&&!partial&&current.state==='pending'&&!current.purged_at){
      const {title,lines}=JSON.parse(unseal(current.result));
      const report=pdf(title,lines);
      sql('INSERT INTO reports VALUES (?,?,?)',order.id,seal(report),time());
      sql("UPDATE orders SET state='ready', approved_payment=? WHERE id=?",paymentId,order.id);
      claimOrder(current,payment.payer?.email);
      sql('INSERT INTO deliveries(order_id) VALUES (?)',order.id);
      if(arcaReady()&&live&&!current.internal&&!current.test) sql('INSERT OR IGNORE INTO arca_invoices(order_id,created) VALUES (?,?)',order.id,time());
      const original=one("SELECT session FROM events WHERE id IN (?,?) AND session IS NOT NULL ORDER BY CASE kind WHEN 'checkout_submit' THEN 0 ELSE 1 END LIMIT 1",'submit:'+order.id,'checkout:'+order.id)?.session??null;
      event('purchase',order.slug,'purchase:'+order.id,order.source,order.channel,order.internal||order.test?1:0,original);
      if(current.coupon) sql('UPDATE coupons SET used=used+1 WHERE code=?',current.coupon);
      event('report_delivered',order.slug,'report:'+order.id,order.source,order.channel,order.internal||order.test?1:0,original);
    }
    const next=payment.status==='refunded'?'refunded':
      partial||['charged_back','in_mediation'].includes(payment.status)?'disputed':null;
    if(!next&&payment.status==='approved'&&current.state==='disputed'&&current.approved_payment===paymentId){
      sql("UPDATE orders SET state='ready' WHERE id=?",order.id);
      sql("UPDATE deliveries SET state='pending' WHERE order_id=? AND state='held'",order.id);
    }
    if(next&&current.approved_payment===paymentId&&current.state!==next){
      sql('UPDATE orders SET state=? WHERE id=?',next,order.id);
      sql("UPDATE deliveries SET state='held' WHERE order_id=? AND state!='sent'",order.id);
      event(next,order.slug,next+':'+order.id);
    }
  });
}
async function reconcile(paymentId) {
  if(!/^\d{1,24}$/.test(paymentId)||!token||!env.MP_COLLECTOR_ID) throw Error('Configuración o ID inválido');
  const payment=await mp(token,'/v1/payments/'+paymentId);
  if(String(payment.id)!==paymentId) throw Error('Referencia inválida');
  const order=one('SELECT * FROM orders WHERE id=?',String(payment.external_reference));
  if(!order||order.mode!==mode||!matchesPayment(payment,order,env.MP_COLLECTOR_ID,live)) return false;
  acceptPayment(payment,order);
  return true;
}
// Consulta activa a Mercado Pago: no depender solo del webhook.
const lastSync=new Map();
async function syncOrder(order){
  if(!order||order.state!=='pending'||order.mode!==mode||!token) return false;
  const now=Date.now();
  if((lastSync.get(order.id)||0)>now-15000) return false;
  lastSync.set(order.id,now);
  const found=await mp(token,'/v1/payments/search?external_reference='+encodeURIComponent(order.id)+'&sort=date_created&criteria=desc');
  let changed=false;
  for(const p of (found.results||[]).slice(0,10)) if(await reconcile(String(p.id)).catch(()=>false)) changed=true;
  return changed;
}
async function sweepPending(){
  const since=new Date(Date.now()-3*86400000).toISOString();
  for(const order of all("SELECT * FROM orders WHERE state='pending' AND mode=? AND created>? ORDER BY created DESC LIMIT 50",mode,since))
    await syncOrder(order).catch(()=>console.error('Error al consultar un pago pendiente'));
}
function sendMail(to,subject,text,id,replyTo) {
  const headers={Authorization:'Bearer '+env.RESEND_KEY,'Content-Type':'application/json'};
  if(id) headers['Idempotency-Key']=id;
  return fetch('https://api.resend.com/emails',{method:'POST',signal:AbortSignal.timeout(10000),redirect:'error',headers,
    body:JSON.stringify({from:env.MAIL_FROM,to:[to],subject,text,...(replyTo?{reply_to:replyTo}:{})})});
}
async function mailLink(to,subject,text,url,id) {
  if(env.RESEND_KEY&&env.MAIL_FROM){
    const response=await sendMail(to,subject,text+'\n\n'+url,id);
    if(!response.ok) throw Error('mail '+response.status);
    return;
  }
  if(live) throw Error('Correo no configurado');
  console.log(`[desarrollo] ${subject}: ${url}`);
}
function purge() {
  if(!retention) return 0;
  const cutoff=new Date(Date.now()-retention*86400000).toISOString();
  sql('UPDATE orders SET gclid=NULL WHERE gclid IS NOT NULL AND created<?',new Date(Date.now()-90*86400000).toISOString());
  const old=all('SELECT id FROM orders WHERE created<? AND purged_at IS NULL',cutoff);
  for(const {id} of old) atomic(db,()=>{
    sql('DELETE FROM reports WHERE order_id=?',id);
    sql('UPDATE orders SET result=?, purged_at=? WHERE id=?',seal(JSON.stringify({title:'',lines:[]})),time(),id);
  });
  return old.length;
}
const CATALOGS={'consumo-defensa':CONSUMO,'envio-reclamo':ENVIO,'vuelo-reclamo':VUELO};
let delivering=false;
async function deliver() {
  if(delivering||!env.RESEND_KEY||!env.MAIL_FROM) return;
  delivering=true;
  try {
    const job=one(`SELECT d.*,u.email,o.access_sealed FROM deliveries d JOIN orders o ON o.id=d.order_id JOIN users u ON u.id=o.user_id WHERE d.state='pending' AND d.next<=? AND o.state='ready' AND o.mode='live' ORDER BY d.next LIMIT 1`,Date.now());
    if(!job) return;
    if(isGuest(job.email)){sql("UPDATE deliveries SET state='sin_correo' WHERE order_id=?",job.order_id);return;}
    try {
      const response=await sendMail(job.email,'Tu informe de Categoría Clara está listo',
        'Tu informe está listo. Descargalo desde este enlace privado (no lo compartas): '+origin+'/p/'+unseal(job.access_sealed).toString()+'\n\nCon tu compra también tenés acceso a Mi facturación, el portal para gestionar tu Monotributo durante el año. Activalo creando tu contraseña con este mismo correo: '+origin+'/mi-facturacion?email='+encodeURIComponent(job.email)+'#crear','report-'+job.order_id);
      if(!response.ok) throw Error('mail '+response.status);
      sql("UPDATE deliveries SET state='sent' WHERE order_id=?",job.order_id);
    } catch {
      sql("UPDATE deliveries SET attempts=attempts+1, next=?, state=CASE WHEN attempts>=4 THEN 'failed' ELSE state END WHERE order_id=?",Date.now()+60000*2**job.attempts,job.order_id);
    }
  } finally {delivering=false;}
}
setInterval(()=>deliver().catch(()=>console.error('Error en cola de correo')),15000).unref();
const INDEXNOW_KEY='e1199d0c7bb97c888b899f433ad9bf21';
async function pingIndexNow(){
  if(env.INDEX_PUBLIC!=='1'||env.NODE_ENV==='test') return;
  const urls=['/','/guias',...shown().map(pathFor),...visibleCases().map(caseUrl)].map(p=>origin+p);
  const marker=dbPath===':memory:'?null:join(dirname(dbPath),'indexnow-'+hash(urls.join(' ')).slice(0,12));
  if(marker&&existsSync(marker)) return;
  const host=new URL(origin).host;
  const r=await fetch('https://api.indexnow.org/indexnow',{method:'POST',headers:{'Content-Type':'application/json; charset=utf-8'},body:JSON.stringify({host,key:INDEXNOW_KEY,keyLocation:origin+'/'+INDEXNOW_KEY+'.txt',urlList:urls}),signal:AbortSignal.timeout(20000)});
  console.log('IndexNow',r.status,urls.length,'URLs');
  if(marker&&r.status<300) writeFileSync(marker,new Date().toISOString());
}
if(!process.argv[2]&&env.NODE_ENV!=='test') setTimeout(()=>pingIndexNow().catch(e=>console.error('IndexNow:',e.message)),30000).unref();
if(!process.argv[2]&&env.NODE_ENV!=='test') startIndices(dbPath===':memory:'?null:join(dirname(dbPath),'indices.json')).catch(()=>{});
if(!process.argv[2]&&env.NODE_ENV!=='test') setInterval(()=>sweepPending().catch(()=>console.error('Error en el barrido de pagos')),120000).unref();
// Factura C automática con ARCA. Se activa con ARCA_CUIT, ARCA_PTO_VTA (punto de venta «Web Services») y el certificado cargado
// desde el panel. La clave privada se genera acá, se guarda cifrada con DATA_KEY y nunca sale del servidor.
// Solo se facturan las ventas aprobadas después de activarla (las anteriores se facturaron a mano).
db.exec('CREATE TABLE IF NOT EXISTS arca_config(k TEXT PRIMARY KEY,v BLOB NOT NULL)');
db.exec("CREATE TABLE IF NOT EXISTS arca_invoices(order_id TEXT PRIMARY KEY,state TEXT NOT NULL DEFAULT 'pending',nro INTEGER,cae TEXT,vto TEXT,fecha TEXT,attempts INTEGER NOT NULL DEFAULT 0,next INTEGER NOT NULL DEFAULT 0,error TEXT,created TEXT NOT NULL)");
const arcaEnv=env.ARCA_ENV==='prod'?'prod':'homo';
const arcaGet=k=>{const r=one('SELECT v FROM arca_config WHERE k=?',k);return r?unseal(r.v).toString():null;};
const arcaSet=(k,v)=>sql('INSERT INTO arca_config VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v',k,seal(v));
const arcaKey=()=>{let k=arcaGet('key');if(!k){k=arca.newKey();arcaSet('key',k);}return k;};
const arcaReady=()=>Boolean(key&&env.ARCA_CUIT&&env.ARCA_PTO_VTA&&arcaGet('cert'));
const arcaTicket=()=>arca.ticket({cert:arcaGet('cert'),key:arcaKey(),env:arcaEnv,cache:{get:()=>{const t=arcaGet('ticket:'+arcaEnv);return t&&JSON.parse(t);},set:t=>arcaSet('ticket:'+arcaEnv,JSON.stringify(t))}});
let invoicing=false;
async function invoiceNext(){
  if(invoicing||!arcaReady()) return;
  invoicing=true;
  try {
    const job=one("SELECT i.*,o.cents,o.state ostate FROM arca_invoices i JOIN orders o ON o.id=i.order_id WHERE i.state='pending' AND i.next<=? ORDER BY i.created LIMIT 1",Date.now());
    if(!job) return;
    if(job.ostate==='refunded'){sql("UPDATE arca_invoices SET state='skipped',error='Devuelta antes de facturar' WHERE order_id=?",job.order_id);return;}
    try {
      const f=await arca.facturaC({t:await arcaTicket(),cuit:env.ARCA_CUIT,ptoVta:Number(env.ARCA_PTO_VTA),env:arcaEnv,total:job.cents/100});
      sql("UPDATE arca_invoices SET state='ok',nro=?,cae=?,vto=?,fecha=?,error=NULL WHERE order_id=?",f.nro,f.cae,f.vto,f.fecha,job.order_id);
    } catch(error){
      sql("UPDATE arca_invoices SET attempts=attempts+1,next=?,error=?,state=CASE WHEN attempts>=7 THEN 'failed' ELSE state END WHERE order_id=?",Date.now()+60000*2**Math.min(job.attempts,8),String(error.message).slice(0,300),job.order_id);
    }
  } finally {invoicing=false;}
}
if(!process.argv[2]&&env.NODE_ENV!=='test') setInterval(()=>invoiceNext().catch(()=>console.error('Error en la facturación ARCA')),60000).unref();
const arcaPanel=()=>{
  if(!key) return '<h2>Factura electrónica (ARCA)</h2><p>Requiere DATA_KEY.</p>';
  const cert=arcaGet('cert');let info=null;try{info=cert&&arca.certInfo(cert);}catch{}
  const rows=all('SELECT i.*,o.cents,o.state ostate,u.email FROM arca_invoices i JOIN orders o ON o.id=i.order_id JOIN users u ON u.id=o.user_id ORDER BY i.created DESC LIMIT 20');
  return `<h2>Factura electrónica (ARCA)</h2><p>Ambiente: <b>${arcaEnv==='prod'?'producción':'homologación (pruebas)'}</b> · CUIT: ${esc(env.ARCA_CUIT||'falta ARCA_CUIT')} · Punto de venta: ${esc(env.ARCA_PTO_VTA||'falta ARCA_PTO_VTA')} · Certificado: ${info?'vence '+esc(info.validTo):'no cargado'} · Estado: <b>${arcaReady()?'activa':'inactiva'}</b></p>
    <p class="small">1. <a href="/admin/arca.csr">Descargá el pedido de certificado (CSR)</a> y subilo en ARCA → Administrador de Certificados Digitales. 2. Pegá acá el certificado que te devuelve ARCA.</p>
    ${post('/admin/arca/certificado','<label>Certificado de ARCA (.crt, texto que empieza con -----BEGIN CERTIFICATE-----)<textarea name="cert" required></textarea></label>'+button('Guardar certificado'))}
    ${arcaReady()?post('/admin/arca/probar',button('Probar conexión con ARCA')):''}
    ${table(['Pedido','Correo','Importe','Estado','Comprobante','CAE','Error'],rows.map(r=>[esc(r.order_id.slice(0,8)),esc(r.email),ars(r.cents),esc(r.state==='ok'&&r.ostate==='refunded'?'Devuelta: hacé la nota de crédito C':r.state),r.nro?`C ${String(env.ARCA_PTO_VTA).padStart(5,'0')}-${String(r.nro).padStart(8,'0')}`:'—',esc(r.cae||'—'),esc(r.error||'')]))}`;
};
// «¿Todavía no cobraste?»: la persona deja su correo, recibe gratis la lista de conceptos para revisar el recibo y,
// 3 días después, un único recordatorio con su resultado guardado. Datos cifrados, borrados a los 30 días, baja en cada correo.
db.exec('CREATE TABLE IF NOT EXISTS recibo_leads(id TEXT PRIMARY KEY,email TEXT NOT NULL,slug TEXT NOT NULL,data BLOB NOT NULL,created TEXT NOT NULL,token TEXT UNIQUE NOT NULL,first_sent INTEGER NOT NULL DEFAULT 0,second_sent INTEGER NOT NULL DEFAULT 0,unsub INTEGER NOT NULL DEFAULT 0)');
const conceptosDe=lines=>lines.slice(0,lines.findIndex(l=>l.startsWith('- Total bruto'))).filter(l=>l.startsWith('- ')&&/: \$/.test(l)).map(l=>l.slice(2,l.indexOf(':')).replace(/^SAC /,'Aguinaldo ').replace(/ \(art\. \d+\)$/,''));
const reciboMail1=(lines,token)=>`Hola. Esta es la lista de lo que tiene que figurar en el recibo de tu liquidación final, según los datos que cargaste en Categoría Clara:

${conceptosDe(lines).map(c=>'- '+c).join('\n')}

Cuando te den el recibo, revisá:
- Que esté cada uno de esos conceptos. El SAC sobre vacaciones no gozadas es un criterio discutido. Verificá su aplicación en tu caso.
- Que te paguen dentro de los 4 días hábiles desde el egreso.
- Que te entreguen los certificados de trabajo dentro de los 45 días hábiles para egresos desde el 6/3/2026 (art. 80 LCT).

Guardamos tu cálculo por 30 días. Cuando cobres, ingresá solo el importe recibido y comparalo gratis con la estimación. El detalle por concepto y el comparador por rubro cuestan ${ars(price(getService('liquidacion-final')))} en un único pago. El enlace es privado, no lo compartas:
${origin}/retomar/${token}

Categoría Clara · soporte@categoriaclara.com.ar
No querés más correos: ${origin}/baja/${token}`;
const reciboMail2=token=>`Hola. Hace unos días calculaste tu liquidación final en Categoría Clara. ¿Ya te pagaron?

Ingresá el total que recibiste para compararlo gratis con tu estimación. No hace falta volver a cargar las fechas ni el sueldo. Este enlace es privado y vence a los 30 días de guardar tu cálculo:
${origin}/retomar/${token}

Este es el último correo que te mandamos por esta consulta.

Categoría Clara · soporte@categoriaclara.com.ar
No querés más correos: ${origin}/baja/${token}`;
// En 1.3.0 se guardaba el importe, pero no la respuesta. Un campo vacío
// no permite distinguir un SAC impago de uno ya abonado.
function datosRecibo(lead){
  const v=JSON.parse(unseal(lead.data).toString());
  const importe=String(v.sacPagado??'').trim();
  // Un 0 guardado tampoco lo aclara: se vuelve a preguntar.
  if(v.sacCobrado!=='no' && importe && amount(importe)===0){ delete v.sacCobrado; delete v.sacPagado; }
  else if(!v.sacCobrado && importe) v.sacCobrado='si';
  return v;
}
async function reciboFollowups(now=Date.now()){
  sql('DELETE FROM recibo_leads WHERE created<?',new Date(now-30*86400000).toISOString());
  if(!env.RESEND_KEY||!env.MAIL_FROM) return 0;
  let sent=0;
  for(const l of all('SELECT * FROM recibo_leads WHERE first_sent=0 AND unsub=0 AND created>? LIMIT 10',new Date(now-86400000).toISOString())){
    try{
      const v=datosRecibo(l);
      const servicio=getService(l.slug);
      // El reintento del primer correo solo usa nombres de rubros, sin comparar ni guardar una respuesta.
      const r=evaluate(v.sacCobrado ? servicio : {...servicio,fields:servicio.fields.filter(f=>f.key!=='sacCobrado')},v);
      if((await sendMail(l.email,'Tu lista para revisar la liquidación final',reciboMail1(r.lines,l.token),'recibo1-'+l.id).catch(()=>null))?.ok){sql('UPDATE recibo_leads SET first_sent=1 WHERE id=?',l.id);sent++;}}catch{}
  }
  for(const l of all(`SELECT l.* FROM recibo_leads l WHERE l.second_sent=0 AND l.unsub=0 AND l.created<=?
      AND NOT EXISTS (SELECT 1 FROM orders o JOIN users u ON u.id=o.user_id WHERE u.email=l.email AND o.slug=l.slug AND o.state IN ('ready','disputed')) LIMIT 20`,new Date(now-3*86400000).toISOString())){
    if((await sendMail(l.email,'¿Ya te pagaron la liquidación final?',reciboMail2(l.token),'recibo2-'+l.id).catch(()=>null))?.ok){sql('UPDATE recibo_leads SET second_sent=1 WHERE id=?',l.id);sent++;}
  }
  return sent;
}
if(!process.argv[2]&&env.NODE_ENV!=='test') setInterval(()=>reciboFollowups().catch(()=>console.error('Error en los correos de recibo')),600000).unref();
// Contacto comercial con estudios contables y abogados laboralistas (mails públicos de sus sitios). Un solo correo por contacto,
// máximo 25 por día, de lunes a viernes de 9 a 19 (Argentina), con baja en cada correo. Cuida la reputación del dominio que
// también entrega los informes.
db.exec("CREATE TABLE IF NOT EXISTS outreach(email TEXT PRIMARY KEY,nombre TEXT,segmento TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'pending',sent_at TEXT,error TEXT,created TEXT NOT NULL)");
const OUTREACH_DIA=25, OUTREACH_DESDE='2026-12-15'; // arranca el martes 15/12 (pedido del titular)
const bajaToken=email=>createHmac('sha256',key||Buffer.from('dev')).update('baja:'+email).digest('hex').slice(0,32);
const outreachMail=(o)=>{
  const saludo=o.nombre?`Hola, equipo de ${o.nombre}:`:'Hola, ¿cómo están?';
  const baja=`Si no quieren recibir más correos nuestros: ${origin}/baja-contacto?e=${encodeURIComponent(o.email)}&t=${bajaToken(o.email)}`;
  if(o.segmento==='abogado') return ['Abogado laboralista recomendado · Categoría Clara',`${saludo}

Les escribimos de Categoría Clara (categoriaclara.com.ar), una calculadora de liquidación final que usan cientos de trabajadores por semana, muchos de ellos recién despedidos.

Estamos abriendo un espacio de «abogado laboralista recomendado» por ciudad, que aparece en el resultado de las personas despedidas, con el nombre del estudio y un botón para escribirles por WhatsApp. Es publicidad a precio fijo, sin comisiones por caso: la persona decide si los contacta.

A los dos primeros estudios de cada ciudad les ofrecemos 30 días gratis, así ven cuántas consultas reciben antes de decidir. Si les interesa, respondan este correo y les contamos cómo sigue.

Categoría Clara
soporte@categoriaclara.com.ar

${baja}`];
  return ['Liquidaciones finales revisadas en 2 minutos · precio para estudios',`${saludo}

Les escribimos de Categoría Clara (categoriaclara.com.ar). Armamos una herramienta para estudios que liquidan sueldos: cargan un caso de despido o renuncia y obtienen el informe de liquidación final con cada concepto, su importe, la fórmula y la base legal (LCT con la Ley 27.802), listo para controlar el recibo o explicárselo al cliente.

Para estudios, cada informe sale 40% menos con el código ESTUDIORF. Pueden ver un ejemplo en ${origin}/estudios

Si manejan muchos casos por mes, respondan este correo y armamos un pack o una factura mensual.

Categoría Clara
soporte@categoriaclara.com.ar

${baja}`];
};
async function outreachNext(now=new Date()){
  if(!env.RESEND_KEY||!env.MAIL_FROM) return 0;
  const ar=new Date(now.getTime()-3*3600000), h=ar.getUTCHours(), d=ar.getUTCDay();
  if(d===0||d===6||h<9||h>=19) return 0;
  const hoy=ar.toISOString().slice(0,10);
  if(hoy<OUTREACH_DESDE) return 0;
  const enviados=one("SELECT COUNT(*) n FROM outreach WHERE state='sent' AND substr(datetime(sent_at,'-3 hours'),1,10)=?",hoy).n;
  if(enviados>=OUTREACH_DIA) return 0;
  const o=one("SELECT * FROM outreach WHERE state='pending' ORDER BY created,rowid LIMIT 1");
  if(!o) return 0;
  const [asunto,texto]=outreachMail(o);
  const r=await sendMail(o.email,asunto,texto,'outreach-'+hash(o.email).slice(0,24),'soporte@categoriaclara.com.ar').catch(e=>({ok:false,statusText:String(e.message)}));
  if(r?.ok) sql("UPDATE outreach SET state='sent',sent_at=? WHERE email=?",time(),o.email);
  else sql("UPDATE outreach SET state='failed',error=? WHERE email=?",String(r?.status||'')+' '+String(r?.statusText||'').slice(0,100),o.email);
  return 1;
}
if(!process.argv[2]&&env.NODE_ENV!=='test') setInterval(()=>outreachNext().catch(()=>console.error('Error en el contacto comercial')),180000).unref();
const outreachPanel=()=>{
  const c=Object.fromEntries(all('SELECT state,COUNT(*) n FROM outreach GROUP BY state').map(r=>[r.state,r.n]));
  const ult=all("SELECT email,segmento,state,sent_at FROM outreach WHERE state!='pending' ORDER BY sent_at DESC LIMIT 15");
  return `<h2>Contacto comercial (estudios y abogados)</h2><p>Pendientes: <b>${c.pending||0}</b> · Enviados: <b>${c.sent||0}</b> · Fallidos: ${c.failed||0} · Bajas: ${c.baja||0}. Se envían hasta ${OUTREACH_DIA} por día, de lunes a viernes de 9 a 19, un solo correo por contacto.</p>
  ${post('/admin/contactos','<label>Contactos (uno por línea: correo;nombre;segmento — segmento «contable» o «abogado»)<textarea name="lista" rows="6" required></textarea></label>'+button('Cargar contactos'))}
  ${table(['Correo','Segmento','Estado','Enviado'],ult.map(r=>[esc(r.email),esc(r.segmento),esc(r.state),esc(r.sent_at||'')]))}`;
};
// Recordatorio único a quien empezó a pagar y no terminó: entre 1 y 24 horas después, una sola vez por pedido.
db.exec('CREATE TABLE IF NOT EXISTS pending_reminders(order_id TEXT PRIMARY KEY,sent TEXT NOT NULL)');
async function remindPending(now=Date.now()){
  if(!env.RESEND_KEY||!env.MAIL_FROM) return 0;
  // Filtrar antes del LIMIT para que los pedidos viejos no bloqueen a los vigentes.
  const versiones=JSON.stringify(Object.fromEntries(services.map(s=>[s.slug,s.version])));
  const rows=all(`SELECT o.*,u.email FROM orders o JOIN users u ON u.id=o.user_id
    JOIN json_each(?) v ON v.key=o.slug AND v.value=o.version
    WHERE o.state='pending' AND o.mode=? AND o.internal=0 AND o.test=0 AND o.purged_at IS NULL AND o.access_sealed IS NOT NULL
      AND o.created<=? AND o.created>? AND NOT EXISTS (SELECT 1 FROM pending_reminders r WHERE r.order_id=o.id)
      AND NOT EXISTS (SELECT 1 FROM orders x WHERE x.user_id=o.user_id AND x.slug=o.slug AND x.state IN ('ready','disputed'))
    ORDER BY o.created LIMIT 20`,versiones,mode,new Date(now-3600000).toISOString(),new Date(now-86400000).toISOString());
  let sent=0;
  for(const o of rows){
    if(o.email===adminEmail||isInternalEmail(o.email)) {sql('INSERT OR IGNORE INTO pending_reminders VALUES (?,?)',o.id,time());continue;}
    const name=getService(o.slug)?.name||'tu informe';
    const response=await sendMail(o.email,'Tu informe de '+name+' te está esperando',
      `Hola. Empezaste a comprar tu informe de ${name} en Categoría Clara, pero el pago no se completó.\n\nSi todavía lo querés, podés terminar el pago desde este enlace privado (no lo compartas):\n${origin}/p/${unseal(o.access_sealed).toString()}\n\nTus datos ya están cargados: no tenés que completar nada de nuevo. Si ya no lo necesitás, ignorá este correo; no te vamos a volver a escribir por esta compra.\n\nCategoría Clara · soporte@categoriaclara.com.ar`,'remind-'+o.id).catch(()=>null);
    if(response?.ok){sql('INSERT OR IGNORE INTO pending_reminders VALUES (?,?)',o.id,time());sent++;}
  }
  return sent;
}
if(!process.argv[2]&&env.NODE_ENV!=='test') setInterval(()=>remindPending().catch(()=>console.error('Error en los recordatorios de pago')),600000).unref();
// Avisos de Mi facturación por correo: 80% y 100% del tope, recategorización y fin del acceso. Cada aviso sale una sola vez.
db.exec('CREATE TABLE IF NOT EXISTS portal_alerts(user_id TEXT NOT NULL,key TEXT NOT NULL,created TEXT NOT NULL,PRIMARY KEY(user_id,key))');
const fmtDay=iso=>iso.split('-').reverse().join('/');
async function runPortalAlerts(now=new Date()){
  const day=now.toISOString().slice(0,10), y=now.getUTCFullYear(), half=`${y}-${now.getUTCMonth()<6?'1':'2'}`;
  const sum=(userId,from,to)=>(one("SELECT COALESCE(SUM(CASE WHEN tipo='NC' THEN -cents ELSE cents END),0) c FROM invoices WHERE user_id=? AND fecha>=? AND fecha<=?",userId,from,to)?.c||0)/100;
  const users=all("SELECT DISTINCT u.id,u.email FROM users u JOIN verified_emails v ON v.user_id=u.id JOIN orders o ON o.user_id=u.id WHERE o.slug IN ('monotributocheck','mi-facturacion') AND o.approved_payment IS NOT NULL");
  let sent=0;
  for(const u of users){
    const until=portalUntil(u);
    if(!until) continue;
    const notify=async(key,subject,text)=>{
      if(!sql('INSERT OR IGNORE INTO portal_alerts VALUES (?,?,?)',u.id,key,now.toISOString()).changes) return;
      try{await mailLink(u.email,subject,text,origin+'/mi-facturacion',`alert:${u.id}:${key}`);sent++;}
      catch{sql('DELETE FROM portal_alerts WHERE user_id=? AND key=?',u.id,key);}
    };
    const perfil=one('SELECT categoria FROM portal_profiles WHERE user_id=?',u.id);
    const c=perfil&&MONO_TABLE.categorias.find(x=>x.cat===perfil.categoria);
    if(c){
      const total=sum(u.id,new Date(now.getTime()-365*86400000).toISOString().slice(0,10),day);
      const money=n=>'$ '+n.toLocaleString('es-AR',{minimumFractionDigits:2,maximumFractionDigits:2});
      if(total>=c.ingresos) await notify(`tope100:${c.cat}:${half}`,`Te pasaste del tope de la categoría ${c.cat}`,`En los últimos 12 meses facturaste ${money(total)} y el tope de la categoría ${c.cat} es ${money(c.ingresos)}. En la próxima recategorización vas a subir de categoría. Mirá el detalle en Mi facturación:`);
      else if(total>=c.ingresos*0.8) await notify(`tope80:${c.cat}:${half}`,`Usaste el ${Math.floor(total*100/c.ingresos)}% del tope de tu categoría`,`En los últimos 12 meses facturaste ${money(total)}: te quedan ${money(c.ingresos-total)} antes de pasarte del tope de la categoría ${c.cat}. Mirá el detalle en Mi facturación:`);
    }
    const vence=RECATEGORIZACION.vence, dias=(Date.parse(vence)-Date.parse(day))/86400000;
    if(dias>=0&&dias<=20){
      const [vy,vm]=vence.split('-').map(Number);
      const [from,to]=vm<=6?[`${vy-1}-01-01`,`${vy-1}-12-31`]:[`${vy-1}-07-01`,`${vy}-06-30`];
      const money=n=>'$ '+n.toLocaleString('es-AR',{minimumFractionDigits:2,maximumFractionDigits:2});
      await notify(`recat:${vence}`,`La recategorización del Monotributo vence el ${fmtDay(vence)}`,`ARCA mira lo que facturaste del ${fmtDay(from)} al ${fmtDay(to)}: según lo que cargaste en el portal son ${money(sum(u.id,from,to))}. Revisá en qué categoría quedás antes del vencimiento:`);
    }
    if(until!=='siempre'&&(Date.parse(until)-Date.parse(day))/86400000<=15) await notify(`fin:${until}`,'Tu acceso a Mi facturación está por vencer',`Tu acceso vence el ${fmtDay(until)}. Si querés seguir recibiendo los avisos, podés renovarlo desde el sitio:`);
  }
  return sent;
}
if(!process.argv[2]&&env.NODE_ENV!=='test'){
  setTimeout(()=>runPortalAlerts().catch(()=>console.error('Error en los avisos del portal')),60000).unref();
  setInterval(()=>runPortalAlerts().catch(()=>console.error('Error en los avisos del portal')),6*3600000).unref();
}
if(!process.argv[2]) setInterval(()=>{try {purge();} catch {console.error('Error en la depuración');}},3600000).unref();
function noteBlock(order) {
  let lines;
  try {lines=JSON.parse(unseal(order.result)).lines;} catch {return '';}
  const start=lines.findIndex(line=>/^--- NOTA DE RECLAMO/.test(line));
  if(start<0) return '';
  const end=lines.findIndex((line,i)=>i>start&&/^--- /.test(line));
  const note=lines.slice(start+1,end<0?undefined:end).filter(line=>!/^(Atención|Plazos de protesta|En vuelos de cabotaje)/.test(line)).join('\n');
  return `<section class="panel"><h2>Texto de la nota</h2><p class="muted small">Copialo para pegarlo en un mail o en el formulario de reclamos de la empresa. Completá tus datos donde dice [Tu nombre...].</p><pre class="note" id="nota">${esc(note)}</pre><button type="button" data-copy="#nota">Copiar nota</button></section>`;
}
async function startCheckout(order,secret) {
  const currentService=getService(order.slug);
  if(order.state!=='pending'||order.mode!==mode||order.policy!==policy||order.version!==currentService?.version||!price(currentService)) fail(409,'El pedido no admite un pago en este momento.');
  if(Date.parse(order.created)+86400000<=Date.now()) fail(409,'El plazo para pagar este pedido venció. Volvé a armar el reclamo.');
  if(order.preference) return order.preference;
  // Precio vigente: un pedido pendiente creado con otro precio (cambio en el panel o en release.json) se recalcula antes de pagar.
  const listNow=price(currentService);
  if((order.list_cents??order.cents)!==listNow){
    const c=order.coupon?db.prepare('SELECT * FROM coupons WHERE code=?').get(order.coupon):null;
    order.cents=c?discounted(listNow,c):listNow; order.list_cents=listNow;
    sql('UPDATE orders SET cents=?,list_cents=? WHERE id=? AND preference IS NULL',order.cents,listNow,order.id);
  }
  const attempt=sql('INSERT OR IGNORE INTO checkout_attempts VALUES (?,?)',order.id,time());
  if(!attempt.changes) fail(409,'El inicio del pago está pendiente de confirmación. Contactá a soporte con la referencia de tu pedido.');
  try {
    const back=origin+'/p/'+secret;
    const result=await mp(token,'/checkout/preferences',{
      items:[{id:order.slug,title:currentService.name,quantity:1,currency_id:'ARS',unit_price:order.cents/100}],
      external_reference:order.id,back_urls:{success:back,pending:back,failure:back},auto_return:'approved',
      expires:true,expiration_date_to:new Date(Date.parse(order.created)+86400000).toISOString()
    });
    const destination=new URL(live?result.init_point:result.sandbox_init_point);
    if(destination.protocol!=='https:'||!['www.mercadopago.com.ar','sandbox.mercadopago.com.ar','www.mercadopago.com','sandbox.mercadopago.com'].includes(destination.hostname)) throw Error('Destino inválido');
    atomic(db,()=>{
      sql('UPDATE orders SET preference=? WHERE id=?',destination.href,order.id);
      event('begin_checkout',order.slug,'checkout:'+order.id,order.source,order.channel,order.internal||order.test||internalNow()?1:0);
    });
    return destination.href;
  } catch(error) {
    if([400,401,403,422].includes(error.providerStatus)){
      sql('DELETE FROM checkout_attempts WHERE order_id=?',order.id);
      fail(502,'Mercado Pago rechazó la solicitud. Probá nuevamente o contactá a soporte.');
    }
    fail(502,'Mercado Pago no confirmó el inicio del pago. Contactá a soporte con la referencia de tu pedido.');
  }
}
const GUEST_DOMAIN='@sin-correo.invalid';
const guestEmail=id=>'pedido-'+id+GUEST_DOMAIN;
const isGuest=email=>String(email||'').endsWith(GUEST_DOMAIN);
// Pedido sin correo: pasa al correo indicado (el del pagador de Mercado Pago o el que carga el cliente) y se borra el usuario provisorio.
function claimOrder(order,email){
  email=String(email||'').trim().toLowerCase();
  const owner=one('SELECT * FROM users WHERE id=?',order.user_id);
  if(!owner||!isGuest(owner.email)||!validEmail(email)||isGuest(email)||email===adminEmail) return false;
  const account=customer(email);
  sql('UPDATE orders SET user_id=? WHERE id=?',account.id,order.id);
  if(!one('SELECT 1 FROM orders WHERE user_id=?',owner.id)){sql('DELETE FROM policy_reads WHERE user_id=?',owner.id);sql('DELETE FROM users WHERE id=?',owner.id);}
  if(isInternalEmail(email)) sql('UPDATE orders SET internal=1 WHERE id=?',order.id);
  return true;
}
const validEmail=email=>/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)&&email.length<=254;
function customer(email) {
  let account=one('SELECT * FROM users WHERE email=?',email);
  if(!account){
    sql('INSERT OR IGNORE INTO users VALUES (?,?,?)',randomUUID(),email,'!');
    account=one('SELECT * FROM users WHERE email=?',email);
  }
  sql('INSERT INTO policy_reads VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET version=excluded.version, created=excluded.created',account.id,policy,time());
  return account;
}
const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/Argentina/Cordoba'}).format(new Date());
const checks=items=>`<ul class="checks">${items.map(item=>`<li>${esc(item)}</li>`).join('')}</ul>`;
const stepsHtml=info=>`<section class="block"><h2>Cómo funciona</h2><ol class="steps">${info.steps.map(([title,text])=>`<li><strong>${esc(title)}</strong><span>${esc(text)}</span></li>`).join('')}</ol></section>`;
const faqHtml=info=>`<section class="block"><h2>Preguntas frecuentes</h2><div class="faq">${info.faq.map(([q,a])=>`<details><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`).join('')}</div></section>`;
const mock=(s,info)=>`<div class="mock" aria-hidden="true"><div class="mock-band"><span>Categoría Clara</span><strong>${esc(s.name)}</strong></div><div class="mock-body">${info.mock.map(label=>`<b>${esc(label)}</b><i></i><i class="short"></i>`).join('')}</div></div>`;
// Página de ejemplo del informe de liquidación (caso ficticio, importes verificados: 7 x 1.500.000 / 25 = 420.000; SAC = 1/12).
const muestraLiquidacion=()=>`<div class="sheet" role="img" aria-label="Ejemplo de una página del informe, con un caso ficticio"><div class="sheet-band"><span>Categoría Clara · Informe de liquidación final</span><em>Ejemplo · caso ficticio</em></div><div class="sheet-body"><p class="sheet-case">Renuncia · sueldo bruto $ 1.500.000 · 7 días de vacaciones pendientes</p><h4>Vacaciones no gozadas</h4><p class="sheet-amount">$ 420.000,00</p><p class="sheet-formula">7 días × ($ 1.500.000 ÷ 25) = $ 420.000,00</p><p class="sheet-law">Base legal: arts. 150, 155 y 156 de la Ley de Contrato de Trabajo. No lleva descuentos.</p><table class="sheet-table"><thead><tr><th>Concepto</th><th>Informe</th><th>Tu recibo</th></tr></thead><tbody><tr><td>Vacaciones no gozadas</td><td>$ 420.000,00</td><td class="blank"></td></tr><tr><td>Aguinaldo s/ vacaciones</td><td>$ 35.000,00</td><td class="blank"></td></tr></tbody></table></div></div>`;
const alcanceLiquidacion=(sourceName,sourceUrl)=>`<section class="panel scope"><h2>Alcance del cálculo</h2><ul class="checks"><li>Incluye días trabajados, aguinaldo proporcional, vacaciones no gozadas, preaviso, integración del mes e indemnización por antigüedad (art. 245), con horas extra, comisiones y premios por su promedio.</li><li>Para el SAC al egreso se aplica el art. 123. Si no informás los recibos, se estiman las remuneraciones y se asume que no hubo anticipos. El SAC sobre vacaciones no gozadas se incluye como criterio discutido.</li><li>Normativa: Ley de Contrato de Trabajo 20.744 con los cambios de la Ley 27.802, vigente desde el 6/3/2026.</li><li>Tope del convenio: si tu sueldo supera 1,5 veces el RIPTE (${esc(NORMAS.ripte.periodo)}), te avisamos para que lo revises.</li><li>No incluye adicionales propios de tu convenio, multas ni reclamos judiciales, y no reemplaza la consulta con un abogado laboralista.</li></ul><p class="small muted">Fuente: <a href="${esc(sourceUrl)}">${esc(sourceName)}</a></p></section>`;
const faqLd=info=>({'@context':'https://schema.org','@type':'FAQPage',mainEntity:info.faq.map(([q,a])=>({'@type':'Question',name:q,acceptedAnswer:{'@type':'Answer',text:a}}))});
const caseUrl=c=>(['consumo-defensa','envio-reclamo','vuelo-reclamo'].includes(c.service)?'/reclamos/':'/guias/')+c.path;
const visibleCases=()=>cases.filter(c=>shown().some(s=>s.slug===c.service));
const SEO_UPDATED='2026-12-12';
const crumbsLd=items=>({'@context':'https://schema.org','@type':'BreadcrumbList',itemListElement:items.map(([name,path],i)=>({'@type':'ListItem',position:i+1,name,item:origin+path}))});
const articleLd=(title,description,path)=>({'@context':'https://schema.org','@type':'Article',headline:title,description,inLanguage:'es-AR',dateModified:SEO_UPDATED,mainEntityOfPage:origin+path,author:{'@type':'Organization',name:'Categoría Clara'},publisher:{'@type':'Organization',name:'Categoría Clara',logo:{'@type':'ImageObject',url:origin+'/og.png'}},image:origin+'/og.png'});
const monoGuides=()=>visibleCases().filter(c=>c.service==='monotributocheck');
const pesos=n=>'$ '+Math.round(n).toLocaleString('es-AR');
const categoriasTable=()=>`<div class="table cat-table"><table><caption>Tabla vigente desde el ${MONO_TABLE.vigencia.split('-').reverse().join('/')} (${esc(MONO_TABLE.id)})</caption><thead><tr><th>Categoría</th><th class="right">Ingresos brutos anuales</th><th class="right">Superficie</th><th class="right">Energía anual</th><th class="right">Alquileres anuales</th><th class="right">Cuota servicios</th><th class="right">Cuota productos</th></tr></thead><tbody>${MONO_TABLE.categorias.map(c=>`<tr><th>${c.cat}</th><td class="right">${pesos(c.ingresos)}</td><td class="right">${c.superficie} m²</td><td class="right">${c.energia.toLocaleString('es-AR')} kWh</td><td class="right">${pesos(c.alquileres)}</td><td class="right">${pesos(c.servicios)}</td><td class="right">${pesos(c.bienes)}</td></tr>`).join('')}</tbody></table></div><p class="muted small">Fuente: ARCA. La cuota incluye impuesto integrado, aporte jubilatorio y obra social.</p>`;
// Liquidación y aguinaldo se enlazan entre sí: es el mismo tema para Google y para quien busca.
const LABORAL=['liquidacion-final','aguinaldo'];
const relatedGuides=(current,service='monotributocheck')=>{const fam=LABORAL.includes(service)?LABORAL:[service];const list=visibleCases().filter(c=>fam.includes(c.service)&&c.path!==current).sort((a,b)=>(a.service===service?0:1)-(b.service===service?0:1)).slice(0,LABORAL.includes(service)?14:8);return list.length?`<section class="block"><h2>Otras guías${service==='monotributocheck'?' de Monotributo':''}</h2><ul class="related">${list.map(c=>`<li><a href="${caseUrl(c)}">${esc(c.title)}</a></li>`).join('')}</ul></section>`:'';};
const serviceLd=(name,description,path,cents)=>({'@context':'https://schema.org','@type':'Service',name,description,url:origin+path,areaServed:{'@type':'Country',name:'Argentina'},provider:{'@type':'Organization',name:'Categoría Clara'},...(cents?{offers:{'@type':'Offer',price:(cents/100).toFixed(2),priceCurrency:'ARS'}}:{})});
const casesOf=s=>s.fields.find(f=>f.key==='tipo')?.options.map(o=>o.label)??[];
function fieldHtml(f,value='',placeholder='') {
  const ph=placeholder?` placeholder="${esc(placeholder)}"`:'';
  let control;
  if(f.type==='select') control=`<select name="${f.key}" required><option value="">Elegí una opción</option>${f.options.map(o=>`<option value="${esc(o.value)}"${o.value===value?' selected':''}>${esc(o.label)}</option>`).join('')}</select>`;
  else if(f.type==='textarea') control=`<textarea name="${f.key}" maxlength="2400" required${ph}>${esc(value)}</textarea>`;
  else if(f.type==='number'&&f.key==='plazo') control=`<input name="${f.key}" type="number" min="1" max="30" step="1" value="${esc(value)}" required${ph}>`;
  else if(f.type==='number') {
    const unit=f.unit==='pesos'?'$':f.unit||'';
    const input=`<input name="${f.key}" type="text" inputmode="decimal" autocomplete="off" maxlength="20" data-num="${f.unit==='pesos'?'money':'qty'}" value="${esc(value)}" ${f.optional?'data-optional':'required'}${ph}>`;
    control=unit?`<span class="num ${f.unit==='pesos'?'pre':'post'}" data-unit="${esc(unit)}">${input}</span>`:input;
  }
  else control=`<input name="${f.key}" type="${f.type}" ${f.type==='text'?'maxlength="120"':''} value="${esc(value)}" required${ph}>`;
  const hint=f.hint?`<span class="hint">${esc(f.hint)}</span>`:'';
  const show=f.show?` data-show="${esc(f.show)}"`:'';
  return `<label${show}>${esc(f.label)}${control}${hint}</label>${f.help==='meses'?monthsHelp(f.key):''}`;
}
const MESES=['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre'];
const monthsHelp=target=>`<details class="helper"><summary>¿No sabés cuánto facturaste? Te ayudamos</summary>
<div class="helper-body"><p><b>Dónde verlo en ARCA:</b> entrá con tu clave fiscal a <b>Mis Comprobantes</b> → <b>Emitidos</b>, elegí del 01/01/2026 al 30/11/2026 y buscá. Sumá la columna <b>Imp. Total</b> (o descargala en Excel). Las notas de crédito restan.</p>
<p><b>O cargalo mes a mes</b> y lo sumamos por vos:</p>
<div class="months" data-sum-into="${esc(target)}">${MESES.map(m=>`<label>${m}<span class="num pre" data-unit="$"><input type="text" inputmode="decimal" autocomplete="off" data-num="money" data-month placeholder="0"></span></label>`).join('')}</div>
<p class="months-total">Total: <b data-sum-total>$ 0</b> <button type="button" class="ghost" data-sum-apply>Usar este total</button></p></div></details>`;
function renderLines(lines) {
  let html='',list=null;
  const close=()=>{if(list){html+=`</${list}>`;list=null;}};
  for(const line of lines){
    const heading=line.match(/^--- (.+?) ---$/);
    if(heading){close();html+=`<h3>${esc(heading[1])}</h3>`;continue;}
    const bullet=line.match(/^- (.*)$/);
    if(bullet){if(list!=='ul'){close();html+='<ul>';list='ul';}html+=`<li>${esc(bullet[1])}</li>`;continue;}
    const item=line.match(/^\d+\. (.*)$/);
    if(item){if(list!=='ol'){close();html+='<ol>';list='ol';}html+=`<li>${esc(item[1])}</li>`;continue;}
    close();
    const pair=line.match(/^(Fecha|Para|Asunto|De|Hechos|Solicito|Firma):\s?(.*)$/);
    html+=pair?`<p><strong>${esc(pair[1])}:</strong> ${esc(pair[2])}</p>`:`<p>${esc(line)}</p>`;
  }
  close();
  return html;
}
function summary(lines) {
  const get=prefix=>lines.find(line=>line.startsWith(prefix))?.slice(prefix.length).trim()??'';
  const counts={normas:0,pruebas:0,pasos:0,avisos:0};
  let section='';
  for(const line of lines){
    const heading=line.match(/^--- (.+?) ---$/);
    if(heading){section=heading[1];continue;}
    if(line.startsWith('- ')) counts.normas++;
    else if(/^\d+\. /.test(line)){if(section.startsWith('PRUEBAS')) counts.pruebas++; else if(section.startsWith('PRÓXIMOS')) counts.pasos++;}
    else if(/^(Atención|Plazos de protesta|En vuelos de cabotaje)/.test(line)) counts.avisos++;
  }
  return {para:get('Para:'),asunto:get('Asunto:'),limite:lines.join(' ').match(/hasta el (\d{2}\/\d{2}\/\d{4})/)?.[1]??'',...counts};
}
const table=(columns,rows)=>`<div class="table"><table><thead><tr>${columns.map(label=>`<th scope="col">${esc(label)}</th>`).join('')}</tr></thead><tbody>${rows.map(row=>`<tr>${row.map(cell=>`<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const authFields=`<label>Correo<input name="email" type="email" autocomplete="email" maxlength="254" required></label><label>Contraseña<input name="password" type="password" minlength="12" maxlength="128" required></label>`;
// Formulario del servicio: el mismo en la ficha y en las guías (mismos campos, mismos eventos; "origen" registra la página de entrada).
function formFields(s,defaults,info){
  const render=f=>fieldHtml(f,defaults[f.key]??'',info.placeholders?.[f.key]);
  const extras=s.fields.filter(f=>f.advanced);
  return s.fields.filter(f=>!f.advanced).map(render).join('')+(extras.length
    ? `<details class="helper"><summary>Ajustar con mis recibos (opcional)</summary>
       <div class="helper-body"><p>Completá solo los importes que conozcas.</p>${extras.map(render).join('')}</div></details>`
    : '');
}
const serviceForm=(s,origen,defaults,info,cents)=>post(pathFor(s),`<input type="hidden" name="origen" value="${esc(origen)}">`+formFields(s,defaults,info)+`<button name="action" value="preview">${info.formCta||(cents?(!isReclamo(s)?'Ver resultado gratis':'Ver vista previa gratis'):'Ver resultado')}</button>`);
async function route(req,res) {
  const url=new URL(req.url,origin);
  const path=url.pathname;
  const method=req.method;
  if(!['GET','POST'].includes(method)) return plain(res,405,'Método no permitido');
  if(method==='POST'&&path==='/webhooks/mercadopago'){
    const paymentId=url.searchParams.get('data.id');
    if(!validSignature(env.MP_WEBHOOK_SECRET,paymentId,req.headers)){console.warn('Webhook de Mercado Pago con firma inválida (revisar la clave secreta del modo '+mode+')');return plain(res,401,'Firma inválida');}
    if(url.searchParams.has('type')&&url.searchParams.get('type')!=='payment') return plain(res,200,'Evento fuera de alcance');
    try {await reconcile(paymentId);return plain(res,200,'Recibido');}
    catch {return plain(res,503,'Reintentar más tarde');}
  }
  const icons={'/favicon.ico':'image/x-icon','/favicon.svg':'image/svg+xml','/apple-touch-icon.png':'image/png','/icon-192.png':'image/png','/icon-512.png':'image/png'};
  if(method==='GET'&&icons[path]) {res.writeHead(200,{'Content-Type':icons[path],'Cache-Control':'public, max-age=604800'});return res.end(readFileSync(new URL('./public'+path,import.meta.url)));}
  if(method==='GET'&&path==='/e1199d0c7bb97c888b899f433ad9bf21.txt') return plain(res,200,'e1199d0c7bb97c888b899f433ad9bf21');
  if(method==='GET'&&path==='/manifest.webmanifest') return plain(res,200,JSON.stringify({name:'Categoría Clara',short_name:'Categoría Clara',start_url:'/',display:'browser',background_color:'#f6f2ea',theme_color:'#16181d',icons:[{src:'/icon-192.png',sizes:'192x192',type:'image/png'},{src:'/icon-512.png',sizes:'512x512',type:'image/png'}]}),'application/manifest+json');
  if(method==='GET'&&path==='/og.png') {res.writeHead(200,{'Content-Type':'image/png','Cache-Control':'public, max-age=86400'});return res.end(readFileSync(new URL('./public/og.png',import.meta.url)));}
  if(method==='GET'&&['/style.css','/site.js','/portal.js','/comparar.js'].includes(path)) return plain(res,200,readFileSync(new URL('./public'+path,import.meta.url)),path.endsWith('css')?'text/css; charset=utf-8':'text/javascript; charset=utf-8');
  const user=identity(req);
  if(admin(user)) reqStore.getStore().internal=true;
  const show=(title,body,options)=>page(res,title,body,{user,...options});
  if(method==='GET'&&path==='/health') return plain(res,200,'ok');
  if(method==='GET'&&path==='/robots.txt') return plain(res,200,env.INDEX_PUBLIC==='1'?`User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /pedido/\nSitemap: ${origin}/sitemap.xml\n`:'User-agent: *\nDisallow: /\n');
  if(method==='GET'&&path==='/tabla.json'){res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'public, max-age=3600'});return res.end(JSON.stringify({id:MONO_TABLE.id,vigencia:MONO_TABLE.vigencia,categorias:MONO_TABLE.categorias.map(({cat,ingresos})=>({cat,ingresos})),recategorizacion:RECATEGORIZACION}));}
  if(method==='GET'&&path==='/mi-facturacion'){
    event('view_item','portal',undefined,user?'portal':'portal-login');
    const head=`<div class="svc-head"><a href="/">Inicio</a><p class="eyebrow dark">Portal incluido con tu informe</p><h1>Mi facturación</h1><p class="lead">Gestioná tu Monotributo todo el año: cargá tus facturas a medida que las hacés y mirá en tiempo real cuánto llevás facturado y en qué categoría vas a quedar.</p></div>`;
    const prefill=String(url.searchParams.get('email')||'').slice(0,254);
    if(!user) return show('Mi facturación',head+`<div class="svc-grid auth">
<section class="panel" id="crear"><h2>Activá tu portal</h2><p class="muted small">Si compraste tu informe, creá tu contraseña con el <b>mismo correo de la compra</b>. Nunca te pedimos clave fiscal.</p>
${post('/cuenta/crear',`<label>Correo<input name="email" type="email" autocomplete="email" maxlength="254" value="${esc(prefill)}" required></label><label>Contraseña <small>(mínimo 10 caracteres)</small><input name="password" type="password" autocomplete="new-password" minlength="10" maxlength="128" required></label><label>Repetí la contraseña<input name="password2" type="password" autocomplete="new-password" minlength="10" maxlength="128" required></label><label class="consent"><input type="checkbox" name="consent" value="${esc(policy)}" required> Acepto los <a href="/terminos">términos</a> y leí el <a href="/privacidad">aviso de privacidad</a>.</label><button>Crear cuenta</button>`)}</section>
<aside class="panel aside" id="ingresar"><h2>Ingresar</h2>${post('/cuenta/ingresar',`<label>Correo<input name="email" type="email" autocomplete="email" maxlength="254" value="${esc(prefill)}" required></label><label>Contraseña<input name="password" type="password" autocomplete="current-password" maxlength="128" required></label><button>Ingresar</button>`)}<p class="small"><a href="/cuenta/olvide">Olvidé mi contraseña</a></p>
<h3>Qué incluye el portal</h3>${checks(['Cargar facturas y notas de crédito, o importar el CSV de Mis Comprobantes','Ver cuánto llevás facturado y en qué categoría quedarías','Saber cuánto te falta para el tope de tu categoría','Tener todo guardado y verlo desde el celu o la compu'])}<p class="small">¿Todavía no compraste? El portal viene incluido con el <a href="/servicios/monotributocheck">informe de recategorización</a>.</p></aside></div>`,{canonical:'/mi-facturacion',description:'Portal para gestionar tu Monotributo: cargá tus facturas y mirá en tiempo real cuánto llevás facturado y en qué categoría quedarías.'});
    const pending=!verified(user)?`<div class="panel wide note-box verify"><p><b>Confirmá tu correo.</b> Te mandamos un enlace a ${esc(user.email)}. Lo pedimos para abrir el portal y para recuperar la cuenta si olvidás la contraseña.</p>${post('/cuenta/reenviar','<button class="ghost">Reenviar el correo</button>')}</div>`:'';
    if(!verified(user)&&!admin(user)&&one('SELECT 1 FROM orders WHERE user_id=? AND approved_payment IS NOT NULL LIMIT 1',user.id)) return show('Mi facturación',head+`<div class="account-bar"><span>Cuenta: <b>${esc(user.email)}</b></span>${post('/salir','<button class="link">Salir</button>')}</div>${pending}<section class="panel wide note-box"><h2>Falta un paso</h2><p>Tu compra ya está asociada a este correo. Abrí el enlace que te mandamos para confirmar que el correo es tuyo y se activa el portal.</p></section>`,{canonical:'/mi-facturacion'});
    if(!hasPortal(user)) return show('Mi facturación',head+`<div class="account-bar"><span>Cuenta: <b>${esc(user.email)}</b></span>${post('/salir','<button class="link">Salir</button>')}</div>${pending}<section class="panel wide note-box"><h2>El portal viene con tu informe</h2><p>Esta cuenta todavía no tiene una compra. Al comprar el informe de recategorización (${ars(price('monotributocheck'))}) con este mismo correo, se activa el portal para gestionar tu Monotributo todo el año.</p><a class="button" href="/servicios/monotributocheck">Calcular mi categoría</a><p class="small muted">¿Compraste con otro correo? Salí e ingresá con ese.</p></section>`,{canonical:'/mi-facturacion'});
    const cats=MONO_TABLE.categorias.map(c=>`<option value="${c.cat}">Categoría ${c.cat}</option>`).join('');
    const until=portalUntil(user);
    return show('Mi facturación',head+`<div class="account-bar"><span>Cuenta: <b>${esc(user.email)}</b>${until&&until!=='siempre'?` · Acceso hasta el ${esc(until.split('-').reverse().join('/'))}`:''}</span>${post('/salir','<button class="link">Salir</button>')}</div>${pending}
<div id="portal" data-account="1"><div id="migrate" class="panel wide note-box" hidden><p id="migrate-txt"></p><button type="button" id="migrate-btn">Pasarlos a mi cuenta</button> <button type="button" class="link" id="migrate-skip">No, gracias</button></div>
<section class="kpis">
  <div class="kpi"><span>Facturado en el período</span><b id="k-total">$ 0,00</b><small id="k-periodo"></small></div>
  <div class="kpi accent"><span>Por ingresos te corresponde</span><b id="k-cat">…</b><small id="k-cat-note"></small></div>
  <div class="kpi"><span>Vence la recategorización</span><b id="k-vence">—</b><small>Últimos 12 meses: <span id="k-rolling">$ 0,00</span></small></div>
</section>
<div class="panel wide"><div class="progress"><div id="k-bar"></div></div><p id="k-bar-txt" class="small"></p>
  <div class="cfg"><label>¿A qué te dedicás?<select id="cfg-actividad"><option value="servicios">Servicios</option><option value="bienes">Venta de productos</option></select></label>
  <label>Tu categoría actual<select id="cfg-categoria"><option value="">Elegí</option>${cats}</select></label></div>
  <h3>Por mes</h3><div id="chart" class="chart" aria-hidden="true"></div><p class="muted small" id="k-tabla"></p></div>
<div class="svc-grid">
<section class="panel"><h2>Cargar un comprobante</h2>
  <form id="add" class="inline-form" novalidate><div class="row2"><label>Fecha<input name="fecha" type="date" required></label><label>Tipo<select name="tipo"><option value="F">Factura</option><option value="NC">Nota de crédito (resta)</option></select></label></div>
  <label>Monto total<span class="num pre" data-unit="$"><input name="monto" type="text" inputmode="decimal" autocomplete="off" data-num="money" placeholder="Ej.: 150.000"></span></label>
  <div class="row2"><label>Número <small>(opcional)</small><input name="numero" maxlength="40" placeholder="00001-00000123"></label><label>Cliente <small>(opcional)</small><input name="cliente" maxlength="80"></label></div>
  <button>Agregar</button> <span id="add-msg" class="small muted" role="status"></span></form>
  <h3>O importá todo de ARCA</h3><p class="small muted">En ARCA entrá a <b>Mis Comprobantes → Emitidos</b>, elegí las fechas, buscá y descargá el archivo CSV. Subilo acá: sumamos facturas y restamos notas de crédito, sin repetir.</p>
  <label class="file">Subir CSV de Mis Comprobantes<input id="csv" type="file" accept=".csv,text/csv"></label><p id="csv-msg" class="small" role="status"></p>
</section>
<aside class="panel aside"><h2>¿Querés el informe completo?</h2><p class="small">Esto mira solo tus ingresos. El informe suma superficie, luz y alquileres, te calcula la cuota nueva, las alertas y el paso a paso, en PDF.</p><a id="to-report" class="button" href="/servicios/monotributocheck">Pasar mis números al informe</a><p id="to-report-note" class="small muted"></p>
<h3>Tu cuenta</h3><p class="small muted">Tus comprobantes quedan guardados en tu cuenta, cifrados, y los ves desde cualquier dispositivo. Podés descargarlos o borrarlos cuando quieras.</p>
<div class="btns"><button type="button" class="ghost" id="export">Descargar respaldo</button><label class="file ghost-file">Subir respaldo<input id="import" type="file" accept=".json,application/json"></label></div><p id="backup-msg" class="small" role="status"></p>
<p class="small"><a href="/guias/como-hacer-factura-c-arca">¿Cómo se hace una factura en ARCA?</a></p></aside>
</div>
<section class="panel wide"><div class="list-head"><h2>Tus comprobantes</h2><span id="count" class="muted small"></span><button type="button" class="link" id="wipe">Borrar todo</button></div>
<p id="empty" class="muted">Todavía no cargaste comprobantes.</p>
<div class="table"><table><thead><tr><th>Fecha</th><th>Tipo</th><th>Número</th><th>Cliente</th><th class="right">Monto</th><th></th></tr></thead><tbody id="rows"></tbody></table></div></section>
</div><script src="/portal.js" defer></script>
<details class="danger"><summary>Eliminar mi cuenta</summary>${post('/cuenta/eliminar',`<p class="small">Se borran tu cuenta y todos tus comprobantes. No se puede deshacer. Escribí <b>ELIMINAR</b> para confirmar.</p><label>Confirmación<input name="confirm" maxlength="10" required></label><button>Eliminar cuenta y datos</button>`)}</details>`,{canonical:'/mi-facturacion'});
  }
  if(method==='POST'&&path==='/cuenta/crear'){
    limit(req,'signup',8);
    const input=await form(req);
    const email=String(input.email||'').trim().toLowerCase();
    const pass=String(input.password||'');
    if(!EMAIL.test(email)||email.length>254) fail(422,'Revisá el correo.');
    if(pass.length<10||pass.length>128) fail(422,'La contraseña tiene que tener entre 10 y 128 caracteres.');
    if(pass!==String(input.password2||'')) fail(422,'Las contraseñas no coinciden.');
    if(input.consent!==policy) fail(422,'Para crear la cuenta tenés que aceptar los términos.');
    let account=one('SELECT * FROM users WHERE email=?',email);
    if(account&&account.password!=='!') fail(409,'Ya existe una cuenta con ese correo. Ingresá con tu contraseña.');
    const stored=await password(pass);
    if(account) sql('UPDATE users SET password=? WHERE id=?',stored,account.id);
    else {sql('INSERT INTO users VALUES (?,?,?)',randomUUID(),email,stored);}
    account=one('SELECT * FROM users WHERE email=?',email);
    sql('INSERT INTO policy_reads VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET version=excluded.version, created=excluded.created',account.id,policy,time());
    event('sign_up','portal',undefined,'portal');
    sql('DELETE FROM sessions WHERE user_id=?',account.id);
    await startSession(res,account);
    await sendAccountLink(account,'verify');
    return redirect(res,'/mi-facturacion');
  }
  if(method==='POST'&&path==='/cuenta/ingresar'){
    limit(req,'login',15);
    const input=await form(req);
    const account=one('SELECT * FROM users WHERE email=?',String(input.email||'').trim().toLowerCase());
    if(!(await checkPassword(account,input.password))) fail(401,'Correo o contraseña incorrectos.');
    await startSession(res,account);
    return redirect(res,'/mi-facturacion');
  }
  if(method==='GET'&&path==='/cuenta/verificar'){
    const raw=url.searchParams.get('t');
    const account=takeToken(raw,'verify',false);
    if(!account) fail(410,'El enlace venció o ya se usó. Ingresá y pedí uno nuevo.');
    return show('Confirmar correo',`<h1>Confirmá tu correo</h1><section class="panel"><p>Tocá el botón para confirmar <b>${esc(account.email)}</b>.</p>${post('/cuenta/verificar',`<input type="hidden" name="t" value="${esc(raw)}"><button>Confirmar mi correo</button>`)}</section>`);
  }
  if(method==='POST'&&path==='/cuenta/verificar'){
    const input=await form(req);
    const account=takeToken(input.t,'verify');
    if(!account) fail(410,'El enlace venció o ya se usó. Ingresá y pedí uno nuevo.');
    sql('INSERT OR IGNORE INTO verified_emails VALUES (?)',account.id);
    return show('Correo confirmado','<h1>Correo confirmado</h1><section class="panel"><p>Listo, tu correo quedó confirmado.</p><a class="button" href="/mi-facturacion">Ir a Mi facturación</a></section>');
  }
  if(method==='POST'&&path==='/cuenta/reenviar'){
    await form(req);
    if(!user) fail(401,'Ingresá a tu cuenta.');
    limit(req,'reset',8);
    if(!verified(user)) await sendAccountLink(user,'verify');
    return show('Revisá tu correo',`<h1>Revisá tu correo</h1><section class="panel"><p>Te mandamos el enlace a ${esc(user.email)}. Si no llega en unos minutos, mirá en spam.</p><a href="/mi-facturacion">Volver</a></section>`);
  }
  if(method==='GET'&&path==='/cuenta/olvide') return show('Recuperar contraseña',`<h1>Recuperar contraseña</h1><section class="panel">${post('/cuenta/olvide','<label>Tu correo<input name="email" type="email" autocomplete="email" maxlength="254" required></label><button>Mandame el enlace</button>')}</section>`);
  if(method==='POST'&&path==='/cuenta/olvide'){
    limit(req,'reset',8);
    const input=await form(req);
    const account=one('SELECT * FROM users WHERE email=?',String(input.email||'').trim().toLowerCase());
    if(account&&account.password!=='!') await sendAccountLink(account,'reset');
    return show('Revisá tu correo','<h1>Revisá tu correo</h1><section class="panel"><p>Si hay una cuenta con ese correo, te mandamos un enlace para cambiar la contraseña. Vence en una hora.</p></section>');
  }
  if(method==='GET'&&path==='/cuenta/restablecer'){
    const raw=url.searchParams.get('t');
    if(!takeToken(raw,'reset',false)) fail(410,'El enlace venció o ya se usó. Pedí uno nuevo.');
    return show('Nueva contraseña',`<h1>Elegí una contraseña nueva</h1><section class="panel">${post('/cuenta/restablecer',`<input type="hidden" name="t" value="${esc(raw)}"><label>Contraseña nueva <small>(mínimo 10 caracteres)</small><input name="password" type="password" autocomplete="new-password" minlength="10" maxlength="128" required></label><label>Repetila<input name="password2" type="password" autocomplete="new-password" minlength="10" maxlength="128" required></label><button>Guardar contraseña</button>`)}</section>`);
  }
  if(method==='POST'&&path==='/cuenta/restablecer'){
    limit(req,'reset',8);
    const input=await form(req);
    const pass=String(input.password||'');
    if(pass.length<10||pass.length>128) fail(422,'La contraseña tiene que tener entre 10 y 128 caracteres.');
    if(pass!==String(input.password2||'')) fail(422,'Las contraseñas no coinciden.');
    const account=takeToken(input.t,'reset');
    if(!account) fail(410,'El enlace venció o ya se usó. Pedí uno nuevo.');
    sql('UPDATE users SET password=? WHERE id=?',await password(pass),account.id);
    sql('INSERT OR IGNORE INTO verified_emails VALUES (?)',account.id);
    sql('DELETE FROM sessions WHERE user_id=?',account.id);
    await startSession(res,account);
    return redirect(res,'/mi-facturacion');
  }
  if(method==='POST'&&path==='/cuenta/eliminar'){
    const input=await form(req);
    if(!user) fail(401,'Ingresá a tu cuenta.');
    if(String(input.confirm||'').trim()!=='ELIMINAR') fail(422,'Escribí ELIMINAR para confirmar.');
    if(admin(user)) fail(403,'La cuenta administrativa no se elimina desde acá.');
    atomic(db,()=>{
      sql('DELETE FROM invoices WHERE user_id=?',user.id);
      sql('DELETE FROM portal_profiles WHERE user_id=?',user.id);
      sql('DELETE FROM sessions WHERE user_id=?',user.id);
      sql('DELETE FROM account_tokens WHERE user_id=?',user.id);
      sql('DELETE FROM verified_emails WHERE user_id=?',user.id);
      if(one('SELECT 1 FROM orders WHERE user_id=?',user.id)) sql("UPDATE users SET password='!' WHERE id=?",user.id);
      else {sql('DELETE FROM policy_reads WHERE user_id=?',user.id);sql('DELETE FROM users WHERE id=?',user.id);}
    });
    res.setHeader('Set-Cookie',cookie('',0));
    return show('Cuenta eliminada','<h1>Cuenta eliminada</h1><section class="panel"><p>Borramos tu cuenta y tus comprobantes.</p><a href="/">Ir al inicio</a></section>');
  }
  if(path.startsWith('/api/facturacion')){
    if(!user) fail(401,'Ingresá a tu cuenta.');
    if(!hasPortal(user)) fail(403,'El portal se activa con la compra del informe.');
    if(method==='GET'&&path==='/api/facturacion') return sendJson(res,portalData(user));
    if(method==='POST'&&path==='/api/facturacion/perfil'){
      const body=await jsonBody(req,4096);
      const actividad=body.actividad==='bienes'?'bienes':'servicios';
      const categoria=MONO_TABLE.categorias.some(c=>c.cat===body.categoria)?body.categoria:'';
      sql('INSERT INTO portal_profiles VALUES (?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET actividad=excluded.actividad,categoria=excluded.categoria,updated=excluded.updated',user.id,actividad,categoria,time());
      return sendJson(res,{ok:true});
    }
    if(method==='POST'&&path==='/api/facturacion/facturas'){
      const body=await jsonBody(req);
      const list=Array.isArray(body.facturas)?body.facturas.slice(0,5000):[];
      const current=one('SELECT COUNT(*) n FROM invoices WHERE user_id=?',user.id).n;
      if(current+list.length>20000) fail(413,'Llegaste al máximo de comprobantes guardados.');
      let added=0,skipped=0;
      const insert=db.prepare('INSERT OR IGNORE INTO invoices VALUES (?,?,?,?,?,?,?,?)');
      atomic(db,()=>{for(const raw of list){
        const f=cleanInvoice(raw); if(!f){skipped++;continue;}
        const r=insert.run(randomUUID(),user.id,f.fecha,f.tipo,f.cents,seal(JSON.stringify({numero:f.numero,cliente:f.cliente})),f.key?hash(f.key):null,time());
        if(r.changes) added++; else skipped++;
      }});
      return sendJson(res,{added,skipped});
    }
    if(method==='POST'&&path==='/api/facturacion/borrar'){
      const body=await jsonBody(req,4096);
      if(body.todo===true) sql('DELETE FROM invoices WHERE user_id=?',user.id);
      else sql('DELETE FROM invoices WHERE user_id=? AND id=?',user.id,String(body.id||''));
      return sendJson(res,{ok:true});
    }
    fail(404,'No encontrado.');
  }
  // Página para estudios contables: el cliente que ya demostró que repite. Precio con el cupón ESTUDIORF (40%).
  if(method==='GET'&&path==='/estudios'){
    const liq=getService('liquidacion-final'), full=price(liq);
    const cup=one("SELECT * FROM coupons WHERE code='ESTUDIORF' AND active=1");
    const conCupon=cup?ars(discounted(full,cup)):null;
    return show('Para estudios contables',`<div class="svc-head"><a href="/">Inicio</a><p class="eyebrow dark">Para estudios contables y liquidadores de sueldos</p><h1>Liquidaciones finales revisadas en 2 minutos</h1><p class="lead">Cuando un cliente despide o un empleado renuncia, cargás el caso y obtenés el informe completo: cada concepto con su importe, la fórmula y la base legal (LCT con la Ley 27.802), listo para revisar el recibo o explicárselo al cliente.</p>${conCupon?`<p class="offer-line">Precio para estudios: ${conCupon} por informe (en lugar de ${ars(full)}) con el código ESTUDIORF.</p>`:''}<a class="button cta-top" href="/servicios/liquidacion-final">Cargar un caso</a></div>
    ${planes}<section class="block"><h2>Para qué lo usan los estudios</h2><div class="method">
      <div><h3>Controlar antes de pagar</h3><p>Verificás que la liquidación del cliente tenga todos los conceptos: vacaciones no gozadas, aguinaldo sobre preaviso e integración, indemnización con la base del art. 245 reformado.</p></div>
      <div><h3>Explicarle al cliente</h3><p>Un PDF claro, concepto por concepto, para mandarle al empleador o al empleado sin armar la planilla a mano.</p></div>
      <div><h3>Ahorrar tiempo en casos raros</h3><p>Período de prueba, despido con preaviso trabajado, horas extra y comisiones por promedio, tope de convenio con el piso del 67%.</p></div>
    </div></section>
    <section class="block"><h2>Así se ve el informe</h2><div style="max-width:30rem">${muestraLiquidacion()}</div></section>
    <section class="block"><h2>Cómo se usa</h2><ol class="steps-list"><li>Cargás fechas, sueldo y motivo de egreso. Sin datos personales.</li><li>Ves gratis qué conceptos corresponden.</li><li>Si querés el informe completo, ponés el código ESTUDIORF al pagar y lo descargás al instante.</li></ol>
    <section class="block"><h2>Sumá la calculadora a tu sitio</h2><p>Si tu estudio tiene página, podés ofrecerles a tus clientes la calculadora gratis con este enlace:</p><pre class="snippet">&lt;a href="${origin}/servicios/liquidacion-final"&gt;Calculadora de liquidación final&lt;/a&gt;</pre></section>
    <p>¿Manejan muchos casos por mes? Escribinos a <a href="mailto:soporte@categoriaclara.com.ar">soporte@categoriaclara.com.ar</a> y armamos un pack o una factura mensual.</p></section>`,{canonical:'/estudios',description:'Informe de liquidación final para estudios contables: cada concepto con su importe, fórmula y base legal (LCT con Ley 27.802). Precio especial para estudios.'});
  }
  if(method==='GET'&&path==='/guias'){
    const list=visibleCases().filter(c=>!isReclamo(getService(c.service)));
    const groups=shown().map(sv=>[sv,list.filter(c=>c.service===sv.slug)]).filter(([,g])=>g.length);
    return show('Guías prácticas',`<nav class="crumbs" aria-label="Migas"><a href="/">Inicio</a> › <span>Guías</span></nav><div class="svc-head"><h1>Guías prácticas</h1><p class="lead">Monotributo, sueldo y despido, alquileres, préstamos, Ganancias y compras al exterior, explicados sin vueltas y con datos oficiales.</p></div>${groups.map(([sv,g])=>`<section class="block"><h2>${esc(pitch[sv.slug].title)}</h2><div class="guide-grid">${g.map(c=>`<a class="card guide-card" href="${caseUrl(c)}"><h3>${esc(c.title)}</h3><p>${esc(c.description||c.intro)}</p><span>Leer guía →</span></a>`).join('')}</div></section>`).join('')}`,{canonical:'/guias',description:'Guías prácticas para Argentina: Monotributo, aguinaldo, liquidación final, aumento de alquiler, costo de préstamos, Ganancias y compras al exterior.',jsonld:[crumbsLd([['Inicio','/'],['Guías','/guias']]),{'@context':'https://schema.org','@type':'ItemList',itemListElement:list.map((c,i)=>({'@type':'ListItem',position:i+1,url:origin+caseUrl(c),name:c.title}))}]});
  }
  if(method==='GET'&&path==='/sitemap.xml') return plain(res,200,`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${[['/','1.0'],['/guias','0.9'],...shown().map(x=>[pathFor(x),'0.9']),...visibleCases().map(c=>[caseUrl(c),'0.8']),['/estudios','0.6'],['/mi-facturacion','0.5']].map(([path,prio])=>`<url><loc>${esc(origin+path)}</loc><lastmod>${SEO_UPDATED}</lastmod><priority>${prio}</priority></url>`).join('')}</urlset>`,'application/xml; charset=utf-8');
  if(method==='GET'&&path==='/'){
    const main=getService(site.service)&&shown().includes(getService(site.service))?getService(site.service):shown()[0];
    const vitrina=vidriera().length?vidriera():shown();
    const info=pitch[main.slug];
    const cards=vitrina.length>1?`<section id="servicios" class="block"><h2>Elegí tu caso</h2><div class="grid three">${vitrina.map(s=>{const p=pitch[s.slug];const cents=price(s);return `<article class="card" data-card><h3>${esc(p.title)}</h3><p>${esc(p.tagline)}</p><p class="price-sm">${cents?ars(cents):'Gratis'}</p><a class="button" href="${pathFor(s)}">Empezar</a></article>`;}).join('')}</div></section>`:'';
    const guides=visibleCases();
    return show(site.title,`<section class="hero"><p class="eyebrow">${esc(site.eyebrow)}</p><h1>${esc(site.title)}</h1><p>${esc(site.lead)}</p>${link(pathFor(main),site.cta)}<ul class="trust">${site.trust.map(t=>`<li>${esc(t)}</li>`).join('')}</ul></section>
    ${cards}${guides.length?`<section class="block"><h2>Guías rápidas</h2><div class="case-links">${vitrina.map(s=>`<div><h3>${esc(pitch[s.slug].title)}</h3><ul>${guides.filter(c=>c.service===s.slug).map(c=>`<li><a href="${caseUrl(c)}">${esc(c.title)}</a></li>`).join('')}</ul></div>`).join('')}</div></section>`:''}
    ${stepsHtml(info)}
    <section class="block split"><div><h2>Qué incluye tu informe</h2>${checks(info.includes)}</div>${mock(main,info)}</section>
    ${faqHtml(info)}`,{canonical:'/',description:site.description,jsonld:[faqLd(info),{'@context':'https://schema.org','@type':'Organization',name:'Categoría Clara',url:origin,logo:origin+'/icon-512.png',email:'soporte@categoriaclara.com.ar',sameAs:['https://www.instagram.com/categoriaclara/'],areaServed:'AR'},{'@context':'https://schema.org','@type':'WebSite',name:'Categoría Clara',url:origin,inLanguage:'es-AR'}]});
  }
  // Servicios dados de baja: 410 (Google los saca del índice) con salida a la home.
  const baja=path.match(/^\/servicios\/([a-z-]+)$/)?.[1];
  const guiaBaja=path.match(/^\/guias\/([a-z0-9-]+)$/)?.[1];
  if(method==='GET'&&((baja&&retired.includes(baja))||(guiaBaja&&cases.some(c=>c.path===guiaBaja&&retired.includes(c.service)))))
    return show('Ya no está disponible','<h1>Este servicio ya no está disponible</h1><section class="panel"><p>Ahora nos enfocamos en la liquidación final, el aguinaldo, el Monotributo y Ganancias.</p><a class="button" href="/">Ir al inicio</a></section>',{status:410});
  const service=shown().find(s=>s.slug===path.match(/^\/servicios\/([a-z-]+)$/)?.[1]);
  if(service){
    const s=service;
    const [sourceName,sourceUrl]=sources[s.slug];
    const cents=price(s);
    const info=pitch[s.slug];
    if(method==='POST'){
      limit(req,'service',50);
      const values=await form(req);
      let result;
      try {result=evaluate(s,values);} catch(error){fail(422,error.message);}
      const origen=sourceOf(values.origen);
      if(values.action!=='order'&&values.action!=='recibo') event('preview',s.slug,undefined,origen);
      if(values.action==='order'){
        if(!cents||values.consent!==policy) fail(409,'La compra no está habilitada o falta aceptar las condiciones.');
        const typed=String(values.email||'').trim().toLowerCase();
        // Pago en un clic (Liquidación final): sin correo; se toma el del pagador de Mercado Pago al acreditar.
        const guest=s.slug==='liquidacion-final'&&!typed;
        const id=randomUUID();
        const email=guest?guestEmail(id):typed;
        if(!guest&&!validEmail(email)) fail(422,'Revisá el correo.');
        if(!guest&&s.slug!=='liquidacion-final'&&email!==String(values.email2||'').trim().toLowerCase()) fail(422,'Los dos correos no coinciden.');
        if(email===adminEmail) fail(409,'Usá otro correo para comprar.');
        const code=String(values.cupon||'').trim();
        const coupon=code?couponFor(code,s.slug):null;
        if(code&&!coupon) fail(422,'El cupón no es válido, venció o no aplica a este servicio.');
        const finalCents=coupon?discounted(cents,coupon):cents;
        const account=customer(email);
        const secret=randomBytes(32).toString('hex');
        const document={title:'Categoría Clara · '+s.name,lines:resultLines(s,result.lines,id)};
        if(s.slug==='liquidacion-final') document.rubros=detalleLiquidacion(result.input).rubros;
        const internal=internalNow()||(isInternalEmail(email)?1:0);
        if(internal) reqStore.getStore().internal=true; // el inicio de pago de este pedido tampoco cuenta
        sql('INSERT INTO orders(id,user_id,slug,version,cents,state,result,created,policy,mode,access_digest,access_sealed,source,channel,coupon,list_cents,internal,gclid) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',id,account.id,s.slug,s.version,finalCents,'pending',seal(JSON.stringify(document)),time(),policy,mode,hash(secret),seal(secret),origen,channelNow(),coupon?.code||null,cents,internal,gclidNow());
        event('checkout_submit',s.slug,'submit:'+id,origen,channelNow(),internal);
        try {return redirect(res,await startCheckout(one('SELECT * FROM orders WHERE id=?',id),secret));}
        catch {return redirect(res,'/p/'+secret);}
      }
      if(values.action==='recibo'){
        if(s.slug!=='liquidacion-final'||values.cobrado!=='no'||values.recibo_ok!=='si') fail(422,'Falta aceptar que te escribamos.');
        limit(req,'recibo',6);
        const email=String(values.email||'').trim().toLowerCase();
        if(!validEmail(email)) fail(422,'Revisá el correo.');
        const id=randomUUID(), token=randomBytes(24).toString('hex');
        const kept=Object.fromEntries([...s.fields.map(f=>[f.key,values[f.key]??'']),['origen',origen]]);
        sql('INSERT INTO recibo_leads(id,email,slug,data,created,token) VALUES (?,?,?,?,?,?)',id,email,s.slug,seal(JSON.stringify(kept)),time(),token);
        event('recibo_lead',s.slug,undefined,origen);
        const ok=await sendMail(email,'Tu lista para revisar la liquidación final',reciboMail1(result.lines,token),'recibo1-'+id).then(r=>r.ok).catch(()=>false);
        if(ok) sql('UPDATE recibo_leads SET first_sent=1 WHERE id=?',id);
        return show('Te lo mandamos',`<h1>${ok?'Listo, revisá tu correo':'Quedó anotado'}</h1><section class="panel"><p>${ok?'Te mandamos la lista de lo que tiene que figurar en tu recibo.':'No pudimos mandar el correo ahora; lo reintentamos en unos minutos.'} En unos días te escribimos una vez más para ver si ya cobraste. Si no querés más correos, cada uno trae un enlace para darte de baja.</p><a class="button" href="${path}">Volver a la calculadora</a></section>`);
      }
      if(!cents) return show(info.title,`<a href="${path}">Volver al formulario</a><h1>${esc(info.title)}</h1><section class="panel result">${renderLines(result.lines)}</section>${nextBox(info,s.slug)}`);
      const preview=s.teaser?s.teaser(result.lines):(()=>{const f=summary(result.lines);return {facts:[['Para',f.para],['Asunto','Reclamo por '+f.asunto.replace(/^Reclamo por /,'')],['Respuesta hasta',f.limite]],includes:['Nota formal lista para firmar y enviar',`${f.normas} referencias normativas para tu caso`,`${f.pruebas} pruebas para adjuntar`,`${f.pasos} próximos pasos, incluido a qué organismo escalarlo`,...(f.avisos?['Aviso sobre plazos importantes de tu caso']:[])]};})();
      const hidden=s.fields.map(f=>`<input type="hidden" name="${f.key}" value="${esc(values[f.key])}">`).join('')+`<input type="hidden" name="origen" value="${esc(origen)}">`;
      const total=preview.layout==='total';
      const ctaText=(preview.cta||'Ver mi informe completo').includes('{precio}')?preview.cta.replace('{precio}',ars(cents)):`${preview.cta||'Ver mi informe completo'} – ${ars(cents)}`;
      // Liquidación final: pago en un clic. Sin correo ni casilla: el botón lleva directo a Mercado Pago.
      const accept=`<input type="hidden" name="consent" value="${esc(policy)}">`;
      const legal=`<p class="muted small cta-sub">Al pagar aceptás los <a href="/terminos">términos</a> y el <a href="/privacidad">aviso de privacidad</a>. Recibís el PDF al instante, sin crear cuenta.</p>`;
      const quick=(cls='')=>post(path,hidden+accept+`<button name="action" value="order" class="quick-pay ${cls}" data-cta="${esc(s.slug)}">${esc(preview.total?.falta?ctaText:`Pagar ${ars(cents)} con Mercado Pago`)}</button>`).replace('<form ',`<form class="quick" data-price="${cents/100}" `)+legal;
      const buy=preview.layout==='total'?post(path,hidden+accept+`${one('SELECT 1 FROM coupons WHERE active=1 LIMIT 1')?'<details><summary>Tengo un código de descuento</summary><label>Código de descuento<input name="cupon" maxlength="30" autocomplete="off" autocapitalize="characters"></label></details>':''}${release.withdrawalNotice?`<p class="muted small">${esc(release.withdrawalNotice)}</p>`:''}<button name="action" value="order">Pagar ${ars(cents)} con Mercado Pago</button>`).replace('<form ',`<form data-price="${cents/100}" `)+legal:post(path,hidden+`<label>Tu correo<input name="email" type="email" autocomplete="email" maxlength="254" required></label>${total?'':'<label>Repetí tu correo<input name="email2" type="email" autocomplete="email" maxlength="254" required></label>'}${one('SELECT 1 FROM coupons WHERE active=1 LIMIT 1')?'<details><summary>Tengo un código de descuento</summary><label>Código de descuento<input name="cupon" maxlength="30" autocomplete="off" autocapitalize="characters"></label></details>':''}${release.withdrawalNotice?`<p class="muted small">${esc(release.withdrawalNotice)}</p>`:''}<label class="consent"><input type="checkbox" name="consent" value="${esc(policy)}" required> Acepto los <a href="/terminos">términos</a> y leí el <a href="/privacidad">aviso de privacidad</a>.</label><button name="action" value="order">${total?`Ir a Mercado Pago · ${ars(cents)}`:esc(ctaText)}</button>`).replace('<form ',`<form data-price="${cents/100}" `);
      const trust=`<ul class="trust-row"><li>Pago seguro con Mercado Pago</li><li>Lo recibís al instante, sin crear cuenta</li><li><a href="/arrepentimiento">Botón de arrepentimiento</a></li></ul>`;
      const cta=`<a class="button cta-top" href="#comprar" data-cta="${esc(s.slug)}">${esc(ctaText)}</a>`;
      if(total){
        const t=preview.total;
        const detalle=detalleLiquidacion(result.input);
        if(values.desde_recibo==='si'&&values.cobrado==='si'&&!botNow()) event('recibo_comparado',s.slug,undefined,'correo');
        const version=variante(sessionNow(),detalle.estado);
        if(!botNow()) event('lf_'+detalle.estado+'_'+version,s.slug,undefined,origen);
        if(t.falta) event('preview_falta',s.slug,undefined,origen);
        const datos=[...preview.datos,['Sueldo bruto',`$ ${String(values.sueldo||'').replace(/[^\d.,]/g,'')}`]];
        return show(info.title,`<div id="arriba"></div><a href="${path}">← Editar mis datos</a><h1>Tu resultado</h1>${control(detalle,version,preview,result.input,esc)}
        <details class="used"><summary>Datos que usamos</summary><dl class="facts">${datos.map(([k,v])=>`<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl><a href="${path}">Editar mis datos</a></details></section>
        <dl class="facts">${preview.facts.map(([k,v])=>`<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
        ${detalle.estado==='pendiente'?`<section class="lf-next"><h2>¿Con cuánto vas a contar?</h2>
        <p>El informe calcula tu neto estimado y detalla los descuentos y los importes de cada concepto. Cuando cobres, podés comparar tu recibo rubro por rubro con el mismo enlace.</p>
        <a href="#guardar">Guardar mi cálculo gratis para cuando cobre</a></section>`:''}
        ${quick('cta-first')}
        <section class="offer"><p class="eyebrow dark">Informe completo en PDF</p><h2>Tu total y cada concepto, con su base legal</h2><p>Compará cada importe estimado con el recibo. El PDF explica las fórmulas y la base legal. Después de pagar también podés pegar los conceptos del recibo y revisar las diferencias en pantalla.</p>
        <h3>El informe incluye</h3>${checks(preview.includes)}
        <section class="sample" data-muestra><h3>Una página de ejemplo · datos ficticios</h3>${muestraLiquidacion()}</section>
        <p class="price">${ars(cents)} <span class="muted small">pago único</span></p>${quick()}${trust}</section>
        <section class="panel confirm" id="comprar"><h2>¿Tenés un código de descuento?</h2><dl class="facts"><dt>Informe</dt><dd>${esc(s.name)} · PDF</dd><dt>Incluye</dt><dd>Cada concepto con su importe, cálculo y base legal, y la tabla para tu recibo</dd><dt>Total</dt><dd>${ars(cents)} ARS · pago único${live?'':' (ambiente de prueba)'}</dd><dt>Entrega</dt><dd>Descargás el PDF apenas se acredita el pago. Sin crear cuenta.</dd></dl>${buy}<p class="small"><a href="#arriba">← Volver a mi estimación</a></p></section>
        ${values.cobrado==='no'?`<section class="panel recibo" id="guardar"><h2>¿Todavía no cobraste?</h2><p>Te enviamos la lista de conceptos y un enlace privado que dura 30 días. Cuando cobres, ingresá cuánto recibiste y compará el total gratis. En unos días te mandamos un recordatorio.</p>${post(path,hidden+'<label>Tu correo<input name="email" type="email" autocomplete="email" maxlength="254" required></label><label class="consent"><input type="checkbox" name="recibo_ok" value="si" required> Acepto recibir hasta 2 correos sobre mi liquidación. Guardamos tus datos 30 días. <a href="/privacidad">Privacidad</a>.</label><button name="action" value="recibo" class="secondary">Guardar y enviarme el enlace gratis</button>')}</section>`: ''}
        ${encuesta}${alcanceLiquidacion(sourceName,sourceUrl)}`);
      }
      return show(info.title,`<a href="${path}">Editar los datos</a><h1>${!isReclamo(s)?'Tu resultado':'Tu reclamo está listo'}</h1>${preview.headline?`<p class="lead headline">${esc(preview.headline)}</p>`:''}<div class="cta-wrap">${cta}${trust}</div><div class="svc-grid"><section class="panel"><h2>Vista previa</h2><dl class="facts">${preview.facts.map(([k,v])=>`<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
        <h3>${!isReclamo(s)?'El informe completo incluye':'El PDF completo incluye'}</h3>${checks(preview.includes)}
        <div class="locked" aria-hidden="true"><i></i><i></i><i class="short"></i><i></i><i class="short"></i></div></section>
        <aside class="panel aside buy" id="comprar"><p class="price">${ars(cents)}</p><p class="muted">Pago único con Mercado Pago${live?'':' (ambiente de prueba)'}. Sin crear cuenta: descargás el PDF apenas se acredita y te llega el enlace por correo.</p>${buy}${trust}</aside></div>`);
    }
    const entrada=sourceOf(url.searchParams.get('origen')||'ficha');
    event('view_item',s.slug,undefined,entrada);
    const defaults={envio:today(),plazo:'10'};
    if(s.slug==='liquidacion-final'&&['si','no'].includes(url.searchParams.get('cobrado'))) defaults.cobrado=url.searchParams.get('cobrado');
    return show(info.title,`<div class="svc-head"><a href="/">Inicio</a><p class="eyebrow dark">${esc(s.name)}</p><h1>${esc(info.h1||info.title)}</h1><p class="lead">${esc(info.tagline)}</p>${info.offer&&cents?`<p class="offer-line">${esc(info.offer.replace('{precio}',ars(cents)))}</p>${s.slug==='liquidacion-final'?portada:'<a class="button cta-top" href="#calcular">'+esc(info.formCta)+'</a>'}`:''}</div>
    <div class="svc-grid"><section class="panel" id="calcular"><h2>${!isReclamo(s)?'Cargá tus números':'Contanos qué pasó'}</h2><p class="muted">${!isReclamo(s)?'No te pedimos clave fiscal, DNI ni datos personales. Escribí los montos como siempre: 1.250.000,50.':'No incluyas DNI ni datos de otras personas: tus datos personales los completás vos en la nota antes de enviarla.'}</p>
    ${serviceForm(s,entrada,defaults,info,cents)}${s.slug==='monotributocheck'?'<p class="muted small">¿Ya sabés tu categoría y querés hacer el trámite? <a href="/guias/como-recategorizarse-en-arca-paso-a-paso">Mirá el instructivo paso a paso</a>.</p>':''}</section>
    <aside class="panel aside">${info.free?`<h2>Gratis</h2>${checks(info.free)}<h2>Informe en PDF${cents?` · ${ars(cents)}`:''}</h2><p class="muted small">Opcional. Pagás solo si querés el detalle.</p>${checks(info.includes)}${muestraLiquidacion()}`:`<h2>Qué recibís</h2>${checks(info.includes)}${cents?`<p class="price">${ars(cents)}</p><p class="muted small">Ves la vista previa gratis y pagás solo si querés el PDF.</p>`:''}${mock(s,info)}`}<p class="muted small">Fuente: <a href="${esc(sourceUrl)}">${esc(sourceName)}</a></p></aside></div>
    ${stepsHtml(info)}${info.method?`<section class="block"><h2>Cómo calculamos</h2><div class="method">${info.method.map(([t,d])=>`<div><h3>${esc(t)}</h3><p>${esc(d)}</p></div>`).join('')}</div></section>`:''}${faqHtml(info)}${LABORAL.includes(s.slug)?relatedGuides('',s.slug).replace('Otras guías','Guías sobre liquidación final y aguinaldo'):''}`,{canonical:path,docTitle:info.seoTitle,description:info.seoDescription||info.tagline,jsonld:[serviceLd(info.title,info.tagline,path,cents),faqLd(info)]});
  }
  const caseRoute=path.match(/^\/(?:reclamos|guias)\/([a-z0-9-]+)$/);
  const landing=caseRoute&&cases.find(c=>c.path===caseRoute[1]&&caseUrl(c)===path);
  if(landing&&method==='GET'&&shown().some(x=>x.slug===landing.service)){
    const s=shown().find(x=>x.slug===landing.service);
    const info=pitch[s.slug];
    const cents=price(s);
    const caso=landing.tipo&&CATALOGS[s.slug]?.[landing.tipo];
    const aside=caso?`<h2>Qué dice la normativa</h2>${checks([...caso.normas,...(caso.internacional?[caso.internacional]:[])])}<h3>Qué podés pedir</h3><p>${esc(caso.opciones.charAt(0).toUpperCase()+caso.opciones.slice(1))}.</p><h3>Pruebas para juntar</h3>${checks(caso.pruebas)}`
      :`<h2>Lo que tenés que saber</h2>${checks(landing.points||[])}<h3>El informe completo incluye</h3>${checks(info.includes)}`;
    event('view_item',s.slug,undefined,landing.path);
    const defaults={...(landing.tipo?{tipo:landing.tipo}:{}),envio:today(),plazo:'10'};
    const isMono=s.slug==='monotributocheck';
    // Guía → producto: botón tras la introducción, formulario después de la primera sección y barra fija en el celular.
    const sec=([h,ps])=>`<h2>${esc(h)}</h2>${ps.map(p=>`<p>${esc(p)}</p>`).join('')}`;
    const sections=landing.sections||[];
    const articleTop=(landing.table==='categorias'?categoriasTable():'')+sections.slice(0,1).map(sec).join('');
    const articleRest=sections.slice(1).map(sec).join('');
    const guiaCta=({'indemnizacion-por-despido-reforma-laboral-2026':'Calcular mi liquidación por despido gratis','cuanto-me-corresponde-si-renuncio':'Calcular mi liquidación por renuncia gratis'})[landing.path]||'Calculá tu caso en 2 minutos';
    const guideFaq=landing.faq?{faq:landing.faq}:info;
    const description=landing.description||landing.intro;
    return show(landing.title,`<nav class="crumbs" aria-label="Migas"><a href="/">Inicio</a> › ${!isReclamo(s)?'<a href="/guias">Guías</a>':`<a href="${pathFor(s)}">${esc(info.title)}</a>`} › <span>${esc(landing.title)}</span></nav><div class="svc-head"><h1>${esc(landing.title)}</h1><p class="lead">${esc(landing.intro)}</p>${!caso?`<a class="button cta-top" href="#calcular">${guiaCta}</a>`:''}</div>${articleTop?`<article class="guide">${articleTop}</article>`:''}${!caso?nextBox(info,s.slug):''}
    <div class="svc-grid" id="calcular"><section class="panel"><h2>${caso?'Armá tu reclamo':'Calculá tu caso'}</h2><p class="muted">${caso?'No incluyas DNI ni datos de otras personas: tus datos personales los completás vos en la nota antes de enviarla.':'No te pedimos clave fiscal ni datos personales.'}</p>
    ${serviceForm(s,landing.path,{...defaults,...({'indemnizacion-por-despido-reforma-laboral-2026':{motivo:'sin_causa'},'cuanto-me-corresponde-si-renuncio':{motivo:'renuncia'},'como-saber-si-mi-liquidacion-final-esta-bien':{cobrado:'si'}}[landing.path]||{})},info,cents)}</section>
    <aside class="panel aside">${aside}${cents?`<p class="price">${ars(cents)}</p><p class="muted small">Ves el resultado gratis y pagás solo si querés el informe completo.</p>`:''}</aside></div>
    ${articleRest?`<article class="guide">${articleRest}</article>`:''}${!caso?`<a class="sticky-cta" href="#calcular">${guiaCta}</a>`:''}
    ${landing.steps?`<section class="block"><h2>Paso a paso en ARCA</h2><ol class="howto">${landing.steps.map(([t,d])=>`<li><b>${esc(t)}</b><span>${esc(d)}</span></li>`).join('')}</ol></section>`:''}${stepsHtml(info)}${faqHtml(guideFaq)}${relatedGuides(landing.path,s.slug)}`,{canonical:path,description,jsonld:[articleLd(landing.title,description,path),crumbsLd([['Inicio','/'],...(!isReclamo(s)?[['Guías','/guias']]:[]),[landing.title,path]]),serviceLd(landing.title,description,path,cents),faqLd(guideFaq)]});
  }
  if(method==='POST'&&path==='/eventos/inicio'){
    if(req.headers.origin!==origin) return plain(res,204,'');
    limit(req,'beacon',120);
    const chunks=[];let size=0;
    for await(const chunk of req){size+=chunk.length;if(size>1024) return plain(res,413,'');chunks.push(chunk);}
    const values=Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString()));
    if(values.slug==='liquidacion-final'&&senal(values.kind)){
      if(!botNow()&&sessionNow()) event(values.kind,values.slug,'lf:'+sessionNow()+':'+values.kind,sourceOf(values.origen));
      return plain(res,204,'');
    }
    if(values.kind&&values.kind!=='cta') return plain(res,204,'');
    if(shown().some(x=>x.slug===values.slug)) event(values.kind==='cta'?'cta_click':'start_form',values.slug,undefined,sourceOf(values.origen));
    return plain(res,204,'');
  }
  if(path==='/mis-reclamos'){
    if(method==='GET') return show('Mis informes',`<h1>Mis informes</h1><section class="panel"><p>Ingresá el correo que usaste al comprar y te reenviamos los enlaces de tus compras.</p>${post('/mis-reclamos','<label>Correo<input name="email" type="email" autocomplete="email" maxlength="254" required></label>'+button('Reenviar mis enlaces'))}</section>`);
    limit(req,'links',5);
    const input=await form(req);
    const account=one('SELECT * FROM users WHERE email=?',String(input.email||'').trim().toLowerCase());
    if(account&&!admin(account)){
      const orders=all("SELECT * FROM orders WHERE user_id=? AND purged_at IS NULL AND access_sealed IS NOT NULL ORDER BY created DESC LIMIT 20",account.id);
      if(orders.length){
        const lines=orders.map(o=>`${getService(o.slug)?.name||o.slug} (${o.created.slice(0,10)}, ${statuses[o.state]}): ${origin}/p/${unseal(o.access_sealed).toString()}`);
        try {await mailLink(account.email,'Tus compras en Categoría Clara','Estos son los enlaces privados de tus compras. No los compartas.',lines.join('\n'));}
        catch {console.error('Error al reenviar enlaces');}
      }
    }
    return show('Revisá tu correo','<h1>Revisá tu correo</h1><section class="panel"><p>Si hay compras con ese correo, te enviamos sus enlaces.</p></section>');
  }
  if(method==='POST'&&path==='/admin/ingresar'){
    limit(req,'identity',12);
    const input=await form(req);
    const email=String(input.email||'').trim().toLowerCase();
    const account=one('SELECT * FROM users WHERE email=?',email);
    const stored=account&&admin(account)?account.password:'0'.repeat(32)+':'+'0'.repeat(128);
    const candidate=await password(String(input.password||'').slice(0,128),stored.split(':')[0]);
    if(stored.length!==candidate.length||!timingSafeEqual(Buffer.from(stored),Buffer.from(candidate))||!account||!admin(account)) fail(401,'Correo o contraseña incorrectos.');
    const session=randomBytes(32).toString('hex');
    sql('DELETE FROM sessions WHERE expires<=?',Date.now());
    sql('INSERT INTO sessions VALUES (?,?,?)',hash(session),account.id,Date.now()+86400000);
    res.setHeader('Set-Cookie',cookie(session,86400));
    return redirect(res,'/admin');
  }
  if(method==='POST'&&path==='/salir'){
    await form(req);
    if(user) sql('DELETE FROM sessions WHERE token=?',user.token);
    res.setHeader('Set-Cookie',cookie('',0));
    return redirect(res,'/');
  }
  const orderRoute=path.match(/^\/p\/([a-f0-9]{64})(\/pdf|\/checkout|\/correo)?$/);
  if(orderRoute){
    const secret=orderRoute[1];
    const order=one('SELECT * FROM orders WHERE access_digest=?',hash(secret));
    if(!order) fail(404,'No encontramos esa compra. Revisá el enlace o pedilo de nuevo desde «Mis informes».');
    const subpath=orderRoute[2];
    if(method==='GET'&&order.state==='pending'){
      const back=url.searchParams.get('payment_id')||url.searchParams.get('collection_id');
      if(back&&/^\d{1,24}$/.test(back)) await reconcile(back).catch(()=>false);
      else await syncOrder(order).catch(()=>false);
      Object.assign(order,one('SELECT * FROM orders WHERE id=?',order.id));
    }
    const self='/p/'+secret;
    if(method==='GET'&&subpath==='/pdf'){
      if(order.purged_at) fail(410,'El contenido de este pedido se eliminó por la política de conservación de datos.');
      if(order.state!=='ready') fail(409,'El PDF todavía no está disponible.');
      const report=one('SELECT body FROM reports WHERE order_id=?',order.id);
      sql('UPDATE orders SET accessed_at=COALESCE(accessed_at,?) WHERE id=?',time(),order.id);
      res.setHeader('Cache-Control','private, no-store');
      res.setHeader('Content-Disposition',`attachment; filename="categoria-clara-${order.id.slice(0,8)}.pdf"`);
      return plain(res,200,unseal(report.body),'application/pdf');
    }
    if(method==='POST'&&subpath==='/checkout'){
      limit(req,'checkout',30);
      await form(req);
      return redirect(res,await startCheckout(order,secret));
    }
    if(method==='POST'&&subpath==='/correo'){
      limit(req,'correo',10);
      const values=await form(req);
      const email=String(values.email||'').trim().toLowerCase();
      if(!validEmail(email)||isGuest(email)) fail(422,'Revisá el correo.');
      if(!claimOrder(order,email)) fail(409,'Este pedido ya tiene un correo asociado.');
      sql("UPDATE deliveries SET state='pending',attempts=0,next=0 WHERE order_id=? AND state IN ('sin_correo','failed')",order.id);
      return redirect(res,self+'?correo=1');
    }
    if(method!=='GET'||subpath) fail(405,'Método no permitido');
    const ready=order.state==='ready'&&!order.purged_at;
    const sinCorreo=isGuest(one('SELECT email FROM users WHERE id=?',order.user_id)?.email);
    const correoBox=ready&&sinCorreo?`<div class="panel"><h2>¿Te lo mandamos por correo?</h2><p class="muted small">Opcional. Así lo tenés guardado y podés pedirlo de nuevo desde «Mis informes».</p>${post(self+'/correo','<label>Tu correo<input name="email" type="email" autocomplete="email" maxlength="254" required></label>'+button('Mandámelo'))}</div>`:'';
    if(ready) sql('UPDATE orders SET accessed_at=COALESCE(accessed_at,?) WHERE id=?',time(),order.id);
    const name=getService(order.slug)?.name||'Pedido';
    const body=order.purged_at?'<p>El contenido de este pedido se eliminó por la política de conservación de datos.</p>'
      :ready?`<p class="status">Pago acreditado</p><p>${!isReclamo(getService(order.slug))?'Tu informe está listo':'Tu nota está lista'}.${sinCorreo?'':url.searchParams.get('correo')?' Te lo mandamos por correo.':' También te enviamos este enlace por correo.'}</p>${link(self+'/pdf','Descargar PDF')}${correoBox}${order.slug==='liquidacion-final'&&order.result?comparador(JSON.parse(unseal(order.result)).rubros,esc):''}${order.slug==='monotributocheck'?portalInvite(order):''}`
      :order.state==='pending'&&order.version!==getService(order.slug)?.version
        ? `<p>Este pedido corresponde a una versión anterior. Si ya pagaste, esperá la confirmación y no vuelvas a pagar. Si todavía no pagaste, volvé a calcular con la versión actual.</p>${link(shown().some(s=>s.slug===order.slug)?pathFor(getService(order.slug)):'/','Volver al sitio')}`
      :order.state==='pending'?`<div data-autorefresh><p>Estamos esperando la confirmación de Mercado Pago. Esta página se actualiza sola.</p></div><p class="muted small">Si todavía no pagaste, podés hacerlo ahora.</p>${post(self+'/checkout',button('Pagar con Mercado Pago'))}`
      :`<p>${esc(statuses[order.state])}</p>`;
    return show(name,`<h1>${!isReclamo(getService(order.slug))?'Tu informe':'Tu reclamo'}</h1><section class="panel"><p class="muted small">${esc(name)} · Pedido ${esc(order.id)} · ${ars(order.cents)}${order.mode==='test'?' · Ambiente de prueba':''}</p>${body}<p class="muted small">Guardá este enlace: es privado y te da acceso a tu compra.</p></section>${ready?noteBlock(order):''}`);
  }
  if(method==='GET'&&path==='/admin/revision-liquidaciones'){
    if(!admin(user)) fail(403,'Acceso restringido.');
    const anteriores=all(`SELECT id,version,result FROM orders WHERE slug='liquidacion-final'
      AND mode=? AND internal=0 AND test=0 AND state='ready' AND approved_payment IS NOT NULL
      AND version IN ('1.0.0','1.1.0','1.2.0') ORDER BY created DESC`,mode);
    const filas=anteriores.map(o=>{
      let notas;
      try { notas=revisarInformeAnterior(JSON.parse(unseal(o.result)).lines); }
      catch { notas=['Contenido no disponible']; }
      return [esc(o.id),esc(o.version),esc(notas.join(' · ')||'Sin señales automáticas')];
    });
    return show('Revisión de liquidaciones',`<a href="/admin">Volver al panel</a><h1>Liquidaciones anteriores a 1.3.0</h1>
      <p>Son señales para revisar, no diferencias confirmadas. El cálculo definitivo requiere los recibos originales. Los informes emitidos no se modifican.</p>
      ${table(['Referencia','Versión','Revisar'],filas)}`);
  }
  if(method==='GET'&&path==='/admin'){
    if(!admin(user)) return show('Administración',`<h1>Administración</h1><section class="panel">${post('/admin/ingresar',authFields+button('Ingresar'))}</section>`,{status:403});
    const rows=all('SELECT o.*,u.email,d.state delivery FROM orders o JOIN users u ON u.id=o.user_id LEFT JOIN deliveries d ON d.order_id=o.id ORDER BY o.created DESC LIMIT 200');
    const metrics=all('SELECT slug,kind,COUNT(*) quantity FROM events WHERE internal=0 GROUP BY slug,kind');
    // Período del embudo: últimos 7 o 30 días, o todo (?periodo=7|30|todo). Por defecto 7 días: las campañas empezaron el 24/11/2026.
    const periodo=['7','30','todo'].includes(url.searchParams.get('periodo'))?url.searchParams.get('periodo'):'7';
    const since=periodo==='todo'?'0000':new Date(Date.now()-Number(periodo)*86400000).toISOString();
    const funnel=all(`SELECT slug,COALESCE(source,'ficha') source,SUM(kind='view_item') views,SUM(kind='start_form') starts,SUM(kind='preview') previews,SUM(kind='begin_checkout') checkouts,SUM(kind='purchase') purchases FROM events WHERE kind IN ('view_item','start_form','preview','begin_checkout','purchase') AND internal=0 AND created>=? GROUP BY slug,COALESCE(source,'ficha') ORDER BY purchases DESC, views DESC`,since);
    // Recupera sesiones históricas solo por el mismo pedido, sin alterar eventos ni adivinar identidades.
    const S=k=>k==='purchase' ? `COUNT(DISTINCT CASE WHEN kind='purchase' THEN COALESCE(session,
       (SELECT e.session FROM events e WHERE e.id='submit:'||substr(events.id,10)),
       (SELECT e.session FROM events e WHERE e.id='checkout:'||substr(events.id,10))) END)` : `COUNT(DISTINCT CASE WHEN kind='${k}' THEN session END)`;
    const bySlug=all(`SELECT slug,SUM(kind='view_item') views,SUM(kind='start_form') starts,SUM(kind='preview') previews,SUM(kind='begin_checkout') checkouts,SUM(kind='purchase') purchases,${S('view_item')} sv,${S('start_form')} ss,${S('preview')} sp,${S('cta_click')} sc,${S('checkout_submit')} st,${S('begin_checkout')} sb,${S('purchase')} sq FROM events WHERE internal=0 AND created>=? GROUP BY slug ORDER BY purchases DESC,views DESC`,since);
    const byChannel=all(`SELECT COALESCE(channel,'directo') channel,slug,SUM(kind='view_item') views,SUM(kind='preview') previews,SUM(kind='begin_checkout') checkouts,SUM(kind='purchase') purchases FROM events WHERE internal=0 AND created>=? GROUP BY 1,2 HAVING views>0 OR purchases>0 ORDER BY purchases DESC,views DESC`,since);
    const revenue=all(`SELECT o.slug,COALESCE(o.channel,'directo') channel,COUNT(*) n,SUM(o.cents) cents FROM orders o WHERE o.approved_payment IS NOT NULL AND o.state IN ('ready','disputed') AND o.internal=0 AND o.test=0 AND o.mode=? AND o.created>=? GROUP BY 1,2 ORDER BY cents DESC`,mode,since);
    const drop=(a,b)=>a?Math.round((a-b)*1000/a)/10+'%':'—';
    const prices=catalog.filter(x=>x.sellable).map(x=>({s:x,base:release.products?.[x.slug]?.cents,override:one('SELECT * FROM price_overrides WHERE slug=?',x.slug)}));
    const coupons=all('SELECT * FROM coupons ORDER BY created DESC LIMIT 100');
    const log=all('SELECT l.*,u.email FROM admin_log l LEFT JOIN users u ON u.id=l.user_id ORDER BY l.created DESC LIMIT 30');
    const slugOptions='<option value="">Todos los servicios</option>'+catalog.filter(x=>x.sellable).map(x=>`<option value="${esc(x.slug)}">${esc(x.name)}</option>`).join('');
    const rate=(a,b)=>b?Math.round(a*1000/b)/10+'%':'—';
    const sales=all("SELECT state,mode,COUNT(*) quantity,SUM(cents) cents FROM orders WHERE approved_payment IS NOT NULL GROUP BY state,mode");
    const review=all("SELECT o.id,o.slug,a.created FROM orders o JOIN checkout_attempts a ON a.order_id=o.id WHERE o.preference IS NULL AND o.state='pending' ORDER BY a.created DESC LIMIT 100");
    const duplicates=all("SELECT p.order_id,p.id,p.status FROM payments p JOIN orders o ON o.id=p.order_id WHERE o.approved_payment IS NOT NULL AND o.approved_payment!=p.id AND p.status IN ('approved','in_mediation','charged_back') LIMIT 100");
    const requests=all('SELECT w.*,o.accessed_at FROM withdrawals w LEFT JOIN orders o ON o.id=w.reference ORDER BY w.created DESC LIMIT 100');
    const periodNav=`<p class="muted small">Período: ${[['7','7 días'],['30','30 días'],['todo','Todo']].map(([v,l])=>v===periodo?`<b>${l}</b>`:`<a href="/admin?periodo=${v}">${l}</a>`).join(' · ')}</p>`;
    return show('Administración',`<div class="account-bar"><span>Sesión: <b>${esc(user.email)}</b></span>${post('/salir','<button class="link">Cerrar sesión</button>')}</div><h1>Administración</h1>
      <h2>Embudo por servicio (personas)</h2>${periodNav}${table(['Servicio','Visitas','Formulario','Vista previa','Clic en comprar','Confirmación enviada','Inicio de pago','Compra','Visita → compra','Vista previa → pago'],bySlug.map(r=>[esc(r.slug),r.sv,r.ss,r.sp,r.sc,r.st,r.sb,r.sq,rate(r.sq,r.sv),rate(r.sb,r.sp)]))}
      <p class="muted small">Personas: sesiones únicas por día (sin cookie), desde el 26/11/2026. Sin tráfico interno ni pedidos de prueba. Desde el 29/11/2026 tampoco cuentan robots ni rastreadores.</p>
      ${panelControl(all,since,table,esc,mode)}<p><a href="/admin/revision-liquidaciones">Revisar liquidaciones anteriores a 1.3.0</a></p><h2>Embudo por servicio (eventos)</h2>${table(['Servicio','Visitas','Inicios de formulario','Vistas previas','Inicios de pago','Compras','Abandono visita → formulario','Abandono formulario → vista previa','Abandono vista previa → pago','Abandono pago → compra','Visita → compra'],bySlug.map(r=>[esc(r.slug),r.views,r.starts,r.previews,r.checkouts,r.purchases,drop(r.views,r.starts),drop(r.starts,r.previews),drop(r.previews,r.checkouts),drop(r.checkouts,r.purchases),rate(r.purchases,r.views)]))}
      <h2>Canal y servicio</h2>${table(['Canal','Servicio','Visitas','Vistas previas','Inicios de pago','Compras','Visita → compra'],byChannel.map(r=>[esc(r.channel),esc(r.slug),r.views,r.previews,r.checkouts,r.purchases,rate(r.purchases,r.views)]))}
      <h2>Ingresos por servicio y canal (${live?'producción':'prueba'})</h2>${table(['Servicio','Canal','Ventas','Ingresos'],revenue.map(r=>[esc(r.slug),esc(r.channel),r.n,ars(r.cents)]))}
      <p class="muted small">Para el costo por venta, dividí el gasto del período en Google Ads o Meta por las compras de ese canal.</p>
      <h2>Precios</h2>${table(['Servicio','Precio base (release)','Precio vigente','Cambiar precio'],prices.map(({s:x,base,override})=>[esc(x.name),validCents(base)?ars(base):'—',price(x)?ars(price(x))+(override?` <span class="muted small">(panel, ${esc(override.updated.slice(0,10))})</span>`:''):'No a la venta',post('/admin/precio',`<input type="hidden" name="slug" value="${esc(x.slug)}"><label class="sr-only" for="p-${esc(x.slug)}">Nuevo precio</label><input id="p-${esc(x.slug)}" name="precio" inputmode="decimal" placeholder="Ej. 7.900" maxlength="12" size="9">${button('Guardar')}${override?' <button name="reset" value="1" class="ghost">Volver al base</button>':''}`)]))}
      <h2>Cupones</h2>${table(['Código','Descuento','Servicio','Usos','Vence','Estado','Acción'],coupons.map(c=>[esc(c.code),c.pct+'%',esc(c.slug?getService(c.slug)?.name||c.slug:'Todos'),c.used+(c.max_uses!=null?' / '+c.max_uses:''),esc(c.expires||'—'),c.active?'Activo':'Pausado',post('/admin/cupon/estado',`<input type="hidden" name="code" value="${esc(c.code)}">`+button(c.active?'Pausar':'Activar'))]))}
      ${post('/admin/cupon',`<fieldset><legend>Nuevo cupón</legend><label>Código<input name="code" required maxlength="30" pattern="[A-Za-z0-9_-]{3,30}" autocapitalize="characters"></label><label>Descuento (%)<input name="pct" type="number" min="1" max="90" required></label><label>Servicio<select name="slug">${slugOptions}</select></label><label>Usos máximos (vacío = sin límite)<input name="max" type="number" min="1"></label><label>Vence (opcional)<input name="expires" type="date"></label>${button('Crear cupón')}</fieldset>`)}
      <h2>Cambios en el panel</h2>${table(['Fecha','Usuario','Acción','Detalle'],log.map(l=>[esc(l.created.slice(0,16).replace('T',' ')),esc(l.email||'—'),esc(l.action),esc(l.detail)]))}
      <h2>Importes de pedidos con pago aprobado</h2>${table(['Ambiente','Estado','Pedidos','Importe bruto'],sales.map(r=>[esc(r.mode),esc(statuses[r.state]),r.quantity,ars(r.cents)]))}
      <h2>Pedidos recientes</h2>${table(['Referencia','Correo','Servicio','Importe','Estado','Aviso','Contenido entregado','Métricas'],rows.map(o=>[esc(o.id),esc(o.email),esc(o.slug),ars(o.cents)+(o.coupon?` <span class="muted small">(${esc(o.coupon)})</span>`:''),esc(statuses[o.state]),esc(o.delivery||'—'),esc(o.accessed_at?.slice(0,16).replace('T',' ')||'No'),o.internal?'Interno':post('/admin/pedido/prueba',`<input type="hidden" name="id" value="${esc(o.id)}">`+button(o.test?'Contar de nuevo':'Marcar como prueba'))+(o.test?' <span class="muted small">(prueba)</span>':'')]))}
      <h2>Preferencias pendientes de verificar</h2>${table(['Pedido','Servicio','Intento'],review.map(r=>[esc(r.id),esc(r.slug),esc(r.created)]))}
      <h2>Pagos adicionales para conciliar</h2>${table(['Pedido','ID en Mercado Pago','Estado'],duplicates.map(r=>[esc(r.order_id),esc(r.id),esc(r.status)]))}
      <h2>Ventas por canal de llegada</h2>${table(['Canal','Visitas','Vistas previas','Inicios de pago','Compras','Visita → compra'],all(`SELECT COALESCE(channel,'directo') channel,SUM(kind='view_item') views,SUM(kind='preview') previews,SUM(kind='begin_checkout') checkouts,SUM(kind='purchase') purchases FROM events WHERE internal=0 GROUP BY 1 ORDER BY purchases DESC,views DESC`).map(r=>[esc(r.channel),r.views,r.previews,r.checkouts,r.purchases,rate(r.purchases,r.views)]))}
      <h2>Embudo por servicio y página de entrada</h2>${periodNav}${table(['Servicio','Entrada','Visitas','Inicios de formulario','Vistas previas','Inicios de pago','Compras','Visita → compra','Vista previa → compra'],funnel.map(r=>[esc(r.slug),esc(r.source==='ficha'?'Ficha del servicio':(c=>c?caseUrl(c):r.source)(cases.find(x=>x.path===r.source))),r.views,r.starts,r.previews,r.checkouts,r.purchases,rate(r.purchases,r.views),rate(r.purchases,r.previews)]))}
      <p class="muted small">Conteos de eventos: una persona puede generar varias visitas o vistas previas.</p>
      <h2>Eventos de conversión</h2>${table(['Servicio','Evento','Cantidad'],metrics.map(r=>[esc(r.slug),esc(r.kind),r.quantity]))}
      <h2>Google Ads: conversiones</h2><p>${adsFeedToken()?`Carga programada en Google Ads (Objetivos → Conversiones → Cargas → Programar, origen HTTPS): <code>${esc(origin)}/conversiones/${esc(adsFeedToken())}.csv</code>. Ventas con clic de Google en los últimos 90 días: ${one("SELECT COUNT(*) n FROM orders WHERE gclid IS NOT NULL AND state='ready' AND mode=? AND internal=0 AND COALESCE(test,0)=0",mode).n}.`:'Requiere DATA_KEY.'}</p>
      ${outreachPanel()}
      ${arcaPanel()}
      <h2>Enviar un correo desde el sitio</h2>${post('/admin/correo','<label>Para<input name="to" type="email" required maxlength="254"></label><label>Asunto<input name="subject" required maxlength="200"></label><label>Texto<textarea name="body" required maxlength="8000" rows="10"></textarea></label><p class="muted small">Sale desde '+esc(env.MAIL_FROM||'el correo del sitio')+'; las respuestas llegan a soporte@categoriaclara.com.ar.</p>'+button('Enviar correo'))}
      <h2>Solicitudes de arrepentimiento</h2>${table(['Código','Pedido','Correo','Contenido entregado','Estado','Acción'],requests.map(r=>[esc(r.id),esc(r.reference),esc(r.email),esc(r.accessed_at?.slice(0,16).replace('T',' ')||'No'),esc(r.status),r.status==='received'?post('/admin/arrepentimiento',`<input type="hidden" name="id" value="${esc(r.id)}">`+button('Marcar atendida')):'—']))}`);
  }
  if(method==='POST'&&path==='/admin/pedido/prueba'){
    if(!admin(user)) fail(403,'Área restringida.');
    const v=await form(req);
    const o=one('SELECT id,test FROM orders WHERE id=?',String(v.id||''));
    if(!o) fail(404,'Pedido inexistente.');
    const t=o.test?0:1;
    sql('UPDATE orders SET test=? WHERE id=?',t,o.id);
    sql('UPDATE events SET internal=? WHERE id IN (?,?,?,?)',t,'submit:'+o.id,'checkout:'+o.id,'purchase:'+o.id,'report:'+o.id);
    sql('INSERT INTO admin_log VALUES (?,?,?,?,?)',randomUUID(),user.id,'pedido',`${o.id}: ${t?'marcado como prueba':'vuelve a contar'}`,time());
    return redirect(res,'/admin');
  }
  // Correo puntual desde el dominio del sitio (respuestas a soporte@), para contactos comerciales. Queda en el registro del panel.
  if(method==='POST'&&path==='/admin/correo'){
    if(!admin(user)) fail(403,'Área restringida.');
    limit(req,'admin-mail',20);
    const v=await form(req);
    const to=String(v.to||'').trim().toLowerCase(), subject=String(v.subject||'').trim().slice(0,200), body=String(v.body||'').replace(/\r\n/g,'\n').trim().slice(0,8000);
    if(!validEmail(to)||!subject||!body) fail(422,'Revisá el destinatario, el asunto y el texto.');
    if(!env.RESEND_KEY||!env.MAIL_FROM) fail(409,'El correo del sitio no está configurado.');
    const r=await sendMail(to,subject,body,'admin-'+hash(to+subject+body).slice(0,32),'soporte@categoriaclara.com.ar').catch(()=>null);
    if(!r?.ok) fail(502,'No se pudo enviar el correo. Probá de nuevo en unos minutos.');
    sql('INSERT INTO admin_log VALUES (?,?,?,?,?)',randomUUID(),user.id,'correo',`${to}: ${subject}`,time());
    return show('Correo enviado',`<h1>Correo enviado</h1><section class="panel"><p>Le enviamos «${esc(subject)}» a ${esc(to)} desde ${esc(env.MAIL_FROM)}. Las respuestas llegan a soporte@categoriaclara.com.ar.</p><a href="/admin">Volver</a></section>`);
  }
  const reciboTok=path.match(/^\/(retomar|baja)\/([a-f0-9]{48})$/);
  if(method==='GET'&&reciboTok){
    const lead=one('SELECT * FROM recibo_leads WHERE token=?',reciboTok[2]);
    if(!lead||Date.parse(lead.created)<=Date.now()-30*86400000) return show('Enlace vencido','<h1>Este enlace ya no está disponible</h1><section class="panel"><p>Guardamos los datos 30 días. Podés volver a calcular en un minuto.</p><a class="button" href="/servicios/liquidacion-final">Ir a la calculadora</a></section>',{status:410});
    if(reciboTok[1]==='baja'){sql('UPDATE recibo_leads SET unsub=1 WHERE id=?',lead.id);return show('Listo','<h1>No te vamos a escribir más</h1><section class="panel"><p>Te dimos de baja de los correos de esta consulta.</p></section>');}
    const v=datosRecibo(lead);
    if(!botNow()) event('recibo_return',lead.slug,undefined,'correo');
    const {cobrado,pagado,...datos}=v;
    if(!datos.sacCobrado){
      delete datos.sacCobrado;
      delete datos.sacPagado;
    }
    const inputs=Object.entries(datos).map(([k,x])=>`<input type="hidden" name="${esc(k)}" value="${esc(x)}">`).join('');
    const destino='/servicios/'+lead.slug;
    if(!datos.sacCobrado){
      const preguntas=getService(lead.slug).fields
        .filter(f=>['sacCobrado','sacPagado','cobrado','pagado'].includes(f.key))
        .map(f=>fieldHtml(f)).join('');
      return show('Tu resultado',`<h1>Tu liquidación guardada</h1><section class="panel">
        <p>Conservamos tus fechas y tu sueldo. Para calcular el saldo necesitamos confirmar el aguinaldo.</p>
        ${post(destino,inputs+preguntas+'<input type="hidden" name="desde_recibo" value="si"><button name="action" value="preview">Ver mi resultado</button>')}</section>`);
    }
    const comparar=post(destino,inputs+`<input type="hidden" name="desde_recibo" value="si"><input type="hidden" name="cobrado" value="si">
      <label>¿Cuánto recibiste en mano?<input name="pagado" inputmode="decimal" placeholder="Ej.: 1.250.000" autocomplete="off" required></label>
      <button name="action" value="preview">Comparar mi pago gratis</button>`);
    const volver=post(destino,inputs+'<input type="hidden" name="cobrado" value="no"><button class="secondary" name="action" value="preview">Volver a ver mi estimación</button>');
    return show('Tu resultado',`<h1>Tu liquidación guardada</h1><section class="panel"><h2>¿Ya te pagaron?</h2>
      <p>Usamos las fechas y el sueldo que cargaste. Ingresá el total neto de la liquidación para compararlo con nuestra estimación.</p>
      ${comparar}<h2>Si todavía estás esperando</h2>${volver}</section>`);
  }
  if(method==='GET'&&path==='/baja-contacto'){
    const e=String(url.searchParams.get('e')||'').toLowerCase(), t=String(url.searchParams.get('t')||'');
    if(e&&t===bajaToken(e)) sql("INSERT INTO outreach(email,segmento,state,created) VALUES (?,?,?,?) ON CONFLICT(email) DO UPDATE SET state='baja'",e,'baja','baja',time());
    return show('Listo','<h1>No les vamos a escribir más</h1><section class="panel"><p>Quitamos esta dirección de nuestros contactos.</p></section>');
  }
  if(method==='POST'&&path==='/admin/contactos'){
    if(!admin(user)) fail(403,'Área restringida.');
    const v=await form(req);
    let nuevos=0;
    for(const linea of String(v.lista||'').split(/\r?\n/).slice(0,500)){
      const [email,nombre,seg]=linea.split(';').map(x=>String(x||'').trim());
      const e=email.toLowerCase();
      if(!validEmail(e)||!['contable','abogado'].includes(seg)) continue;
      if(one("SELECT 1 FROM users WHERE email=?",e)) continue; // clientes: no se les escribe por acá
      const r=sql('INSERT OR IGNORE INTO outreach(email,nombre,segmento,created) VALUES (?,?,?,?)',e,nombre.slice(0,80)||null,seg,time());
      nuevos+=Number(r.changes||0);
    }
    sql('INSERT INTO admin_log VALUES (?,?,?,?,?)',randomUUID(),user.id,'contactos',`${nuevos} contactos cargados`,time());
    return redirect(res,'/admin');
  }
  if(path==='/admin/arca.csr'||path.startsWith('/admin/arca/')){
    if(!admin(user)) fail(403,'Área restringida.');
    if(!key) fail(409,'Requiere DATA_KEY.');
    if(method==='GET'&&path==='/admin/arca.csr'){
      if(!env.ARCA_CUIT) fail(409,'Falta ARCA_CUIT en la configuración del servidor.');
      res.setHeader('Content-Disposition','attachment; filename="categoriaclara.csr"');
      return plain(res,200,arca.csr(arcaKey(),{cuit:env.ARCA_CUIT,org:release.business||'Categoria Clara',alias:'categoriaclara'}),'application/pkcs10');
    }
    if(method==='POST'&&path==='/admin/arca/certificado'){
      const v=await form(req);
      const pem=String(v.cert||'').trim();
      let ok=false;try{ok=new X509Certificate(pem).checkPrivateKey(createPrivateKey(arcaKey()));}catch{}
      if(!ok) fail(422,'Ese certificado no corresponde al pedido (CSR) generado por este servidor.');
      arcaSet('cert',pem+'\n');sql("DELETE FROM arca_config WHERE k LIKE 'ticket:%'");
      sql('INSERT INTO admin_log VALUES (?,?,?,?,?)',randomUUID(),user.id,'arca','certificado cargado',time());
      return redirect(res,'/admin');
    }
    if(method==='POST'&&path==='/admin/arca/probar'){
      await form(req);
      let msg;try{msg=`Conexión correcta. Último comprobante C autorizado en el punto de venta ${esc(env.ARCA_PTO_VTA)}: ${await arca.ultimo({t:await arcaTicket(),cuit:env.ARCA_CUIT,ptoVta:Number(env.ARCA_PTO_VTA),env:arcaEnv})}.`;}catch(error){msg='Error: '+esc(error.message);}
      return show('ARCA',`<h1>Prueba de ARCA</h1><section class="panel"><p>${msg}</p><a href="/admin">Volver</a></section>`);
    }
    fail(404,'No encontrado.');
  }
  if(method==='POST'&&['/admin/precio','/admin/cupon','/admin/cupon/estado'].includes(path)){
    if(!admin(user)) fail(403,'Área restringida.');
    const v=await form(req);
    const audit=(action,detail)=>sql('INSERT INTO admin_log VALUES (?,?,?,?,?)',randomUUID(),user.id,action,detail,time());
    if(path==='/admin/precio'){
      const x=catalog.find(c=>c.sellable&&c.slug===v.slug);
      if(!x) fail(422,'Servicio inválido.');
      if(v.reset){sql('DELETE FROM price_overrides WHERE slug=?',x.slug);audit('precio',`${x.slug}: vuelve al precio base`);}
      else{
        let c;try{c=amount(String(v.precio||''));}catch{c=NaN;}
        if(!validCents(c)) fail(422,'Ingresá un precio entre $1 y $1.000.000.');
        sql('INSERT INTO price_overrides VALUES (?,?,?,?) ON CONFLICT(slug) DO UPDATE SET cents=excluded.cents,updated=excluded.updated,by=excluded.by',x.slug,c,time(),user.id);
        audit('precio',`${x.slug}: ${ars(c)}`);
      }
    }
    if(path==='/admin/cupon'){
      const code=String(v.code||'').trim().toUpperCase();
      const pct=Number(v.pct), max=v.max?Number(v.max):null;
      if(!/^[A-Z0-9_-]{3,30}$/.test(code)) fail(422,'El código lleva de 3 a 30 letras, números, guiones o guiones bajos.');
      if(!Number.isInteger(pct)||pct<1||pct>90) fail(422,'El descuento va de 1% a 90%.');
      if(max!=null&&!(Number.isInteger(max)&&max>=1)) fail(422,'Revisá los usos máximos.');
      if(v.slug&&!catalog.some(c=>c.sellable&&c.slug===v.slug)) fail(422,'Servicio inválido.');
      if(v.expires&&!/^\d{4}-\d{2}-\d{2}$/.test(v.expires)) fail(422,'Revisá la fecha de vencimiento.');
      if(one('SELECT 1 FROM coupons WHERE code=?',code)) fail(409,'Ya existe un cupón con ese código.');
      sql('INSERT INTO coupons(code,pct,slug,max_uses,expires,created) VALUES (?,?,?,?,?,?)',code,pct,v.slug||null,max,v.expires||null,time());
      audit('cupón',`${code}: ${pct}%${v.slug?' en '+v.slug:''}${max?`, ${max} usos`:''}${v.expires?', vence '+v.expires:''}`);
    }
    if(path==='/admin/cupon/estado'){
      const c=one('SELECT * FROM coupons WHERE code=?',String(v.code||''));
      if(!c) fail(404,'Cupón inexistente.');
      sql('UPDATE coupons SET active=? WHERE code=?',c.active?0:1,c.code);
      audit('cupón',`${c.code}: ${c.active?'pausado':'activado'}`);
    }
    return redirect(res,'/admin');
  }
  if(method==='POST'&&path==='/admin/arrepentimiento'){
    if(!admin(user)) fail(403,'Área restringida.');
    const {id}=await form(req);
    sql("UPDATE withdrawals SET status='handled' WHERE id=?",String(id));
    return redirect(res,'/admin');
  }
  // Carga programada de conversiones de Google Ads: ventas pagas (no internas, no de prueba, no devueltas) con gclid, últimos 90 días.
  if(method==='GET'&&path.startsWith('/conversiones/')){
    const token=adsFeedToken();
    const same=(a,b)=>timingSafeEqual(createHash('sha256').update(a).digest(),createHash('sha256').update(b).digest());
    // Dos rutas válidas para el mismo archivo: Google guarda las columnas por dirección, la segunda sirve para volver a leerlas.
    if(!token||!(same(path,`/conversiones/${token}.csv`)|same(path,`/conversiones/${token}/compras.csv`))) fail(404,'No encontramos esa página.');
    const since=new Date(Date.now()-90*86400000).toISOString();
    const fmt=iso=>{const d=new Date(new Date(iso).getTime()-3*3600000).toISOString();return `${d.slice(0,10)} ${d.slice(11,19)}-03:00`;};
    // Encabezado en la primera fila (el Administrador de datos de Google la toma como nombres de columna) y hora con zona.
    const rows=all("SELECT o.id,o.gclid,o.cents,COALESCE(r.created,o.created) at FROM orders o LEFT JOIN reports r ON r.order_id=o.id WHERE o.gclid IS NOT NULL AND o.state='ready' AND o.mode=? AND o.internal=0 AND COALESCE(o.test,0)=0 AND o.created>? ORDER BY o.created",mode,since);
    const csv=['Order ID,Google Click ID,Conversion Name,Conversion Time,Conversion Value,Conversion Currency',...rows.map(r=>`${r.id},${r.gclid},Compra de informe,${fmt(r.at)},${(r.cents/100).toFixed(2)},ARS`)].join('\n')+'\n';
    res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Cache-Control':'no-store','X-Robots-Tag':'noindex'});
    return res.end(csv);
  }
  if(path==='/arrepentimiento'){
    if(method==='GET') return show('Botón de arrepentimiento',`<h1>Botón de arrepentimiento</h1><p>Podés enviar tu solicitud sin iniciar sesión. Guardá el código de recepción.</p>${post(path,'<label>Referencia de pedido o comprobante<input name="reference" maxlength="100" required></label><label>Correo de contacto<input name="email" type="email" maxlength="254" required></label>'+button('Enviar solicitud'))}`);
    limit(req,'withdrawal',10);
    const {reference,email}=await form(req);
    if(!reference?.trim()||reference.length>100||!email||email.length>254||!/^\S+@\S+\.\S+$/.test(email)) fail(422,'Revisá la referencia y el correo.');
    const id=randomUUID();
    sql("INSERT INTO withdrawals VALUES (?,?,?,'received',?)",id,reference,email,time());
    return show('Solicitud recibida',`<h1>Solicitud recibida</h1><p>Código de recepción <strong>${id}</strong></p>`,{status:201});
  }
  if(method==='GET'&&['/privacidad','/terminos'].includes(path)){
    const privacy=path==='/privacidad';
    const content=privacy?release.privacy:release.terms;
    return show(privacy?'Privacidad':'Términos',`<h1>${privacy?'Privacidad':'Términos'}</h1><section class="panel">${content?String(content).split('\n').map(p=>`<p>${esc(p)}</p>`).join(''):'<p>Instancia de desarrollo. Usá únicamente datos de prueba. La documentación comercial requiere aprobación antes del lanzamiento.</p>'}</section>`);
  }
  fail(404,'No encontramos esa página.');
}

if(process.argv[2]==='admin'){
  if(!adminEmail||one('SELECT id FROM users WHERE email=?',adminEmail)) throw Error('Configurá un ADMIN_EMAIL nuevo. Si la cuenta existe, requiere revisión.');
  let secret='';
  for await(const chunk of process.stdin) secret+=chunk;
  secret=secret.trim();
  if(secret.length<16||secret.length>128) throw Error('Usá una contraseña administrativa de 16 a 128 caracteres.');
  const id=randomUUID();
  const encoded=await password(secret);
  atomic(db,()=>{
    sql('INSERT INTO users VALUES (?,?,?)',id,adminEmail,encoded);
    sql('INSERT INTO admins VALUES (?)',id);
  });
  console.log('Cuenta administrativa creada.');
} else if(process.argv[2]==='respaldo'){
  const target=process.argv[3]||`respaldo-${new Date().toISOString().slice(0,19).replace(/[:T]/g,'-')}.sqlite`;
  if(!/^[\w./-]+\.sqlite$/.test(target)||existsSync(target)) throw Error('Indicá un archivo .sqlite nuevo, sin espacios ni comillas.');
  db.exec(`VACUUM INTO '${target}'`);
  console.log(`Respaldo creado en ${target}. Guardá aparte la DATA_KEY: sin ella no se pueden leer los reclamos.`);
} else if(process.argv[2]==='contactos'){
  let n=0;for(let i=0;i<Number(process.argv[3]||1);i++) n+=await outreachNext(process.argv[4]?new Date(process.argv[4]):undefined);
  console.log(`${n} correos comerciales procesados.`);
} else if(process.argv[2]==='recibos'){
  console.log(`${await reciboFollowups()} correos de recibo enviados.`);
} else if(process.argv[2]==='recordatorios'){
  console.log(`${await remindPending()} recordatorios enviados.`);
} else if(process.argv[2]==='avisos'){
  // Corre una vez los avisos del portal; con una fecha (AAAA-MM-DD) simula ese día (pruebas).
  console.log(`${await runPortalAlerts(process.argv[3]?new Date(process.argv[3]+'T12:00:00Z'):new Date())} avisos enviados.`);
} else if(process.argv[2]==='depurar'){
  if(!retention) throw Error('Configurá RETENTION_DAYS para depurar.');
  console.log(`${purge()} pedidos depurados.`);
} else if(process.argv[2]==='conciliar'){
  if(!await reconcile(process.argv[3]||'')){
    console.error('El pago no coincide con un pedido de este ambiente.');
    process.exitCode=1;
  } else console.log('Pago conciliado con la API de Mercado Pago.');
} else {
  createServer((req,res)=>{
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','same-origin');
    res.setHeader('Content-Security-Policy',"default-src 'none'; connect-src 'self' https://www.facebook.com https://connect.facebook.net https://www.google.com https://googleads.g.doubleclick.net https://www.googleadservices.com https://pagead2.googlesyndication.com; img-src 'self' https://www.facebook.com https://www.google.com https://www.google.com.ar https://googleads.g.doubleclick.net https://www.googleadservices.com; frame-src https://td.doubleclick.net https://bid.g.doubleclick.net; style-src 'self'; script-src 'self' https://connect.facebook.net https://www.googletagmanager.com https://www.googleadservices.com https://googleads.g.doubleclick.net https://www.google.com; form-action 'self' https://*.mercadopago.com.ar https://*.mercadopago.com; base-uri 'none'; frame-ancestors 'none'");
    if(secure) res.setHeader('Strict-Transport-Security','max-age=31536000');
    let ch={channel:'directo',set:false};
    try{ if(req.method==='GET'){ch=channelFor(req,new URL(req.url,origin)); if(ch.set) res.setHeader('Set-Cookie',`cc_src=${ch.channel}; Path=/; Max-Age=2592000; SameSite=Lax${secure?'; Secure':''}; HttpOnly`);} else { const c=(req.headers.cookie||'').match(/(?:^|;\s*)cc_src=([a-z0-9_-]{1,30})/)?.[1]; if(c) ch={channel:c,set:false}; } }catch{}
    // Tráfico interno: /?internal=1 marca este dispositivo por un año (/?internal=0 lo desmarca).
    const qi=req.method==='GET'?new URL(req.url,origin).searchParams.get('internal'):null;
    if(qi==='1'||qi==='0') res.appendHeader('Set-Cookie',`cc_internal=${qi==='1'?'1; Max-Age=31536000':'; Max-Age=0'}; Path=/; SameSite=Lax${secure?'; Secure':''}; HttpOnly`);
    const internal=qi==='1'||(qi!=='0'&&/(?:^|;\s*)cc_internal=1/.test(req.headers.cookie||''));
    const ip=env.TRUST_PROXY==='1'?req.headers['x-real-ip']||req.socket.remoteAddress:req.socket.remoteAddress;
    const session=createHash('sha256').update(sessionSalt()).update(String(ip)).update(String(req.headers['user-agent']||'')).digest('hex').slice(0,16);
    let gclid=(req.headers.cookie||'').match(/(?:^|;\s*)cc_gclid=([A-Za-z0-9_-]{10,200})/)?.[1]||null;
    try{ const g=req.method==='GET'?new URL(req.url,origin).searchParams.get('gclid'):null; if(g&&GCLID.test(g)){ gclid=g; res.appendHeader('Set-Cookie',`cc_gclid=${g}; Path=/; Max-Age=7776000; SameSite=Lax${secure?'; Secure':''}; HttpOnly`);} }catch{}
    const ua=String(req.headers['user-agent']||'');
    const bot=!ua||BOT_UA.test(ua);
    reqStore.run({channel:ch.channel,session,internal,gclid,bot},()=>route(req,res)).catch(error=>{
      if(res.headersSent){res.destroy();return;}
      if(!error.status) console.error('Error interno:',error.code||error.name);
      if(req.url.startsWith('/api/')){res.writeHead(error.status||500,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});return res.end(JSON.stringify({error:error.status?error.message:'No se pudo procesar la solicitud.'}));}
      page(res,error.status===404?'Página no encontrada':'Error',`<section class="panel error"><h1>${error.status||500}</h1><p>${esc(error.status?error.message:'No se pudo procesar la solicitud.')}</p><a href="/">Ir al inicio</a></section>`,{status:error.status||500});
    });
  }).listen(Number(env.PORT||3000),env.HOST||'127.0.0.1',()=>console.log('Categoría Clara en '+origin));
}
