# Edge cases in ticketing: overselling, duplicate tickets and fraud, refunds, transfers, offline scanning (global, LatAm focus, as of Dec 2026)

Note on sources: most system-design material on concurrency comes from interview-prep blogs and AWS community posts, not first-party engineering blogs. The SeatGeek/AWS post, Queue-it developer docs, pretix docs and Ticketmaster help/legal pages are the most authoritative sources used here. No official Passline policy page came up in search; its behavior below is inferred from its public replies to complaints.

## 1. What are proven patterns for preventing overselling under high concurrency, and what is the simplest robust approach for an MVP?

### Takeaway
Most sources describe the same layered pattern. A temporary hold with a TTL (about 10 minutes) covers checkout. A virtual waiting room or token gate meters traffic. The database stays the final arbiter through a conditional or atomic write: a version or status check, or a uniqueness constraint. For an MVP, one Postgres instance with a conditional UPDATE or row lock and an `expires_at` hold column is enough. Redis and a waiting room only become necessary for large on-sales.

### Cited Findings
**Holds / reservations with TTL**
- The common recommendation is a Redis hold with a short TTL (often about 10 minutes) during checkout, with PostgreSQL enforcing correctness. One write-up says this sustains 10K+ reservations/sec, a self-reported figure and not a benchmark. The TTL itself handles expiry: an expired seat goes back on sale without a cleanup job. Redis `SET NX EX` is the usual hold primitive. — [AWS Builder Center: flash-sale seat reservation, part 2 "never sell a seat twice"](https://builder.aws.com/content/3JnLIIiUojSd8QGb32xPTQdumEZ/designing-a-flash-sale-seat-reservation-system-in-aws-part-2-never-sell-a-seat-twice); [AWS Builder: selling 100,000 tickets without overselling](https://builder.aws.com/content/3I7bWCnBud9DJilFAUsP5YS14CL/the-fair-seat-purchase-selling-100000-tickets-without-overselling-a-single-one); [techinterview.org Ticketmaster design](https://www.techinterview.org/post/3233463451/system-design-ticketing-system-ticketmaster/)
- Write only confirmed bookings to the DB, not every hold attempt, so hold churn stays out of the DB. — [techinterview.org ticketing LLD](https://www.techinterview.org/post/3233473808/lld-ticketing-system-design/)
- A TTL lock can expire while its holder is stalled (for example in a GC pause or a slow payment call), and a second holder then gets in. When the data lives in one DB, the recommendation is to rely on the DB's conditional write instead of the distributed lock. A browser crash mid-payment leaves the seat "held" until the TTL lapses. — [neelmishra HLD Ticketmaster](https://neelmishra.github.io/blog/hld/real-world/ticketmaster.html); [ankur-glitchtracer ticket booking HLD](https://ankur-glitchtracer.github.io/docs/system_design_hld/architectures/utilities/TICKET_BOOKING)

**Locking strategies**
- Optimistic locking uses a version column and a conditional update. If 0 rows are updated, the seat was taken and the user is asked to pick another. It suits low per-seat contention. Under heavy contention on the same rows, pessimistic locking (`SELECT … FOR UPDATE`) is the alternative. — [Exponent: transactional workflows](https://www.tryexponent.com/courses/system-design-interviews/transactional-workflows); [spawn08 Event Booking](https://spawn08.github.io/system-design-interview/software_system_design/event_booking/)

**Virtual waiting rooms**
- Queue-it pre-queue: early arrivals wait on a countdown page with no position. At sale start, everyone in the pre-queue gets a random position "like a raffle". Later arrivals are served FIFO. When their turn comes, users are redirected back (HTTP 302) with a signed token that lets them browse without re-queuing. The randomization is meant to remove the advantage of refreshing early, faster internet or bots. — [Queue-it: how it works (developers)](https://queue-it.com/developers/how-queue-it-works); [Queue-it pre-queue](https://www.queue-it.com/pre-queue/); [Queue-it FIFO vs randomization](https://www.queue-it.com/blog/first-in-first-out-randomization); [Queue-it virtual queue](https://www.queue-it.com/virtual-queue/)
- SeatGeek's in-house waiting room ("Vroom") runs on DynamoDB and Lambda. Before a sale opens, the number of access tokens equals the number of available tickets. Tokens are handed out on entry to the room and expire on purchase or exit. Assignment can follow arrival order or VIP status. Tables include a Protected Zone table and a Counters table that tracks tokens issued per minute per zone. Modes are Waiting Room, Queueing, or both. SeatGeek built it after a third-party room offered "limited configuration and customization." — [AWS Architecture Blog: SeatGeek virtual waiting room](https://aws.amazon.com/blogs/architecture/build-a-virtual-waiting-room-with-amazon-dynamodb-and-aws-lambda-at-seatgeek); [QCon London SeatGeek slides](https://archive.qconlondon.com/system/files/presentation-slides/qcon_london_seatgeek.pdf); [InfoQ talk](https://www.infoq.com/presentations/ticketing-system-virtual-waiting-room/)
- AWS also publishes a reusable "Virtual Waiting Room on AWS" solution that stores token records in DynamoDB. — [AWS solution design considerations](https://docs.aws.amazon.com/solutions/latest/virtual-waiting-room-on-aws/design-considerations.html)
- LatAm failure mode: in Chile in 2025, ads on social media sold fake ways to "skip the PuntoTicket virtual queue". One victim lost CLP 130,000. Waiting rooms attract social-engineering scams, so communicating that "there is no paid priority" is part of the mitigation. — [El Dínamo](https://www.eldinamo.cl/buen-dato/2025/05/09/fotos-alertan-sobre-estafa-en-filas-virtuales-de-puntoticket/); [T13](https://www.t13.cl/noticia/nacional/me-ofrecieron-saltarme-una-fila-perdi-130-mil-pesos-advierten-sobre-servicio-of-10-5-2025)

**Real-world failure (overselling vs scanner error)**
- Bad Bunny, Estadio Azteca (Dec 2022): Profeco head Ricardo Sheffield first called it overselling, with about 2,000 duplicate tickets. Ticketmaster denied overselling and blamed fake tickets and system failures. Profeco later said there had been no duplicate tickets: the cause was a scanner/reader error and many rejected tickets were valid. Ticketmaster refunded affected fans the full price plus 20% compensation. — [Expansión 09-12-2022](https://expansion.mx/empresas/2022/12/09/ticketmaster-debera-dar-informe-por-los-boletos-clonados-para-bad-bunny); [UnoTV](https://www.unotv.com/nacional/ticketmaster-recompensa-20-adicional-al-costo-boletos-concierto-bad-bunny-profeco/); [Xataka MX](https://www.xataka.com.mx/otros-1/ticketmaster-concierto-bad-bunny-mexico-no-hubo-boletos-duplicados-error-lectores-profeco); [El Universal](https://www.eluniversal.com.mx/nacion/profeco-descarta-venta-de-boletos-dobles-en-concierto-de-bad-bunny-en-el-estadio-azteca/); [Milenio](https://amp.milenio.com/espectaculos/musica/ticketmaster-hara-reembolso-pide-disculpa-concierto-bad-bunny)

**Comparison table: concurrency control options**

| Pattern | How it prevents oversell | Strengths | Weaknesses | Phase |
|---|---|---|---|---|
| DB conditional UPDATE (status/version check, or `available >= n`) | One atomic statement, 0 rows means fail | Simple, correct, no extra infra | Hot-row contention for general admission at huge scale | **MVP** |
| `SELECT … FOR UPDATE` (pessimistic) in a short transaction | Row lock serializes buyers | Easy reasoning for reserved seating | Lock waits under heavy contention | **MVP** (reserved seating) |
| Unique constraint on (event_id, seat_id) for active tickets/holds | DB rejects a duplicate insert | Last line of defense | Needs a partial index or status handling | **MVP** |
| Hold rows with `expires_at` (DB TTL) | Seat unavailable while the hold is active | No Redis needed | Needs expiry filtering in queries or a sweeper | **MVP** |
| Redis `SET NX EX` holds plus a DB conditional write on confirm | Redis rejects early, DB is the arbiter | Absorbs bursts | Two sources of truth, TTL-expiry race | Later |
| Redis atomic counter (DECR/Lua) for general-admission stock | Atomic decrement in memory | Very high throughput | Must reconcile with DB, crash recovery | Later |
| Token gate equal to inventory (SeatGeek) | Only N buyers enter checkout | Caps load and contention | Custom infra | Later |
| Randomized pre-queue (Queue-it) | Meters arrival rate, fairness | Bot speed advantage removed | SaaS cost, vendor dependency | Later (or a Queue-it/Cloudflare integration for big on-sales) |

### Inferences
- Simplest robust MVP: Postgres only. Use a `ticket_inventory`/`seat` row with status (`available|held|sold`), `hold_expires_at` and `version`. To hold: `UPDATE seats SET status='held', hold_expires_at=now()+'10 min', order_id=$1 WHERE id=ANY($2) AND (status='available' OR (status='held' AND hold_expires_at<now()))` and check that the affected row count equals the number requested. For general-admission tiers: `UPDATE tiers SET sold=sold+$n WHERE id=$t AND sold+$n<=capacity`. Confirm payment with a second conditional update keyed on order_id and an unexpired hold. Add a unique partial index on issued tickets. Make payment webhooks idempotent (an idempotency key per order) so retries never issue twice. This is synthesized from the patterns above, not one source's spec.
- The Bad Bunny case shows that "overselling" and "duplicate entry" are hard to tell apart at the gate. Scanner reliability and reconciliation logs are as important as inventory correctness. Regulators (Profeco) can impose full refunds plus 20%.
- Edge cases to handle explicitly: the payment succeeds after the hold expired (auto-refund, or re-grab the seat if it is still free); a duplicate webhook; the user opens two tabs; a partial seat-block failure (all-or-nothing); a price change during the hold.

### Gaps
- I found no first-party Ticketmaster or Eventbrite engineering post detailing their inventory locking. Throughput figures in community posts are self-reported.
- Shopify flash-sale engineering material was not retrieved in this pass.

## 2. How do signed QR codes (HMAC/JWT-style or Ed25519) enable offline validation, how are double-scans across offline devices handled, and how do transfers invalidate old codes?

### Takeaway
A signature lets any scanner verify offline that a QR was issued by the platform and not altered. It cannot tell whether the ticket was already used. Duplicate-entry prevention needs shared state: either online checks, or local scan logs synced between devices, plus revocation lists. Rotating time-based codes (SafeTix-style TOTP) block screenshots and resale outside the platform. On transfer, the platform issues a new code and voids the old one.

### Cited Findings
**Signed codes (pretix as a reference implementation)**
- pretix offers two secret generators. **Random** (default): 32 characters, unambiguous charset, length 12–64. It must be checked against the DB, and scanners download the full ticket DB for offline fallback. **Signed** ("pretix signature scheme 1"): encodes product, variation and date, and is signed with **Ed25519**. Validation needs no server or DB. — [pretix docs: ticket secrets](https://docs.pretix.eu/en/latest/user/events/ticket_secrets.html)
- pretix trade-offs. Signed tickets are valid offline immediately after sale. Random tickets only become valid offline after the next sync (about 5 minutes). With sync, both modes allow repeat scans "until synced". With signed and no sync, repeat scans are possible "always". Offline signed mode shows no names or seats right after sale, and check-in stats are only "mostly accurate". Random mode becomes resource-heavy above about 25,000 tickets, and a lost scanner exposes the attendee DB. pretix positions signed mode for large events (over 25k). — [pretix docs](https://docs.pretix.eu/en/latest/user/events/ticket_secrets.html)
- Revocation: signed secrets must be revoked and reissued when the product, variation or date changes, or the ticket is cancelled. All scanners download a **revocation list**, usually much smaller than the full DB. — [pretix docs](https://docs.pretix.eu/en/latest/user/events/ticket_secrets.html)
- A design write-up on offline check-in says a signature "tells you nothing about whether the ticket has already been scanned somewhere else". Passback (handing the phone to a friend) "cannot be solved by cryptography alone". Its illustrative payload: `tid, eid, issued_at, expires_at, holder_name, category, sig`. Signing is asymmetric, or HMAC with a shared secret. — [dev.to: QR check-in when venue Wi-Fi doesn't work](https://dev.to/animesh_gupta_705a19fc6f8/designing-event-qr-check-in-that-works-when-the-venues-wi-fi-doesnt-i1l)
- The same write-up's strategies. *Online-first*: the server is authoritative if it answers within about 1–2 s (round trip about 300 ms), otherwise fall back to signature-only validation and queue the scan, which leaves a passback window. *Preloaded local state*: preload the valid ticket set (or a Bloom filter), record scans durably on the device, and flush them in order on reconnect. Cross-gate duplicates are flagged in reconciliation, not auto-resolved. Mitigations are more frequent sync or peer-to-peer LAN mesh sync between gate devices, and syncing devices in the 5 minutes before doors open. Refunds and cancellations must reach devices before they go offline. — [dev.to](https://dev.to/animesh_gupta_705a19fc6f8/designing-event-qr-check-in-that-works-when-the-venues-wi-fi-doesnt-i1l)
- Practitioner-listed failure modes: "same ticket used at multiple gates, sync conflicts, delayed fraud detection". Suggested mitigations: device-level locking, frequent syncing, fewer entry points. — [DEV: museum ticketing fraud guide](https://dev.to/everyticket9/how-museum-ticketing-software-prevents-fake-tickets-and-fraud-developer-guide-42ao); [Laravel offline-first check-in](https://dev.to/nasrulhazim/offline-first-check-in-a-laravel-api-that-survives-venue-wi-fi-36nl)
- Vendors (Entry Express, Ticket Fairy) market offline-first scanners that cache rules and ticket state and sync with the server and with other devices. This is marketing copy, not a spec. — [Entry Express](https://entry-express.pages.dev/en/platform/validation); [Ticket Fairy scanning app](https://branded.ticketfairy.com/event-ticketing/ticket-scanning-app)

**Rotating codes: Ticketmaster SafeTix**
- Official description: an encrypted barcode that refreshes, tied to the fan's account, which defeats screenshots and counterfeits. Ticketmaster's own materials give different intervals: "every few seconds" at the 2019 launch, "every 15 seconds" on the UK help center and MLB pages, "every few minutes" in 2025 business material. — [Ticketmaster UK help: SafeTix](https://help.ticketmaster.co.uk/hc/en-us/articles/13756245361297-SafeTix); [Padres/MLB SafeTix](https://www.mlb.com/padres/tickets/safetix); [TechCrunch 2019](https://techcrunch.com/2019/05/16/ticketmaster-put-an-end-to-screenshots-with-new-digital-ticket-technology/amp/); [Ticketmaster Business 2025](https://business.ticketmaster.com/harness-the-power-of-safetix-in-2025/)
- An independent engineer (conduition) reverse-engineered SafeTix: a PDF417 barcode carrying Base64 data, two 6-digit numbers and a Unix timestamp. Only the 6-digit numbers and timestamp change. He reproduced them as **TOTP** values from secrets extracted from the web app (`oathtool`) and published "TicketGimp". Lesson: TOTP secrets delivered to the client can be extracted. Rotation raises the cost of screenshot fraud but does not make a ticket impossible to clone if the secret leaks. This is one researcher's report and was not independently verified. — [Gigazine summary](https://gigazine.net/gsc_news/en/20240710-ticketmaster-safetix-ticket)
- Ticketmaster exposes a "SafeTix Rotating Entry Token" to partners through its Order Management API and Secure Entry SDK. — [Ticketmaster developer docs: SafeTix](https://developer.ticketmaster.com/products-and-docs/apis/partner/safetix/)

**Transfers and code reissue (Ticketmaster)**
- "When you transfer tickets to another fan and they accept them, the recipient is issued a new barcode that only they can use. The tickets in the sender's account will no longer be valid for entry." The sender can cancel or modify a transfer only before acceptance. After multiple transfers, only the last barcode is valid and all earlier ones are invalidated. — [Ticketmaster help](https://help.ticketmaster.com/hc/en-us/articles/9786975926673); [Ticketmaster legal terms](https://legal.ticketmaster.com/?p=411)

**Comparison table: QR / entry credential schemes**

| Scheme | Offline authenticity | Stops screenshots/resale outside the platform | Double-scan detection offline | Revocation | Complexity | Phase |
|---|---|---|---|---|---|---|
| Random opaque ID + online check | No (needs DB) | No | Yes, if online | Trivial (DB) | Low | **MVP**, with a preloaded DB as offline fallback |
| Random ID + preloaded attendee list on device | Yes (lookup) | No | Per device. Cross-device only after sync | Next sync | Low–medium | **MVP** |
| HMAC-signed payload (shared secret) | Yes | No | Needs a local scan log | Revocation list | Low, but every scanner holds the forging key | Avoid for distributed scanners |
| Ed25519/ECDSA-signed payload (pretix-style) | Yes, public key only on scanners | No | Needs a local log plus sync | Revocation list | Medium | **MVP+** / early Phase 2 |
| Rotating TOTP code in the app (SafeTix-style) | Yes, if scanners hold secrets or derive them | Yes, mostly (screenshots expire) | Still needs state | Server-side account binding | High (own app or wallet, NFC) | Later |
| Code reissued on transfer or resale | n/a | Old holder's code dies | n/a | Old code added to revocation list | Medium | **MVP** if transfers are offered |

### Inferences
- MVP recommendation. Issue QR codes as Ed25519-signed compact payloads (ticket_id, event_id, tier, version/serial, issued_at), using base45/base64url in the QR. Scanners also preload the attendee list and a revocation list before doors open. Every scan is written locally with (device_id, gate, timestamp, ticket_id) and pushed whenever connectivity exists, with short sync intervals (every few seconds over LAN or cellular). Conflict rule on resync: the scan log is append-only. The first scan by timestamp is the valid entry. Later scans of the same ticket are flagged "duplicate admitted" for audit; they are not reversible. A version counter in the payload lets a transfer or reissue invalidate older versions: scanners reject any version lower than the latest seen or listed.
- Operational mitigations that cost no cryptography: put the same ticket tiers on the same gate group (gate partitioning), designate a "lead" device per gate cluster, use a local Wi-Fi router between scanners (LAN sync works without internet), and show a "recently scanned at Gate X at hh:mm" screen to staff.
- Never put the private signing key on scanners. With HMAC every scanner can mint tickets, so asymmetric signatures are the safer default for distributed devices.
- A rotating QR needs a native app or wallet pass with dynamic content. That is Phase 2 or Phase 3 for a LatAm SaaS. PDF or email tickets cannot rotate.

### Gaps
- I found no public spec for how Ticketmaster scanners verify SafeTix offline, whether they share the TOTP secrets or use an online check.
- I found no authoritative published algorithm for multi-device conflict resolution beyond "first scan wins, flag the rest". CRDT-style approaches are not documented by ticketing vendors.

## 3. What refund and transfer policies do Eventbrite, Ticketmaster, Dice, Passline and LatAm platforms use?

### Takeaway
Across platforms the organizer usually sets refund policy, and the platform acts as an intermediary. Eventbrite and Ticketmaster refund the full amount including fees on cancellation. Postponements follow organizer discretion with deadlines (Eventbrite's 90/135-day rule). DICE refunds only when a waitlisted fan buys the ticket. Passline (LatAm) says the organizer controls refunds and in at least one case kept the service fee after a cancellation. Regulators in LatAm (Profeco in Mexico, Peru's Ley 32415, Colombia's SIC) are increasingly setting minimum rules.

### Cited Findings
**Eventbrite**
- Organizers may set their own refund policy, but it must at minimum cover cancellations and postponements not rescheduled within 90 days. Organizers are "solely responsible" for refunds. — [Eventbrite organizer refund requirements](https://www.eventbrite.com/help/en-us/articles/827759/)
- Postponements: in days 0–90 the organizer may reschedule and refunds are discretionary. In days 91–135 the organizer must honor refund requests, even if a new date is set. From day 136 on, refunds must be processed on request until the event is rescheduled. — [Eventbrite Postponed Event Policy](https://www.eventbrite.com/help/da/articles/169121/eventbrites-postponed-event-policy/)
- Cancellation: refunds cover the entire purchase, ticket price plus Eventbrite fees. Eventbrite holds the event payout so refunds can be processed. If the organizer fails to refund, Eventbrite may refund on their behalf at the organizer's cost. Organizers who fully refund for "event cancelled/postponed" can request a credit for the ticketing fees. Fees are otherwise non-refundable. — [Eventbrite Cancelled Event Policy](https://www.eventbrite.com/help/en-us/articles/724340/); [Is the Eventbrite fee refundable? (CA)](https://www.eventbrite.ca/help/en-ca/articles/548304/is-the-eventbrite-fee-refundable-in-canada)
- Chargebacks can be filed even if the event says "No refunds", and they are especially likely if the event is cancelled without a refund or credit. — [Eventbrite: how chargebacks are handled](https://www.eventbrite.co.uk/help/en-gb/articles/545999/how-does-eventbrite-handle-chargebacks/)

**Ticketmaster**
- Cancelled events are refunded automatically to the original payment method. The 2020 statement said this covers ticket plus fees. In the US, expect the refund within 30 days. In Canada the refund is processed once funds arrive from the event organizer. — [Ticketmaster blog: refunds for canceled/postponed events](https://blog.ticketmaster.com/refund-credit-canceled-postponed-rescheduled-events/); [Global News](https://globalnews.ca/news/6815254/coronavirus-ticketmaster-canada-refund/amp/); [Ticketmaster UK help](https://help.ticketmaster.co.uk/hc/en-us/articles/360006423934)
- Postponed or rescheduled events: refund or credit is decided event by event by the organizer, and a refund link appears in the account if one is offered. The 2020 change caused backlash. In the UK, fans can request refunds for postponed or rescheduled events. — [Ticketmaster blog](https://blog.ticketmaster.com/?p=46415); [Loudwire](https://loudwire.com/ticketmaster-change-refund-policy-backlash/)
- Resold tickets on a postponed event: they go back to the seller's account if the organizer authorized refunds and the buyer requested one. — [Ticketmaster help](https://help.ticketmaster.com/hc/en-us/articles/9715663040785-What-happens-if-I-ve-sold-my-tickets-and-the-event-is-canceled-postponed-or-rescheduled)
- **Face Value Exchange** (controlled resale with a price cap): when the artist enables it, resale listings are set automatically at the total price originally paid (face value plus fees and taxes). Opting in restricts transfers, except in US states that legally require transferability (CT, CO, IL, NY, UT, VA). — [Ticketmaster: How Face Value Exchange Works](https://help.ticketmaster.com/hc/en-us/articles/9781464415249-How-Ticketmaster-s-Face-Value-Exchange-Works); [Ticketmaster Business FVE](https://business.ticketmaster.com/face-value-exchange/)
- Transfer: the recipient gets a new barcode and the sender's ticket is void. A transfer can only be cancelled before acceptance. — [Ticketmaster help](https://help.ticketmaster.com/hc/en-us/articles/9786975926673)

**DICE**
- Refunds come through the waitlist: a fan gets a refund only if another fan buys the ticket from the waitlist. The waitlist exists only after sell-out and only if the organizer enables it. Resale is at face value. Transfers go to friends in the app, identified by phone number, and the recipient needs a DICE account with that number. — [DICE help: refunds](https://dicefm.zendesk.com/hc/articles/4409603669777-How-do-I-get-a-refund-); [DICE App Store listing](https://apps.apple.com/us/app/dice-live-shows/id898358948?uo=4); [Music Week 2017 launch](https://www.musicweek.com/live/read/dice-launches-world-first-ticket-refund-function/068416)
- A third-party competitor page says DICE's US self-sign-up fee is 13% of face value. That source has a commercial interest. — [Ticket Fairy vs DICE](https://www.ticketfairy.com/compare/ticketing/ticket-fairy-vs-dice)

**Passline (Chile-based, operates in LatAm, Spain and Brazil)**
- In public complaint replies, Passline says it is "only an intermediary": refund policy, half-price ticket rules and ticket-type changes are set by the organizer. Each ticket category has separately controlled stock, so category swaps are not allowed. — [Reclame Aqui reply](https://www.reclameaqui.com.br/passline/reembolso-de-ingresso-meia-entrada-para-show-do-p1harmony_h2FEMMtm7Y58IQD7/)
- Spain complaint: a cancelled show was refunded except a €4 service fee, which Passline kept as a "service already provided". The complainant called this an unfair term. This is a complaint, not a ruling. — [OCU complaint](https://www.ocu.org/reclamar/lista-reclamaciones-publicas/problema-con-el-rembolso/985d0b8872b3cfa44d)
- A Brazilian refund request was rejected as outside the legal deadline. — [Reclame Aqui](https://www.reclameaqui.com.br/passline/dificuldade-de-reembolso-de-ingressos-para-show-id-compra_-MUI9kqh8T6uDuYc/)

**LatAm regulatory context**
- **Mexico (Profeco, Feb 2026)**: new guidelines announced on 16 Feb 2026. Prices must be published at least 24 h before sales open and cannot rise at checkout. The press reported that dynamic pricing would "disappear". Venue maps, schedules and artists must be disclosed, and changes notified at least 24 h ahead. Refunds on cancellation are to be "much clearer and more efficient", with no specifics. Profeco pressed StubHub and Viagogo to follow Mexican rules and planned proceedings against HelloTicket. It weighed sanctions against Ticketmaster over the BTS on-sale. — [Hollywood Reporter ES](https://es.hollywoodreporter.com/profeco-implementa-nuevas-regulaciones-para-la-venta-de-boletos-en-mexico/); [América Retail: Profeco and resale](https://americaretail-malls.com/paises/mexico/profeco-endurece-la-vigilancia-contra-la-reventa-de-boletos/)
- Precedent (Mexico 2022): a full refund plus 20% compensation for fans denied entry at Bad Bunny. — [UnoTV](https://www.unotv.com/nacional/ticketmaster-recompensa-20-adicional-al-costo-boletos-concierto-bad-bunny-profeco/)
- **Peru**: Ley 32415, published 22 Jul 2025, regulates how concert tickets are sold and how their cost is refunded. It applies to all ticket sellers and organizers. — [Ley 32415 consolidated text](https://leyes.congreso.gob.pe/Documentos/2021_2026/ADLP/Texto_Consolidado/32415-TXM.pdf); [El Comercio](https://elcomercio.pe/lima/ley-permitira-devolucion-de-costo-de-entradas-a-conciertos-ultimas-noticia/?outputType=amp)
- **Colombia**: a bill to ban ticket resale was reported in Nov 2026. It is a proposal, not law. The SIC (consumer authority) inspected TuBoleta's facilities in 2024 over sales for a Colombia national-team match. — [Noticias RCN](https://www.noticiasrcn.com/economia/proyecto-ley-busca-frenar-reventa-boletas-colombia-1081040); [Cambio](https://cambiocolombia.com/pais/articulo/2024/9/por-que-la-sic-visito-las-instalaciones-de-tuboleta-por-venta-de-entradas-para-colombia-vs)
- **Chile**: an ODECU (consumer association) paper, undated, says Chilean law does not prohibit resale. — [ODECU](https://odecu.cl/eventos-masivos-y-proteccion-al-consumidor-en-chile-documento-de-trabajo/documento-de-trabajo-12eventos-masivos/)

**Comparison table: refund and transfer policy**

| Platform | Cancelled event | Postponed event | Fees refunded? | Buyer-initiated refund | Transfer | Controlled resale |
|---|---|---|---|---|---|---|
| Eventbrite | Full refund incl. fees; payout held | Organizer discretion 0–90 d; mandatory on request 91–135 d and from 136 d until rescheduled | Yes on cancellation (organizer can claim a fee credit); otherwise no | Per organizer policy | Organizer-dependent (name change) | Not a core feature |
| Ticketmaster | Automatic full refund (ticket + fees per 2020 statement), ~30 d in US | Organizer decides; refund link if offered (UK: can request) | Yes on cancellation | Generally no, except via resale | In-app; new barcode for recipient, old one voided | Face Value Exchange (cap = price paid) or Verified Resale |
| DICE | Refund (organizer-funded) | Organizer-dependent | Not verified | Only if a waitlisted fan buys it | In-app to phone contact | Face-value waitlist |
| Passline | Organizer policy; service fee kept in at least one case | Organizer policy | Not always (one €4 case) | Organizer policy | Not documented in sources | Not documented |
| TuBoleta / PuntoTicket | No official policy page retrieved | — | — | — | — | — |

### Inferences
- For a LatAm SaaS, the defensible MVP policy is configurable per event. On cancellation: automatic full refund including service fees, funded by holding a share of organizer payouts until the event date (Eventbrite model). This aligns with the Profeco and Peru Ley 32415 direction and lowers chargeback exposure. On postponement: a time-boxed window (copy Eventbrite's 90-day logic) during which buyers can choose to keep the ticket or get a refund.
- Keeping service fees on cancellation, as Passline did, is a reputational and legal risk under LatAm consumer law.
- Holding payouts (an escrow until the event, or partial advances) is the main lever for funding refunds and chargebacks. Without it the platform absorbs organizer insolvency risk.
- The cheapest compliant secondary market is a face-value transfer or resale built into the platform (DICE/Ticketmaster FVE pattern), with QR reissue on every change of hands.

### Gaps
- I could not retrieve official current help-center pages for Passline, TuBoleta, PuntoTicket or Ticketmaster LatAm. Their refund-fee rules are unverified.
- The full text of Peru's Ley 32415 (deadlines, fee treatment) and the final Profeco 2026 guidelines were not read in detail.
- DICE's fee refund on cancellation was not confirmed.

## 4. What fraud vectors are most common in LatAm ticketing (fake tickets, reventa, chargebacks), and what mitigations are used?

### Takeaway
The dominant LatAm vectors are social-engineering sales outside the platform: fake or cloned tickets sold on social media, phishing sites cloning official sellers, fake "skip the queue" services, and speculative listings on resale sites. Platform-side risks are bots during on-sales, card testing and chargebacks (including friendly fraud). Mitigations combine nominative, rotating or reissued QR codes, an official face-value transfer or resale channel, bot and queue controls, 3DS, velocity limits and clear communication.

### Cited Findings
**LatAm incidents**
- Colombia: fake tickets for Shakira in Cali (Jul 2025); 50–100 people scammed with fake Ryan Castro tickets in Bogotá; fake-resale complaints for Bad Bunny in Medellín; a fake TuBoleta Facebook account selling concert tickets; scams that impersonate a ticket brand to steal payment data. — [El Colombiano: Shakira Cali](https://www.elcolombiano.com/tendencias/shakira-estafa-boletas-cali-2025-OK28119722); [Noticias RCN: Ryan Castro](https://www.noticiasrcn.com/tendencias/estafados-por-comprar-boletos-para-el-concierto-de-ryan-castro-1076757); [Portafolio: Bad Bunny resale](https://www.portafolio.co/tendencias/denuncias-de-estafa-con-boletas-en-reventa-de-bad-bunny-574284); [Noticias RCN: fake TuBoleta account](https://www.noticiasrcn.com/economia/cuenta-falsa-tuboleta-boletas-alcolirykoz-1076719); [La FM](https://www.lafm.com.co/tecnologia/destapan-peligrosa-estafa-que-deja-sin-dinero-a-quienes-usan-reconocida-marca-para)
- Chile, BTS (Apr 2026): Kaspersky found at least 10 fraudulent domains impersonating official sellers for the Colombia, Peru, Chile and Brazil shows. Ticketmaster Chile warned about "speculative tickets" on resale sites. — [CNN Chile](https://www.cnnchile.com/cultura/bts-en-chile-alertan-por-paginas-falsas-de-venta-de-entradas_20260408/); [Publimetro](https://www.publimetro.co/entretenimiento/2026/04/08/alertan-por-estafas-con-entradas-de-bts-detectan-paginas-falsas-en-la-preventa-en-latinoamerica/); [24horas](https://www.24horas.cl/tendencias/espectaculos/bts-en-chile-alerta-por-entradas-falsas-y-reventa-previo-de-la-venta)
- Chile: a producer reported fake tickets for Red Hot Chili Peppers; there were fake "skip the PuntoTicket queue" scams (2025). — [DF](https://www.df.cl/empresas/industria/productora-denuncia-venta-de-entradas-falsas-para-conciertos-de-red-hot); [El Dínamo](https://www.eldinamo.cl/buen-dato/2025/05/09/fotos-alertan-sobre-estafa-en-filas-virtuales-de-puntoticket/)
- Colombia: guidance warning about "spec listings" (speculative tickets sold before the seller has them). — [Noticias RCN](https://www.noticiasrcn.com/tendencias/cuidado-con-las-entradas-especulativas-asi-puedes-evitar-estafas-en-conciertos-1010050)
- Peru: about 7,000 people reportedly scammed with fake resale tickets for Daddy Yankee in Lima. This figure comes via Noticias Caracol. — [Noticias Caracol](https://www.noticiascaracol.com/mundo/millonaria-estafa-en-venta-de-boletas-para-concierto-de-daddy-yankee-cb20)
- El Salvador: resold digital tickets for Mora turned out invalid at the gate. — [El Mundo SV](https://diario.elmundo.sv/escena/denuncian-invalidez-en-reventa-de-entradas-digitales-para-el-concierto-de-mora)
- Mexico: the Bad Bunny 2022 "boletos clonados" crisis, later attributed to reader error. Expansión argued Ticketmaster's "technological lag" hurt users. — [Expansión](https://expansion.mx/empresas/2022/12/14/ticketmaster-rezago-tecnologico-afecta-a-los-usuarios-boletos)
- Argentina: no specific 2025–26 incidents surfaced in this search.

**Payment fraud**
- 3DS: a successfully authenticated transaction generally shifts fraud-chargeback liability to the issuer. It does **not** protect against friendly fraud, service disputes ("event was bad or cancelled") or merchant-error disputes. — [Chargebacks911: 3DS](https://chargebacks911.com/3-d-secure-chargeback-prevention/); [Chargeflow](https://www.chargeflow.io/blog/3d-secure-vs-friendly-fraud-prevention); [Checkout.com docs](https://www.checkout.com/docs/risk-management/disputes/preventing-fraudulent-disputes)
- Card-testing signals: many small authorizations, rising declines, approvals that never settle. Countermeasures: velocity limits, bot defense, CAPTCHA, 3DS. Visa tracks an "enumeration ratio", and Stripe's dispute and fraud monitoring programs include card testing, so excess can put merchants into scheme monitoring programs. — [NHI payment fraud guide](https://nhimg.org/payment-fraud-guide); [Stripe: dispute and fraud monitoring programs](https://stripe.com/en-ro/docs/disputes/monitoring-programs)
- Ticketing-specific measures: CVV/ZIP/address checks, a recognizable statement descriptor and phone number to cut "unrecognized charge" disputes, voiding tickets quickly on dispute, fast evidence submission. — [Ticketor](https://api.ticketor.com/Account/Feature/fraud-prevention-and-chargeback-protection-for-ticketing); [SaffireTix](https://saffire.com/p/what-is-saffire/saffiretix/fraud-protection)
- "No refunds" does not stop chargebacks; they spike when an event is cancelled without refund. — [Eventbrite chargebacks](https://www.eventbrite.co.uk/help/en-gb/articles/545999/how-does-eventbrite-handle-chargebacks/)

**Bots and queues**
- Queue-it pre-queue randomization is meant to "eliminate the speed and volume advantages bots rely on". — [Queue-it virtual queue](https://www.queue-it.com/virtual-queue/)

**Comparison table: fraud vector → mitigation → phase**

| Vector (LatAm prevalence) | Mitigation | Phase |
|---|---|---|
| Fake or cloned tickets sold on social media (very common: CO, CL, PE, SV) | Signed QR; official in-app transfer that reissues the QR (old one voided); public "verify ticket" page; buyer education | **MVP** |
| Screenshot or PDF resold to several buyers | One-time scan with server or synced state; reissue on transfer; later a rotating QR in the app | MVP (reissue + one-time scan) / Later (rotating) |
| Phishing or cloned sites, fake social accounts (BTS 2026: 10+ domains) | Brand monitoring, takedowns, official links list, email domain auth (SPF/DKIM/DMARC) | Later (DMARC is MVP-cheap) |
| Fake "skip the queue" services | Communication: no paid priority; signed queue tokens bound to session | MVP (comms) / Later (queue) |
| Speculative listings and scalping (reventa) | Per-buyer limits (ID/RUT/DNI/CURP, card, device), nominative tickets, face-value resale channel | MVP (limits) / Later (ID verification, FVE) |
| Bots during on-sale | Rate limiting, CAPTCHA/Turnstile, randomized pre-queue, device fingerprinting | MVP (rate limits + CAPTCHA) / Later (queue, fingerprinting) |
| Card testing | Velocity limits per IP/card/device, CAPTCHA at checkout, PSP Radar-like rules, minimum order value | **MVP** |
| Stolen-card purchases | 3DS (liability shift), PSP risk scoring; delay QR delivery for high-risk orders until close to the event | MVP (3DS via PSP) / Later (delayed delivery) |
| Friendly-fraud chargebacks | Clear descriptor, automatic refunds on cancellation, scan logs as evidence, void tickets on dispute | MVP (descriptor, void) / Later (automated evidence) |
| Organizer insolvency or no-show event | Payout holds until after the event, reserve percentage | **MVP** |

### Inferences
- In LatAm the largest fraud volume happens off-platform: social media and fake sites. The platform's lever is to make its official channel the only one that yields a valid ticket. That means QR reissue on transfer, a face-value resale channel, and a public ticket-verification step, so buyers outside the platform can check validity before paying.
- Nominative tickets with an ID number (RUT, DNI, CURP, cédula) are culturally accepted in LatAm for football and large concerts. They are a cheap anti-scalping control, but checking ID at the gate slows entry.
- Profeco (2022: refund plus 20%) and its 2026 guidelines create real liability for gate failures. Scanner reliability and offline resilience are a compliance concern, not only a matter of UX.

### Gaps
- I found no quantitative data on chargeback rates in LatAm ticketing or on the share of fraud by vector.
- I found no Argentina-specific incident or law data in this pass.
- Local payment methods (PIX, PSE, OXXO, Webpay, Mercado Pago) change the chargeback profile, since many are push payments with no chargeback. I did not research this here; it is worth confirming with PSP docs.
