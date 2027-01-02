const ruta='/servicios/liquidacion-final';
const moneda=n=>n.toLocaleString('es-AR',{style:'currency',currency:'ARS'});
export const portada=`<div class="lf-options">
<a href="${ruta}?cobrado=no#calcular" data-cobro="no"><strong>Todavía no cobré</strong>Ver qué me corresponde →</a>
<a href="${ruta}?cobrado=si#calcular" data-cobro="si"><strong>Ya me pagaron</strong>Comparar con lo que recibí →</a></div>
<p class="small">Cálculo automático y orientativo. No incluye una revisión profesional individual. <a href="mailto:soporte@categoriaclara.com.ar">Consultá a soporte</a> · <a href="/estudios">Para estudios</a></p>`;
// La versión B (total aproximado gratis) quedó apagada: todas las sesiones ven la A. El panel conserva el historial de B.
export const variante=()=>'A';
export function control(d,v,preview,input,esc){
  const mensaje={
    a_favor:preview.headline,
    en_contra:'Cobraste más que nuestra estimación. Puede haber adicionales de convenio o acuerdos particulares.',
    ok:'Lo que cobraste está dentro del margen de la estimación.',
    pendiente:v==='B'?'Esta es una primera referencia para cuando te paguen.':'Estos son los conceptos para controlar cuando te paguen.'
  };
  const diferencia=d.estado==='a_favor';
  return `<p class="lead headline">${esc(mensaje[d.estado])}</p>
  <section class="total-card" aria-label="Total estimado">
  ${diferencia?`<p class="total-label">Diferencia aproximada</p><p class="total-amount falta">${esc(preview.total.falta)}</p>`:''}
  ${d.estado==='pendiente'?(v==='B'?`<p class="total-label">En mano, aproximadamente</p><p class="total-amount">${moneda(Math.round(d.neto/1000)*1000)}</p>`:'<p class="total-label">Tu guía de control</p><p>El PDF incluye el neto, los descuentos y el cálculo por concepto.</p>'):
  `<dl class="total-rows"><dt>Cobraste</dt><dd>${moneda(input.pagado)}</dd><dt>Neto estimado</dt><dd>${moneda(d.neto)}</dd><dt>Margen de comparación</dt><dd>± ${moneda(d.margen)}</dd></dl>`}
  <p class="total-note">La estimación depende de los datos ingresados. El total por sí solo no permite determinar si hay una deuda o qué rubro explica una diferencia. Revisá los adicionales y descuentos de tu convenio.</p>`;
}
const motivos={importe:'Solo buscaba un importe aproximado',precio:'Me pareció caro',confianza:'Tengo dudas sobre el cálculo',gratis:'Encontré una opción gratis',detalle:'No entendí qué incluye',espera:'Todavía no me pagaron',otro:'Otro motivo'};
export const encuesta=`<aside class="panel lf-survey" hidden><h2>¿Qué te faltó para comprar el informe?</h2><p>Opcional · Elegí un motivo, sin dejar datos de contacto.</p>
${Object.entries(motivos).map(([key,label])=>`<button type="button" class="secondary" data-motivo="${key}">${label}</button>`).join('')}
<p role="status"></p></aside>`;
export const senal=k=>k==='lf_muestra'||Object.keys(motivos).some(x=>'lf_encuesta_'+x===k);
export const planes=`<section class="block"><h2>Paquetes para estudios · propuesta piloto</h2>
<p>Precios de referencia sujetos a confirmación. Consultar no genera cargos ni activa créditos.</p><div class="lf-options">
${[[10,29000],[30,69000],[100,149000]].map(([n,p])=>`<a href="mailto:soporte@categoriaclara.com.ar?subject=Consulta%20por%20${n}%20informes"><strong>${n} informes · ${moneda(p)}</strong>${moneda(p/n)} por informe · Consultar →</a>`).join('')}</div></section>`;
export function comparador(rubros,esc){
  if(!rubros?.length)return '';
  return `<section class="panel lf-compare"><h2>Compará con tu recibo</h2>
  <p>Pegá solo los renglones con concepto e importe, uno por línea, o completalos a mano. Quitá nombre, DNI y CUIL. El comparador procesa los datos en tu navegador.</p>
  <label>Conceptos del recibo<textarea autocomplete="off" maxlength="12000" placeholder="Vacaciones 150.000,00"></textarea></label>
  <button type="button" data-read>Proponer importes</button><p role="status"></p>
  <p>Verificá cada valor sugerido. Ingresá importes brutos, descuentos en positivo y cero para un concepto ausente. Los campos vacíos quedan sin comparar.</p>
  ${rubros.map(([nombre,valor])=>`<label class="lf-line" data-valor="${valor}"><strong>${esc(nombre)}</strong>Estimado ${moneda(valor)}<input inputmode="decimal" autocomplete="off" placeholder="Importe del recibo"><output></output></label>`).join('')}
  <p>Las diferencias son por rubro y no incluyen conceptos adicionales. Si necesitás aclaraciones, podés pedirle al empleador el detalle de las bases y descuentos.</p>
  <button type="button" class="secondary" data-export>Descargar comparación CSV</button> <button type="button" class="secondary" data-clear>Borrar datos del recibo</button></section><script type="module" src="/comparar.js"></script>`;
}
export function panelControl(all,since,table,esc,mode){
 const rows=all(`WITH cohort AS (
 SELECT session,min(created) first_seen,min(kind) tipo FROM events
 WHERE internal=0 AND slug='liquidacion-final' AND created>=? AND session IS NOT NULL
 AND kind IN ('lf_pendiente_A','lf_pendiente_B','lf_ok_A','lf_en_contra_A','lf_a_favor_A')
 GROUP BY session HAVING count(distinct kind)=1)
 SELECT tipo,count(distinct c.session) vistas,
 count(distinct case when e.kind='lf_muestra' then c.session end) ejemplo,
 count(distinct case when e.kind='cta_click' then c.session end) clics,
 count(distinct case when e.kind='begin_checkout' then c.session end) pagos,
 count(distinct case when o.state='ready' and o.internal=0 and o.test=0 and o.mode=? then o.id end) ventas
 FROM cohort c JOIN events e ON e.session=c.session AND e.slug='liquidacion-final' AND e.internal=0 AND e.created>=c.first_seen
 LEFT JOIN orders o ON substr(e.id,8)=o.id AND e.kind='checkout_submit' GROUP BY tipo`,since,mode);
 const names={lf_pendiente_A:'Sin cobrar · conceptos',lf_pendiente_B:'Sin cobrar · aproximado',lf_ok_A:'Dentro del margen',lf_en_contra_A:'Cobró más',lf_a_favor_A:'Cobró menos'};
 const survey=all("SELECT kind,count(distinct session) n FROM events WHERE internal=0 AND created>=? AND slug='liquidacion-final' AND kind GLOB 'lf_encuesta_*' GROUP BY kind ORDER BY n DESC",since);
 const recibos=Object.fromEntries(all(`SELECT kind,count(distinct session) n FROM events
 WHERE internal=0 AND created>=? AND slug='liquidacion-final'
 AND kind IN ('recibo_lead','recibo_return','recibo_comparado') GROUP BY kind`,since).map(r=>[r.kind,r.n]));
 const [ads]=all("SELECT count(*) ventas,coalesce(sum(cents),0) ingresos FROM orders WHERE created>=? AND state='ready' AND approved_payment IS NOT NULL AND mode=? AND internal=0 AND test=0 AND slug='liquidacion-final' AND channel='google_ads'",since,mode);
 return `<h2>Liquidación final · resultado y compra</h2><p>Sesiones diarias con un único tipo de resultado desde la actualización. Ventas por pedido aprobado y disponible. El grupo aproximado se asigna por sesión. Una misma persona puede volver otro día.</p>
 ${table(['Resultado','Sesiones','Vieron ejemplo','Clics','Inicios de pago','Ventas'],rows.map(r=>[names[r.tipo],r.vistas,r.ejemplo,r.clics,r.pagos,r.ventas]))}
 <h3>Cálculos guardados por correo</h3>
 ${table(['Solicitudes','Aperturas del enlace','Comparaciones realizadas'],[[recibos.recibo_lead||0,recibos.recibo_return||0,recibos.recibo_comparado||0]])}
 <p class="small">Sesiones por día en cada paso. Una apertura puede corresponder a un cálculo guardado en otro período.</p>
 <details class="panel" data-lf-ads data-ventas="${ads.ventas}" data-ingresos="${ads.ingresos}"><summary>Google Ads · costo por venta y margen</summary>
 <p>${ads.ventas} informes disponibles atribuidos a Ads · ${moneda(ads.ingresos/100)}. Usá el gasto de Liquidación Final del mismo período según fecha de pedido. Los importes ingresados no se guardan.</p>
 <label>Gasto publicitario en pesos<input type="number" min="0" step="0.01" required></label>
 <label>Otros costos totales del período en pesos<input type="number" min="0" step="0.01" placeholder="0"></label>
 <output aria-live="polite"></output></details>
 <h3>Motivos para no comprar</h3>${survey.length?table(['Motivo','Sesiones'],survey.map(r=>[esc(motivos[r.kind.slice(12)]||'Otro'),r.n])):'<p>Sin respuestas en el período.</p>'}`;
}
