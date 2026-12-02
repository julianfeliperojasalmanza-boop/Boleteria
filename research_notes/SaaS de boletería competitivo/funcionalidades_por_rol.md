# Funcionalidades por rol de un SaaS de boletería competitivo (organizador, comprador, staff de puerta)

Investigación hecha el 2026-12-01. Fuentes: páginas oficiales de funcionalidades y centros de ayuda (Eventbrite, Ticket Tailor, Tito, Ticketmaster), fichas de App Store (Passline, Boletia, Ticketplus, Joinnus, Eventtia), PDFs oficiales (Passline) y prensa de LatAm (TuBoleta, Joinnus). Nota de método: casi todas las afirmaciones sobre funcionalidades vienen del marketing del propio proveedor. Los actores de LatAm publican muy poca documentación pública para productores, así que su cobertura es parcial (ver Gaps). Las clasificaciones MVP / fase posterior son inferencias del investigador, salvo que se indique otra cosa.

Leyenda de clasificación: **MVP** = indispensable para lanzar y vender un evento real de punta a punta. **F2** = segunda fase (necesario para competir con los líderes, pero no bloquea el lanzamiento). **F3** = diferenciador o funcionalidad enterprise.

---

## Pregunta 1 — Funcionalidades para organizadores

### Takeaway
Todas las plataformas serias ofrecen tipos de entrada ilimitados con ventas programadas, códigos promocionales, capacidad/inventario, embed de checkout, roles de equipo, dashboard de ventas con exportación CSV y alguna forma de comunicarse con los asistentes. Los planos de asientos, la entrada por horario/recurrente, la configuración de impuestos y los payouts instantáneos están presentes en los líderes globales, pero son más pesados de construir. Para un MVP, admisión general + tiers + códigos + reportes + export + roles básicos es la base. La asignación de asientos es MVP solo si el segmento objetivo es teatro o venues con asientos.

