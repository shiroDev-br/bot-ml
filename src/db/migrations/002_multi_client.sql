-- 002: multi-cliente. Cada cliente tem a própria conta de afiliado, chips, grupos, filtros e ritmo.
-- Bancos que já tinham dados do MVP: tudo vira o "Cliente 1" (conta ML 1, chip 1).

CREATE TABLE clients (
  id                   bigserial PRIMARY KEY,
  name                 text NOT NULL,
  active               boolean NOT NULL DEFAULT true,
  sending_paused       boolean NOT NULL DEFAULT false,
  filters              jsonb NOT NULL DEFAULT '{}',
  caption_footer       text NOT NULL DEFAULT '',
  send_hour_from       int NOT NULL DEFAULT 8  CHECK (send_hour_from BETWEEN 0 AND 23),
  send_hour_to         int NOT NULL DEFAULT 22 CHECK (send_hour_to BETWEEN 1 AND 24),
  delay_min_sec        int NOT NULL DEFAULT 240 CHECK (delay_min_sec >= 30),
  delay_max_sec        int NOT NULL DEFAULT 480,
  daily_limit          int NOT NULL DEFAULT 120 CHECK (daily_limit >= 0),
  max_offer_age_min    int NOT NULL DEFAULT 240,
  repost_cooldown_days int NOT NULL DEFAULT 3,
  created_at           timestamptz NOT NULL DEFAULT now(),
  CHECK (send_hour_from < send_hour_to),
  CHECK (delay_max_sec >= delay_min_sec)
);

CREATE TABLE users (
  id            bigserial PRIMARY KEY,
  email         text NOT NULL,
  name          text NOT NULL DEFAULT '',
  password_hash text NOT NULL,
  role          text NOT NULL CHECK (role IN ('admin', 'client')),
  client_id     bigint REFERENCES clients(id) ON DELETE CASCADE,
  disabled      boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz,
  CHECK ((role = 'admin') = (client_id IS NULL))
);
CREATE UNIQUE INDEX users_email ON users (lower(email));

-- id = sha256 do token do cookie (o token em si nunca fica no banco)
CREATE TABLE sessions (
  id           text PRIMARY KEY,
  user_id      bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);

-- Conta de afiliado do ML de cada cliente (sessão em secrets/ml/<id>.json)
CREATE TABLE ml_accounts (
  id               bigserial PRIMARY KEY,
  client_id        bigint NOT NULL UNIQUE REFERENCES clients(id) ON DELETE CASCADE,
  affiliate_tag    text,
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'expired')),
  session_saved_at timestamptz,
  last_ok_at       timestamptz,
  last_error       text,
  created_at       timestamptz NOT NULL DEFAULT now()
);

-- Chips de WhatsApp (credenciais em secrets/wa/<id>/). Estado escrito pelo sender.
CREATE TABLE wa_numbers (
  id            bigserial PRIMARY KEY,
  client_id     bigint NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  label         text NOT NULL DEFAULT '',
  phone         text,
  display_name  text,
  state         text NOT NULL DEFAULT 'idle',  -- idle | pairing | connecting | open | logged_out
  qr            text,
  pairing_code  text,
  pairing_until timestamptz,
  last_error    text,
  heartbeat_at  timestamptz,
  next_send_at  timestamptz,
  deleted_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX wa_numbers_client ON wa_numbers (client_id) WHERE deleted_at IS NULL;

-- Por qual consulta do coletor cada produto foi visto (cat:MLB…, q:termo, feed:…).
-- A vitrine não informa a categoria do produto: ela vem da consulta que o encontrou.
CREATE TABLE product_tags (
  product_key  text NOT NULL REFERENCES products(product_key) ON DELETE CASCADE,
  tag          text NOT NULL,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (product_key, tag)
);
CREATE INDEX product_tags_tag ON product_tags (tag, last_seen_at DESC);

ALTER TABLE products ADD COLUMN IF NOT EXISTS rating numeric(2,1);
CREATE INDEX IF NOT EXISTS products_last_seen ON products (last_seen_at DESC);

-- ---- migração dos dados do MVP --------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM collect_cycles) OR EXISTS (SELECT 1 FROM offers) THEN
    INSERT INTO clients (id, name, filters, caption_footer)
    VALUES (1, 'Cliente 1', '{"minDiscountPct":15,"minPrice":10}', '');
    INSERT INTO ml_accounts (id, client_id, status, session_saved_at) VALUES (1, 1, 'active', now());
    INSERT INTO wa_numbers (id, client_id, label) VALUES (1, 1, 'Chip 1');
    PERFORM setval('clients_id_seq', 1);
    PERFORM setval('ml_accounts_id_seq', 1);
    PERFORM setval('wa_numbers_id_seq', 1);
  END IF;
END $$;

-- offers: pertencem a um cliente; 'skipped' = pulada pelo cliente no painel
ALTER TABLE offers ADD COLUMN client_id bigint REFERENCES clients(id) ON DELETE CASCADE;
UPDATE offers SET client_id = 1;
ALTER TABLE offers ALTER COLUMN client_id SET NOT NULL;
ALTER TABLE offers ADD CONSTRAINT offers_status_check CHECK (status IN ('queued', 'sent', 'expired', 'failed', 'skipped'));
CREATE INDEX offers_client_status ON offers (client_id, status, created_at DESC);

-- links de afiliado: por conta (cada cliente tem a própria etiqueta/comissão)
ALTER TABLE affiliate_links ADD COLUMN account_id bigint REFERENCES ml_accounts(id) ON DELETE CASCADE;
UPDATE affiliate_links SET account_id = 1;
ALTER TABLE affiliate_links ALTER COLUMN account_id SET NOT NULL;
ALTER TABLE affiliate_links DROP CONSTRAINT affiliate_links_pkey;
ALTER TABLE affiliate_links ADD PRIMARY KEY (account_id, link_key);

-- grupos: por chip (o mesmo grupo pode ter dois chips do cliente)
ALTER TABLE wa_groups ADD COLUMN number_id bigint REFERENCES wa_numbers(id) ON DELETE CASCADE;
UPDATE wa_groups SET number_id = 1;
ALTER TABLE wa_groups ALTER COLUMN number_id SET NOT NULL;
ALTER TABLE wa_groups DROP CONSTRAINT wa_groups_pkey;
ALTER TABLE wa_groups ADD PRIMARY KEY (number_id, jid);

ALTER TABLE wa_sends ADD COLUMN number_id bigint REFERENCES wa_numbers(id) ON DELETE CASCADE;
UPDATE wa_sends SET number_id = 1;
ALTER TABLE wa_sends ALTER COLUMN number_id SET NOT NULL;
CREATE INDEX wa_sends_number_time ON wa_sends (number_id, sent_at DESC);

-- estado antigo do sender único (substituído por wa_numbers)
DELETE FROM kv_state WHERE key LIKE 'wa\_%';
