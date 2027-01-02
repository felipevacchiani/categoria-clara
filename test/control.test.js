import test from 'node:test';
import assert from 'node:assert/strict';
import {detalleLiquidacion} from '../laboral.js';
import {control,variante,senal,comparador} from '../control.js';
import {pesos,sugerencias} from '../public/comparar.js';
const caso={motivo:'renuncia', ingreso:'2023-01-01', egreso:'2026-11-01', sueldo:1500000, variable:'no', tomadas:0,cobrado:'no',promVariable:0,promOcasional:0,mejorVariable:0};
test('Cuatro tipos de resultado, margen y versión única sin cobrar',()=>{
 const d=detalleLiquidacion(caso);
 assert.equal(d.estado,'pendiente');
 assert.ok(d.neto>0);
 assert.equal(variante('00','pendiente'),'A'); // versión B apagada
 assert.equal(variante('fe','pendiente'),'A');
 assert.match(control(d,'B',{},caso,String),/aproximadamente/);
 assert.doesNotMatch(control(d,'A',{},caso,String),/total-amount/);
 for(const [delta,expected] of [[-200000,'a_favor'],[0,'ok'],[200000,'en_contra']]){
   const result=detalleLiquidacion({...caso,cobrado:'si',pagado:d.neto+delta});
   assert.equal(result.estado,expected);
   assert.equal(variante('00',result.estado),'A');
 }
 assert.match(comparador(d.rubros,String),/Descuentos/);
 assert.equal(comparador(null,String),'');
});
test('Comparador acepta pesos argentinos, omite duplicados y separa SAC',()=>{
 assert.equal(pesos('1.020.300,20'),1020300.2);
 for(const invalido of ['1.3','', '2,000','-300'])assert.equal(pesos(invalido),null);
 const x=sugerencias('vacaciones 100,00\nVacaciones 300,00\nSAC sobre vacaciones $ 8,33\nDías trabajados 15.000,00');
 assert.equal(x.get('vacacion'),null);
 assert.equal(x.get('sac-vacacion'),8.33);
 assert.equal(x.get('dias'),15000);
});
test('La encuesta acepta exclusivamente motivos anónimos predefinidos',()=>{
 assert.ok(senal('lf_encuesta_precio'));
 assert.ok(!senal('purchase'));
 assert.ok(!senal('lf_encuesta_alguien@example.com'));
});
