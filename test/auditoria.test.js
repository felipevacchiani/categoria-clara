// Regresiones de la auditoría del 25/11/2026: bordes legales y cálculos corregidos.
import test from 'node:test';
import assert from 'node:assert/strict';
import { detalleLiquidacion, evaluateLiquidacion, liquidacionTeaser } from '../laboral.js';
import { evaluateGanancias, TABLA } from '../ganancias.js';
import { evaluateCredito, tasaMensual } from '../credito.js';
import { evaluateAlquiler } from '../alquiler.js';
import { setIndices } from '../indices.js';

const liq = v => evaluateLiquidacion({ motivo: 'sin_causa', sueldo: 1000000, variable: 'no', promVariable: 0, promOcasional: 0, tomadas: 0, preaviso: 'no', tope: 'no', cobrado: 'no', pagado: 0, ...v }).join('\n');

test('Art. 150 LCT: exactamente 5, 10 y 20 años al 31/12 no superan el tramo', () => {
  // Ingreso 1/1/2021: al 31/12/2025 cumple exactamente 5 años -> 14 días. Egreso en 2025.
  assert.match(liq({ ingreso: '2021-01-01', egreso: '2025-12-31' }), /14 por año/);
  // Un día más de antigüedad (ingreso 31/12/2020) ya supera 5 años -> 21 días.
  assert.match(liq({ ingreso: '2020-12-31', egreso: '2025-12-31' }), /21 por año/);
  assert.match(liq({ ingreso: '2016-01-01', egreso: '2025-06-30' }), /21 por año/); // 10 años exactos al 31/12/2025
  assert.match(liq({ ingreso: '2006-01-01', egreso: '2025-06-30' }), /28 por año/); // 20 años exactos
  assert.match(liq({ ingreso: '2005-12-31', egreso: '2025-06-30' }), /35 por año/);
  // 5 años y 3 meses: supera 5 -> 21 (un "anios <= 5" lo dejaría mal en 14).
  assert.match(liq({ ingreso: '2020-09-01', egreso: '2025-12-31' }), /21 por año/);
});

