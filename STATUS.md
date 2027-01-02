# STATUS · Categoría Clara

Estado vivo del proyecto. Máximo unas 40 líneas: lo viejo se resume o se borra (el historial está en git).
Última actualización: 2027-01-01

## En producción

- Visibles: MonotributoCheck, Liquidación final, Aguinaldo, Ganancias Claro, Mi facturación.
- Liquidación Final 1.3.1 publicada y a la venta (PR #11, 67a300a): SAC ya cobrado, mínimo histórico del art. 245 y recordatorios por versión. Pago en un clic, comparación desde el correo y panel de revisión histórica.
- Liquidación final no acepta 0 como aguinaldo cobrado. Solo valida el dato, no cambia fórmulas: sigue en 1.3.1 y no requiere reaprobación.
- Campañas de Google Ads y Meta Ads activas desde el 24/11/2026.

## En curso

- Al subir de versión un servicio: respaldar release.json, aprobar la versión nueva justo antes de integrar y no reiniciar en el medio. El proceso mantiene la configuración en memoria. Si queda corriendo el código anterior, restaurar la configuración anterior.
- Los 11 informes anteriores revisados requieren recibos y anticipos para validar el SAC.

- Liquidación final, sin cobrar: todos ven la versión de conceptos (A); se apagó la del total aproximado (B). Comparar ventas a los 14 días.
- Medir clic en comprar → inicio de pago tras el pago en un clic (antes 28 → 11 en 30 días).
- Google Ads Liquidación bajado a $1.000/día el 20/12 (regla del 19/12).

## Próximo

- Verificar objetivos de Google Ads y contrastar compras con el panel. Medir solicitudes, retornos y comparaciones después del despliegue.

## Decisiones vigentes

- Compra sin cuenta: mail → pago → enlace privado.
- Sin nombre ni CUIT del titular en el pie; sí en términos y privacidad.
- Línea de reclamos oculta (sin revisión legal).

## No tocar sin avisar

- `payments.js` y `/webhooks/mercadopago`.
- Versiones en `services.js` (obligan a reaprobar en el servidor).
