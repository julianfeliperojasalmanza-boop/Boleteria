-- Puerta: esquema de datos. Montos en pesos colombianos (COP) como enteros.
-- Fechas en ISO 8601 UTC (toISOString), comparables como texto.

CREATE TABLE IF NOT EXISTS organizations (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  slug          TEXT NOT NULL UNIQUE,
  nit           TEXT,
  fee_pct       REAL    NOT NULL DEFAULT 0.08,
  fee_fixed     INTEGER NOT NULL DEFAULT 1900,
  holdback_pct  REAL    NOT NULL DEFAULT 0.15,
  payout_mode   TEXT    NOT NULL DEFAULT 't1' CHECK (payout_mode IN ('t1','manual')),
  risk_tier     TEXT    NOT NULL DEFAULT 'standard' CHECK (risk_tier IN ('new','standard','trusted')),
  kyc_status    TEXT    NOT NULL DEFAULT 'pending' CHECK (kyc_status IN ('pending','verified','rejected')),
  bank_account  TEXT,
  payouts_paused INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS memberships (
  org_id     TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       TEXT NOT NULL CHECK (role IN ('owner','admin','staff','checkin')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (org_id, user_id)
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS invitations (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email       TEXT NOT NULL,
  role        TEXT NOT NULL CHECK (role IN ('admin','staff','checkin')),
  token_hash  TEXT NOT NULL UNIQUE,
  invited_by  TEXT,
  expires_at  TEXT NOT NULL,
  accepted_at TEXT,
  created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
  id            TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  slug          TEXT NOT NULL UNIQUE,
  code          TEXT NOT NULL,
  name          TEXT NOT NULL,
  subtitle      TEXT,
  description   TEXT,
  venue         TEXT,
  city          TEXT,
  starts_at     TEXT NOT NULL,
  ends_at       TEXT,
  doors_at      TEXT,
  min_age       INTEGER,
  show_type     TEXT,
  pulep_code    TEXT,
  status        TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','cancelled','completed')),
  sales_start   TEXT,
  sales_end     TEXT,
  form_mode     TEXT NOT NULL DEFAULT 'basic' CHECK (form_mode IN ('basic','custom')),
  form_config   TEXT NOT NULL DEFAULT '{}',
  refund_policy TEXT NOT NULL DEFAULT '{"type":"none"}',
  cancelled_at  TEXT,
  cancel_reason TEXT,
  published_at  TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_org ON events(org_id, starts_at);

-- Inventario: el CHECK es la última barrera contra la sobreventa.
CREATE TABLE IF NOT EXISTS ticket_types (
  id            TEXT PRIMARY KEY,
  event_id      TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  org_id        TEXT NOT NULL,
  name          TEXT NOT NULL,
  description   TEXT,
  price         INTEGER NOT NULL CHECK (price >= 0),
  capacity      INTEGER NOT NULL CHECK (capacity >= 0),
  sold          INTEGER NOT NULL DEFAULT 0,
  held          INTEGER NOT NULL DEFAULT 0,
  sales_start   TEXT,
  sales_end     TEXT,
  image_url     TEXT,
  max_per_order INTEGER NOT NULL DEFAULT 10,
  sort          INTEGER NOT NULL DEFAULT 0,
  active        INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL,
  CHECK (sold >= 0 AND held >= 0 AND sold + held <= capacity)
);
CREATE INDEX IF NOT EXISTS idx_tt_event ON ticket_types(event_id, sort);

CREATE TABLE IF NOT EXISTS promo_codes (
  id              TEXT PRIMARY KEY,
  event_id        TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  org_id          TEXT NOT NULL,
  code            TEXT NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('percent','fixed')),
  value           INTEGER NOT NULL CHECK (value > 0),
  ticket_type_ids TEXT,
  max_uses        INTEGER,
  uses            INTEGER NOT NULL DEFAULT 0,
  held_uses       INTEGER NOT NULL DEFAULT 0,
  starts_at       TEXT,
  ends_at         TEXT,
  active          INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT NOT NULL,
  UNIQUE (event_id, code),
  CHECK (uses >= 0 AND held_uses >= 0 AND (max_uses IS NULL OR uses + held_uses <= max_uses))
);

CREATE TABLE IF NOT EXISTS promoters (
  id                TEXT PRIMARY KEY,
  org_id            TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  event_id          TEXT REFERENCES events(id) ON DELETE CASCADE,
  name              TEXT NOT NULL,
  email             TEXT,
  ref               TEXT NOT NULL,
  commission_pct    REAL NOT NULL DEFAULT 0,
  access_token_hash TEXT NOT NULL UNIQUE,
  active            INTEGER NOT NULL DEFAULT 1,
  created_at        TEXT NOT NULL,
  UNIQUE (org_id, ref)
);

CREATE TABLE IF NOT EXISTS promoter_visits (
  promoter_id TEXT NOT NULL REFERENCES promoters(id) ON DELETE CASCADE,
  event_id    TEXT NOT NULL,
  day         TEXT NOT NULL,
  count       INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (promoter_id, event_id, day)
);

CREATE TABLE IF NOT EXISTS holds (
  id            TEXT PRIMARY KEY,
  event_id      TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  org_id        TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('active','converted','expired','released')),
  expires_at    TEXT NOT NULL,
  promo_code_id TEXT,
  promoter_id   TEXT,
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_holds_expiry ON holds(status, expires_at);

CREATE TABLE IF NOT EXISTS hold_items (
  hold_id        TEXT NOT NULL REFERENCES holds(id) ON DELETE CASCADE,
  ticket_type_id TEXT NOT NULL,
  qty            INTEGER NOT NULL CHECK (qty > 0),
  PRIMARY KEY (hold_id, ticket_type_id)
);

CREATE TABLE IF NOT EXISTS orders (
  id                 TEXT PRIMARY KEY,
  number             TEXT NOT NULL UNIQUE,
  org_id             TEXT NOT NULL,
  event_id           TEXT NOT NULL REFERENCES events(id),
  hold_id            TEXT,
  status             TEXT NOT NULL CHECK (status IN ('pending_payment','paid','expired','refunded','partially_refunded','payment_review')),
  buyer_name         TEXT NOT NULL,
  buyer_email        TEXT NOT NULL,
  buyer_phone        TEXT,
  buyer_doc_type     TEXT,
  buyer_doc_number   TEXT,
  marketing_consent  INTEGER NOT NULL DEFAULT 0,
  promoter_id        TEXT,
  promo_code_id      TEXT,
  subtotal_face      INTEGER NOT NULL,
  discount           INTEGER NOT NULL,
  face_net           INTEGER NOT NULL,
  fee_net            INTEGER NOT NULL,
  fee_iva            INTEGER NOT NULL,
  fee_total          INTEGER NOT NULL,
  parafiscal         INTEGER NOT NULL,
  total              INTEGER NOT NULL,
  attendees_pending  TEXT,
  access_token_hash  TEXT NOT NULL,
  expires_at         TEXT,
  paid_at            TEXT,
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orders_event ON orders(event_id, status, paid_at);
CREATE INDEX IF NOT EXISTS idx_orders_promoter ON orders(promoter_id, status);

CREATE TABLE IF NOT EXISTS order_items (
  id                TEXT PRIMARY KEY,
  order_id          TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  ticket_type_id    TEXT NOT NULL,
  name              TEXT NOT NULL,
  unit_price        INTEGER NOT NULL,
  qty               INTEGER NOT NULL,
  discount          INTEGER NOT NULL,
  face_net          INTEGER NOT NULL,
  fee_net           INTEGER NOT NULL,
  fee_iva           INTEGER NOT NULL,
  fee_total         INTEGER NOT NULL,
  parafiscal        INTEGER NOT NULL,
  parafiscal_applies INTEGER NOT NULL,
  units             TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tickets (
  id                TEXT PRIMARY KEY,
  code              TEXT NOT NULL UNIQUE,
  order_id          TEXT NOT NULL REFERENCES orders(id),
  order_item_id     TEXT NOT NULL,
  event_id          TEXT NOT NULL,
  org_id            TEXT NOT NULL,
  ticket_type_id    TEXT NOT NULL,
  version           INTEGER NOT NULL DEFAULT 1,
  status            TEXT NOT NULL CHECK (status IN ('valid','refunded','cancelled')),
  holder_name       TEXT NOT NULL,
  holder_email      TEXT,
  holder_doc_type   TEXT,
  holder_doc_number TEXT,
  holder_age        INTEGER,
  answers           TEXT NOT NULL DEFAULT '{}',
  face_net          INTEGER NOT NULL,
  fee_total         INTEGER NOT NULL,
  fee_net           INTEGER NOT NULL,
  fee_iva           INTEGER NOT NULL,
  parafiscal        INTEGER NOT NULL,
  checked_in_at     TEXT,
  checked_in_gate   TEXT,
  checked_in_by     TEXT,
  created_at        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tickets_event ON tickets(event_id, status);
CREATE INDEX IF NOT EXISTS idx_tickets_order ON tickets(order_id);

CREATE TABLE IF NOT EXISTS checkins (
  id         TEXT PRIMARY KEY,
  ticket_id  TEXT,
  event_id   TEXT NOT NULL,
  code       TEXT,
  result     TEXT NOT NULL CHECK (result IN ('ok','duplicate','invalid','revoked','wrong_event')),
  gate       TEXT,
  device     TEXT,
  user_id    TEXT,
  scanned_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_checkins_event ON checkins(event_id, scanned_at);

CREATE TABLE IF NOT EXISTS payments (
  id           TEXT PRIMARY KEY,
  order_id     TEXT NOT NULL REFERENCES orders(id),
  provider     TEXT NOT NULL,
  provider_ref TEXT NOT NULL UNIQUE,
  amount       INTEGER NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('created','approved','declined','amount_mismatch','voided')),
  method       TEXT,
  raw          TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS webhook_events (
  provider    TEXT NOT NULL,
  event_id    TEXT NOT NULL,
  type        TEXT,
  received_at TEXT NOT NULL,
  PRIMARY KEY (provider, event_id)
);

CREATE TABLE IF NOT EXISTS refunds (
  id           TEXT PRIMARY KEY,
  order_id     TEXT NOT NULL REFERENCES orders(id),
  org_id       TEXT NOT NULL,
  event_id     TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('policy','manual','cancellation','unfulfillable','chargeback')),
  amount_face  INTEGER NOT NULL,
  amount_fee   INTEGER NOT NULL,
  fee_net      INTEGER NOT NULL,
  fee_iva      INTEGER NOT NULL,
  parafiscal   INTEGER NOT NULL,
  total        INTEGER NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('pending','processing','succeeded','failed')),
  reason       TEXT,
  requested_by TEXT,
  provider_ref TEXT,
  error        TEXT,
  created_at   TEXT NOT NULL,
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_refunds_order ON refunds(order_id);

CREATE TABLE IF NOT EXISTS refund_items (
  refund_id TEXT NOT NULL REFERENCES refunds(id) ON DELETE CASCADE,
  ticket_id TEXT NOT NULL,
  face      INTEGER NOT NULL,
  fee       INTEGER NOT NULL,
  PRIMARY KEY (refund_id, ticket_id)
);

-- Libro contable. bucket: organizer (dinero del organizador), platform (ingreso propio),
-- tax (por pagar: parafiscal retenido, IVA del cargo por servicio).
CREATE TABLE IF NOT EXISTS ledger_entries (
  id           TEXT PRIMARY KEY,
  org_id       TEXT NOT NULL,
  event_id     TEXT,
  order_id     TEXT,
  refund_id    TEXT,
  payout_id    TEXT,
  bucket       TEXT NOT NULL CHECK (bucket IN ('organizer','platform','tax')),
  type         TEXT NOT NULL,
  amount       INTEGER NOT NULL,
  available_at TEXT NOT NULL,
  memo         TEXT,
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ledger_org ON ledger_entries(org_id, bucket, available_at);
CREATE INDEX IF NOT EXISTS idx_ledger_event ON ledger_entries(event_id, bucket);

CREATE TABLE IF NOT EXISTS payouts (
  id             TEXT PRIMARY KEY,
  org_id         TEXT NOT NULL,
  event_id       TEXT,
  kind           TEXT NOT NULL CHECK (kind IN ('settlement','advance')),
  status         TEXT NOT NULL CHECK (status IN ('processing','paid','failed','cancelled')),
  amount         INTEGER NOT NULL,
  fee            INTEGER NOT NULL DEFAULT 0,
  net            INTEGER NOT NULL,
  bank_snapshot  TEXT,
  provider_ref   TEXT,
  failure_reason TEXT,
  created_by     TEXT,
  created_at     TEXT NOT NULL,
  paid_at        TEXT
);
CREATE INDEX IF NOT EXISTS idx_payouts_org ON payouts(org_id, created_at);

CREATE TABLE IF NOT EXISTS emails (
  id          TEXT PRIMARY KEY,
  org_id      TEXT,
  event_id    TEXT,
  campaign_id TEXT,
  to_email    TEXT NOT NULL,
  template    TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('transactional','operational','marketing')),
  subject     TEXT NOT NULL,
  body_text   TEXT NOT NULL,
  body_html   TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('queued','sent','failed','skipped')),
  error       TEXT,
  provider_id TEXT,
  dedupe_key  TEXT UNIQUE,
  created_at  TEXT NOT NULL,
  sent_at     TEXT
);
CREATE INDEX IF NOT EXISTS idx_emails_campaign ON emails(campaign_id, status);

CREATE TABLE IF NOT EXISTS campaigns (
  id           TEXT PRIMARY KEY,
  org_id       TEXT NOT NULL,
  event_id     TEXT,
  category     TEXT NOT NULL CHECK (category IN ('operational','marketing')),
  subject      TEXT NOT NULL,
  body         TEXT NOT NULL,
  segment      TEXT NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('draft','scheduled','sending','sent','cancelled')),
  scheduled_at TEXT,
  recipients   INTEGER NOT NULL DEFAULT 0,
  sent_count   INTEGER NOT NULL DEFAULT 0,
  created_by   TEXT,
  created_at   TEXT NOT NULL,
  sent_at      TEXT
);

CREATE TABLE IF NOT EXISTS unsubscribes (
  org_id     TEXT NOT NULL,
  email      TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (org_id, email)
);

CREATE TABLE IF NOT EXISTS jobs (
  id           TEXT PRIMARY KEY,
  type         TEXT NOT NULL,
  payload      TEXT NOT NULL DEFAULT '{}',
  status       TEXT NOT NULL CHECK (status IN ('queued','running','done','failed')),
  run_at       TEXT NOT NULL,
  attempts     INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  last_error   TEXT,
  unique_key   TEXT UNIQUE,
  created_at   TEXT NOT NULL,
  finished_at  TEXT
);
CREATE INDEX IF NOT EXISTS idx_jobs_due ON jobs(status, run_at);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  scope       TEXT NOT NULL,
  key         TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  response    TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  PRIMARY KEY (scope, key)
);

CREATE TABLE IF NOT EXISTS audit_log (
  id         TEXT PRIMARY KEY,
  org_id     TEXT,
  user_id    TEXT,
  action     TEXT NOT NULL,
  entity     TEXT,
  entity_id  TEXT,
  data       TEXT,
  ip         TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_org ON audit_log(org_id, created_at);
