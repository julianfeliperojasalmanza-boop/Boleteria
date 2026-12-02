# Puerta: backend

API y lógica de negocio de la boletería. Node.js 22.13 o superior, **sin dependencias externas**: usa `node:sqlite`, `node:http`, `node:crypto` y `node:test`.

```bash
cd backend
npm run seed     # crea data/puerta.db con los datos del diseño (borra la base anterior)
npm start        # http://localhost:4000  (sirve también ../index.html en /)
npm test         # 28 pruebas
```

Usuarios del seed, todos con la contraseña `puerta123`:

| Rol | Correo |
|---|---|
| Owner | laura@ruidoblanco.co |
| Admin | andres@ruidoblanco.co |
| Staff | camila@ruidoblanco.co |
| Solo Check-in | puerta2@ruidoblanco.co |

## Configuración (variables de entorno)

| Variable | Por defecto | Para qué |
|---|---|---|
| `PORT`, `PUBLIC_BASE_URL` | 4000, `http://localhost:4000` | Servidor y enlaces de los correos |
| `DB_PATH`, `DATA_DIR` | `data/puerta.db`, `data/` | Base y archivos (llave QR, correos en modo `log`) |
| `APP_SECRET` | valor de desarrollo | Firma de tokens de acceso y de bajas. **Obligatoria en producción** |
| `PAYMENT_PROVIDER`, `PAYMENT_WEBHOOK_SECRET` | `sandbox`, valor de desarrollo | Pasarela y firma de webhooks. **El secreto es obligatorio en producción** |
| `EMAIL_TRANSPORT` | `log` | `log` escribe `.eml` en `data/outbox`; `resend` envía (requiere `RESEND_API_KEY`); `none` |
| `UVT_2027` | — | UVT del año. Sin ella, los eventos de 2027 usan la de 2026 y quedan marcados como provisionales |
| `PULEP_PATTERN` | `^[A-Z]{3}[0-9]{3}$` | Formato del código PULEP |
| `QR_PRIVATE_KEY` | se genera en `data/keys` | Llave Ed25519 (PEM) para firmar los QR |
| `PLATFORM_ADMIN_EMAILS` | — | Correos del equipo interno (KYC, nivel de riesgo, comisiones) |
| `WORKER` | `1` | `0` apaga los trabajos en segundo plano en este proceso |
| `HOLD_TTL_MIN`, `CHECKOUT_TTL_MIN` | 10, 15 | Tiempo para pagar |
| `MIN_PAYOUT`, `HOLDBACK_RELEASE_DAYS`, `ADVANCE_MIN_DAYS` | 50.000, 2, 3 | Finanzas |

## Cómo funciona

**Inventario sin sobreventa.** Cada tipo de entrada guarda `sold` y `held`. Apartar boletas es un `UPDATE … SET held = held + n WHERE sold + held + n <= capacity` dentro de una transacción `BEGIN IMMEDIATE`. Si no cambia ninguna fila, no hay cupo. La tabla tiene además `CHECK (sold + held <= capacity)` como última barrera. Los apartados duran 10 minutos (15 desde el checkout) y se liberan cada 30 s y antes de cada apartado nuevo. Los códigos promocionales reservan usos con el mismo patrón. Hay una prueba con 4 conexiones independientes compitiendo por el mismo cupo.

**Compra.** Apartado → checkout (datos del comprador, autorización de datos de la Ley 1581 y formulario por asistente) → pago → webhook firmado con HMAC → boletas. El webhook es idempotente: el id del evento se guarda en la misma transacción que su efecto. Si el pago llega después de que venció el apartado, se intenta tomar el cupo de nuevo; si ya no hay, se reembolsa el total automáticamente. Un pago por un monto distinto al de la orden queda en revisión. Con `Idempotency-Key`, un doble clic no crea un segundo apartado ni una segunda orden.

**Dinero.** Cada orden guarda por separado el valor de las boletas, el descuento, el cargo por servicio (base e IVA) y la parafiscal; cada boleta guarda los suyos para reembolsos parciales exactos. El cargo es 8 % del valor con descuento más $1.900 por boleta, IVA incluido (configurable por organización). La parafiscal del 10 % aplica cuando el evento es de artes escénicas (música, teatro, danza, circo, magia) y el precio de lista es de 3 UVT o más. Está incluida en el valor de la boleta y se retiene al organizador.

**Libro contable** (`ledger_entries`). Cada movimiento cae en una de tres cubetas:

