# Prompt para desarrollar los nuevos informes

Copiá todo lo que está debajo de la línea y pegalo en tu asistente (Claude Code, Codex o similar) abierto en la carpeta del repo.

---

Sos el desarrollador principal de Categoría Clara (categoriaclara.com.ar), un sitio en Node 24 sin dependencias externas que vende informes en PDF pagados con Mercado Pago. Antes de tocar nada, leé `MARTIN.md`, `README.md`, `services.js`, `server.js` y los tests en `test/` para entender el patrón de producto (`xxxFields`, `evaluateXxx`, `xxxTeaser`), el checkout y el panel `/admin`.

## Objetivo

Sumar una línea de informes de "un solo dato": el usuario ingresa un dato (cuenta de Rentas, matrícula, nomenclatura catastral, CUIT o patente), paga y recibe un PDF con información pública cruzada y explicada, con un semáforo (verde, amarillo, rojo) y qué hacer según el resultado.

Orden de trabajo (no pases al siguiente sin terminar, testear y desplegar el anterior):

1. **Informe de propiedad Córdoba, versión básica automática.** Entrada: cuenta de Rentas, matrícula o nomenclatura. Bloques: ubicación, superficie, parcela y valuación fiscal (catastro provincial / IDECOR); zonificación y uso del suelo (Municipalidad de Córdoba); deuda de Inmobiliario (Rentas Córdoba) y de tasa municipal si el portal lo permite sin captcha. El bloque de dominio (titular, hipotecas, embargos, inhibiciones del Registro General) queda como **pedido manual**: el informe se marca "en preparación", se le avisa a un operador por mail y se entrega en menos de 24 h hábiles cuando el operador carga los datos desde `/admin`.
2. **Informe de solvencia propio** (la persona lo pide sobre sí misma, con su CUIT): situación en la Central de Deudores del BCRA (API oficial y gratuita), condición fiscal en ARCA, semáforo y un enlace para compartir que vence. No se habilita la venta hasta que lo revise un abogado; dejarlo detrás de la aprobación de `release.json`.
3. **Informe de auto o moto** (patente): solo si los dos anteriores venden. Dominio y prendas como pedido manual; deuda de patente y multas de Córdoba.

## Antes de escribir código

1. Investigá cada fuente: URL, si tiene API o datos abiertos, si pide captcha o login, términos de uso, límites y formato de respuesta. Armá una tabla en `FUENTES.md` con fuente, dato, método (API / consulta pública / manual), estado y riesgos.
2. Mostrame un plan corto con los archivos a crear o modificar y esperá mi OK.

## Reglas

- Nunca saltees captchas, bloqueos ni límites de un sitio oficial. Si no hay acceso legítimo automático, el bloque es manual.
- Cada dato del informe indica su fuente y la fecha y hora de consulta. Si una fuente falla, el informe lo dice y no inventa ni estima.
- No guardes más datos personales que los necesarios; respetá la depuración por `RETENTION_DAYS`.
- El repo es público: nada de claves, tokens ni datos reales en el código, los tests o los commits. Las claves van por variables de entorno.
- Sin dependencias nuevas salvo que sean imprescindibles; si agregás una, justificala.
- Todo producto nuevo lleva tests (cálculos, vista previa, rutas y casos de error). `npm test` tiene que pasar antes de cada push: el servidor publica solo si los tests pasan.
- Las llamadas a fuentes externas se aíslan en un módulo propio con timeouts y se simulan en los tests (ver `fixtures/provider.mjs`).
- Mobile first. Textos en español rioplatense, claros, sin jerga.
- Commits chicos y separados por bloque, con mensajes que expliquen el porqué.

## Al terminar cada informe

Entregame: qué hiciste, cómo probarlo en local, qué fuentes quedaron automáticas y cuáles manuales, el texto sugerido para el alcance legal del informe y la entrada que hay que cargar en `release.json` del servidor para ponerlo a la venta (slug, versión y precio sugerido).
