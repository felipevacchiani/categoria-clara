# STATUS · Categoría Clara

Estado vivo del proyecto. Máximo unas 40 líneas: lo viejo se resume o se borra (el historial está en git).
Última actualización: 2026-12-18

## En producción

- Visibles: MonotributoCheck, Liquidación final, Aguinaldo, Ganancias Claro, Mi facturación.
- Último cambio: liquidación final con comparador de recibos, atribución y medición del embudo (#6).
- Campañas de Google Ads y Meta Ads activas desde el 24/11/2026.

## En curso

- Rama codex/lf-compra-movil. Vista sin importes, compra visible, encuesta opcional y medición separada (C). Pendiente de publicación.

## Próximo

- Comparar ventas por sesión y clics de la nueva pantalla con las filas anteriores.

## Decisiones vigentes

- Compra sin cuenta: mail → pago → enlace privado.
- Sin nombre ni CUIT del titular en el pie; sí en términos y privacidad.
- Línea de reclamos oculta (sin revisión legal).

## No tocar sin avisar

- `payments.js` y `/webhooks/mercadopago`.
- Versiones en `services.js` (obligan a reaprobar en el servidor).
