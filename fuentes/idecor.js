// IDECOR (Mapas Córdoba): catastro y zonificación desde el GeoServer público de la Provincia.
// Solo servicios WFS abiertos, sin login ni captcha. Cada consulta tiene timeout: si la fuente no responde,
// se lanza FuenteCaida y el informe lo dice en vez de estimar.
export const IDECOR_URL = 'https://idecor-ws.mapascordoba.gob.ar/geoserver/idecor/wfs';
const TIMEOUT_MS = 8000;

export class FuenteCaida extends Error {}

const CAMPOS_PARCELA = ['Nomenclatura', 'Nro_Cuenta', 'Tipo_Parcela', 'Estado', 'desig_oficial', 'departamento', 'pedania', 'localidad',
  'Superficie_Tierra_Urbana', 'Superficie_Tierra_Rural', 'Superficie_Mejoras', 'Valuacion', 'Valuacion_Tierra_Urbana',
  'Valuacion_Tierra_Rural', 'Valuacion_Mejoras', 'vut_vigente', 'vigencia_desde', 'Cantidad_Cuentas', 'geom'];

async function wfs(typeName, cql, campos) {
  const url = new URL(IDECOR_URL);
  const params = { service: 'WFS', version: '1.1.0', request: 'GetFeature', outputFormat: 'application/json', typeName: 'idecor:' + typeName, maxFeatures: '5', CQL_FILTER: cql };
  if (campos) params.propertyName = campos.join(',');
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  let res;
  try {
    res = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    throw new FuenteCaida('IDECOR no respondió: ' + error.message);
  }
  if (!res.ok) throw new FuenteCaida('IDECOR respondió ' + res.status);
  try { return (await res.json()).features || []; } catch { throw new FuenteCaida('IDECOR devolvió una respuesta inválida'); }
}

// Cuenta de Rentas (hasta 12 dígitos) o nomenclatura catastral (16 dígitos), con o sin guiones, puntos o espacios.
// Solo dígitos: el valor va dentro de un filtro CQL.
export function identificar(raw) {
  const digits = String(raw ?? '').replace(/[\s.\-/]/g, '');
  if (!/^\d+$/.test(digits)) return null;
  if (digits.length === 16) return { tipo: 'nomenclatura', valor: digits };
  if (digits.length >= 9 && digits.length <= 12) return { tipo: 'cuenta', valor: digits };
  return null;
}

export async function buscarParcela(id) {
  const cql = id.tipo === 'cuenta' ? `Nro_Cuenta=${id.valor}` : `Nomenclatura='${id.valor}'`;
  const [feature] = await wfs('parcelas', cql, CAMPOS_PARCELA);
  return feature ? { ...feature.properties, geometry: feature.geometry } : null;
}

// Punto de referencia de la parcela (promedio de los vértices del contorno), en EPSG:22174 como [este, norte].
export function centro(geometry) {
  const ring = geometry?.type === 'MultiPolygon' ? geometry.coordinates?.[0]?.[0] : geometry?.type === 'Polygon' ? geometry.coordinates?.[0] : null;
  if (!ring?.length) return null;
  const pts = ring.length > 1 && ring[0][0] === ring.at(-1)[0] && ring[0][1] === ring.at(-1)[1] ? ring.slice(0, -1) : ring;
  const [e, n] = pts.reduce(([a, b], [x, y]) => [a + x, b + y], [0, 0]);
  return [e / pts.length, n / pts.length];
}

// Capas que se cruzan por ubicación. En el filtro CQL del GeoServer el punto va en orden norte-este.
const enPunto = (typeName, [e, n], campos) => wfs(typeName, `INTERSECTS(geom,POINT(${n.toFixed(2)} ${e.toFixed(2)}))`, campos);

export async function zonificacionCapital(punto) {
  const [ocupacion, uso, patrimonio] = await Promise.all([
    enPunto('CBA_Ordenanza_8256', punto, ['ord_y_perfil', 'perfil_o_zona', 'caracter_urbanistico', 'fos', 'fot', 'altura_maxima', 'pisos_maximos', 'retiro_frente', 'ord_modificatoria']),
    enPunto('CBA_Ordenanza_8133', punto, ['patron', 'descripcion']),
    enPunto('cba_area_de_proteccion_patrimonial', punto, ['nombre_app'])
  ]);
  return {
    ocupacion: ocupacion[0]?.properties || null,
    uso: uso[0]?.properties || null,
    patrimonio: patrimonio[0]?.properties || null
  };
}