- **organizer**: valor de las boletas menos la parafiscal.
- **platform**: base del cargo por servicio y comisiones de anticipo.
- **tax**: IVA del cargo y parafiscal retenida.

Por cada venta, el 85 % del dinero del organizador queda disponible el siguiente día hábil (T+1, contando festivos de Colombia) y el 15 % se retiene hasta 2 días después del evento. Los reembolsos restan de inmediato. Las liquidaciones T+1 son automáticas cada hora si la organización tiene KYC aprobada y cuenta bancaria. Una transferencia fallida se reversa y el dinero vuelve al saldo. Los anticipos se limitan por nivel de riesgo (nuevo 0 %, estándar 40 %, confiable 60 % de lo vendido), cuestan 1,5 % y se descuentan cuando se libera la retención.

**Reembolsos.**

- **Regla del evento:** el comprador puede pedirlo hasta N horas antes, con una penalidad opcional y con o sin devolución del cargo por servicio.
- **Manual:** lo emite un Owner o Admin.
- **Cancelación** (solo el Owner, escribiendo el código del evento): reembolso total a todos, **incluido el cargo por servicio**, sin importar la regla.
- **Contracargo:** al tercero se pausan los pagos de la organización.

**Boletas.** El QR va firmado con Ed25519 y lleva la versión de la boleta. Cambiar el titular sube la versión y el QR anterior deja de servir. El check-in es un `UPDATE` condicionado: si dos puertas escanean a la vez, una recibe `ok` y la otra `duplicate`. Hay un manifiesto para validar sin conexión y un endpoint para sincronizar después. Los enlaces de los correos usan tokens HMAC: la orden completa es para el comprador y cada boleta tiene su propio enlace para quien la recibe.

**Roles.** La matriz está en `src/services/rbac.js` y coincide con la vista "Equipo y roles".

| Rol | Qué puede hacer |
|---|---|
| Staff | Ve conteos y asistentes, pero los campos de dinero se omiten en todas las respuestas, incluido el CSV |
| Solo Check-in | Solo escanea |
| Admin | Gestiona eventos, órdenes, reembolsos y finanzas en lectura |
| Owner | Además cancela eventos, cambia la cuenta bancaria y la forma de pago, pide anticipos, gestiona el equipo y ve la auditoría |

Los accesos denegados quedan en `audit_log`.

## API

Todas las rutas van bajo `/api`. Las del panel usan `Authorization: Bearer <token>`. Los errores tienen la forma `{ "error": { "code", "message", "details?" } }`, con los mensajes en español y listos para mostrar.

Para acortar la tabla: `O = /orgs/:orgId` y `E = O/events/:eventId`.