test('Art. 231 LCT: preaviso de dos meses solo con más de 5 años', () => {
  assert.match(liq({ ingreso: '2021-01-01', egreso: '2025-12-31' }), /1 mes de sueldo \(hasta de 5 años/);
  assert.match(liq({ ingreso: '2020-12-31', egreso: '2025-12-31' }), /2 meses de sueldo/);
  assert.match(liq({ ingreso: '2020-12-15', egreso: '2026-01-10' }), /2 meses de sueldo/); // 5 años y 26 días
});

test('Ganancias: valores de la liquidación anual 2026 y deducción adicional de un doceavo', () => {
  assert.equal(TABLA.gni, 6019671.36);
  assert.equal(TABLA.especial, 28894422.56);
  const t = evaluateGanancias({ sueldo: 5000000, hijos: 0, conyuge: 'no', hijos50: 'no', alquiler: 0, domestico: 0, prepaga: 0 }).join('\n');
  assert.match(t, /doceavo \$\s2\.909\.507,83/);
  assert.match(t, /pagás \$\s2\.199\.342,81 de Ganancias/);
  // Tope de alquiler: 40% con tope en el mínimo no imponible anual.
  const a = evaluateGanancias({ sueldo: 5000000, hijos: 0, conyuge: 'no', hijos50: 'no', alquiler: 2000000, domestico: 0, prepaga: 0 }).join('\n');
  assert.match(a, /alquiler \$\s6\.019\.671,36/);
});

test('CréditoCheck: tasa negativa y comparación en pesos de hoy', () => {
  const i = tasaMensual(1000000, 80000, 12);
  assert.ok(i < 0 && i > -0.01, `tasa ${i}`);
  const t = evaluateCredito({ capital: 1000000, cuotaA: 110000, plazoA: 12, comparar: 'si', cuotaB: 52000, plazoB: 36, inflacion: 1 }).join('\n');
  assert.match(t, /^Resultado: con una inflación de 1,00% mensual conviene la oferta A/);
  assert.match(t, /la oferta B tiene menor costo efectivo anual/);
  // Si la oferta más barata en pesos de hoy también tiene menor tasa, no hay advertencia.
  const u = evaluateCredito({ capital: 1000000, cuotaA: 100000, plazoA: 12, comparar: 'si', cuotaB: 105000, plazoB: 12, inflacion: 2 }).join('\n');
  assert.match(u, /conviene la oferta A[^\n]*También tiene el menor costo efectivo anual/);
});

test('AlquilerClaro: ajuste ICL posterior al último dato se proyecta, no se congela', () => {
  setIndices({ icl: [['2026-06-01', 33.5], ['2026-08-25', 36.0], ['2026-11-23', 38.0]], ipc: [] });
  const t = evaluateAlquiler({ monto: 100000, indice: 'icl', periodo: '6', desde: '2026-06-01' }, '2026-11-25').join('\n');
  assert.match(t, /estimado/);
  assert.match(t, /ICL proyectado al 01\/12\/2026/);
  const pct = Number(t.match(/aumento del ([\d,]+)%/)[1].replace(',', '.'));
  assert.ok(pct > (38 / 33.5 - 1) * 100, `aumento ${pct}% debería superar al del último dato`);
});

test('Liquidación: adicionales variables y comparación con lo cobrado', () => {
  const base = { ingreso: '2019-03-10', egreso: '2026-11-20', sueldo: 1500000 };
  // Habituales: entran en la base del art. 245 (8 períodos x 1.800.000).
  const h = liq({ ...base, variable: 'habitual', promVariable: 300000, mejorVariable: 300000 });
  assert.match(h, /art\. 245\): \$\s14\.400\.000,00/);
  // Un pico de comisiones no es un promedio. Los enlaces antiguos no traían el anual.
  const hm = liq({ ...base, variable: 'habitual', promVariable: 300000, mejorVariable: 500000 });
  assert.match(hm, /art\. 245\): \$\s14\.400\.000,00/);
  assert.match(hm, /Falta el promedio anual/);
  const anual = liq({...base, variable:'habitual', promVariable:300000, promAnual:500000});
  assert.match(anual, /art\. 245\): \$\s16\.000\.000,00/);
  assert.match(anual, /preaviso: \$\s3\.600\.000,00/);
  assert.match(liq({...base, variable:'habitual', promVariable:300000, promAnual:100000}), /art\. 245\): \$\s14\.400\.000,00/);
  assert.match(h, /preaviso: \$\s3\.600\.000,00/);
  // Ocasionales: suman al preaviso pero no a la base del art. 245 (8 x 1.500.000).
  const o = liq({ ...base, variable: 'ocasional', promOcasional: 300000 });
  assert.match(o, /art\. 245\): \$\s12\.000\.000,00/);
  assert.match(o, /preaviso: \$\s3\.600\.000,00/);
  assert.throws(() => liq({ ...base, variable: 'habitual', promVariable: 0, mejorVariable: 1 }), /promedio mensual/);
  // Comparación: a favor, en contra y coincidente.
  const lines = v => evaluateLiquidacion({ motivo: 'sin_causa', sueldo: 1500000, variable: 'no', tomadas: 0, preaviso: 'no', tope: 'no', ...base, ...v });
  const neto = Number(lines({ cobrado: 'no' })[0].match(/de \$\s([\d.,]+) en mano/)[1].replace(/\./g, '').replace(',', '.'));
  const menos = lines({ cobrado: 'si', pagado: neto - 2000000 });
  assert.match(menos[0], /el monto informado está \$\s2\.000\.000,00 por debajo del estimado/);
  assert.match(menos.join('\n'), /art\. 260 LCT/);
  assert.match(liquidacionTeaser(menos).headline, /^Según tu estimación, te faltarían cobrar unos \$\s2\.000\.000\. Revisá estos conceptos en tu recibo\.$/);
  assert.match(liquidacionTeaser(menos).total.falta, /^\$\s2\.000\.000$/);
  assert.equal(liquidacionTeaser(lines({ cobrado: 'no' })).total.falta, '');
  assert.equal(liquidacionTeaser(lines({ cobrado: 'si', pagado: neto + 2000000 })).total.falta, '');
  assert.equal(liquidacionTeaser(menos).total.hidden, true);
  assert.equal(liquidacionTeaser(menos).total.extra, undefined);
  assert.doesNotMatch(JSON.stringify(liquidacionTeaser(menos).facts), /\$/);
  assert.match(lines({ cobrado: 'si', pagado: neto - 1000 })[0], /dentro de la tolerancia/);
  assert.match(lines({ cobrado: 'si', pagado: neto + 2000000 })[0], /cobraste \$\s2\.000\.000,00 más/);
  assert.match(liquidacionTeaser(lines({ cobrado: 'no' })).facts[0][1], /Vacaciones no gozadas/);
  assert.throws(() => lines({ cobrado: 'si', pagado: 0 }), /total que te pagaron/);
});

