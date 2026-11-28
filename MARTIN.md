# Guía para desarrollar y desplegar Categoría Clara

Para Martín. Todo lo que necesitás para trabajar en el sitio sin depender de nadie.

## 1. Acceso

- **GitHub:** te llegó una invitación de colaborador al repo `felipevacchiani/categoria-clara` (usuario `lungoremaxx`). Aceptala desde el mail o en github.com/notifications. Con eso podés hacer push a `main`.
- **El repo es público.** Nunca subas claves, tokens, contraseñas, bases de datos ni datos de clientes. Las claves viven solo en el servidor (`/etc/categoria-clara/env`).

## 2. Arranque local

Requiere Node 24 o superior. No hay dependencias externas: no hace falta `npm install`.

```sh
git clone https://github.com/felipevacchiani/categoria-clara.git
cd categoria-clara
cp .env.example .env        # PUBLIC_ORIGIN=http://localhost:3000, PORT=3000, DB_PATH=data/gestion-clara.sqlite
npm start                   # http://localhost:3000
npm test                    # tienen que pasar todos antes de subir
```

En local `MP_MODE` queda vacío: no se cobra nada real. Para entrar a `/admin` en local: `ADMIN_EMAIL=vos@ejemplo.com` en `.env` y `node server.js admin` (te pide la contraseña por consola).

## 3. Cómo se despliega

No hay que tocar el servidor. El servidor revisa GitHub cada pocos minutos:

1. Hacés push a `main`.
2. El servidor baja el cambio y corre `npm test`.
3. **Si los tests pasan**, reinicia y el cambio queda en vivo en categoriaclara.com.ar (2 a 5 minutos).
4. **Si algún test falla**, mantiene la versión anterior y no publica nada.

Por eso: **todo cambio nuevo lleva su test**, y `npm test` tiene que pasar en tu máquina antes del push. Para trabajos largos usá una rama y pasala a `main` cuando esté lista.

## 4. Arquitectura en 1 minuto

| Archivo | Qué hace |
| --- | --- |
| `server.js` | Servidor HTTP (sin frameworks), rutas, panel `/admin`, checkout, PDF por enlace |
| `services.js` | Catálogo de productos: slug, nombre, campos del formulario, cálculo, versión |
| `marketing.js` | Títulos SEO, textos de venta y guías por producto |
| `monotributo.js`, `laboral.js`, `ganancias.js`, `credito.js`, `alquiler.js`, `seguimiento.js` | Lógica de cada informe (funciones puras, testeables) |
| `payments.js` | Mercado Pago (Checkout Pro) |
| `pdf.js` | Generación del PDF |
| `db.js` | SQLite (`node:sqlite`), tablas y migraciones simples |
| `test/` | `platform.test.js` (integración HTTP) y `auditoria.test.js` (cálculos) |

Patrón para un producto nuevo: un módulo con `xxxFields` (formulario) y `evaluateXxx` (devuelve líneas de texto del informe) más un `xxxTeaser` opcional para la vista previa gratis; se registra en `services.js` y se le agregan textos en `marketing.js` y tests.

## 5. Poner un producto a la venta

Un producto nuevo **no se vende solo por estar en el código**. En producción (`MP_MODE=live`) cada producto necesita una aprobación en `/etc/categoria-clara/release.json` del servidor, con la misma versión que en `services.js`:

```json
"slug-del-producto": { "cents": 990000, "version": "1.0.0", "approval": "…", "approvedBy": "…" }
```

Sin esa entrada, la ficha da 404. Esa aprobación la carga Felipe en el servidor. Después, el precio se puede cambiar desde `/admin` sin tocar código.

## 6. Reglas que no se negocian

- Nada de saltear captchas ni bloqueos de sitios oficiales. Si una fuente tiene captcha, se carga a mano o se busca una API o convenio.
- Informes sobre personas (CUIT, deudas, juicios): antes de cobrar, los revisa un abogado (Ley 25.326 de datos personales). Preferir que la persona pida el informe sobre sí misma.
- Cada informe dice de qué fuente sale cada dato y con qué fecha.
- No se guardan datos personales que no hacen falta. Los pedidos se depuran a los 365 días.

## 7. Dónde mirar si algo sale mal

- `/admin`: embudo por servicio, pedidos, precios, cupones.
- Si un push no aparece en el sitio a los 10 minutos, lo más probable es que fallaron los tests en el servidor: corré `npm test` en tu máquina.
