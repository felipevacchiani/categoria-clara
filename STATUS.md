# STATUS · Categoría Clara

Estado vivo del proyecto. Máximo unas 40 líneas: lo viejo se resume o se borra (el historial está en git).
Última actualización: 2026-12-28

## En producción

- Visibles: MonotributoCheck, Liquidación final, Aguinaldo, Ganancias Claro, Mi facturación.
- Último cambio: pago en un clic en Liquidación final (sin correo ni casilla; el correo sale del pagador de Mercado Pago o se carga opcional en /p/…).
- Campañas de Google Ads y Meta Ads activas desde el 24/11/2026.

## En curso

- PR #9 publicado. Comparación desde el correo, métricas de retorno y baja de la conversión por visita.
- Rama codex/correcciones-liquidacion, motor 1.3.0 pendiente. Coordinar aprobación y versión del producto en release.json con el despliegue. No reutilizar la aprobación 1.2.0.
- Tras publicar, revisar /admin/revision-liquidaciones. Las señales requieren validación con recibos originales.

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