test('Liquidación: la habitualidad de los adicionales sigue el umbral de 6 de 12 meses del art. 245 (Ley 27.802)', async () => {
  const {liquidacionFields} = await import('../laboral.js');
  const variable = liquidacionFields((key, label) => ({key, label})).find(f => f.key === 'variable');
  assert.match(variable.options.find(o => o.value === 'habitual').label, /6 o más de los últimos 12 meses/);
  assert.match(variable.options.find(o => o.value === 'ocasional').label, /menos de 6 de los últimos 12 meses/);
  assert.match(variable.hint, /art\. 245/);
});

const egreso = cambios => detalleLiquidacion({
  motivo:'sin_causa', ingreso:'2024-01-01', egreso:'2026-04-15', sueldo:1500000,
  variable:'no', tomadas:0, preaviso:'no', tope:'no', cobrado:'no', ...cambios
});
const rubro = (datos,nombre) => egreso(datos).rubros.find(([k])=>k.startsWith(nombre))?.[1];

test('Art. 245 con días residuales, límites de mes, tope y variables',()=>{
  const indemnizacion = x=>rubro(x,'Indemnización por antigüedad');
  assert.equal(indemnizacion({egreso:'2026-03-31'}),3000000);
  assert.equal(indemnizacion({egreso:'2026-04-01'}),4500000);
  assert.equal(indemnizacion({}),4500000);
  assert.equal(indemnizacion({ingreso:'2024-01-31',egreso:'2026-04-30'}),4500000);
  assert.equal(indemnizacion({ingreso:'2025-07-01',tope:'si',topeMonto:700000}),1005000);
  assert.equal(indemnizacion({variable:'habitual',promVariable:200000,promAnual:200000,mejorVariable:500000}),5100000);
  assert.equal(indemnizacion({variable:'habitual',promVariable:0,promAnual:200000}),5100000);
  assert.equal(indemnizacion({variable:'habitual',promVariable:200000,promAnual:300000,tope:'si',topeMonto:500000}),3618000);
});

test('Haberes desde el alta y SAC del art. 123, con y sin datos reales',()=>{
  const alta={motivo:'renuncia',ingreso:'2026-04-11'};
  assert.equal(rubro(alta,'Días trabajados'),250000);
  assert.equal(rubro(alta,'Aguinaldo'),20833.33);
  assert.equal(rubro({...alta,ingreso:'2026-04-15'},'Días trabajados'),50000);
  assert.equal(rubro({...alta,ingreso:'2024-02-29',egreso:'2024-02-29',sueldo:290000},'Días trabajados'),10000);
  assert.equal(rubro({},'Aguinaldo'),437500); // 3 meses completos y medio abril / 12
  assert.equal(rubro({ingreso:'2026-03-16',sueldo:310000},'Aguinaldo'),26250); // 160000 + 155000
  assert.equal(rubro({egreso:'2026-07-31'},'Aguinaldo'),125000);
  assert.equal(rubro({egreso:'2026-12-31',sacPagado:750000},'Aguinaldo'),0);
  assert.equal(rubro({sueldoActual:1200000},'Días trabajados'),600000);
  assert.equal(rubro({devengadoPrevio:3600000,devengadoMes:720000,sacPagado:100000},'Aguinaldo'),260000);
  assert.equal(rubro({devengadoPrevio:0,devengadoMes:0},'Aguinaldo'),0);
  assert.match(egreso({sacPagado:800000}).lines.join(' '),/No se descontó/);
  assert.throws(()=>egreso({...alta,devengadoPrevio:500}),/meses anteriores/);
  assert.throws(()=>egreso({sueldoActual:1700000}),/sueldo fijo/);
});

