# Fuentes de los informes de "un solo dato"

Relevamiento del 28/11/2026. Cada fuente se probó a mano antes de decidir el método. Las que tienen captcha o piden login quedan como carga manual: no se automatizan saltando controles.

Estados: **Lista** (probada, responde sin login ni captcha) · **Manual** (la carga un operador desde `/admin`) · **Bloqueada** (falta un trámite, credencial o revisión antes de usarla) · **A confirmar**.

## 1. Informe de propiedad Córdoba

| Dato | Fuente | Método | Estado | Riesgos y notas |
|---|---|---|---|---|
| Nomenclatura, número de cuenta, departamento, pedanía, localidad, designación oficial (manzana y lote) | IDECOR, capa `idecor:parcelas` del GeoServer `idecor-ws.mapascordoba.gob.ar` (WFS) | API pública (WFS, JSON). Filtro por `Nro_Cuenta` o `Nomenclatura` | Lista | Respondió en unos 0,1 s. Cubre unas 1,97 millones de parcelas. Las condiciones de uso y la licencia no están publicadas: hay que confirmarlas con idecor@cba.gov.ar antes de vender |
| Superficie de terreno y de mejoras, estado (baldío, edificado, PH), tipo de parcela | Misma capa | API pública | Lista | Superficies de catastro, no de mensura |
| Valuación fiscal total, de tierra y de mejoras, valor unitario de tierra vigente y fecha de vigencia | Misma capa (`Valuacion`, `vut_vigente`, `vigencia_desde`) | API pública | Lista | Es la valuación fiscal, no el valor de mercado. El informe tiene que decirlo con claridad |
| Valor de la tierra estimado por IDECOR (mercado) | Capas `idecor:valor_tierra_urbana_AAAA` | API pública | A confirmar | Útil como referencia. Hay que ver cómo se cruza con la parcela y qué año está vigente |
| Zonificación en Córdoba Capital: perfil, FOS, FOT, altura máxima, retiros | Capa `idecor:CBA_Ordenanza_8256` (ocupación del suelo) | API pública, cruce espacial con la ubicación de la parcela | Lista | Probado: devuelve el perfil (por ejemplo `8256-F3`) con FOS, FOT y altura. En CQL el punto va en orden norte-este (EPSG:22174). Solo Córdoba Capital |
| Uso del suelo permitido (industria y actividades) | Capa `idecor:CBA_Ordenanza_8133` | API pública, cruce espacial | Lista | Solo Capital. La descripción es larga: hay que resumirla en lenguaje claro |
| Precios publicados de departamentos (ofertas y ventas, en USD) | Capa `idecor:omi_ph` (Observatorio del Mercado Inmobiliario) | API pública, cruce por cercanía | A confirmar | 14.579 registros con valor, fecha, superficie y uso. Sirve para dar comparables de la zona en una versión futura |
| Protección patrimonial | Capa `idecor:cba_area_de_proteccion_patrimonial` | API pública, cruce espacial | A confirmar | Solo Capital |
| Deuda del Impuesto Inmobiliario | Rentas Córdoba, `rentascordoba.gob.ar/emision/ver-y-pagar/inmobiliario` | Consulta pública por número de cuenta | **Manual** | La página carga un componente de captcha (`wc-captcha-app`). No se automatiza. Opciones: carga manual o un convenio con Rentas |
| Deuda de la tasa municipal (Contribución sobre inmuebles, Capital) | Portal Tributario de la Municipalidad de Córdoba | Con CiDi, o cedulón cargando los datos del inmueble | **Manual** | No encontré una consulta abierta sin login. Cada municipio del interior tiene su propio sistema |
| Titular, hipotecas, embargos, inhibiciones | Registro General de la Provincia | Solicitud de informe (formularios normalizados, también por web para usuarios habilitados) | **Manual** | Tiene tasa (alrededor de $6.000, a confirmar). Hay que definir quién lo pide: un profesional matriculado con usuario en el Registro. Es un dato sobre personas: lo revisa el abogado |
| Deuda de EPEC, Aguas Cordobesas y Ecogas | Cada empresa | Piden número de cliente, no la cuenta de Rentas | Fuera de alcance | No hay forma legítima de llegar desde la cuenta de Rentas. Queda para una versión futura en la que el usuario cargue el número de cliente |

**Lo que se puede hacer automático hoy:** ficha catastral, valuación fiscal y zonificación de Capital. Alcanza para un **informe básico al instante**. Las deudas y el dominio entran como bloques que carga un operador (estado "en preparación", entrega en menos de 24 h hábiles).

## 2. Informe de solvencia propio

| Dato | Fuente | Método | Estado | Riesgos y notas |
|---|---|---|---|---|
| Situación en cada entidad (1 a 5), monto, días de atraso, período | BCRA, `api.bcra.gob.ar/CentralDeDeudores/v1.0/Deudas/{CUIT}` | API oficial, gratuita y sin clave | Lista | Probada: un CUIT sin datos responde 404 con mensaje. Hay que respetar sus límites de uso. Es un dato personal y crediticio (Ley 25.326, art. 26) |
| Historial de 24 meses | BCRA, `.../Deudas/Historicas/{CUIT}` | API oficial | A confirmar | Figura en el manual. Falta probarla |
| Cheques rechazados | BCRA, `.../Deudas/ChequesRechazados/{CUIT}` | API oficial | A confirmar | Hay notas de prensa que la mencionan. Falta confirmarla en el manual vigente |
| Condición fiscal, actividad, categoría de monotributo | ARCA, web service `ws_sr_constancia_inscripcion` (`getPersona_v2`) | Web service con certificado digital y autenticación WSAA | **Bloqueada** | Necesita un certificado emitido a nombre del CUIT del titular del servicio y asociar el servicio desde ARCA con clave fiscal. La constancia web pública tiene captcha: no se usa |
| Que la persona es quien dice ser | — | — | A definir | Para "pedirlo sobre sí mismo" hace falta algún control (como mínimo una declaración jurada y, mejor, validar con un dato que solo tenga el titular). Lo define el abogado |

**Bloqueo general:** no se vende hasta que lo revise el abogado. Queda detrás de `release.json`.

## 3. Informe de auto o moto (solo si los dos anteriores venden)

| Dato | Fuente | Método | Estado | Riesgos y notas |
|---|---|---|---|---|
| Titular, prendas, embargos | DNRPA, informe de dominio online | Trámite con arancel, unas 24 h | **Manual** | Dato sobre personas. Arancel a confirmar |
| Deuda de patente (Impuesto Automotor) | Rentas Córdoba | Consulta pública | **Manual** | Mismo captcha que el Inmobiliario |
| Multas | Caminera (Rentas) y Municipalidad | Consulta pública | A confirmar | Revisar si tienen captcha |

## Pendientes antes de escribir código de venta

1. Escribir a idecor@cba.gov.ar para confirmar que se pueden usar los servicios WFS en un producto pago, con cita de la fuente.
2. Definir quién pide los informes al Registro General y con qué usuario.
3. Para solvencia: certificado de ARCA y revisión del abogado.
4. Preguntar a Rentas si hay convenio o web service para consultar deuda por cuenta.
