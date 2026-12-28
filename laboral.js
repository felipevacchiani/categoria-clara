// Liquidación final y aguinaldo (Ley de Contrato de Trabajo 20.744, con los cambios de la Ley 27.802 vigente desde el 6/3/2026).
// Solo caracteres Latin-1 en las líneas (el PDF usa WinAnsi): nada de rayas largas ni símbolos fuera de ese juego.
import { choice } from './reclamos.js';

export const NORMAS = {
  id: 'LCT 20.744 con Ley 27.802 (6/3/2026)',
  aportes: 0.17, // jubilación 11% + PAMI 3% + obra social 3% sobre conceptos remunerativos
  // RIPTE (Secretaría de Seguridad Social): referencia para avisar cuándo puede aplicar el tope del art. 245.
  // El tope es 3 veces el promedio del convenio; en los convenios de sueldos más bajos ese promedio ronda la mitad
  // del RIPTE, así que desde 1,5 RIPTE el tope ya puede cambiar el resultado. Actualizar cuando se publique un dato nuevo.
  ripte: { valor: 2022244.09, periodo: 'septiembre de 2026' }
};
export const UMBRAL_TOPE = () => r2(NORMAS.ripte.valor * 1.5);

const DAY = 86400000;
const money = v => new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' }).format(v).replace(/ /g, ' ');
const num2 = v => new Intl.NumberFormat('es-AR', { maximumFractionDigits: 2 }).format(v);
const fmt = iso => iso.split('-').reverse().join('/');
const fail = m => { throw new Error(m); };
const utc = iso => Date.parse(iso + 'T00:00:00Z');
const iso = t => new Date(t).toISOString().slice(0, 10);
const daysIn = (y, m) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
const r2 = v => Math.round(v * 100) / 100;