test('Control independiente del neto, certificado y comparador',()=>{
  const d=egreso({});
  // Días, SAC, vacaciones y su doceavo, preaviso y SAC, integración y SAC, antigüedad.
  const bruto=750000+437500+241800+20150+1500000+125000+750000+62500+4500000;
  assert.equal(d.neto,bruto-201875);
  assert.equal(egreso({cobrado:'si',pagado:d.neto}).estado,'ok');
  assert.match(d.lines.join(' '),/45 días hábiles/);
  assert.match(d.lines.join(' '),/criterio discutido/i);
  assert.equal(rubro({variable:'habitual',promVariable:200000,promVacaciones:250000},'Vacaciones'),282100);
});

test('Revisión histórica identifica señales sin cambiar el informe',async()=>{
  const {revisarInformeAnterior}=await import('../laboral.js');
  const lines=Object.freeze(['Caso: despido. Ingreso 01/01/2024, egreso 15/04/2026.',
    '- Indemnización por antigüedad (art. 245): $ 3.000.000,00.',
    '- Adicionales: se tomó tu mejor mes']);
  assert.deepEqual(revisarInformeAnterior(lines),['Fracción de antigüedad','Promedios de variables']);
  assert.deepEqual(revisarInformeAnterior(['Caso: renuncia. Ingreso 11/04/2026, egreso 15/04/2026.']),['Alta y egreso en el mismo mes']);
  assert.deepEqual(revisarInformeAnterior([]),['Sin fechas verificables']);
});

test('SAC cobrado antes de la liquidación: sin faltante ni doble cómputo al cierre de ambos semestres',()=>{
  for(const [fecha,pagado,sinDescontar] of [
    ['2026-12-28',1124516.13,1736975.81],
    ['2026-06-30',1245000,1867500],
    ['2026-12-31',1245000,1867500]
  ]){
    const datos={motivo:'renuncia',ingreso:'2022-01-03',egreso:fecha,sueldo:1500000,
      variable:'no',tomadas:21,cobrado:'si',pagado};
    for(const sacPagado of [750000,null,undefined]){
      const d=egreso({...datos,sacCobrado:'si',sacPagado});
      assert.equal(d.neto,pagado);
      assert.equal(d.estado,'ok');
      assert.equal(d.rubros.find(([k])=>k.startsWith('Aguinaldo'))[1],0);
      const vista=liquidacionTeaser(d.lines);
      assert.equal(vista.total.falta,'');
      assert.doesNotMatch(vista.headline,/te faltarían cobrar/);
      if(sacPagado==null) assert.match(d.lines.join(' '),/cobrado completo.*puede haber un ajuste/);
      else assert.doesNotMatch(d.lines.join(' '),/cobrado completo/);
    }
    assert.throws(()=>egreso({...datos,sacCobrado:'si',sacPagado:0}),/ingresá el importe bruto o dejalo vacío/);
    assert.equal(egreso({...datos,sacCobrado:'no',sacPagado:0}).neto,sinDescontar);
    const no=egreso({...datos,sacCobrado:'no',sacPagado:750000});
    assert.equal(no.neto,sinDescontar);
    assert.equal(no.estado,'a_favor');
    assert.equal(egreso({...datos,sacCobrado:'si',sacPagado:250000}).neto,sinDescontar-207500);
  }
});

test('Art. 245: mínimo sin tope hasta el 5/3/2026 y con la base del artículo desde el 6/3',()=>{
  const importe=(ingreso,egreso,tope='si')=>rubro({ingreso,egreso,tope,topeMonto:700000},'Indemnización por antigüedad');
  assert.equal(importe('2025-05-01','2026-02-15'),1500000);
  assert.equal(importe('2025-07-01','2026-04-15'),1005000);
  assert.equal(importe('2025-05-01','2026-03-05'),1500000);
  assert.equal(importe('2025-05-01','2026-03-06'),1005000);
  assert.equal(importe('2024-01-01','2026-02-15'),2010000);
  assert.equal(importe('2025-05-01','2026-02-15','no'),1500000);
  assert.equal(importe('2025-07-01','2026-04-15','no'),1500000);
});
