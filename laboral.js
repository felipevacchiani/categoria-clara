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
  return { anios: Math.floor(meses / 12), meses: meses % 12, total: meses };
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
  { ...num('mejorVariable', 'Adicionales que cobraste en tu mejor mes del último año'), unit: 'pesos', show: 'variable:habitual', hint: 'El mes en que más cobraste entre sueldo y adicionales: cargá solo los adicionales de ese mes. Se usa para la indemnización por antigüedad, que toma el mejor mes (art. 245 LCT).' },
  { ...num('promOcasional', 'Promedio mensual de esos adicionales (últimos 6 meses)'), unit: 'pesos', show: 'variable:ocasional', hint: 'Sumá lo que cobraste por esos conceptos en los últimos 6 meses y dividilo por 6.' },
  { ...num('tomadas', 'Días de vacaciones que ya te tomaste este año'), unit: 'días', hint: 'Si no te tomaste ninguno, poné 0.' },
  { ...choice('preaviso', '¿Te avisaron del despido con anticipación?', PREAVISO), show: 'motivo:sin_causa' },
  { ...choice('tope', '¿Aplicás el tope de tu convenio a la indemnización?', TOPE), show: 'motivo:sin_causa', hint: 'Solo cambia el resultado si tu sueldo supera 3 veces el promedio de los sueldos de tu convenio (art. 245 LCT), algo que pasa en puestos jerárquicos. Si no sabés, elegí «No»: si tu sueldo es alto, te avisamos. Los topes se publican en argentina.gob.ar/trabajo/topes.' },
  { ...num('topeMonto', 'Tope indemnizatorio de tu convenio'), unit: 'pesos', show: 'tope:si', hint: 'Lo publica la Secretaría de Trabajo para cada convenio.' },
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
  // Adicionales variables: entran en días, aguinaldo, vacaciones (art. 155), preaviso e integración (art. 232).
  // En la base del art. 245 solo si son mensuales y habituales (Ley 27.802: mejor remuneración mensual, normal y habitual).
  const prom = x.variable === 'habitual' ? x.promVariable : x.variable === 'ocasional' ? x.promOcasional : 0;
  if (x.variable && x.variable !== 'no' && !(prom > 0)) fail('Ingresá el promedio mensual de tus adicionales.');
  const R = S + prom; // remuneración total mensual estimada
  // Base del art. 245: mejor remuneración mensual, normal y habitual (Ley 27.802). Con adicionales habituales se toma
  // el mejor mes (sueldo + adicionales de ese mes), nunca menos que sueldo + promedio. El resto de los conceptos usa el promedio.
  if (x.variable === 'habitual' && !(x.mejorVariable > 0)) fail('Ingresá los adicionales de tu mejor mes.');
  const mejor = x.variable === 'habitual' ? Math.max(x.mejorVariable, prom) : 0;
  const B = x.variable === 'habitual' ? S + mejor : S; // base del art. 245
  const items = []; // [concepto, importe, remunerativo, detalle]

  // 1. Días trabajados del mes de egreso.
  items.push(['Días trabajados del mes', r2(R * dia / dm), true, `${dia} de ${dm} días de ${String(m + 1).padStart(2, '0')}/${y}`]);

  // 2. Aguinaldo proporcional del semestre.
  const sem = semestre(tOut);
  const desdeSem = Math.max(sem.inicio, tIn);
  const diasSem = (tOut - desdeSem) / DAY + 1;
  items.push(['Aguinaldo (SAC) proporcional', r2(R / 2 * diasSem / sem.dias), true, `${diasSem} de ${sem.dias} días del ${sem.nombre}`]);

  // 3. Vacaciones no gozadas proporcionales (arts. 150, 155 y 156 LCT) y su SAC.
  const anual = diasVacaciones(x.ingreso, y);
  const desdeAnio = Math.max(Date.UTC(y, 0, 1), tIn);
  const diasAnio = (tOut - desdeAnio) / DAY + 1;
  const largo = (Date.UTC(y + 1, 0, 1) - Date.UTC(y, 0, 1)) / DAY;
  const vacDias = Math.max(0, r2(anual * diasAnio / largo - x.tomadas));
  const vac = r2(R / 25 * vacDias);
  if (vac > 0) {
    items.push(['Vacaciones no gozadas', vac, false, `${num2(vacDias)} días (${anual} por año según tu antigüedad, proporcional a ${diasAnio} días trabajados en ${y}${x.tomadas ? `, menos ${num2(x.tomadas)} ya tomados` : ''}), a ${prom ? 'sueldo más promedio de adicionales' : 'sueldo'} / 25`]);
    items.push(['SAC sobre vacaciones no gozadas', r2(vac / 12), false, 'un doceavo de las vacaciones']);
  }

  // 4. Despido sin causa fuera del período de prueba: preaviso, integración y antigüedad.
  let base = B, topeAplicado = false, revisarTope = false;
  if (sinCausa) {
    if (x.preaviso === 'no') {
      const meses = excede(x.ingreso, x.egreso, 5) ? 2 : 1; // art. 231: dos meses solo si supera 5 años
      const pre = R * meses;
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
    const anios = Math.max(1, ant.anios + (ant.meses > 3 ? 1 : 0));
    const indem = Math.max(r2(base * anios), B);
    items.push(['Indemnización por antigüedad (art. 245)', indem, false, `${anios} ${anios > 1 ? 'períodos' : 'período'} (años completos más fracción mayor de 3 meses) x ${money(base)}${topeAplicado ? ' (base con tope de convenio, nunca menos del 67% de tu sueldo)' : ''}`]);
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
  if (prom) lines.push(`- Adicionales: se sumó tu promedio de ${money(prom)} por mes a días trabajados, aguinaldo, vacaciones, preaviso e integración${x.variable === 'habitual' ? ' ; para la indemnización por antigüedad se tomó tu mejor mes (${money(S + mejor)}), porque son habituales' : '. No se sumó a la indemnización por antigüedad porque no los cobrás todos los meses'}.`);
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
  if (sinCausa && ant.total < 6) lines.push('- Atención: con menos de 6 meses de antigüedad probablemente estabas en período de prueba (6 meses en general, más largo en algunas empresas o convenios). En ese caso no corresponden indemnización, preaviso ni integración: recalculá eligiendo "durante el período de prueba".');
  if (sinCausa) lines.push(
    '- Desde la Ley 27.802 (marzo 2026), la base de la indemnización por antigüedad es el mejor sueldo mensual, normal y habitual: no incluye aguinaldo, vacaciones ni premios que no se cobren todos los meses.',
    '- Si tu convenio tiene tope, la base no puede quedar por debajo del 67% de tu sueldo, y la indemnización nunca es menor a un mes de sueldo.',
    x.preaviso === 'si' ? '- Como te preavisaron, no corresponden la indemnización sustitutiva del preaviso ni la integración del mes.' : '- Si no te preavisaron, te corresponden el preaviso (1 mes hasta 5 años de antigüedad, 2 meses si son más) y la integración de los días que faltaban del mes.'
  );
  if (prueba) lines.push('- En el período de prueba no corresponden indemnización por antigüedad, preaviso ni integración del mes (Ley 27.802). Sí te tienen que pagar los días trabajados, el aguinaldo y las vacaciones proporcionales.');
  if (x.motivo === 'renuncia') lines.push('- Al renunciar no corresponde indemnización, pero sí los días trabajados, el aguinaldo proporcional y las vacaciones no gozadas. La renuncia se hace por telegrama laboral gratuito o en forma personal ante la autoridad.');
  lines.push(
    '- Los conceptos indemnizatorios (vacaciones no gozadas, preaviso, integración, antigüedad y sus aguinaldos) no llevan aportes y en general están exentos de Ganancias.',
    '- El empleador tiene 4 días hábiles desde el egreso para pagar la liquidación final, y 30 días corridos para entregarte el certificado de trabajo (art. 80 LCT).'
  );

  lines.push(
    '--- PASO A PASO ---',
    '1. Pedí el recibo de la liquidación final antes de firmar y comparalo concepto por concepto con este informe.',
    '2. Si falta algún concepto o un importe no coincide, firmá agregando "en disconformidad" o "a cuenta de mayor cantidad": así no renunciás a reclamar la diferencia.',
    '3. Exigí el certificado de trabajo y la constancia de aportes (art. 80 LCT) y, si te despidieron, la documentación para el seguro de desempleo de ANSES.',
    '4. Si no te pagan en 4 días hábiles o hay diferencias, podés reclamar gratis en el servicio de conciliación laboral de tu provincia o en la Secretaría de Trabajo.',
    `Informe estimativo basado en los datos que ingresaste y en la ${NORMAS.id}. ${prom ? 'Los adicionales se toman por su promedio: si tu mejor mes fue más alto, el aguinaldo puede ser mayor. ' : ''}No incluye adicionales propios de tu convenio ni multas, y no reemplaza la revisión de un abogado laboralista o un contador.`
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