// Antigüedad en años y meses completos entre dos fechas (inclusive el día de egreso).
function antiguedad(desde, hasta) {
  const a = new Date(utc(desde)), b = new Date(utc(hasta) + DAY);
  let meses = (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + (b.getUTCMonth() - a.getUTCMonth());
  if (b.getUTCDate() < a.getUTCDate()) meses--;
  const anios = Math.floor(meses / 12);
  // Comparar con la fecha límite, no con meses truncados. Si el mes de
  // destino es más corto, usar su último día sin desbordar al siguiente.
  const y = a.getUTCFullYear() + anios, m = a.getUTCMonth() + 3;
  const limite = Date.UTC(y, m, Math.min(a.getUTCDate(), daysIn(y, m)));
  return { anios, meses: meses % 12, total: meses, superaTres: b.getTime() > limite };
}

// ¿La antigüedad entre dos fechas (inclusive el día final) supera N años? Exactamente N años no los supera.
// Arts. 150 y 231 LCT: "no exceda de" 5, 10 y 20 años / "superior a" 5 años.
function excede(desde, hasta, n) {
  const lim = new Date(utc(desde));
  lim.setUTCFullYear(lim.getUTCFullYear() + n);
  return utc(hasta) + DAY > lim.getTime();
}

// Días de vacaciones anuales según la antigüedad al 31/12 del año (art. 150 LCT).
function diasVacaciones(ingreso, anio) {
  const al = `${anio}-12-31`;
  return !excede(ingreso, al, 5) ? 14 : !excede(ingreso, al, 10) ? 21 : !excede(ingreso, al, 20) ? 28 : 35;
}

// Semestre del aguinaldo que contiene una fecha.
function semestre(t) {
  const d = new Date(t), y = d.getUTCFullYear(), first = d.getUTCMonth() < 6;
  const inicio = Date.UTC(y, first ? 0 : 6, 1), fin = Date.UTC(y, first ? 5 : 11, first ? 30 : 31);
  return { inicio, fin, dias: (fin - inicio) / DAY + 1, nombre: `${first ? 'primer' : 'segundo'} semestre de ${y}` };
}

const MOTIVO = {
  sin_causa: { label: 'Me despidieron sin causa' },
  renuncia: { label: 'Renuncié' },
  prueba: { label: 'Me despidieron durante el período de prueba' }
};
const PREAVISO = { no: { label: 'No, me despidieron sin aviso previo' }, si: { label: 'Sí, me avisaron con anticipación (trabajé el preaviso)' } };
const VARIABLE = {
  no: { label: 'No, cobro solo el sueldo fijo' },
  habitual: { label: 'Sí, en 6 o más de los últimos 12 meses (horas extra, comisiones, premios)' },
  ocasional: { label: 'Sí, pero en menos de 6 de los últimos 12 meses' }
};
const COBRADO = { no: { label: 'Todavía no' }, si: { label: 'Sí, ya me pagaron (quiero compararla)' } };
const TOPE = { no: { label: 'No, o no lo sé (se calcula sin tope)' }, si: { label: 'Sí, sé el tope de mi convenio y quiero aplicarlo' } };

export const liquidacionFields = num => [
  choice('motivo', '¿Cómo terminó la relación laboral?', MOTIVO),
  { key: 'ingreso', label: 'Fecha de ingreso', type: 'date' },
  { key: 'egreso', label: 'Último día trabajado (fecha de egreso)', type: 'date' },
  { ...num('sueldo', 'Tu mejor sueldo bruto mensual del último año'), unit: 'pesos', hint: 'Si cobrás variables, cargá solo la parte fija y completá los adicionales por separado. Excluí aguinaldo y vacaciones.' },
  { ...choice('variable', '¿Cobrabas horas extra, comisiones o premios además del sueldo fijo?', VARIABLE), hint: 'Contá en cuántos de los últimos 12 meses los cobraste. Si fueron 6 o más, entran en la base de la indemnización (art. 245 LCT, Ley 27.802). Aguinaldo y vacaciones no cuentan.' },
  { ...num('promVariable', 'Promedio mensual de esos adicionales (últimos 6 meses)'), unit: 'pesos', show: 'variable:habitual', hint: 'Sumá lo que cobraste por horas extra, comisiones y premios en los últimos 6 meses y dividilo por 6.' },
  { ...num('promAnual', 'Promedio mensual de adicionales habituales del último año'), unit: 'pesos', show: 'variable:habitual', optional: true, hint: 'Opcional. Para despidos desde el 6/3/2026 usamos el mayor entre este promedio y el de 6 meses. Sin este dato se estima con el semestral. No cargues el mejor mes.' },
  { ...num('mejorVariable', 'Adicionales del mejor mes antes de la reforma'), unit: 'pesos', advanced: true, optional: true, hint: 'Solo para egresos anteriores al 6/3/2026. No se usa después de esa fecha.' },
  { ...num('promOcasional', 'Promedio mensual de esos adicionales (últimos 6 meses)'), unit: 'pesos', show: 'variable:ocasional', hint: 'Sumá lo que cobraste por esos conceptos en los últimos 6 meses y dividilo por 6.' },
  { ...num('tomadas', 'Días de vacaciones ya usados a cuenta del año de egreso'), unit: 'días', hint: 'No restes días de años anteriores aunque los hayas tomado este año. Si no usaste días del período actual, poné 0.' },
  { ...choice('preaviso', '¿Te avisaron del despido con anticipación?', PREAVISO), show: 'motivo:sin_causa' },
  { ...choice('tope', '¿Aplicás el tope de tu convenio a la indemnización?', TOPE), show: 'motivo:sin_causa', hint: 'Solo cambia el resultado si tu sueldo supera 3 veces el promedio de los sueldos de tu convenio (art. 245 LCT), algo que pasa en puestos jerárquicos. Si no sabés, elegí «No»: si tu sueldo es alto, te avisamos. Los topes se publican en argentina.gob.ar/trabajo/topes.' },
  { ...num('topeMonto', 'Tope indemnizatorio de tu convenio'), unit: 'pesos', show: 'tope:si', hint: 'Lo publica la Secretaría de Trabajo para cada convenio.' },
  ...[
    ['sueldoActual','Sueldo fijo bruto vigente al egreso','Por mes completo, si difiere del mejor sueldo.'],
    ['devengadoMes','Bruto remunerativo por los días del mes de egreso','Total real del período trabajado, con variables, sin SAC ni indemnizaciones. Reemplaza la estimación por días.'],
    ['devengadoPrevio','Brutos remunerativos anteriores del mismo semestre','Sumá los recibos desde enero o julio hasta el mes anterior al egreso. Incluí variables y excluí SAC e indemnizaciones. Si lo dejás vacío estimamos con el sueldo mensual.'],
    ['promVacaciones','Promedio de variables para vacaciones','Si elegís el promedio del año en vez del semestral, ingresalo acá. Solo si cobrás adicionales.']
  ].map(([key,label,hint])=>({...num(key,label),unit:'pesos',hint,optional:true,advanced:true})),
  { ...choice('sacCobrado', '¿Ya cobraste el aguinaldo de este semestre?', {no:{label:'No'},si:{label:'Sí'}}),
    hint: 'Contá solo el aguinaldo o anticipos del semestre del egreso (enero a junio o julio a diciembre) que cobraste antes de la liquidación final. Excluí el proporcional incluido en esa liquidación.' },
  { ...num('sacPagado', 'Aguinaldo bruto ya cobrado (opcional)'), unit:'pesos', show:'sacCobrado:si', optional:true,
    hint:'Si fue un anticipo, ingresá el importe bruto. Si lo dejás vacío, lo tomamos como cobrado completo y puede haber un ajuste.' },
  choice('cobrado', '¿Ya te pagaron la liquidación final?', COBRADO),
  { ...num('pagado', 'Total que te pagaron, en mano'), unit: 'pesos', show: 'cobrado:si', hint: 'El neto que cobraste por la liquidación final (el "total a cobrar" del recibo).' }
];

export function evaluateLiquidacion(x) { return detalleLiquidacion(x).lines; }
export function detalleLiquidacion(x) {
  const tIn = utc(x.ingreso), tOut = utc(x.egreso);
  if (!(tOut >= tIn)) fail('La fecha de egreso tiene que ser posterior a la de ingreso.');
  if (tOut - tIn > 60 * 366 * DAY) fail('Revisá la fecha de ingreso.');
  if (!(x.sueldo > 0)) fail('Ingresá tu sueldo bruto mensual.');
  if (x.tomadas < 0 || x.tomadas > 60) fail('Revisá los días de vacaciones tomados.');
  const sinCausa = x.motivo === 'sin_causa', prueba = x.motivo === 'prueba';
  const out = new Date(tOut), y = out.getUTCFullYear(), m = out.getUTCMonth(), dia = out.getUTCDate(), dm = daysIn(y, m);
  const ant = antiguedad(x.ingreso, x.egreso);
  const S = x.sueldo;
  // Los devengados informados reemplazan la aproximación mensual para haberes y SAC.
  // En la base del art. 245 solo si son mensuales y habituales (Ley 27.802: mejor remuneración mensual, normal y habitual).
  const prom = x.variable === 'habitual' ? x.promVariable : x.variable === 'ocasional' ? x.promOcasional : 0;
  if (x.variable && x.variable !== 'no' && !(prom > 0 || (x.variable === 'habitual' && prom === 0 && x.promAnual > 0))) fail('Ingresá el promedio mensual de tus adicionales.');
  const vigente = x.sueldoActual ?? S;
  if (!(vigente > 0) || vigente > S) fail('El sueldo fijo vigente debe ser positivo y no superar el mejor sueldo fijo.');
  const R = r2(vigente + prom);
  const reforma = x.egreso >= '2026-03-06';
  const habitual = x.variable === 'habitual';
  const adicionalBase = habitual ? Math.max(prom, (reforma ? x.promAnual : x.mejorVariable) ?? 0) : 0;
  const B = S + adicionalBase;
  const items = [];
  const inicioMes = Math.max(tIn, Date.UTC(y,m,1));
  const diasMes = (tOut - inicioMes) / DAY + 1;
  const haberes = x.devengadoMes ?? r2(R * diasMes / dm);
  items.push(['Días trabajados del mes', haberes, true, `${diasMes} de ${dm} días de ${String(m + 1).padStart(2, '0')}/${y}${x.devengadoMes != null ? ' (importe informado)' : ''}`]);

  // Art. 123: cada mes completo suma un sueldo, no una fracción de 181/184 días.
  const sem = semestre(tOut);
  const inicio = Math.max(sem.inicio,tIn);
  let anteriores = 0;
  for (let mes = new Date(inicio).getUTCMonth(); mes < m; mes++) {
    const dias = daysIn(y,mes);
    const primero = Math.max(Date.UTC(y,mes,1),inicio);
    anteriores += r2(R * ((Date.UTC(y,mes+1,1)-primero)/DAY) / dias);
  }
  const hayPrevios = inicio < Date.UTC(y,m,1);
  if (!hayPrevios && x.devengadoPrevio > 0) fail('No hay meses anteriores trabajados en este semestre. Revisá el acumulado.');
  const devengado = r2((x.devengadoPrevio ?? anteriores) + haberes);
  const sac = r2(devengado / 12);
  // Un 0 contradice el Sí: tomarlo como SAC impago mostraría un faltante que no existe.
  if (x.sacCobrado === 'si' && x.sacPagado === 0) fail('Si ya cobraste el aguinaldo, ingresá el importe bruto o dejalo vacío. Si no lo cobraste, elegí «No».');
  const completo = x.sacCobrado === 'si' && x.sacPagado == null;
  const anticipo = x.sacCobrado === 'no' ? 0 : completo ? sac : x.sacPagado ?? 0;
  const estimado = (hayPrevios && x.devengadoPrevio == null) || x.devengadoMes == null;
  items.push(['Aguinaldo (SAC) proporcional', Math.max(0,r2(sac-anticipo)), true,
    `art. 123 LCT, ${sem.nombre}, remuneraciones ${estimado?'estimadas':'informadas'} ${money(devengado)} / 12${completo?' (se tomó como cobrado completo sin importe informado, puede haber un ajuste)':anticipo?' menos SAC bruto cobrado '+money(anticipo):''}`]);

  // 3. Vacaciones no gozadas proporcionales (arts. 150, 155 y 156 LCT) y su SAC.
  const anual = diasVacaciones(x.ingreso, y);
  const desdeAnio = Math.max(Date.UTC(y, 0, 1), tIn);
  const diasAnio = (tOut - desdeAnio) / DAY + 1;
  const largo = (Date.UTC(y + 1, 0, 1) - Date.UTC(y, 0, 1)) / DAY;
  const vacDias = Math.max(0, r2(anual * diasAnio / largo - x.tomadas));
  const baseVac = vigente + (x.variable && x.variable !== 'no' ? x.promVacaciones ?? prom : 0);
  const vac = r2(baseVac / 25 * vacDias);
  if (vac > 0) {
    items.push(['Vacaciones no gozadas', vac, false, `${num2(vacDias)} días (${anual} por año según tu antigüedad, proporcional a ${diasAnio} días trabajados en ${y}${x.tomadas ? `, menos ${num2(x.tomadas)} ya tomados` : ''}), a ${baseVac !== vigente ? 'sueldo más promedio de adicionales' : 'sueldo'} / 25`]);
    items.push(['SAC sobre vacaciones no gozadas', r2(vac / 12), false, 'criterio discutido, se incluye un doceavo de las vacaciones']);
  }

  // 4. Despido sin causa fuera del período de prueba: preaviso, integración y antigüedad.
  let base = B, topeAplicado = false, revisarTope = false;
  if (sinCausa) {
    if (x.preaviso === 'no') {
      const meses = excede(x.ingreso, x.egreso, 5) ? 2 : 1; // art. 231: dos meses solo si supera 5 años
      const pre = r2(R * meses);
      items.push(['Indemnización sustitutiva del preaviso', pre, false, `${meses} ${meses > 1 ? 'meses' : 'mes'} de sueldo (${meses > 1 ? 'más' : 'hasta'} de 5 años de antigüedad)`]);
      items.push(['SAC sobre preaviso', r2(pre / 12), false, 'un doceavo del preaviso']);
      if (dia < dm) {
        const integ = r2(R * (dm - dia) / dm);
        items.push(['Integración del mes de despido', integ, false, `${dm - dia} días que faltaban para terminar el mes`]);
        items.push(['SAC sobre integración', r2(integ / 12), false, 'un doceavo de la integración']);
      }
    }
    if (x.tope === 'si') {
      if (!(x.topeMonto > 0)) fail('Ingresá el tope de tu convenio.');
      if (x.topeMonto < B) { base = Math.max(x.topeMonto, B * 0.67); topeAplicado = true; }
    } else if (B > UMBRAL_TOPE()) revisarTope = true;
    const anios = Math.max(1, ant.anios + (ant.superaTres ? 1 : 0));
    // Ley 25.877 art. 5: mínimo sobre el primer párrafo, antes del tope.
    // Ley 27.802 art. 51: desde el 6/3/2026 rige la base del artículo completo.
    const calculado = r2(base * anios);
    const indem = reforma ? calculado : Math.max(calculado, r2(B));
    items.push(['Indemnización por antigüedad (art. 245)', indem, false, `${anios} ${anios > 1 ? 'períodos' : 'período'} (años completos más fracción mayor de 3 meses) x ${money(base)}${topeAplicado ? ' (base con tope de convenio, nunca menos del 67% de tu sueldo)' : ''}${indem > calculado ? ', elevado al mínimo de un sueldo sin tope (Ley 25.877, art. 5)' : ''}`]);
  }

  const total = r2(items.reduce((s, i) => s + i[1], 0));
  const remun = r2(items.filter(i => i[2]).reduce((s, i) => s + i[1], 0));
  const aportes = r2(remun * NORMAS.aportes);
  const neto = r2(total - aportes);
  const motivoTxt = MOTIVO[x.motivo].label.toLowerCase();

  const comparar = x.cobrado === 'si';
  if (comparar && !(x.pagado > 0)) fail('Ingresá el total que te pagaron.');
  const dif = comparar ? r2(neto - x.pagado) : 0;
  const margen = Math.max(1000, neto * 0.02); // diferencias menores al 2% suelen ser redondeos o descuentos de convenio
  const veredicto = !comparar ? null : dif > margen ? 'a_favor' : dif < -margen ? 'en_contra' : 'ok';
  const lines = [
    !comparar ? `Resultado: tu liquidación final estimada es de ${money(neto)} en mano (${money(total)} brutos).`
      : veredicto === 'a_favor' ? `Resultado: el monto informado está ${money(dif)} por debajo del estimado en mano (${money(neto)}). Informaste haber cobrado ${money(x.pagado)}.`
      : veredicto === 'en_contra' ? `Resultado: cobraste ${money(-dif)} más de lo que estimamos (${money(x.pagado)} contra ${money(neto)}). Puede haber adicionales de convenio que el cálculo no incluye.`
      : `Resultado: lo que cobraste (${money(x.pagado)}) está dentro de la tolerancia de esta estimación (${money(margen)} respecto de un neto estimado de ${money(neto)}).`,
    `Caso: ${motivoTxt}. Ingreso ${fmt(x.ingreso)}, egreso ${fmt(x.egreso)}. Antigüedad: ${ant.anios} años y ${ant.meses} meses.`,
    '--- CONCEPTO POR CONCEPTO ---',
    ...items.map(([c, v, rem, d]) => `- ${c}: ${money(v)}. ${d.charAt(0).toUpperCase() + d.slice(1)}.${rem ? '' : ' No lleva descuentos.'}`),
    `- Total bruto: ${money(total)}.`,
    `- Descuentos de ley (17% sobre días trabajados y aguinaldo): ${money(aportes)}.`,
    `- Total a cobrar estimado: ${money(neto)}.`
  ];
  if (x.variable && x.variable !== 'no') lines.push(`- Adicionales: promedio mensual de ${money(prom)} para estimar haberes, preaviso e integración. Base mensual de vacaciones: ${money(baseVac)}.`);
  if (sinCausa && habitual) {
    lines.push(`- Variables para antigüedad: ${money(adicionalBase)}. ${reforma
      ? x.promAnual == null ? 'Estimación con 6 meses. Falta el promedio anual, que podría aumentar la base.' : 'Se usó el mayor promedio entre 6 y 12 meses.'
      : 'Cálculo previo a la reforma. Verificar la base histórica.'}`);
  }
  if (estimado) lines.push('- SAC al egreso: se estimaron los importes faltantes con el sueldo vigente y el promedio de variables informado. Si hubo aumentos o anticipos, verificá los recibos del semestre.');
  if (anticipo > sac) lines.push('- El anticipo supera el SAC estimado. No se descontó la diferencia de otros rubros. Revisá los recibos.');
  if (vac > 0) lines.push(`- Si no se computa SAC sobre vacaciones no gozadas, el neto estimado sería ${money(r2(neto-r2(vac/12)))}. Verificá el criterio aplicable antes de reclamar.`);
  if (comparar) {
    const grandes = [...items].sort((a, b) => b[1] - a[1]).slice(0, 3).map(i => `${i[0].toLowerCase()} (${money(i[1])})`);
    lines.push('--- COMPARACIÓN CON LO QUE COBRASTE ---',
      `- Neto estimado: ${money(neto)}. Cobraste: ${money(x.pagado)}. Diferencia: ${dif < 0 ? '-' : ''}${money(Math.abs(dif))}.`,
      veredicto === 'a_favor' ? `- Buscá en tu recibo estos conceptos, que tienen mayor importe en esta estimación: ${grandes.join(', ')}. Revisá si alguno falta o tiene un importe distinto.`
        : veredicto === 'en_contra' ? '- Cobrar más no es un problema: puede haber adicionales o antigüedad de convenio, o un acuerdo con la empresa. Si tenés dudas, compará concepto por concepto.'
        : '- La diferencia queda dentro de la tolerancia del cálculo. Igual verificá que el recibo detalle cada concepto y que te entreguen el certificado de trabajo.',
      ...(veredicto === 'a_favor' ? ['- Aunque hayas firmado el recibo sin reservas, un pago insuficiente se toma como pago a cuenta (art. 260 LCT): podés reclamar la diferencia dentro de los 2 años (art. 256 LCT).'] : []));
  }

  lines.push('--- LO QUE TENÉS QUE SABER ---');
  if (revisarTope) lines.push(`- Revisá el tope de tu convenio: con tu sueldo, es posible que el tope del art. 245 baje la indemnización por antigüedad, y este cálculo no lo aplica. Buscá el tope de tu convenio en argentina.gob.ar/trabajo/topes y cargalo en la pregunta del tope. Aun con tope, la base no puede ser menor al 67% de tu sueldo (${money(r2(B * 0.67))}).`);
  if (sinCausa && reforma && ant.total < 6) lines.push('- Atención: con menos de 6 meses de antigüedad probablemente estabas en período de prueba (6 meses en general, más largo en algunas empresas o convenios). En ese caso no corresponden indemnización, preaviso ni integración: recalculá eligiendo "durante el período de prueba".');
  if (sinCausa && reforma) lines.push(
    '- Desde la Ley 27.802 (marzo 2026), la base de la indemnización por antigüedad es el mejor sueldo mensual, normal y habitual: no incluye aguinaldo, vacaciones ni premios no mensuales.',
    '- Si tu convenio tiene tope, la base no puede quedar por debajo del 67% de tu sueldo, y la indemnización nunca es menor a un mes de la base aplicable.',
    x.preaviso === 'si' ? '- Como te preavisaron, no corresponden la indemnización sustitutiva del preaviso ni la integración del mes.' : '- Si no te preavisaron, te corresponden el preaviso (1 mes hasta 5 años de antigüedad, 2 meses si son más) y la integración de los días que faltaban del mes.'
  );
  if (!reforma) lines.push('- Egreso anterior al 6/3/2026. Verificá la normativa histórica antes de usar el resultado.');
  if (prueba && reforma) lines.push('- En el período de prueba no corresponden indemnización por antigüedad, preaviso ni integración del mes (Ley 27.802). Sí te tienen que pagar los días trabajados, el aguinaldo y las vacaciones proporcionales.');
  if (x.motivo === 'renuncia') lines.push('- Al renunciar no corresponde indemnización, pero sí los días trabajados, el aguinaldo proporcional y las vacaciones no gozadas. La renuncia se hace por telegrama laboral gratuito o en forma personal ante la autoridad.');
  lines.push(
    '- Los conceptos indemnizatorios (vacaciones no gozadas, preaviso, integración, antigüedad y sus aguinaldos) no llevan aportes y en general están exentos de Ganancias.',
    reforma ? '- Para trabajadores mensualizados, el plazo de pago es de 4 días hábiles desde el egreso. Certificados de trabajo: 45 días hábiles (art. 80 LCT).' : '- Verificá los plazos de pago y entrega de certificados vigentes al egreso.'
  );

  lines.push(
    '--- PASO A PASO ---',
    '1. Pedí el recibo de la liquidación final antes de firmar y comparalo concepto por concepto con este informe.',
    '2. Si falta algún concepto o un importe no coincide, firmá agregando "en disconformidad" o "a cuenta de mayor cantidad": así no renunciás a reclamar la diferencia.',
    '3. Exigí el certificado de trabajo y la constancia de aportes (art. 80 LCT) y, si te despidieron, la documentación para el seguro de desempleo de ANSES.',
    '4. Si no te pagan en 4 días hábiles o hay diferencias, podés reclamar gratis en el servicio de conciliación laboral de tu provincia o en la Secretaría de Trabajo.',
    `Informe estimativo basado en los datos que ingresaste y en la ${NORMAS.id}. El 17% es orientativo, sin topes de aportes ni retenciones particulares. No incluye adicionales propios de tu convenio ni multas, y no reemplaza la revisión de un abogado laboralista o un contador.`
  );
  return {lines, estado:veredicto || 'pendiente', neto, margen,
    rubros: [...items.map(([nombre,valor])=>[nombre, r2(valor)]), ['Descuentos', aportes]]};
}

// La vista previa muestra los conceptos del caso y reserva los importes para el PDF.
const CONCEPTOS_A_REVISAR = [/^Vacaciones no gozadas/, /^SAC sobre vacaciones/, /^Integración del mes/, /^SAC sobre preaviso/, /^SAC sobre integración/];
const nombreConcepto = l => l.slice(2, l.indexOf(':')).replace(/^SAC /, 'Aguinaldo ').replace(/ \(art\. \d+\)$/, '');
const importe = (lines, re) => (lines.find(l => re.test(l))?.match(/\$\s?[\d.]+,\d{2}/) || [])[0]?.replace(/\s/, '\u00a0') || '';

export function liquidacionTeaser(lines) {
  const conceptos = lines.slice(0, lines.findIndex(l => l.startsWith('- Total bruto'))).filter(l => l.startsWith('- ') && /: \$/.test(l));
  const aRevisar = conceptos.filter(l => CONCEPTOS_A_REVISAR.some(r => r.test(l.slice(2)))).map(nombreConcepto);
  const lista = aRevisar.length > 1 ? `${aRevisar.slice(0, -1).join(', ')} y ${aRevisar.at(-1)}` : aRevisar[0];
  const neto = importe(lines, /^- Total a cobrar estimado/), bruto = importe(lines, /^- Total bruto/), desc = importe(lines, /^- Descuentos de ley/);
  // Si informó lo que cobró y quedó por debajo, mostramos cuánto le faltaría cobrar (redondeado a miles): es el motivo para comprar.
  const difTxt = lines[0].match(/^Resultado: el monto informado está \$\s?([\d.]+),\d{2} por debajo/);
  const difNum = difTxt ? Number(difTxt[1].replace(/\./g, '')) : 0;
  const falta = difNum > 0 ? money(Math.max(1000, Math.round(difNum / 1000) * 1000)).replace(/,00$/, '') : '';
  const caso = (lines[1].match(/^Caso: (.*?)\. Ingreso (\S+), egreso (\S+)\. Antigüedad: (.*)\.$/) || []);
  return {
    layout: 'total',
    headline: falta
      ? `Según tu estimación, te faltarían cobrar unos ${falta}. Revisá estos conceptos en tu recibo.`
      : 'Estos son los conceptos para revisar en tu liquidación final.',
    total: { label: 'Total estimado en mano', neto, bruto, desc, hidden: true, falta },
    datos: caso.length ? [['Motivo', caso[1].charAt(0).toUpperCase() + caso[1].slice(1)], ['Ingreso y egreso', `${caso[2]} al ${caso[3]}`], ['Antigüedad', caso[4]]] : [],
    cta: falta ? 'Ver qué te falta cobrar por {precio}' : 'Comprar mi informe por {precio}',
    facts: [
      ['Conceptos que te corresponden', conceptos.map(nombreConcepto).join(', ')],
      ...(aRevisar.length ? [['Qué buscar en el recibo', `${lista}. Compará cómo figuran en tu recibo.`]] : []),
      ...(lines.some(l => l.startsWith('- Revisá el tope')) ? [['Tope de tu convenio', 'Con tu sueldo, el tope del convenio podría bajar la indemnización. El informe te dice dónde buscarlo; si lo tenés, cargalo y recalculá.']] : []),
      ['Plazo de pago', '4 días hábiles desde el egreso']
    ],
    includes: [
      'Tu total estimado en mano, el bruto y los descuentos de ley',
      'Cada concepto con su importe: días trabajados, aguinaldo, vacaciones' + (conceptos.some(l => /preaviso/.test(l)) ? ', preaviso, integración' : '') + (conceptos.some(l => /art\. 245/.test(l)) ? ' e indemnización' : ''),
      'Cómo se calcula cada uno, con tus fechas y tu sueldo',
      'La base legal de cada concepto (Ley de Contrato de Trabajo, con la Ley 27.802)',
      'Una tabla para anotar lo que dice tu recibo y ver qué falta',
      'Qué controlar en el recibo y cómo pedir una revisión si encontrás diferencias'
    ]
  };
}

// Calculadora gratuita de aguinaldo.
export const aguinaldoFields = num => [
  { ...num('sueldo', 'Tu mejor sueldo bruto del semestre'), unit: 'pesos', hint: 'El sueldo bruto más alto que cobraste entre julio y diciembre (o entre enero y junio).' },
  { key: 'ingreso', label: 'Fecha de ingreso al trabajo', type: 'date' },
  { key: 'pago', label: 'Fecha hasta la que calculás', type: 'date', hint: 'Para el aguinaldo de diciembre, poné 31/12. Si te fuiste antes, tu último día.' }
];

export function evaluateAguinaldo(x) {
  if (!(x.sueldo > 0)) fail('Ingresá tu sueldo bruto.');
  const tIn = utc(x.ingreso), tHasta = utc(x.pago);
  if (!(tHasta >= tIn)) fail('La fecha hasta la que calculás tiene que ser posterior a tu ingreso.');
  const sem = semestre(tHasta);
  const desde = Math.max(sem.inicio, tIn);
  const dias = (tHasta - desde) / DAY + 1;
  const completo = desde === sem.inicio && tHasta === sem.fin;
  const bruto = r2(x.sueldo / 2 * dias / sem.dias);
  const neto = r2(bruto * (1 - NORMAS.aportes));
  const vence = sem.fin === Date.UTC(new Date(sem.fin).getUTCFullYear(), 11, 31) ? `18/12/${new Date(sem.fin).getUTCFullYear()}` : `30/06/${new Date(sem.fin).getUTCFullYear()}`;
  return [
    `Resultado: tu aguinaldo del ${sem.nombre} es de ${money(neto)} en mano (${money(bruto)} brutos).`,
    '--- CÓMO SE CALCULA ---',
    `- Mitad del mejor sueldo bruto del semestre: ${money(x.sueldo / 2)}.`,
    completo ? '- Trabajaste el semestre completo: cobrás el aguinaldo entero.' : `- Proporcional a ${dias} de ${sem.dias} días trabajados en el semestre (desde ${fmt(iso(desde))} hasta ${fmt(x.pago)}).`,
    `- Aguinaldo bruto: ${money(bruto)}.`,
    `- Descuentos de ley (17%: jubilación, PAMI y obra social): ${money(r2(bruto - neto))}.`,
    `- Aguinaldo neto estimado: ${money(neto)}.`,
    '--- FECHAS ---',
    `- Se paga hasta el ${vence}; el empleador tiene hasta 4 días hábiles más de tolerancia.`,
    '- Si te despidieron o renunciaste, el aguinaldo proporcional se cobra con la liquidación final.',
    'Cálculo estimativo con la Ley 23.041 y la LCT. Si cobrás variables (horas extra, comisiones), el mejor sueldo los incluye. Si te pagan Ganancias, el neto puede ser menor.'
  ];
}

// Los pedidos antiguos conservan el informe, no los recibos originales.
// Estas señales orientan la revisión y nunca modifican el PDF emitido.
export function revisarInformeAnterior(lines) {
  const fechas = lines.find(l=>l.startsWith('Caso:'))?.match(/Ingreso (\d{2}\/\d{2}\/\d{4}), egreso (\d{2}\/\d{2}\/\d{4})/);
  if (!fechas) return ['Sin fechas verificables'];
  const [desde,hasta] = fechas.slice(1).map(f=>f.split('/').reverse().join('-'));
  const motivos = [];
  if (desde.slice(0,7)===hasta.slice(0,7) && !desde.endsWith('-01')) motivos.push('Alta y egreso en el mismo mes');
  const antig = lines.find(l=>l.startsWith('- Indemnización por antigüedad'));
  if (antig) {
    const a = antiguedad(desde,hasta);
    if (a.anios && a.meses===3 && a.superaTres) motivos.push('Fracción de antigüedad');
    if (hasta>='2026-03-06' && lines.some(l=>l.includes('se tomó tu mejor mes'))) motivos.push('Promedios de variables');
    if (antig.includes('base con tope') && antig.includes('1 período ')) motivos.push('Mínimo con tope');
  }
  if (lines.some(l=>l.startsWith('- Aguinaldo (SAC) proporcional'))) motivos.push('Contrastar SAC con recibos y anticipos');
  return motivos;
}
