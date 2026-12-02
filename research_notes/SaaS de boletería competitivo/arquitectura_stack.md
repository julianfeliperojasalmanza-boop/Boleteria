# Minimum technical architecture and stack for an event ticketing SaaS MVP (1-3 devs, late 2026)

## Core components: what is indispensable in the MVP vs what can be deferred

### Takeaway
An MVP needs seven parts: a multi-tenant Postgres data model, inventory with time-limited holds, hosted payments with signed, idempotent webhooks, signed QR tickets, email delivery, a scanner PWA, and an organizer dashboard. They can all run from one codebase with one worker process. Apple and Google Wallet passes, WhatsApp delivery, seat maps, native scanner apps and advanced analytics can wait. The open-source projects pretix and Hi.Events show this model working in production.

### Cited Findings

**Data model (reference designs)**
- pretix core concepts: an **Organizer** manages **Events**. **Items** are products, such as tickets or merchandise, and can carry questions such as name or age. **Variations** are options of an item. **Quotas** define how many times items can be sold, and every item must belong to at least one quota. **Vouchers** grant one user something special, such as a discount or reserved quota. **Orders** are created at checkout and have four `status` values plus derived states such as "requiring approval". Buyers do not need a user account to order. — [pretix concepts](https://docs.pretix.eu/dev/development/concepts.html)
- pretix computes quota availability as the limit minus: orders that are paid or still within their payment period, unexpired cart items, quota-blocking vouchers, and waiting-list entries. An item in several quotas can be sold only if all of them have room. When an unpaid order's payment period expires, its quota is freed. A late payment is still accepted unless the quota has sold out in the meantime. — [pretix concepts](https://docs.pretix.eu/dev/development/concepts.html)
- pretix is a single Django codebase split into apps: `base` (models essential to all of pretix), `control` (organizer front end), `presale` (buyer front end), `api` (REST views and serializers), plus `multidomain` for custom URL handling. — [pretix source structure](https://docs.pretix.eu/dev/development/structure.html)
- Hello Interview's "Design Ticketmaster" uses these entities: Event, Venue (including the seat map), Performer, Ticket (one per seat per event, with status and price), and Booking (groups tickets, with total price and status in-progress or confirmed). — [Hello Interview: Ticketmaster](https://www.hellointerview.com/learn/system-design/problem-breakdowns/ticketmaster)
- Hi.Events is an open-source Eventbrite/Tito alternative built on Laravel, React and PostgreSQL. It ships Stripe payments, QR check-in, an embeddable widget, promo codes, waitlists, attendee messaging and a REST API, under AGPL-3.0 with a commercial license option. Its Railway template runs a web service (nginx, PHP-FPM, SSR React) and a worker service (Laravel queue plus scheduler), and lists Redis as a queue dependency. These details come from aggregator and hosting-template listings, not the repo itself. Version numbers conflict between listings (Laravel 12 vs 13). — [GitHub Hi.Events](https://github.com/HiEventsDev/Hi.Events); [Railway template](https://railway.com/deploy/hi-events-app); [openapps.pro](https://openapps.pro/apps/hi-events); [21st.dev listing](https://21st.dev/community/apps/hi-events)

**Inventory and holds (TTL reservations)**
- Hello Interview compares four approaches:
  1. **Long-running `SELECT FOR UPDATE` locks:** rejected. They strain the database, risk deadlocks, and `lock_timeout` returns errors instead of queuing users.
  2. **Status field plus cron sweeper:** workable, but tickets stay locked after expiry until the cron runs, and a failed cron blocks sales.
  3. **Implicit status in Postgres:** a ticket is bookable if it is `available` or its `reserved` row has expired. Each reserve is a short transaction that sets status to reserved with `expires_at = now() + 10 min`. A compound index offsets the extra filter, and the cleanup sweep becomes optional.
  4. **Redis lock with TTL (`SET key value NX EX`):** recommended at large scale. Postgres optimistic concurrency or row locks still serve as the final guard against double booking if Redis fails.
  — [Hello Interview](https://www.hellointerview.com/learn/system-design/problem-breakdowns/ticketmaster)
- The same source says to set the hold TTL generously and to consider extending it when payment starts. If the hold expires during payment and the final DB transaction fails, the user is refunded automatically. — [Hello Interview](https://www.hellointerview.com/learn/system-design/problem-breakdowns/ticketmaster)
- Postgres docs on `NOWAIT` and `SKIP LOCKED`: "With `SKIP LOCKED`, any selected rows that cannot be immediately locked are skipped. Skipping locked rows provides an inconsistent view of the data, so this is not suitable for general purpose work, but can be used to avoid lock contention with multiple consumers accessing a queue-like table." — [PostgreSQL SELECT docs](https://www.postgresql.org/docs/current/sql-select.html)

**Payments: hosted checkout, webhooks, idempotency**
- Hello Interview's payment flow:
  1. Reserve the tickets and create an in-progress booking.
  2. The client tokenizes the card with Stripe.js, so the PAN never touches the server.
  3. The server creates a PaymentIntent with `bookingId` in its metadata.
  4. A webhook marks the tickets sold and the booking confirmed in a single DB transaction.
  The webhook must be idempotent: check the booking's status before updating. — [Hello Interview](https://www.hellointerview.com/learn/system-design/problem-breakdowns/ticketmaster)
- Stripe idempotency (API v1):
  - Every `POST` accepts an `Idempotency-Key` of up to 255 characters. V4 UUIDs are suggested, and sensitive data should not be used as keys.
  - Stripe saves the status code and body of the first request once endpoint execution begins, and retries return the saved response, including 500s.
  - Keys can be pruned after 24 hours or more.
  - Stripe errors if a retry's parameters differ from the original request's.
  - Keys on `GET` and `DELETE` have no effect.
  — [Stripe idempotent requests](https://docs.stripe.com/api/idempotent_requests)
- Stripe webhook rules:
  - Verify the `Stripe-Signature` HMAC-SHA256 against the raw body. The libraries' default timestamp tolerance is 5 minutes.
  - Return 2xx quickly, before complex logic, and process events through an asynchronous queue.
  - Live-mode retries run for up to 3 days with exponential backoff.
  - Event order is not guaranteed. Do not use `created` to order events. Instead, log processed event IDs to drop duplicates.
  - In some cases two separate events are generated for the same change. Deduplicate those on `data.object.id` plus `event.type`.
  - Exempt the webhook route from CSRF protection, and optionally allowlist Stripe's IPs.
  — [Stripe webhooks](https://docs.stripe.com/webhooks)

**Ticket and QR generation with signatures, and offline check-in**
- pretix by default generates a random secret for each sold ticket. Its optional "pretix signature scheme 1" encodes the product, variation and (for event series) date, and signs the secret with **Ed25519** to prevent forgery. That lets scanners validate tickets offline, even tickets bought moments earlier. The docs position it as an advanced option, mainly for events with more than 25,000 tickets. — [pretix ticket secrets](https://docs.pretix.eu/guides/ticket-secrets/)
- Trade-offs pretix documents for offline signed secrets: check-in statistics are only "mostly accurate" when orders are not synchronized, and checking in add-ons together with the main ticket is not supported. — [pretix ticket secrets](https://docs.pretix.eu/en/latest/user/events/ticket_secrets.html)

**Wallet passes**
- Apple Wallet: you create a Pass Type ID and a signing certificate (from a CSR) in Certificates, Identifiers & Profiles. `passTypeIdentifier` and `teamIdentifier` in `pass.json` must match the certificate and account. Signing also uses Apple's WWDR certificate. Pass Type ID certificates expire and must be renewed. Open-source signing libraries exist, for example php-pkpass and pkpass-go. — [Apple: Building a pass](https://developer.apple.com/documentation/walletpasses/building-a-pass); [Ionic guide](https://ionic.io/docs/tutorials/integrations/digitial-passes/apple-wallet-passes/creating); [Pushwoosh](https://docs.pushwoosh.com/developer/first-steps/connect-messaging-services/ios-configuration/ios-wallet-pass-configuration/); [php-pkpass](https://www.github.com/includable/php-pkpass)
- Google Wallet event tickets: a pass combines a Class and an Object. Issuers need a Google Wallet API Issuer account, and non-Android developers need a Google Cloud account. Google recommends the REST API with "Add to Google Wallet" links for web, email and SMS. Static barcodes are supported, and NFC Smart Tap requires certified terminals. — [Google Wallet event tickets](https://developers.google.com/wallet/tickets/events)

**Transactional messaging (WhatsApp)**
- Meta moved the WhatsApp Business Platform from per-conversation to per-message pricing on July 1, 2025. You are charged per delivered message, and volume tiers apply only to utility and authentication messages. Utility templates delivered inside an open customer-service window are free. — [Meta WhatsApp pricing](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing)
- Meta's page lists "Increased utility and authentication message rates for Colombia". Third-party rate tables for Colombia from 1 Oct 2026 conflict (USD 0.0008 vs 0.0002 per utility message), so check the official rate card. — [Meta](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing); [Sleekflow](https://help.sleekflow.io/en_US/whatsapp/pricing); [Sent.dm](https://docs.sent.dm/docs/guides/whatsapp-pricing)

**Background jobs**
- Stripe recommends handling webhook events with an asynchronous queue so spikes don't overwhelm the endpoint. — [Stripe webhooks](https://docs.stripe.com/webhooks)
- Hi.Events runs one separate worker process (queue worker plus scheduler) next to the web process. — [Railway template](https://railway.com/deploy/hi-events-app)

### Inferences
- **MVP vs later component table** (synthesis of the sources above):

| Component | MVP (build now) | Defer (phase 2+) |
|---|---|---|
| Data model | `organizations` (tenant), `users` + `memberships` (roles), `events`, `sessions` (event dates, like pretix subevents), `ticket_types` (price, sales window, per-order max), `quotas`/capacity per session, `orders`, `order_items`, `tickets` (one per admission, holding a secret), `attendees` (name/email on the ticket), `checkins` (ticket, device, time, gate), `promo_codes`, `payments`/`refunds`, `webhook_events` (dedup), `audit_log` | Seated inventory (seat IDs), add-ons and merchandise, membership and season passes, multi-currency, resale and transfer marketplace |
| Tenant isolation | Shared DB, `organization_id` on every row, enforced in the ORM layer (optionally Postgres RLS) | Schema- or DB-per-tenant only for enterprise customers |
| Inventory | Postgres-only holds: `reservations(expires_at)` or a quota counter decremented in a short transaction with a conditional `UPDATE ... WHERE sold + held + :qty <= capacity`. TTL of 10-15 min, plus a lazy expiry check and a periodic sweeper job | Redis TTL locks, sorted sets for live seat state, SSE seat updates |
| Payments | Hosted checkout or iframe, via a local PSP (other notes) or Stripe. Idempotency keys on all PSP POSTs, plus a signed, deduplicated webhook that enqueues work | Split payouts and marketplace features, multiple PSP routing, installments |
| Tickets/QR | Random 128-bit secret (online validation) or an Ed25519-signed payload (offline). Generate the QR at render time | Rotating or dynamic QR codes (anti-screenshot), NFC |
| Delivery | Email with a PDF or HTML ticket link, from a transactional provider via the job queue | WhatsApp templates (per-message cost, Meta approval), SMS, Apple and Google Wallet |
| Scanning | PWA with camera scanning, a downloaded ticket list for offline use, local check-in queue and sync | Native apps, hardware scanners, turnstile integrations, multi-gate conflict resolution |
| Admin | Organizer CRUD, sales list, attendee export (CSV), refunds, basic per-session sales and check-in totals | BI dashboards, custom reports, CRM, marketing automation |
| Jobs | One worker process (DB-backed queue or Redis-backed queue) | Separate queue infrastructure, event bus |
| Observability | Error tracking, structured logs, uptime checks, PSP webhook-failure alerts | Distributed tracing, SLO dashboards |

- Postgres-only holds are enough for a 1-3 dev MVP. The Redis-lock design in Hello Interview targets Ticketmaster-scale contention, and the same source keeps Postgres as the safety net anyway. The "implicit status with `expires_at`" approach removes the dependency on cron reliability.
- `SKIP LOCKED` suits the job queue (several workers pulling jobs) and "give me any N available general-admission tickets" allocation. It does not suit reading availability for display, because the Postgres docs warn it gives an inconsistent view.
- For general admission (most LATAM events), a quota counter per ticket type and session, as pretix does, is simpler and faster than one row per inventory unit. Create ticket rows only at order confirmation.
- Use Ed25519-signed QR payloads from day one (cheap to implement, standard libraries) so the scanner PWA can validate offline. Keep a server-side check-in log for duplicate detection when the device syncs.

### Gaps
- I did not fetch the Hi.Events and Attendize repos directly, so their data models are not verified. Attendize appears to be largely unmaintained, but I have no source for that.
- I found no primary source confirming the current Apple Developer Program fee (widely known as USD 99/year) or whether Google Wallet charges issuers anything.
- I fetched no engineering blog posts from Ticketmaster or Eventbrite about their architecture.

## Monolith vs microservices, recommended stack, hosting and cost

### Takeaway
Start with a modular monolith: one framework, one Postgres database, one worker process, object storage, and a CDN in front. Shopify chose to stay with one componentized codebase at very large scale, and pretix and Hi.Events are single-codebase products. For a 1-3 dev team, managed container PaaS hosting runs roughly USD 20-60/month to start. That is simpler than serverless for long-running workers and webhooks.

### Cited Findings
- Shopify chose to stay with one codebase while defining and enforcing boundaries between components (begun in 2017), citing distributed-system complexity as a reason to avoid microservices. It open-sourced Packwerk to enforce modularity in Rails. Its core monolith has over 2.8M lines of Ruby. — [Shopify Engineering: Deconstructing the Monolith](https://shopify.engineering/deconstructing-monolith-designing-software-maximizes-developer-productivity); [InfoQ](https://www.infoq.com/news/2019/07/shopify-modular-monolith); [Shopify follow-up](https://shopify.engineering/shopify-monolith)
- pretix is a single Django codebase (presale, control, API and base apps), and Hi.Events is a Laravel plus React app with one web service and one worker. — [pretix structure](https://docs.pretix.eu/dev/development/structure.html); [Railway Hi.Events template](https://railway.com/deploy/hi-events-app)
- Hello Interview's reference stack is Postgres (ACID source of truth), Redis (holds, queue, cache), Stripe with idempotent webhooks, and Elasticsearch for search. Elasticsearch is only justified at scale, and Postgres full-text search with tsvector and GIN is described as workable. — [Hello Interview](https://www.hellointerview.com/learn/system-design/problem-breakdowns/ticketmaster)
- PaaS cost estimates (vendor and affiliate sources, treat as approximate):
  - A small always-on app with Postgres costs about USD 20-21/month on Railway Pro or DigitalOcean, vs USD 35-59 on Render, Fly.io or Koyeb. — [dev.to comparison](https://dev.to/devtoolpicks/railway-vs-render-vs-flyio-for-solo-developers-in-2026-5ddf)
  - Render Postgres: the 1 GB RAM tier is USD 19/month, and storage is USD 0.30/GB. — [Render article](https://render.com/articles/managed-postgresql-pricing-2026)
  - Fly Managed Postgres Basic: USD 38/month (shared-2x CPU, 1 GB) plus USD 0.28/GB storage. Fly says every plan includes HA, backups and pooling. — [Fly.io PaaS pricing](https://fly.io/learn/paas-pricing-compared/)
  - A July 2026 estimate for a "startup" tier: about USD 32 (Railway), 55 (Render) and 27 (Fly.io) per month. Railway's Postgres HA has been an experimental add-on since Mar 2026. Fly bills can run 2-4x above expectations. — [tech-insider](https://tech-insider.org/render-vs-railway-vs-fly-io-2026/); [findstack](https://findstack.com/resources/railway-vs-render-vs-fly-io)

### Inferences
- **Stack recommendation** (pick by team skill, all equally viable):

| Layer | MVP choice | Notes |
|---|---|---|
| Backend + admin | Laravel, Django, or Rails (batteries-included: auth, ORM, migrations, queues, admin). NestJS or Next.js work if the team is TS-first | pretix (Django) and Hi.Events (Laravel) prove the fit. Django admin or Laravel Filament give an internal back office almost for free |
| Public storefront | Server-rendered or static event pages from the same app, cached at the CDN | Avoid a separate SPA plus API unless needed |
| DB | Managed Postgres 15+ with daily backups and PITR | Single source of truth for inventory, orders and the queue (optional) |
| Queue/jobs | DB-backed queue (`SKIP LOCKED`-based: Solid Queue, Laravel database driver, Django-Q/Procrastinate, pg-boss, Graphile Worker) or Redis plus Celery, Sidekiq, BullMQ, or Laravel Horizon | Redis is optional at MVP. Add it when you need a cache or rate-limit counters |
| Object storage | S3-compatible (Cloudflare R2, S3) for images, generated PDFs, exports | |
| CDN/WAF | Cloudflare Free or Pro | See the traffic section |
| Email | Transactional provider via the queue | |
| Observability | Sentry-type error tracking, platform logs, uptime monitor | |
| Hosting | Container PaaS (Railway, Render, Fly, DigitalOcean App Platform) with 1 web and 1 worker service | Serverless (Vercel or Lambda) is viable for the storefront, but long-running workers, PDF generation, webhooks and DB connection pooling are simpler on containers |

- Rough MVP monthly infrastructure (my estimate from the cited line items, excluding payment fees): PaaS web and worker USD 10-40, managed Postgres USD 19-40, Cloudflare Free or Pro USD 0-25, object storage a few dollars, error tracking and email on free or low tiers. That is about USD 50-150/month before significant traffic.

### Gaps
- I did not fetch pricing for queue or email providers (SES, Postmark, Resend) or for Sentry.
- I found no authoritative cost benchmark specific to ticketing workloads.

## Handling onsale traffic spikes cheaply

### Takeaway
Most spikes can be absorbed by serving event pages as static or CDN-cached content and keeping the dynamic path small: hold, checkout, webhook. Add WAF and rate limiting on the hold and checkout endpoints, and a short hold TTL. A managed waiting room starts at the Cloudflare Business plan (USD 200/month billed annually, FIFO only). Queue-it is quote-based and costs far more, so a waiting room is a phase-2 or per-big-event item.

### Cited Findings
- Hello Interview's primary defense is caching event, venue and performer data in Redis or Memcached with long TTLs (short TTLs for availability), plus stateless horizontally scaled services. CDN caching is mentioned only for non-personalized search results. For extreme events it recommends a virtual queue: a Redis sorted set ordered by timestamp, SSE position updates, and an `admitted:{eventId}` set with a TTL that the booking service checks. — [Hello Interview](https://www.hellointerview.com/learn/system-design/problem-breakdowns/ticketmaster)
- Cloudflare Waiting Room is available only on Business and Enterprise plans, not Free or Pro. Business includes 1 basic waiting room, FIFO queueing only. Custom templates, scheduled events, random queueing and multiple hostnames require the Enterprise advanced add-on. — [Cloudflare Waiting Room plans](https://developers.cloudflare.com/waiting-room/plans/)
- Cloudflare plan prices: Free USD 0, Pro USD 20/month annual (25 monthly), Business USD 200/month annual (250 monthly), Enterprise by contract. A WAF Free Managed Ruleset is included on all plans. — [Cloudflare plans](https://www.cloudflare.com/plans/network-cdn.md)
- Queue-it publishes no standard price list (contact sales), and price scales with visitor volume. An "Essentials" tier exists for small events. An AWS Marketplace Standard 12-month listing (peaks under 1M visitors/month) is USD 18,444. Queue-Fair is a cheaper alternative priced on visitors or sessions, typically on rolling 3-month terms. — [Queue-it pricing](https://queue-it.com/pricing/); [Queue-it Essentials](https://www.queue-it.com/queue-it-essentials-pricing/); [AWS Marketplace](https://aws.amazon.com/marketplace/pp/B09RGBF41M); [Queue-Fair pricing](https://queue-fair.com/pricing)

### Inferences
- MVP spike playbook, cheapest first:
  1. Cache event pages at the CDN (static or edge-cached HTML with short TTLs), and fetch availability with a separate lightweight, cacheable API call (TTL a few seconds).
  2. Rate-limit per IP and per session on `POST /holds` and checkout, plus a per-order ticket maximum.
  3. Keep hold transactions short and indexed.
  4. Give the queue workers enough concurrency to handle webhook bursts.
  5. Pre-scale the PaaS instances before announced onsales.
  6. Add a bot challenge, for example Turnstile, on the hold step.
- Waiting room options in order of cost: build a minimal token gate (Redis sorted set or a Postgres table plus signed admission cookie, as in Hello Interview), turn on Cloudflare Business for USD 200/month during high-demand months, or buy Queue-it or Queue-Fair for enterprise clients.

### Gaps
- I could not confirm from the fetched page which Cloudflare plans include rate-limiting rules or how many.
- I found no published Queue-it Essentials price.

## Seat maps: build vs buy, and pricing

### Takeaway
Buy, and only when reserved seating is actually needed. General admission covers the MVP. Building an interactive seat map editor, renderer and hold logic is a large project. seats.io starts at EUR 450/year (2,500 used seats). Seatmap.pro (EUR 400/year for 2,500 sales) and SeatLayer (USD 0.05-0.10 per sold seat, 100 free per month) are cheaper alternatives.

### Cited Findings
- seats.io plans:
  - **Silver:** EUR 450/year prepaid, 2,500 used seats/year, EUR 0.18 per extra seat.
  - **Gold:** EUR 600/month (5,000 seats/month) or EUR 7,200/year (60,000 seats), EUR 0.12 overage.
  - **Diamond and above:** per-seat rates falling from EUR 0.10 to EUR 0.05 at high volume.
  A "used seat" is any seat selected, booked or assigned to a channel, billed once per event. Unlimited events. A season counts each seat for every event in it. A 90-day free trial exists, but it cannot be used for production sales. — [seats.io pricing](https://seats.io/pricing)
- Seatmap.pro charges flat annual tiers by confirmed sales: Starter EUR 400/year (2,500), Growth EUR 2,000 (10,000), Pro EUR 5,000 (50,000). Self-hosted starts from EUR 3,000/year. A free plan includes the Visual Editor if venue schemas are published publicly. These figures are vendor-authored. — [Seatmap.pro pricing](https://seatmap.pro/pricing/); [Seatmap.pro vs seats.io](https://seatmap.pro/blog/seatmap-pro-vs-seats-io/)
- SeatLayer's seat map SDK charges USD 0.10 down to 0.05 per sold seat with 100 sold seats free per month. Its hosted ticketing is USD 0.50 per ticket after the first 25. — [SeatLayer on AlternativeTo](https://alternativeto.net/software/seatlayer/about/); [Seatmap.pro alternatives article](https://seatmap.pro/blog/seats-io-alternatives/)
- Hello Interview models the seat map as venue JSON or tables of sections, rows, seats and coordinates, plus per-seat ticket status, with the client merging both. Live state uses Redis sorted sets and SSE. — [Hello Interview](https://www.hellointerview.com/learn/system-design/problem-breakdowns/ticketmaster)

### Inferences
- MVP: general admission plus "zones" (a ticket type per section, such as VIP, Platea or General) covers most small and mid LATAM events with no seat map.
- Phase 2: integrate seats.io or Seatmap.pro for theaters and stadiums, and pass the cost through to organizers. At around EUR 0.10-0.18 per seat, a 1,000-seat theater show costs about EUR 100-180 in seat fees above the plan allowance.
- Build in-house only after product-market fit, and only if the per-seat cost is material at scale.

### Gaps
- I found no independent comparison of seat-map vendor quality or support in Spanish or LATAM.

## Security and compliance: PCI scope reduction, data protection, audit logs

### Takeaway
Use the PSP's hosted checkout, redirect or iframe so card data never touches the platform. That keeps the merchant at SAQ A. Since 31 March 2025, PCI DSS v4.0.1 requires SAQ A merchants to protect the page that hosts or redirects to the payment form against skimming scripts, using techniques like Requirements 6.4.3 and 11.6.1. Colombian data law (Ley 1581 de 2012) requires a data-processing policy and consent, and in many cases registration of databases in the SIC's RNBD. Fines for non-registration have been imposed.

### Cited Findings
- PCI SSC removed Requirements 6.4.3 and 11.6.1 from SAQ A but added an eligibility criterion: the merchant must protect its webpage from scripts targeting account data, using techniques such as those in 6.4.3 and 11.6.1, deployed by the merchant or a third party. These requirements became effective 31 March 2025. — [PCI SSC blog: SAQ A updates](https://blog.pcisecuritystandards.org/important-updates-announced-for-merchants-validating-to-self-assessment-questionnaire-a); [PCI SSC FAQ on new SAQ A eligibility](https://blog.pcisecuritystandards.org/faq-clarifies-new-saq-a-eligibility-criteria-for-e-commerce-merchants)
- Sources disagree on scope for iframe integrations. A TrustedSec QSA and SecurityMetrics say controls on the page hosting the iframe are sufficient. Feroot warns against assuming the iframe makes it "the provider's problem". — [TrustedSec](https://trustedsec.com/blog/the-hidden-trap-in-the-pci-dss-saq-a-changes); [SecurityMetrics](https://www.securitymetrics.com/learn/pci-dss-v4-guidance-document); [Feroot](https://www.feroot.com/blog/saq-a-ep-requirements-6-4-3-11-6-1)
- Tokenizing card data client-side (Stripe.js) keeps raw card numbers off the server, which is the PCI scope reduction Hello Interview relies on. — [Hello Interview](https://www.hellointerview.com/learn/system-design/problem-breakdowns/ticketmaster)
- Colombia RNBD: commercial companies, non-profits with assets above 100,000 UVT, and public entities that process personal data must register or update their databases in the SIC's Registro Nacional de Bases de Datos. The registry records the databases, number of data subjects, data types and the controller, but not the data itself. Controllers must update entries and report data-subject complaints semiannually, for example by 20 Feb 2026 for the second half of 2025. The SIC fined one company COP 10,603,000 for not registering (Resolución 10719 de 2023). — [Holland & Knight](https://www.hklaw.com/en/insights/publications/2025/01/obligaciones-del-registro-nacional-de-bases-de-datos-personales); [SIC instructivo](https://sigi.sic.gov.co/SIGI/files/mod_documentos/documentos/CS005-I01/versiones//CS005-I01_copia_no_controlada.pdf); [Pérez-Llorca](https://www.perezllorca.com/es-co/actualidad/boletin/conozca-cuando-vence-la-obligacion-de-actualizar-el-registro-nacional-de-bases-de-datos-personales-ante-la-sic-en-2025/); [SIC RNBD 2026 training](https://sedeelectronica.sic.gov.co/transparencia/informacion-de-la-entidad/eventos/capacitacion-rnbd-2026-registro-nacional-de-bases-de-datos-1)
- Stripe advises against putting sensitive data such as emails or personal identifiers in idempotency keys. — [Stripe idempotent requests](https://docs.stripe.com/api/idempotent_requests)

### Inferences
- **Security MVP checklist:**
  - Hosted checkout or redirect (SAQ A). Do not render card fields from your own scripts.
  - CSP plus a script inventory on the checkout-initiating page, to meet the 6.4.3/11.6.1-style criterion.
  - Signed, verified webhooks.
  - Per-tenant authorization checks on every query, plus RBAC (owner, staff, scanner).
  - 2FA for organizer admins.
  - An append-only `audit_log` (actor, tenant, action, entity, before/after, IP, timestamp) for refunds, price changes, capacity changes, manual check-ins and role changes.
  - Encrypted backups, secrets in the platform's secret store, and minimal PII on attendees (name and email by default).
- **Data protection MVP (Colombia plus GDPR basics):**
  - A published data-processing policy and privacy notice, with explicit consent at checkout and marketing opt-in kept separate.
  - Roles: the organizer is the data controller (responsable) and the platform is the processor (encargado), formalized in the organizer terms or a DPA.
  - Data-subject request handling: access, correction and deletion.
  - RNBD registration once the company meets the criteria.
  - Retention limits on attendee data.
  - Under GDPR, an EU-facing launch would add the lawful-basis, DPA and sub-processor list obligations, which the same design covers.
- The platform-as-processor role is my inference from standard SaaS practice. Legal review is needed.

### Gaps
- I did not fetch the text of Ley 1581 de 2012 or Decreto 1377 de 2013 (consent, policy content, international transfer rules), or primary GDPR sources. The data-protection items above beyond RNBD are inferences, not cited facts.
- I did not verify the exact 2026 RNBD calendar or whether newly created companies have a registration deadline.

## What should explicitly NOT be built in the MVP

### Takeaway
Defer anything the reference sources describe as scale-driven: microservices, Elasticsearch, Redis distributed locks, custom waiting rooms, custom seat-map engines, native apps, and in-house payment processing. All have off-the-shelf or simpler substitutes.

### Cited Findings
- Hello Interview presents Elasticsearch with CDC, Redis distributed locks, SSE seat updates and virtual queues as answers to Ticketmaster-scale problems, such as Taylor Swift onsales. It calls Postgres full-text search workable. — [Hello Interview](https://www.hellointerview.com/learn/system-design/problem-breakdowns/ticketmaster)
- pretix keeps random (online-validated) ticket secrets as the default and offers signed secrets as an advanced option, mainly for events with more than 25,000 tickets. — [pretix ticket secrets](https://docs.pretix.eu/guides/ticket-secrets/)
- Shopify avoided microservices because of distributed-system complexity. — [Shopify Engineering](https://shopify.engineering/deconstructing-monolith-designing-software-maximizes-developer-productivity)
- seats.io, Seatmap.pro and SeatLayer sell seat maps as hosted SDKs. — [seats.io](https://seats.io/pricing); [Seatmap.pro](https://seatmap.pro/pricing/)
- Cloudflare and Queue-it sell managed waiting rooms. — [Cloudflare](https://developers.cloudflare.com/waiting-room/plans/); [Queue-it](https://queue-it.com/pricing/)

### Inferences

| Do NOT build in MVP | Use instead | Revisit when |
|---|---|---|
| Microservices, Kubernetes, event bus (Kafka) | Modular monolith plus one worker on a PaaS | Multiple teams, or independent scaling needs that are proven |
| Card handling or your own payment form | PSP hosted checkout or iframe (SAQ A) | Never, or with dedicated PCI resources |
| Redis distributed seat locks, sorted-set live maps | Postgres holds with `expires_at` | Reserved-seat events with high contention |
| Custom seat map editor and renderer | GA plus zones, then seats.io or Seatmap.pro | Seat fees become material |
| Custom virtual waiting room | CDN caching plus rate limits, Cloudflare Business on demand | Recurring onsales above server capacity |
| Native scanner apps | Camera PWA with offline signed QR | Large venues and hardware scanners |
| Apple and Google Wallet, WhatsApp delivery | Email plus PDF or web ticket | Organizer demand. WhatsApp is the strongest phase-2 candidate in LATAM |
| Elasticsearch / discovery marketplace | Postgres queries and FTS | Consumer marketplace pivot |
| Resale and transfer marketplace, dynamic pricing, rotating QR | Name change by admin, simple refunds | Fraud or scalping problem appears |
| BI and analytics warehouse | SQL reports, CSV export | Paying customers ask for it |
| Per-tenant databases, white-label custom domains | Shared schema with `organization_id`, subdomain or path per organizer | Enterprise deals |

- **Phased roadmap summary:**

| Phase | Scope |
|---|---|
| MVP (0-3 months) | Tenant model, GA ticket types, sessions, Postgres holds, PSP hosted checkout plus webhooks, email tickets (PDF/QR, signed), scanner PWA (offline), organizer dashboard, promo codes, refunds, audit log, CDN, error tracking |
| Phase 2 | WhatsApp delivery, Apple and Google Wallet, seat maps via vendor, waiting room (Cloudflare Business), embeddable widget, organizer payouts and splits, reporting |
| Phase 3 | Native or hardware scanning, resale and transfers, rotating QR, marketplace discovery and search, multi-currency, enterprise isolation |

### Gaps
- None of the sources directly defines a ticketing MVP scope. This list is a synthesis of scale-driven components named in the cited material, plus my engineering judgment.
