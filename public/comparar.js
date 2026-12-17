export function pesos(text){
 const s=text.trim().replace(/^\$\s*/,'');
 if(!/^(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d{1,2})?$/.test(s))return null;
 const n=Number(s.replaceAll('.','').replace(',','.'));
 return Number.isSafeInteger(Math.round(n*100))?n:null;
}
function rubro(str){
 const s=str.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
 const sac=/\bs\.?a\.?c\b|aguinaldo/.test(s);
 for(const key of ['vacacion','preaviso','integracion'])if(s.includes(key))return (sac?'sac-':'')+key;
 if(sac)return 'sac';
 if(/antiguedad|art\.? 245/.test(s))return 'antiguedad';
 if(/dias trabajados|sueldo proporcional/.test(s))return 'dias';
 if(/^(total )?(descuentos|deducciones)\b/.test(s.trim()))return 'descuentos';
}
export function sugerencias(text){
 const found=new Map();
 for(const line of text.split(/\r?\n/)){
   const key=rubro(line), match=line.match(/(?:^|[\s:$])([\d.]+(?:,\d{1,2})?)\s*$/);
   if(!key||!match)continue;
   const n=pesos(match[1]);
   found.set(key,found.has(key)?null:n);
 }
 return found;
}
function init(box){
 const format=n=>n.toLocaleString('es-AR',{minimumFractionDigits:2,maximumFractionDigits:2});
 const rows=[...box.querySelectorAll('.lf-line')].map(el=>({
   title:el.querySelector('strong').textContent,value:Number(el.dataset.valor),
   input:el.querySelector('input'),out:el.querySelector('output')
 }));
 const area=box.querySelector('textarea'),status=box.querySelector('[role=status]');
 function refresh(){
   for(const r of rows){
     const n=pesos(r.input.value);
     r.out.textContent=n===null?(r.input.value?'Usá el formato 1.250,00':'Sin comparar'):
       'Estimado menos recibo: $ '+format(r.value-n);
   }
 }
 box.addEventListener('input',refresh);
 box.querySelector('[data-read]').onclick=()=>{
   const map=sugerencias(area.value);
   let count=0;
   for(const r of rows){
     const n=map.get(rubro(r.title));
     if(n!=null&&!r.input.value){r.input.value=format(n);count++;}
   }
   status.textContent='Importes sugeridos: '+count+'. Revisalos. Se omiten duplicados, campos completos y líneas no reconocidas.';
   refresh();
 };
 box.querySelector('[data-clear]').onclick=()=>{
   area.value='';status.textContent='';rows.forEach(r=>r.input.value='');refresh();
 };
 box.querySelector('[data-export]').onclick=()=>{
   const csv=['Concepto;Estimado;Recibo;Estimado menos recibo',...rows.map(r=>{
      const n=pesos(r.input.value);
      return [r.title,format(r.value),n===null?'':format(n),n===null?'':format(r.value-n)].join(';');
   })].join('\r\n');
   const a=document.createElement('a');
   a.href=URL.createObjectURL(new Blob(['\ufeff',csv],{type:'text/csv;charset=utf-8'}));
   a.download='comparacion.csv';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000);
 };
 refresh();
}
if(typeof document!=='undefined')document.querySelectorAll('.lf-compare').forEach(init);