| Método y ruta | Permiso | Descripción |
|---|---|---|
| `POST /auth/register`, `POST /auth/login`, `GET /auth/me`, `POST /auth/logout` | — | Sesión. El registro crea la organización con su Owner |
| `POST /auth/invitations/accept` | — | Aceptar una invitación al equipo |
| `GET O`, `PATCH O`, `GET O/permissions` | events.read, org.write | Organización y matriz de permisos |
| `GET O/team`, `POST O/team/invitations`, `PATCH`/`DELETE O/team/:userId` | team.read, team.manage | Equipo |
| `GET`/`POST O/events`, `GET`/`PATCH`/`DELETE E` | events.read, events.write | Eventos (PULEP, tipo de espectáculo, ventana de venta) |
| `POST E/publish` | events.publish | Valida PULEP, tipo, lugar, fechas y cupo; devuelve qué falta |
| `POST E/cancel` `{reason, confirm: CÓDIGO}` | events.cancel | Cancela y reembolsa todo |
| `POST`/`PATCH`/`DELETE E/ticket-types[/:id]` | events.write | Tipos de entrada (imagen opcional; `imageUrl: null` si no hay) |
| `GET`/`POST`/`PATCH`/`DELETE E/promo-codes[/:id]` | events.write | Códigos (porcentaje o valor fijo, límite de usos, vigencia, tipos) |
| `PUT E/form` | events.write | `{mode: 'basic'}` o `{mode: 'custom', requireDocument, requireAge, extraFields}` |
| `PUT E/refund-policy` | events.write | `{type: 'none'}` o `{type: 'before_event', hoursBefore, penaltyPct, refundServiceFee}` |
| `GET E/orders`, `GET O/orders/:id` | orders.read | Órdenes con desglose |
| `POST O/orders/:id/refunds` | refunds.issue | Reembolso manual `{ticketIds?, includeServiceFee, reason}` |
| `POST O/orders/:id/resend`, `PATCH O/tickets/:id/holder` | tickets.resend, tickets.manage | Reenviar boletas, cambiar titular |
| `GET E/attendees`, `GET E/attendees.csv` | attendees.read | Asistentes (CSV con BOM y `;`, compatible con Excel) |
| `GET O/summary`, `GET E/stats` | stats.read | Resumen y estadísticas en vivo |
| `GET E/stats/stream?access_token=` | stats.read | Las mismas estadísticas por SSE, enviadas en cada venta, reembolso o check-in |
| `GET E/parafiscal` | finance.read | Base gravable y contribución por tipo de entrada |
| `POST E/checkin`, `GET E/checkin/manifest`, `POST E/checkin/sync`, `GET E/checkin/stats` | checkin | Puerta |
| `GET`/`POST`/`PATCH O/promoters`, `POST O/promoters/:id/token` | promoters.manage | Promotores. Al crearlo se entrega el token de su tablero |
| `GET O/promoters/:id/metrics?eventId=`, `GET E/promoters` | promoters.manage | Métricas y ranking |
| `GET`/`POST O/campaigns`, `GET O/campaigns/:id`, `POST …/send`, `POST …/cancel` | campaigns.manage | Campañas `operational` (compradores del evento) o `marketing` (solo con autorización y sin baja) |
| `GET O/emails` | campaigns.manage | Registro de correos enviados |
| `GET O/finance/balance`, `/ledger`, `/ledger.csv`, `/payouts`, `/settings`, `GET O/refunds` | finance.read | Saldos, movimientos y liquidaciones |
| `PATCH O/finance/settings`, `POST O/finance/payouts` | finance.manage | Cuenta, modo T+1 o manual, liquidar ahora |
| `GET`/`POST E/advance` | finance.read, finance.manage | Cotizar y pedir un anticipo |
| `PATCH /platform/orgs/:id`, `POST /platform/payouts/:id/fail` | equipo interno | KYC, nivel de riesgo, comisiones, pausar pagos |

**Públicas (sin sesión):**

| Método y ruta | Descripción |
|---|---|
| `GET /public/events` | Eventos publicados |
| `GET /public/events/:slug?ref=` | Página del evento. Con `ref`, cuenta la visita del promotor |
| `POST /public/events/:slug/quote` | Desglose sin apartar |
| `POST /public/events/:slug/holds` `{items, promoCode?, ref?}` | Apartar boletas. Acepta `Idempotency-Key` |
| `DELETE /public/holds/:id` | Liberar un apartado |
| `POST /public/holds/:id/checkout` `{buyer, attendees?, dataConsent, marketingConsent}` | Datos del comprador y de cada asistente. Devuelve `checkoutUrl` |
| `GET /public/orders/:id?token=` | El comprador ve su orden con los QR y si puede pedir reembolso |
| `POST /public/orders/:id/refund` | Reembolso según la regla del evento |
| `GET /public/tickets/:id?token=`, `PATCH /public/tickets/:id/holder` | Ver una boleta o transferirla |
| `GET /promoter/me` (`X-Promoter-Token`) | Tablero del promotor, sin datos personales de los compradores |
| `POST /webhooks/payments/:provider` | Webhook de la pasarela (encabezado `x-signature`) |
| `GET /sandbox/checkout/:ref` | Página de pago de prueba con los botones Aprobar y Rechazar (fuera de producción) |

## Pendiente antes de producción

- **Pasarela real.** Hay que escribir el adaptador en `src/services/payments.js` con la interfaz `createPayment`, `refund` y `verifyWebhook`, y confirmar con la pasarela el formato de su firma y si permite dispersión a organizadores.
- **Cifras por confirmar con contabilidad o legal:**
  - el cargo por servicio de 8 % + $1.900 con IVA incluido;
  - la retención del 15 %;
  - los límites de los anticipos;
  - que la plataforma actúa como agente de retención de la parafiscal.
- **Base de datos.** SQLite con WAL sirve para un solo servidor. Para varias instancias el paso natural es Postgres: el patrón de `UPDATE` condicional se traslada igual, y la cola de trabajos pasaría a `SELECT … FOR UPDATE SKIP LOCKED`.
- **Límite de peticiones.** Hoy vive en memoria y es por proceso. Detrás de un balanceador conviene moverlo a Redis o al proxy.
