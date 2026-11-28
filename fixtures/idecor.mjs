// IDECOR simulado para los tests. Datos ficticios: ninguna cuenta ni nomenclatura corresponde a una parcela real.
// - Cuenta 110199999999 o nomenclatura 1101019999001001: casa en Córdoba Capital, con zonificación.
// - Cuenta 260199999999: parcela baldía del interior (sin zonificación).
// - Cuenta 110100000000: el catastro no responde (503).
// - Cuenta 110188888888: parcela de Capital cuya zonificación no responde.
// - Cualquier otro dato: no existe.
export const IDECOR_HOST = 'idecor-ws.mapascordoba.gob.ar';

const ring = [[4391700, 6523200], [4391720, 6523200], [4391720, 6523230], [4391700, 6523230], [4391700, 6523200]];
const capital = {
  Nomenclatura: '1101019999001001', Nro_Cuenta: 110199999999, Tipo_Parcela: 'URBANO', Estado: 'EDIFICADO NoPH', desig_oficial: 'MZ 1 LT 1',
  departamento: 'CAPITAL', pedania: 'CAPITAL', localidad: 'CORDOBA', Superficie_Tierra_Urbana: 300, Superficie_Tierra_Rural: 0, Superficie_Mejoras: 150,
  Valuacion: 40000000, Valuacion_Tierra_Urbana: 10000000, Valuacion_Tierra_Rural: 0, Valuacion_Mejoras: 30000000, vut_vigente: 33333.33,
  vigencia_desde: '2026-11-07T00:00:00Z', Cantidad_Cuentas: 1
};
const interior = { ...capital, Nomenclatura: '2601019999001001', Nro_Cuenta: 260199999999, Estado: 'BALDIO', departamento: 'RIO SECO', pedania: 'ESTANCIA', localidad: 'SEBASTIAN EL CANO', Superficie_Mejoras: 0, Valuacion_Mejoras: 0, Valuacion: 10000000 };
const sinZonas = { ...capital, Nomenclatura: '1101019999002002', Nro_Cuenta: 110188888888 };
const parcelas = [capital, interior, sinZonas];

const features = list => Response.json({ type: 'FeatureCollection', features: list });
const feature = (properties, geometry = null) => ({ type: 'Feature', properties, geometry });
let zonasCaidas = false;

export function fakeIdecor(address) {
  const url = new URL(address);
  const layer = url.searchParams.get('typeName');
  const cql = url.searchParams.get('CQL_FILTER') || '';
  if (layer === 'idecor:parcelas') {
    if (cql === 'Nro_Cuenta=110100000000') return new Response('', { status: 503 });
    const p = parcelas.find(x => cql === `Nro_Cuenta=${x.Nro_Cuenta}` || cql === `Nomenclatura='${x.Nomenclatura}'`);
    zonasCaidas = p === sinZonas;
    return features(p ? [feature(p, { type: 'MultiPolygon', coordinates: [[ring]] })] : []);
  }
  if (!cql.startsWith('INTERSECTS(geom,POINT(6523')) return features([]);
  if (zonasCaidas) return new Response('', { status: 500 });
  if (layer === 'idecor:CBA_Ordenanza_8256') return features([feature({ ord_y_perfil: '8256-F3', fos: '60', fot: '1', altura_maxima: '10.5', pisos_maximos: 'Planta Baja + 2 pisos', retiro_frente: 'Art.9 Ord. 8256' })]);
  if (layer === 'idecor:CBA_Ordenanza_8133') return features([feature({ patron: 'IIb', descripcion: 'Actividades con impacto reducido en el entorno.' })]);
  return features([]);
}

// Para el proceso de test: intercepta solo el host de IDECOR y deja pasar el resto.
export function installIdecor() {
  const original = globalThis.fetch;
  globalThis.fetch = async (address, options) => new URL(address).hostname === IDECOR_HOST ? fakeIdecor(address) : original(address, options);
}
