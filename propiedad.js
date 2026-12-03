// Informe de propiedad Córdoba (versión básica): ficha catastral, valuación fiscal y, en Córdoba Capital,
// zonificación, a partir de la cuenta de Rentas o la nomenclatura catastral. Datos de IDECOR, consultados al momento.
// Las deudas (Rentas, Municipalidad) y el dominio (Registro General) no están en esta versión: ver FUENTES.md.
// Solo caracteres Latin-1 en las líneas (el PDF usa WinAnsi).
import { identificar, buscarParcela, centro, zonificacionCapital, FuenteCaida } from './fuentes/idecor.js';

const fail = m => { throw new Error(m); };
const money = v => new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' }).format(v);
const num = (v, d = 0) => new Intl.NumberFormat('es-AR', { maximumFractionDigits: d }).format(v);
const fecha = iso => iso ? iso.slice(0, 10).split('-').reverse().join('/') : null;
// Texto de una fuente externa, limpio y apto para el PDF.
const limpio = s => String(s ?? '').replace(/[–—]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
  .replace(/[^\x20-\x7e\xa0-\xff]/g, '').replace(/\s+/g, ' ').trim();
const titulo = s => limpio(s).toLowerCase().replace(/(^|[\s(])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
// El catastro guarda los nombres en mayúsculas y sin tildes: se corrigen los más comunes.
const TILDES = { Cordoba: 'Córdoba', Rio: 'Río', Juarez: 'Juárez', Saenz: 'Sáenz', Maria: 'María', Jesus: 'Jesús', Martin: 'Martín', Sebastian: 'Sebastián', Union: 'Unión', Ischilin: 'Ischilín' };
const conTildes = s => s.replace(/\p{L}+/gu, w => TILDES[w] || w);
const breve =(s, max = 280) => { const t = limpio(s); if (t.length <= max) return t; const cut = t.slice(0, max); return cut.slice(0, Math.max(cut.lastIndexOf('. ') + 1, cut.lastIndexOf(' '))).trim() + ' (...)'; };

export function ahoraCordoba(date = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('es-AR', { timeZone: 'America/Argentina/Cordoba', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(date).map(x => [x.type, x.value]));
  return `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}`;
}

// Nomenclatura urbana de 16 dígitos: Dpto-Ped-Pblo-C-S-Mz-Parc.
export const nomenclaturaLegible = n => /^\d{16}$/.test(n) ? [n.slice(0, 2), n.slice(2, 4), n.slice(4, 6), n.slice(6, 8), n.slice(8, 10), n.slice(10, 13), n.slice(13)].join('-') : n;

const ESTADO = { 'EDIFICADO NoPH': 'edificada', 'EDIFICADO PH': 'edificada en propiedad horizontal (PH)', BALDIO: 'baldía' };

export const propiedadFields = () => [
  { key: 'dato', label: 'Número de cuenta de Rentas o nomenclatura catastral', type: 'text', hint: 'Los encontrás en el cedulón del Inmobiliario o en la escritura. Podés escribirlos con o sin guiones.' }
];

export async function evaluatePropiedad(x, { buscar = buscarParcela, zonas = zonificacionCapital, ahora = ahoraCordoba } = {}) {
  const id = identificar(x.dato);
  if (!id) fail('Revisá el dato: la cuenta de Rentas tiene hasta 12 números y la nomenclatura catastral, 16. Podés escribirlos con o sin guiones.');
  let p;
  try { p = await buscar(id); } catch (error) {
    if (error instanceof FuenteCaida) fail('El catastro de la Provincia no responde en este momento. Probá de nuevo en unos minutos.');
    throw error;
  }
  if (!p) fail(id.tipo === 'cuenta'
    ? 'No encontramos una parcela con esa cuenta en el catastro de la Provincia. Si es un departamento en PH, probá con la nomenclatura catastral del edificio.'
    : 'No encontramos una parcela con esa nomenclatura en el catastro de la Provincia. Revisá los números.');
  const consulta = ahora();
  const urbana = p.Tipo_Parcela === 'URBANO';
  const estado = ESTADO[p.Estado] || limpio(p.Estado).toLowerCase() || 'sin dato';
  const localidad = conTildes(titulo(p.localidad));
  const lugar = localidad || 'pedanía ' + titulo(p.pedania) + ', departamento ' + conTildes(titulo(p.departamento));
  const desig = limpio(p.desig_oficial);
  const terreno = urbana ? p.Superficie_Tierra_Urbana : p.Superficie_Tierra_Rural;
  const capital = p.departamento === 'CAPITAL';

  const lines = [
    `Resultado: parcela ${urbana ? 'urbana' : 'rural'} ${estado} en ${lugar}${desig ? ', ' + desig : ''}.`,
    `- Nomenclatura catastral: ${urbana ? nomenclaturaLegible(String(p.Nomenclatura)) : p.Nomenclatura}.`,
    `- Cuenta de Rentas: ${p.Nro_Cuenta}.`,
    `- Ubicación: departamento ${conTildes(titulo(p.departamento))}, pedanía ${titulo(p.pedania)}${localidad ? ', localidad ' + localidad : ''}.`,
    ...(p.Estado === 'EDIFICADO PH' ? [`- Es un edificio en propiedad horizontal con ${p.Cantidad_Cuentas} cuentas: los datos son de la parcela completa, no de cada unidad.`] : []),
    '--- SUPERFICIES ---',
    `- Terreno: ${!(terreno > 0) ? 'sin dato en el catastro' : terreno >= 10000 ? num(terreno / 10000, 2) + ' hectáreas' : num(terreno, 2) + ' m²'}.`,
    `- Superficie edificada registrada: ${p.Superficie_Mejoras > 0 ? num(p.Superficie_Mejoras, 2) + ' m²' : 'no hay mejoras registradas'}.`,
    '--- VALUACIÓN FISCAL ---',
    `- Valuación fiscal total: ${money(p.Valuacion || 0)}${p.vigencia_desde ? ', vigente desde el ' + fecha(p.vigencia_desde) : ''}.`,
    `- Tierra: ${money((urbana ? p.Valuacion_Tierra_Urbana : p.Valuacion_Tierra_Rural) || 0)}. Mejoras (lo construido): ${money(p.Valuacion_Mejoras || 0)}.`,
    ...(p.vut_vigente > 0 ? [`- Valor unitario de la tierra que usa Catastro: ${money(p.vut_vigente)} por m².`] : []),
    '- La valuación fiscal la fija Catastro para calcular impuestos. No es el valor de mercado: suele estar bastante por debajo.'
  ];

  const alertas = [];
  if (p.Estado === 'BALDIO') alertas.push('La parcela figura como baldía. Si tiene una construcción, no está declarada en Catastro: pedí los planos aprobados antes de avanzar.');
  if (p.Estado === 'EDIFICADO PH') alertas.push('Al ser PH, pedí el reglamento de copropiedad y la cuenta de Rentas de la unidad que te interesa.');
  if (!urbana) alertas.push('Es una parcela rural: la superficie y el uso pueden requerir una mensura actualizada.');

  if (capital) {
    lines.push('--- ZONIFICACIÓN (CIUDAD DE CÓRDOBA) ---');
    const punto = centro(p.geometry);
    let z = null;
    if (punto) { try { z = await zonas(punto); } catch (error) { if (!(error instanceof FuenteCaida)) throw error; } }
    if (!z) lines.push(`- No se pudo consultar la zonificación en este momento (IDECOR no respondió a las ${consulta.slice(11)}). Este bloque queda sin datos: no lo estimamos.`);
    else {
      const o = z.ocupacion;
      if (o) {
        lines.push(`- Zona de ocupación del suelo: ${limpio(o.ord_y_perfil || o.perfil_o_zona)} (Ordenanza 8256${o.ord_modificatoria ? ', con ' + limpio(o.ord_modificatoria) : ''}).`);
        if (o.fos != null && o.fos !== '') lines.push(`- FOS ${limpio(o.fos)}%: es la parte del terreno que se puede ocupar en planta baja.`);
        if (o.fot != null && o.fot !== '') lines.push(`- FOT ${limpio(o.fot)}: se puede construir hasta ${limpio(o.fot)} ${Number(o.fot) === 1 ? 'vez' : 'veces'} la superficie del terreno, sumando todos los pisos.`);
        if (o.altura_maxima) lines.push(`- Altura máxima: ${limpio(o.altura_maxima).replace('.', ',')} m${o.pisos_maximos ? ' (' + limpio(o.pisos_maximos).toLowerCase() + ')' : ''}.`);
        if (o.retiro_frente) lines.push(`- Retiro de frente: ${breve(o.retiro_frente, 160)}.`);
      } else lines.push('- La parcela no cae en ninguna zona de la Ordenanza 8256 publicada en IDECOR.');
      if (z.uso) lines.push(`- Uso del suelo (Ordenanza 8133), patrón ${limpio(z.uso.patron)}: ${breve(z.uso.descripcion)}`);
      if (z.patrimonio) {
        lines.push(`- Está dentro del área de protección patrimonial "${limpio(z.patrimonio.nombre_app)}".`);
        alertas.push('Está en un área de protección patrimonial: demoler o ampliar puede tener restricciones. Consultalo en la Municipalidad antes de comprar.');
      }
      lines.push('- La zonificación es orientativa. Para construir, pedí el certificado de uso del suelo en la Municipalidad.');
    }
  }

  lines.push('--- ALERTAS ---', ...(alertas.length ? alertas.map(a => '- ' + a) : ['- No encontramos alertas en los datos catastrales.']));
  lines.push(
    '--- QUÉ NO INCLUYE ESTE INFORME ---',
    '- Deuda del Impuesto Inmobiliario (Rentas Córdoba) ni de la tasa municipal.',
    '- Titular, hipotecas, embargos ni inhibiciones: eso surge del informe de dominio del Registro General de la Provincia.',
    '--- FUENTES ---',
    `- Catastro provincial: IDECOR - Mapas Córdoba, capa de parcelas. Consultado el ${consulta} (hora de Córdoba).`,
    ...(capital ? [`- Zonificación: IDECOR - Mapas Córdoba, Ordenanzas 8256 y 8133 de la Ciudad de Córdoba. Consultado el ${consulta}.`] : []),
    'Informe basado en datos públicos del catastro provincial al momento de la consulta. No reemplaza un informe de dominio, una mensura ni el asesoramiento de un escribano.'
  );
  return lines.map(limpioLinea);
}
// Última defensa: ninguna línea sale con caracteres que el PDF no puede dibujar.
const limpioLinea = l => l.replace(/[^\x20-\x7e\xa0-\xff]/g, '');

export function propiedadTeaser(lines) {
  const r = lines[0].replace(/^Resultado: /, '').replace(/\.$/, '');
  const zona = lines.find(l => l.startsWith('- Zona de ocupación'));
  return {
    headline: 'Encontramos la propiedad en el catastro de la Provincia.',
    facts: [['Parcela', r.charAt(0).toUpperCase() + r.slice(1)], ['Datos de', 'Catastro provincial (IDECOR), consultado recién']],
    cta: 'Ver el informe completo',
    includes: ['Superficie del terreno y lo construido según Catastro', 'Valuación fiscal vigente: total, tierra y mejoras',
      ...(zona ? ['Zonificación: FOS, FOT, altura máxima y usos permitidos'] : []),
      'Alertas: baldío, PH, protección patrimonial', 'Fuente y hora de consulta de cada dato']
  };
}
