# STATUS · Categoría Clara

Estado vivo del proyecto. Máximo unas 40 líneas: lo viejo se resume o se borra (el historial está en git).
Última actualización: 2026-12-28

## En producción

- Visibles: MonotributoCheck, Liquidación final, Aguinaldo, Ganancias Claro, Mi facturación.
- Liquidación Final 1.3.0 publicada y habilitada (PR #10, d40352c). Pago en un clic, comparación desde el correo y panel de revisión histórica.
- Campañas de Google Ads y Meta Ads activas desde el 24/11/2026.

## En curso

- Liquidación Final 1.3.1 en codex/liquidacion-1.3.1, pendiente de aprobación de Felipe y publicación. SAC cobrado, mínimo histórico del art. 245 y recordatorios por versión.
- Preparar una copia de respaldo de release.json. Felipe debe actualizar version, approval y approvedBy solo para liquidacion-final justo antes de integrar, conservando el precio. No reutilizar la aprobación anterior.
- El proceso en ejecución mantiene la configuración en memoria. Evitar reinicios entre la aprobación y la actualización automática. Comprobar formulario, precio y versión al terminar. Si sigue corriendo el código anterior por un fallo, restaurar la configuración anterior antes de reiniciar.
- Los 11 informes anteriores revisados requieren recibos y anticipos para validar el SAC.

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