### Cited Findings
**Eventbrite (catálogo oficial de funcionalidades)**
- Categorías del catálogo "All features" de Eventbrite. En Event Management: Timed Entry, Reserved Seating, Custom Tickets, Embedded Checkout, Promo Codes, Organizer Check-in App, Sell Merchandise, Customizable Registration Process, Customized Order Confirmation Emails, Early Bird Tickets, Group Tickets. En Promotion: Eventbrite Ads, Email Marketing Tools, Smart Audience Targeting, Collections, Facebook/Instagram Ads. En Reporting: Audience Reports, Tracking Pixels, Tracking Links. En Payments: Tap to Pay, Instant Payouts. En Integrations: venta por Facebook/TikTok, Zoom, YouTube — [Eventbrite All Features](https://www.eventbrite.com/organizer/features/all-features/)
- El editor de planos de Eventbrite es drag-and-drop (secciones, mesas, escenarios, barras), vende primero los "mejores asientos disponibles" y permite precios premium por zona — [Eventbrite Reserved Seating](https://www.eventbrite.co.uk/reserved-seating)
- El glosario de permisos de equipo de Eventbrite incluye gestionar códigos promocionales, gestionar payouts, gestionar roles del equipo y ver retenciones de entradas (holds) en eventos con asientos. Los miembros con acceso limitado a ciertos eventos solo ven los payouts de esos eventos. Algunos correos (notificaciones de payout, resúmenes de ventas) van solo al dueño de la cuenta — [Eventbrite Permissions definitions](https://www.eventbrite.co.uk/help/en-gb/articles/362073/permissions-definitions/)
- Eventbrite promociona Instant Payouts (retirar fondos en minutos) y payouts programados antes del evento — [Eventbrite All Features](https://www.eventbrite.com/organizer/features/all-features/)

**Ticket Tailor (página oficial de funcionalidades)**
- Eventos y tipos de entrada ilimitados. Grupos de entradas para manejar inventario/capacidad compartida. Bundles (varias admisiones en una sola entrada) — [Ticket Tailor Features](https://www.tickettailor.com/features)
- Ventas programadas (apertura/cierre), reglas de precio peak/off-peak, eventos o tipos de entrada protegidos con contraseña, lista de espera para eventos agotados — [Ticket Tailor Features](https://www.tickettailor.com/features)
- Asientos asignados con planos personalizados donde el comprador elige su asiento — [Ticket Tailor Features](https://www.tickettailor.com/features)
- Códigos de descuento, vouchers, gift cards, links de referidos/afiliados — [Ticket Tailor Features](https://www.tickettailor.com/features)
- Dashboard de analítica, reportes de ingresos, heat map de franjas horarias para eventos recurrentes, reportes guardados exportables a CSV — [Ticket Tailor Features](https://www.tickettailor.com/features)
- Cuatro niveles de permiso (Admin, Event Manager, Order Manager, Overview), con acceso ilimitado y gratis para miembros del equipo — [Ticket Tailor Features](https://www.tickettailor.com/features)
- Checkout embebible, más integraciones con WordPress, Wix y Squarespace — [Ticket Tailor Features](https://www.tickettailor.com/features)
- Payouts: el dinero llega directo a la cuenta del organizador en su procesador de pagos (Stripe/PayPal/Square). Ticket Tailor dice que nunca maneja los fondos — [Ticket Tailor Features](https://www.tickettailor.com/features)
- Impuestos personalizados, cargos por servicio (booking fees) y configuración de impuesto local sobre ventas. Correos masivos (broadcast) gratis. White label con un cargo adicional — [Ticket Tailor Features](https://www.tickettailor.com/features)

**Tito**
- El widget se embebe con un snippet corto, se puede estilizar con CSS propio, emite eventos JavaScript y tiene plugins para Google Tag Manager y Facebook — [Tito home](https://ti.to/home)
- El centro de ayuda de Tito incluye guías de configuración de entradas, opciones de pago, página del evento y códigos de descuento. Para asistentes: reasignar una entrada, cancelar/reembolsar, pedir copia de la entrada. Para organizadores: cuándo se reciben los fondos y cómo cambiar la entrada de alguien — [Tito Help](https://help.tito.io/)

**Ticketmaster**
- SafeTix da a los organizadores visibilidad de asistencia en tiempo real "desde la venta hasta el escaneo", reportes de ingreso al venue y visibilidad de cada transferencia/reventa — [Ticketmaster Business SafeTix](https://business.ticketmaster.com/safetix/)
- Ticketmaster presenta TM1 Sales como su solución web de venta para boleterías (box office). La búsqueda no devolvió el detalle de sus reportes — [Ticketmaster Business](https://business.ticketmaster.com/safetix/)

**Actores de LatAm**
- Joinnus (Perú, adquirida por Credicorp en 2023) permite crear, promocionar, cobrar y administrar eventos online. La prensa dice que "en menos de un minuto" cualquiera puede crear un evento y empezar a vender — [Infomercado](https://infomercado.pe/joinnus-la-ticketera-peruana-cumple-10-anos-y-ya-opera-con-seis-unidades-de-negocio/); [Gestión](https://gestion.pe/economia/empresas/joinnus-agilizara-la-compra-de-entradas-con-una-nueva-herramienta-para-2027-noticia/)
- Entre los servicios de TuBoleta (Colombia) para promotores están control de accesos, publicidad en sus portales, email y SMS. También tiene una alianza con el software contable Softland — [La República](https://www.larepublica.co/empresas/tuboleta-se-unio-con-la-plataforma-tecnologica-contable-softland-2856854); [La República](https://www.larepublica.co/empresas/una-de-cada-dos-boletas-que-se-venden-para-el-entretenimiento-las-vende-tu-boleta-3653653)
- Ticketplus (Chile, fundada en 2014) dice estar en el top 2 de LATAM en entradas emitidas, tener ~1.500 productores/recintos y ofrecer white label. Tiene una solución específica para congresos — [Ticketplus About](https://ticketplus.cl/en/pages/about); [Ticketplus Congress](https://ticketplus.cl/en/pages/solution-congress)
- Eventtia (Colombia/global, más orientada a eventos corporativos) tiene cinco módulos centrales: páginas de evento, registro, comunicaciones, check-in y analítica. Agrega matchmaking, app móvil y una REST API abierta con más de 100 endpoints — [Eventtia](https://www.eventtia.com/); [Eventtia llms.txt](https://www.eventtia.com/llms.txt)
- Passline (Chile/LatAm) opera como mandataria "por cuenta y orden del organizador". Tiene un portal para productores en producers.passline.com — [Passline T&C PDF](https://www.passline.com/recursos/5399-360514.pdf); [Passline Accreditation App](https://apps.apple.com/us/app/-/id1599242770)

### Tabla comparativa — Organizador
| Funcionalidad | Eventbrite | Ticket Tailor | Tito | Ticketmaster | LatAm (Passline/Joinnus/Boletia/TuBoleta/Ticketplus) | Clasificación + justificación |
|---|---|---|---|---|---|---|
| Creación de evento + página pública | Sí | Sí (page builder) | Sí | Sí | Sí (Joinnus: "en <1 min") | **MVP**: sin esto no hay producto |
| Múltiples tipos/tiers de entrada | Sí (Custom/Group tickets) | Sí, ilimitados | Sí | Sí | Sí (implícito) | **MVP**: General/VIP/etc. son universales |
| Early bird / ventas programadas | Sí (Early Bird) | Sí (scheduled on/off, peak/off-peak) | Sí (releases) | Sí | No verificado | **MVP** (fechas de inicio/fin por tier): barato de construir y universal. Precios dinámicos = F3 |
| Códigos promo / descuento | Sí | Sí + vouchers, gift cards | Sí | Sí | Solo hay evidencia indirecta (códigos Yape canjeados en Joinnus) | **MVP**: herramienta básica de marketing en todos los líderes |
| Entradas ocultas/con contraseña | No verificado | Sí | Sí (no verificado aquí) | Sí (presales) | No verificado | **F2**: útil para preventas/cortesías |
| Control de capacidad/inventario compartido | Sí | Sí (ticket groups) | Sí | Sí | Sí (Ticketplus controla aforo por sector) | **MVP**: evita sobreventa; tiene implicancias legales |
| Asientos asignados / plano | Sí (drag-and-drop) | Sí | No verificado | Sí (núcleo) | Sin evidencia pública de Boletia; probablemente en TuBoleta/Ticketplus (no verificado) | **F2** en general, **MVP** si el foco es teatro/estadios: alto costo de construcción (editor, holds, bloqueo concurrente) |
| Multisesión / recurrente / por horario | Sí (Timed Entry) | Sí (heat map por franja) | No verificado | Sí | No verificado | **F2**: necesario para atracciones/tours; no para conciertos de una sola fecha |
| Lista de espera | No verificado | Sí | No verificado | Sí (no verificado aquí) | No verificado | **F2/F3**: DICE la usa como diferenciador central |
| Dashboard de ventas | Sí | Sí | Sí | Sí (tiempo real sale-to-scan) | Sí (Passline: vendidas vs validadas) | **MVP** |
| Exportar datos de asistentes (CSV) | Sí | Sí | Sí | Sí | No verificado | **MVP**: los organizadores lo exigen; costo trivial |
| Preguntas de registro personalizadas | Sí | No verificado | Sí | — | Ticketplus muestra RUT/documento | **MVP** (campos básicos, ej. documento de identidad, común en LatAm) |
| Roles/permisos de equipo | Sí (granular) | Sí (4 roles) | Sí | Sí | Passline: perfiles de acreditador | **MVP** (owner/admin + rol de check-in); granularidad fina = F2 |
| Email a asistentes | Sí (Email Marketing Tools) | Sí (broadcast gratis) | Sí | Sí | TuBoleta: email + SMS | **MVP** (confirmación transaccional + broadcast simple); campañas de marketing = F2 |
| Widget / checkout embebido | Sí | Sí + plugins CMS | Sí (CSS, eventos JS, GTM) | — | No verificado | **F2**: alto valor para organizadores con web propia, pero el MVP puede usar páginas alojadas |
| Pixels / links de tracking / afiliados | Sí | Sí (referidos/afiliados) | Sí (GTM/FB) | Sí | No verificado | **F2** |
| Vista de payouts | Sí (instantáneos/programados) | Directo vía Stripe/PayPal | Sí ("cuándo recibo fondos") | Sí | Passline actúa como mandataria | **MVP** (estado de liquidación/saldo); payouts instantáneos = F3 |
| Configuración de impuestos/facturas | No verificado | Sí (impuestos personalizados, localizados) | Sí (facturas, no verificado aquí) | Sí | TuBoleta + software contable | **MVP en LatAm** (IVA, facturación electrónica obligatoria en MX/CO/CL/PE — ver Gaps); integración contable automatizada = F2 |
| Cargos por servicio trasladados al comprador | Sí | Sí | Sí | Sí | Sí (TuBoleta "cargo por servicio") | **MVP**: núcleo del modelo de negocio |
| Merch / add-ons | Sí | Bundles | No verificado | Sí | No verificado | **F3** |
| Marketplace / Ads / descubrimiento | Sí (Ads, Collections) | No | No | Sí | Sí (portales) | **F3**: efecto de red, no es necesidad de un SaaS |
| White label | No | Sí (pago) | No verificado | — | Ticketplus | **F2/F3** |
| API pública | Sí | Sí | Sí (developers) | — | Eventtia (100+ endpoints) | **F3** |

### Inferences
- Table stakes entre todos los proveedores verificados: tipos de entrada, códigos promo, límites de capacidad, dashboard de ventas, roles de equipo, comunicación con asistentes, alguna vía de embed o página alojada, y una app de check-in.
- Los planos de asientos separan a las plataformas "simples de autoservicio" (Tito, Joinnus) de las de "venues y espectáculos" (Ticketmaster, Eventbrite, Ticket Tailor). Es la funcionalidad más cara de la lista y debe acotarse según el segmento objetivo.
- Impuestos/facturación son más críticos en LatAm que en EE.UU./UK por los regímenes de factura electrónica. La alianza de TuBoleta con Softland apunta a esa necesidad.

### Gaps
- No encontré documentación pública para organizadores de Passline, Boletia, TuBoleta, Eticket, Ticketplus, Joinnus ni Universe sobre códigos promo, planos o reportes. Fuera de sus apps y la prensa, sus capacidades no se verificaron.
- No se investigaron los requisitos de factura electrónica por país (SAT CFDI, DIAN, SII, SUNAT). Cruzar con las notas de investigación regulatoria.
- No se recuperaron los detalles de las funcionalidades de organizador de Universe y de DICE.

---

## Pregunta 2 — Funcionalidades para compradores/asistentes

### Takeaway
El estándar es un checkout corto, idealmente sin cuenta obligatoria, con tarjetas + billeteras (Apple/Google Pay) + medios locales. La entrega es por email con QR, sumado a Apple/Google Wallet o la app de la plataforma. Los líderes agregan transferencias en la app, solicitudes de reembolso autoservicio y QR dinámicos/rotativos anti-fraude (Ticketmaster SafeTix, Tuboleta Pass, DICE). En LatAm, los medios de pago locales (Yape, Mercado Pago, OXXO, cuotas) son decisivos.

### Cited Findings
- Medios de pago de Ticket Tailor: Stripe, PayPal, Square, Apple Pay, Google Pay, Klarna/BNPL, pagos offline (factura, transferencia bancaria, en la puerta), 96 monedas, más Venmo, iDEAL, Bancontact, Revolut y Twint — [Ticket Tailor Features](https://www.tickettailor.com/features)
- Ticket Tailor ofrece entradas personalizadas para Apple Wallet, Refund Protection para compradores, y cancelación/reprogramación autoservicio configurable por el organizador — [Ticket Tailor Features](https://www.tickettailor.com/features)
- Los asistentes de Eventbrite acceden a sus entradas en la app, con "Add to Apple Wallet" y guardado como imagen. Quienes no tienen sesión iniciada pueden usar "Find my tickets" — [Eventbrite blog](https://www.eventbrite.co.uk/blog/?p=320044)
- Transferencias en Eventbrite: el organizador puede permitir que el asistente cambie su registro a otro tipo de entrada o evento. Debe hacerlo el comprador original. El organizador puede fijar cargos por transferencia — [Eventbrite Help](https://www.eventbrite.com/help/en-us/articles/305489/); [Eventbrite blog](https://www.eventbrite.co.uk/blog/?p=423905)
- Reembolsos en Eventbrite: los compradores solicitan el reembolso por Eventbrite y el organizador lo aprueba (completo) o lo rechaza y emite uno parcial aparte. Por defecto los cargos de servicio no se reembolsan — [Eventbrite Help](https://www.eventbrite.com/help/en-us/articles/305489/)
- Asistentes de Tito: autoservicio para pedir copia de la entrada, asignar/completar entrada, reasignar entrada y cancelar/reembolsar — [Tito Help](https://help.tito.io/)
- Ticketmaster SafeTix: código de barras cifrado y rotativo, vinculado a una cuenta verificada del fan, que se renueva cada pocos minutos según Ticketmaster. Un análisis independiente de ingeniería inversa reporta 15 segundos, lo que invalida capturas de pantalla e impresiones — [Ticketmaster Business](https://business.ticketmaster.com/safetix/); [Hackaday](https://hackaday.com/2024/07/11/ticketmaster-safetix-reverse-engineered); [TechCrunch](https://techcrunch.com/2019/05/16/ticketmaster-put-an-end-to-screenshots-with-new-digital-ticket-technology/amp/). Nota: en oct-2025 se presentó una demanda de patente (EChanging Barcode LLC, US 9,047,715) sobre códigos rotativos — [Mixmag](https://mixmag.net/read/ticketmaster-and-live-nation-face-legal-action-over-barcode-patent-news)
- DICE: entradas en la app como QR que se muestra solo poco antes del evento. Lista de espera a valor nominal para eventos agotados (las entradas devueltas pasan al siguiente fan) y transferencias entre cuentas DICE, a criterio del organizador — [Wikipedia DICE](https://www.wikipedia.org/wiki/DICE_FM); [DICE blog](https://dice.fm/blog/identify-fan-demand-with-the-waiting-list?lng=en-CA); [TicketNews 2019](https://www.ticketnews.com/2019/09/mobile-ticketing-app-dice-puts-fans-first-with-transparency-waiting-lists/). Un blog de terceros (Tixel) dice que la transferencia suele estar deshabilitada — [Tixel/Medium](https://medium.com/tixel/how-to-resell-a-dice-ticket-f8369f233460)
- Tuboleta Pass (Colombia): billetera virtual para recibir y transferir boletas y presentarlas en el ingreso, con QR dinámicos contra fraude/reventa. Pásala: reventa oficial entre fans con boletas verificadas (~10.000 entradas transadas en 2024, +230% 2023→2024) — [Portafolio](https://www.portafolio.co/negocios/empresas/tuboleta-lanzo-nueva-aplicacion-para-acceder-a-eventos-582879); [Portafolio Pásala](https://www.portafolio.co/tendencias/entretenimiento/tuboleta-lanza-pasala-una-plataforma-para-comprar-y-vender-boletas-entre-fans-632568); [Las2orillas](https://www.las2orillas.co/?p=959001)
- La app Passline guarda los eTickets para compradores. Según un blog de terceros (no oficial), la transferencia se hace en "Mis eTickets". Los T&C de Passline permiten pedir reembolso completo hasta 24 h antes del evento vía passline.com/devoluciones, salvo entradas compradas directamente al organizador — [Passline App](https://apps.apple.com/app/id6463317434); [Passline T&C PDF](https://www.passline.com/recursos/5399-360514.pdf); [tuquejasuma](https://tuquejasuma.com/passline)
- La app Boletia para asistentes guarda los boletos para el día del evento. Según mwm.ai, no permite comprar dentro de la app — [Boletia App](https://apps.apple.com/mx/app/id6474214860); [mwm.ai](https://mwm.ai/apps/boletia-boletos-para-eventos/6474214860)
- Joinnus/Yape (Perú): la app Yape tiene una sección "Eventos y Fútbol" para comprar entradas, y hubo promociones con códigos generados en Yape y canjeados en Joinnus — [Peru Retail](https://www.peru-retail.com/yape-amplia-sus-funcionalidades-para-ofrecer-mas-opciones-a-sus-usuarios-de-que-se-trata/); [El Popular](https://elpopular.pe/actualidad/noticias-peru/2023/06/27/quieres-ir-conciertos-yape-lanza-superdescuentos-entradas-menos-s160-763992)
- Stripe soporta OXXO (voucher en efectivo) y Meses Sin Intereses en México. Es genérico, no confirmado para Boletia — [Stripe OXXO](https://stripe.com/en-fi/payment-method/oxxo); [10minhotel/Stripe MSI](https://es.10minhotel.com/2024/02/21/oxxo-y-meses-sin-intereses-disponibles-ya-en-nuestra-integracion-con-stripe)
- Quejas de usuarios sobre Passline mencionan entradas "pendientes de validación" después de que Mercado Pago ya había debitado el pago (confiabilidad del flujo de pago) — [tuquejasuma](https://tuquejasuma.com/passline) (fuente débil y anecdótica)
- La SIC de Colombia abrió una investigación formal contra Ticket Fast (TuBoleta) por quejas de consumidores en la venta de entradas — [Portafolio](https://www.portafolio.co/negocios/empresas/ticket-fast-operadora-de-tuboleta-com-es-investigada-por-fallas-en-venta-de-entradas-a-conciertos-y-partidos-495473)

### Tabla comparativa — Comprador
| Funcionalidad | Eventbrite | Ticket Tailor | Tito | Ticketmaster | DICE | LatAm | Clasificación + justificación |
|---|---|---|---|---|---|---|---|
| Descubrimiento / marketplace | Sí | No (organizer-branded) | No | Sí | Sí (app curada) | TuBoleta/Joinnus/Passline portales | **F3** para un SaaS B2B (link directo al evento basta para el MVP) |
| Checkout como invitado / sin cuenta | Parcial ("Find my tickets" sin login) | Sí (no verificado aquí) | Sí (no verificado aquí) | Requiere cuenta | Requiere app/cuenta | No verificado | **MVP**: minimizar fricción; la cuenta puede crearse en silencio a partir del email |
| Tarjetas + Apple/Google Pay | Sí | Sí | Sí (Stripe) | Sí | Sí | Sí | **MVP** (tarjetas); billeteras = MVP/F2 |
| Medios de pago locales (Yape, Mercado Pago, OXXO, PSE, Webpay, Pix, cuotas) | Limitado | Limitado (no LatAm) | Limitado | Varía | Varía | Esenciales (ecosistema Yape/Joinnus; Mercado Pago en Passline) | **MVP en LatAm** (al menos 1 PSP local por país): vacío competitivo frente a herramientas globales |
| Entrega por email con QR/PDF | Sí | Sí | Sí | Sí (transicionando a solo app) | No (solo app) | Sí | **MVP** |
| Apple/Google Wallet | Sí | Sí (Apple Wallet personalizado) | No verificado | Sí | — | No verificado | **F2**: alto valor percibido, costo moderado |
| App nativa del comprador | Sí | No | No | Sí | Sí (núcleo) | Passline, Boletia, Tuboleta Pass | **F3** (PWA/web móvil para el MVP) |
| Cuenta / "mis entradas" | Sí | Sí | Sí | Sí | Sí | Sí | **MVP** (portal web liviano por magic link) |
| Transferencia de entrada | Sí (configurable, con cargo) | No verificado | Sí (reasignar) | Sí (vía SafeTix) | Sí (configurable) | Tuboleta Pass; Passline (no oficial) | **F2**: esperado por los fans; antes requiere modelo de identidad/QR. Reasignar nombre puede ser MVP |
| Solicitud de reembolso autoservicio | Sí (flujo de solicitud) | Sí (configurable) | Sí | Sí | Sí (vía lista de espera) | Passline (formulario de devolución) | **MVP** (reembolso iniciado por el organizador + formulario de solicitud); flujo totalmente automatizado = F2 |
| Reventa oficial / lista de espera | No | Lista de espera | No verificado | Sí (TM Resale) | Sí (diferenciador) | TuBoleta Pásala | **F3** |
| QR dinámico/rotativo anti-captura | No verificado | No | No | Sí (SafeTix) | QR con tiempo limitado | Tuboleta Pass | **F3**: diferenciador para eventos con riesgo de reventa; cuidado con patentes |
| Protección de reembolso / seguro | No verificado | Sí | No verificado | Sí | — | No verificado | **F3**: ingreso extra |
| Web mobile-first | Sí | Sí | Sí | Sí | Solo app | Sí | **MVP** (la mayoría del tráfico de LatAm es móvil — ver Gaps) |
| Accesibilidad (WCAG) | No verificado | No verificado | No verificado | No verificado | No verificado | No verificado | **MVP** (WCAG 2.1 AA básico en el checkout); ver Gaps |

### Inferences
- La "cantidad de pasos" del checkout casi nunca se documenta. Tito y Ticket Tailor usan un widget de checkout en una sola página/modal. Un objetivo de MVP sensato es selección de entradas, luego datos + pago, luego confirmación (~3 pantallas).
- En LatAm, el medio de pago es la funcionalidad de mayor impacto para el comprador. Las herramientas globales (Tito, Ticket Tailor) dependen de Stripe/PayPal/Square, que tienen poca cobertura de medios locales. Ahí está la apertura para un SaaS regional.
- La transferencia + QR dinámico + reventa oficial forman un "paquete" que los grandes de LatAm (TuBoleta) están adoptando como medida antifraude. Pertenece a una fase posterior, pero conviene diseñar el modelo de datos de entradas (titular, estado, versión del QR) desde el MVP.

### Gaps
- No encontré mediciones de pasos de checkout ni documentación de checkout como invitado de los proveedores.
- No encontré evidencia de accesibilidad (declaraciones WCAG) de ninguno de los proveedores con las búsquedas realizadas.
- No hay lista oficial de medios de pago de Passline, Boletia, Eticket ni Joinnus (más allá de la asociación con Yape).
- No se encontró una estadística de cuota de tráfico móvil en compras de entradas en LatAm.

---

## Pregunta 3 — Funcionalidades para staff de puerta / check-in

### Takeaway
Todas las plataformas tienen una app de escaneo gratuita (iOS/Android) con validación QR, detección de duplicados/inválidos y búsqueda manual por nombre/email. Los líderes agregan modo offline con sincronización posterior, varios dispositivos simultáneos, contadores en vivo, venta en puerta con Tap to Pay y control por zona/sector. Los actores de LatAm (Ticketplus VPass, Boletia Checkin, Passline Accreditation, Joinnus Organizador) cubren lo esencial, incluido el control por sector.

### Cited Findings
- App Eventbrite Organizer (iOS/Android): escaneo QR con cámara (entradas digitales e impresas), varios dispositivos a la vez con sincronización en tiempo real, búsqueda por nombre/email para check-in manual, venta en puerta con Tap to Pay y asistencia + ventas en vivo — [Eventbrite Check-in App](https://www.eventbrite.com/features/check-in-app/)
- Eventbrite: muestra error si el QR ya fue usado o no corresponde al evento. Modo check-in o check-out. Check-in offline con sincronización al recuperar conexión. Solo owners/admins o roles con permiso de check-in pueden escanear. Alquila kits de boletería/escáneres y soporta escáneres Zebra — [Eventbrite Help](https://www.eventbrite.com/help/en-us/articles/741083/); [Eventbrite blog onsite tools](https://www.eventbrite.co.uk/blog/onsite-operations-tools-eventbrite/)
- App de check-in de Ticket Tailor: gratis, escanea QR con la cámara o un escáner externo, funciona sin internet. POS con pagos integrados, Tap to Pay desde la app de check-in, integración con Stripe Terminal. Lista de puerta imprimible en PDF como respaldo — [Ticket Tailor Features](https://www.tickettailor.com/features)
- Passline: la app Accreditation (iPad/Mac M1+) valida eTickets y existe "Lector Passline QR" para Android. Los productores crean perfiles de acreditador que inician sesión en la puerta. El menú de control muestra entradas vendidas vs validadas — [Passline Accreditation App](https://apps.apple.com/us/app/-/id1599242770); [Passline Manual de acreditación](https://www.passline.com/recursos/manual_de_acreditacion.pdf)
- Boletia Checkin: exclusiva para organizadores Boletia. Escanea QR, muestra el historial de ingresos en tiempo real y gestiona múltiples accesos. Insiders imprime boletos en cualquier lugar (taquilla/impresión en puerta) — [Boletia Checkin App](https://apps.apple.com/us/app/id886399707); [Boletia Insiders](https://apps.apple.com/us/app/id1432182188)
- Ticketplus VPass: control de acceso por sector (para control de aforo) y cantidad de accesos en tiempo real. Al validar muestra datos del asistente (nombre, documento, categoría de entrada, fecha/hora). Ticketplus Manager: listas de asistentes en tiempo real + escaneo — [Ticketplus VPass](https://apps.apple.com/us/app/-/id1603861513); [Ticketplus Manager](https://apps.apple.com/tz/app/ticketplus-manager/id6444810854)
- Joinnus Organizador: revisar la lista de inscritos, escanear entradas, buscar por nombre — [Joinnus Organizador App](https://apps.apple.com/pe/app/joinnus-organizador/id6453685027)
- Eventtia Check-in: app nativa iOS/Android con check-in en sitio, control de acceso por zona, impresión de badges, asistencia en tiempo real, registro de último minuto y check-in por sesión. Puede funcionar aunque el registro esté en otra plataforma — [Eventtia check-in app](https://www.eventtia.com/event-check-in-app/); [Eventtia App Store](https://apps.apple.com/us/app/id1573821623)
- Ticketmaster SafeTix: reportes de ingreso al venue para monitorear el flujo de entrada — [Ticketmaster Business SafeTix](https://business.ticketmaster.com/safetix/)
- TuBoleta ofrece control de accesos como servicio a promotores — [La República](https://www.larepublica.co/empresas/una-de-cada-dos-boletas-que-se-venden-para-el-entretenimiento-las-vende-tu-boleta-3653653)

### Tabla comparativa — Staff de puerta
| Funcionalidad | Eventbrite | Ticket Tailor | Passline | Boletia | Ticketplus | Joinnus | Eventtia | Clasificación + justificación |
|---|---|---|---|---|---|---|---|---|
| App de escaneo iOS/Android | Sí | Sí | iPad/Mac + Android | iOS (Checkin) | iOS (VPass/Manager) | iOS | iOS/Android | **MVP** (puede ser PWA con escáner de cámara al inicio; app nativa = F2) |
| Validación QR + alerta de duplicado/inválido | Sí | Sí | Sí | Sí | Sí | Sí | Sí | **MVP**: esencial para evitar fraude |
| Búsqueda manual / check-in por nombre | Sí | Sí (+ PDF de lista de puerta) | No verificado | No verificado | Sí (listas) | Sí | Sí | **MVP** |
| Modo offline + sync | Sí | Sí | No verificado | No verificado | No verificado | No verificado | No verificado | **MVP/F2**: la mala conectividad en venues es común; como mínimo, caché de lista local con sync |
| Multidispositivo en tiempo real | Sí | Sí (implícito) | Varios acreditadores | "Múltiples accesos" | Sí | No verificado | Sí | **MVP**: los eventos usan varias puertas |
| Contadores de asistencia en vivo | Sí | Sí (notificaciones) | Vendidas vs validadas | Historial en tiempo real | Sí | Lista | Sí | **MVP** (contador simple) |
| Venta en puerta / box office | Sí (Tap to Pay, kits) | Sí (POS, Tap to Pay, Stripe Terminal) | No verificado | Insiders (imprimir boletos) | No verificado | No verificado | Registro último minuto | **F2**: valioso, pero exige integración con terminal/efectivo; el MVP puede registrar ventas en efectivo como órdenes manuales |
| Acceso por puerta/zona/sector | No verificado | No verificado | No verificado | "Múltiples accesos" | Sí (sectores) | No verificado | Sí (zonas, sesiones) | **F2** (MVP si hay zonas VIP/asientos): restringir tipos de entrada por punto de escaneo |
| Permisos de staff (rol solo check-in) | Sí | Sí (roles) | Perfiles de acreditador | Vía Account Manager | No verificado | No verificado | No verificado | **MVP**: el staff no debe ver ingresos ni datos de pago |
| Escáneres de hardware / impresión de badges | Zebra, kits de alquiler | Escáner externo | Mac/iPad | Imprimir boletos | — | — | Impresión de badges | **F3** |
| Mostrar identidad del asistente (documento) al escanear | No verificado | No verificado | No verificado | No verificado | Sí | No verificado | No verificado | **F2**: relevante en LatAm donde las entradas nominativas/con documento son comunes |
| Check-out / reingreso | Sí (modo check-out) | No verificado | No verificado | No verificado | No verificado | No verificado | Por sesión | **F2** |

### Inferences
- Escaneo QR + detección de duplicados + búsqueda manual + multidispositivo + rol de staff es el núcleo universal. Toda plataforma revisada, global o de LatAm, lo tiene.
- El modo offline está documentado en Eventbrite y Ticket Tailor, pero no se verificó para los actores de LatAm. Es un posible diferenciador ahí, dada la conectividad irregular de los venues.
- El control de acceso por sector está muy presente en LatAm (Ticketplus), probablemente por la regulación de aforo y los formatos de estadio y festival.

### Gaps
- No se verificó soporte offline en las apps de Passline, Boletia, Ticketplus ni Joinnus.
- No hay documentación de app de check-in de Tito ni DICE en esta investigación.
- No se encontraron datos de rendimiento (escaneos por minuto por dispositivo).

---

## Pregunta 4 — Table stakes vs. diferenciadores

### Takeaway
Table stakes son tipos de entrada/tiers con ventas programadas, códigos promo, límites de capacidad, checkout web móvil con tarjetas, entregas por email con QR, dashboard + export CSV, roles de equipo, email a asistentes, flujo de reembolsos, y app de escaneo con búsqueda manual y sincronización multidispositivo. Los diferenciadores son QR rotativos anti-captura, reventa oficial/lista de espera a valor nominal, payouts instantáneos, Tap to Pay/POS, marketplace/ads, planos de asientos avanzados, precios dinámicos, protección de reembolso, white label y API abierta. En LatAm, los medios de pago locales y la facturación local son prácticamente table stakes, aunque las herramientas globales no los ofrezcan.

### Cited Findings
- Ticket Tailor (autoservicio, bajo costo) cubre por sí sola casi toda la lista de table stakes más varios diferenciadores (Tap to Pay, lista de espera, bundles, afiliados, BNPL) — [Ticket Tailor Features](https://www.tickettailor.com/features)
- Los diferenciadores de Eventbrite se inclinan a la demanda: Ads, Smart Audience Targeting, Collections, venta por TikTok/Facebook, Instant Payouts — [Eventbrite All Features](https://www.eventbrite.com/organizer/features/all-features/)
- El diferenciador de Ticketmaster es la seguridad e identidad de las entradas (SafeTix rotativo + reventa en plataforma) — [Ticketmaster Business SafeTix](https://business.ticketmaster.com/safetix/)
- El diferenciador de DICE es ser fan-first: entradas solo en la app, lista de espera a valor nominal y exchange entre fans — [DICE blog](https://dice.fm/blog/identify-fan-demand-with-the-waiting-list?lng=en-CA); [Pollstar](https://news.pollstar.com/?p=253977)
- El diferenciador de Tito es la flexibilidad para desarrolladores (widget estilizable con CSS, eventos JS, API) — [Tito home](https://ti.to/home)
- Eventtia apunta a eventos corporativos/congresos (matchmaking, badges, check-in por sesión, API) — [Eventtia](https://www.eventtia.com/); [Eventtia check-in app](https://www.eventtia.com/event-check-in-app/)
- Diferenciadores en LatAm: TuBoleta con billetera de QR dinámico + reventa oficial (Pásala), Joinnus con integración en el ecosistema Yape/BCP (Credicorp), Ticketplus con control por sector y white label — [Portafolio](https://www.portafolio.co/negocios/empresas/tuboleta-lanzo-nueva-aplicacion-para-acceder-a-eventos-582879); [Peru Retail](https://www.peru-retail.com/yape-amplia-sus-funcionalidades-para-ofrecer-mas-opciones-a-sus-usuarios-de-que-se-trata/); [Ticketplus VPass](https://apps.apple.com/us/app/-/id1603861513)
- Entorno competitivo: La República informa que Ticketmaster entra a Colombia y absorbe lo que comercializaba Eticket — [La República](https://www.larepublica.co/tuboleta)

### Resumen de alcance MVP propuesto (inferencia)
| Rol | MVP | Fase 2 | Fase 3 / diferenciador |
|---|---|---|---|
| Organizador | Evento + página; tiers con fechas de venta (early bird); códigos promo; capacidad; preguntas de registro (documento); dashboard; export CSV; roles owner/admin/check-in; emails transaccionales + broadcast simple; vista de saldo/liquidación; cargos de servicio; configuración de impuestos/IVA + facturas según país | Planos de asientos (MVP si el foco es venues); multisesión/por horario; entradas ocultas/con contraseña; widget embebido; pixels/afiliados; permisos granulares; integraciones contables; lista de espera | Precios dinámicos; marketplace/ads; payouts instantáneos; white label; API pública; merch |
| Comprador | Checkout web móvil sin cuenta obligatoria (~3 pasos); tarjetas + ≥1 PSP local (Mercado Pago/Yape/OXXO/PSE/Webpay); email con QR/PDF; portal "mis entradas" por magic link; solicitud de reembolso; accesibilidad básica | Apple/Google Wallet; transferencia/reasignación con reglas del organizador; cuotas/BNPL; reembolsos autoservicio | App nativa; QR rotativo; reventa oficial; protección de reembolso; descubrimiento |
| Staff de puerta | Escáner QR (PWA o app); alerta de duplicado/inválido; búsqueda manual; multidispositivo en tiempo real; contador en vivo; rol solo check-in; caché offline básica | Apps nativas iOS/Android; restricción por puerta/zona; venta en puerta/Tap to Pay; mostrar identidad del titular; check-out/reingreso | Escáneres de hardware, impresión de badges, check-in por sesión |

### Inferences
- Un nuevo SaaS en LatAm puede igualar las table stakes de Ticket Tailor/Tito y diferenciarse en tres frentes: (1) medios de pago y facturación locales, (2) check-in offline robusto con control por sector, (3) un camino a QR dinámico/transferencias para combatir el fraude, un tema de alta visibilidad (investigación de la SIC a TuBoleta, Pásala).
- Los planos de asientos son el mayor riesgo de alcance. Conviene decidirlo según el ICP de lanzamiento (clubes/festivales en admisión general vs. teatros).

### Gaps
- No se consultaron matrices de funcionalidades de Capterra/G2 (no se hicieron fetch). Las clasificaciones de table stakes se basan en las páginas de proveedores citadas arriba.
- La cobertura de Universe, Eticket y DICE para organizadores es mínima en esta investigación.
- Los precios y comisiones de cada proveedor quedan fuera del alcance de esta nota.
