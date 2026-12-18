# AGENTS.md · Categoría Clara

Contexto único para cualquier asistente (Claude Code, Codex, ChatGPT). Leelo antes de tocar código.
Estado actual y pendientes: `STATUS.md`. Detalle técnico: `README.md`. Guía de colaborador: `MARTIN.md`.

## Qué es

Sitio que vende informes PDF para Argentina (categoriaclara.com.ar). Cobro con Mercado Pago Checkout Pro, sin cuenta: mail → pago → enlace privado. Servicios visibles: los de `listed` en `services.js`.

## Stack

- Node 24, **solo biblioteca estándar** (`node:http`, `node:sqlite`). Sin frameworks, sin `npm install`. No agregues dependencias sin pedirlo.
- HTML renderizado en servidor (`server.js`), SQLite (`db.js`), PDF propio (`pdf.js`), Resend para mails.
- Hosting: DigitalOcean, Docker, volumen `/data`. Secretos en `/etc/categoria-clara/env` del servidor.

## Comandos

```sh
npm start     # http://localhost:3000
npm test      # node --test, tiene que pasar antes de cualquier push
```

## Deploy (crítico)

**Push a `main` = producción.** El servidor baja `main` cada pocos minutos, corre `npm test` y, si pasa, reinicia.
- Trabajo largo o riesgoso → rama aparte. A `main` solo con tests en verde.
- Nunca hagas push a `main` sin que Felipe lo confirme en la sesión.

## Reglas que no se negocian

1. **El repo es público.** Nunca escribas en archivos versionados: claves, tokens (`APP_USR-…`, `re_…`), `DATA_KEY`, datos de clientes, bases `.sqlite`, `release.json`.
2. **Todo cambio lleva test.** Lógica de informe → `test/auditoria.test.js`; flujo HTTP, checkout o permisos → `test/platform.test.js`.
3. **Pagos:** un retorno del navegador nunca acredita un pedido. Solo el webhook firmado o la conciliación. No toques `payments.js` ni el webhook sin un test que cubra el caso.
4. Cambiar una fórmula o una tabla implica **subir la `version` del servicio** en `services.js`. Eso obliga a reaprobarlo en `release.json` del servidor (lo hace Felipe).
5. Cada informe cita la fuente y la fecha de cada dato. No saltear captchas ni bloqueos de sitios oficiales.
6. Informes sobre terceros (CUIT, deudas, juicios) no se cobran sin revisión legal.

## Patrón de producto nuevo

Módulo propio con `xxxFields` (formulario), `evaluateXxx` (líneas del informe, función pura) y `xxxTeaser` opcional (vista previa gratis) → se registra en `services.js` → textos y SEO en `marketing.js` → tests. Para que aparezca: agregarlo a `listed`. Para venderlo: aprobación en `release.json` del servidor.

## Mantenimiento recurrente

- Tabla de Monotributo (enero y julio): actualizar `TABLE` y `RECATEGORIZACION` en `monotributo.js`, subir versión en `services.js`, correr tests.

## Cómo trabajar

- Cambios grandes: proponé un plan primero y esperá el OK.
- Respuestas cortas, en español rioplatense.
- `server.js` es grande (~140 KB): buscá con grep la ruta o la función. No lo leas entero.
- Al terminar una sesión, actualizá `STATUS.md` (en Claude Code: `/cerrar-sesion`).
