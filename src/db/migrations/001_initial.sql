-- 001: schema do MVP (idempotente: o banco de produção já tem estas tabelas)
-- Schema do bot (idempotente: roda a cada start)

CREATE TABLE IF NOT EXISTS products (
  product_key        text PRIMARY KEY,          -- MLBU… (user product) ou MLB… (item)
  item_id            text NOT NULL,
  url                text NOT NULL,
  title              text NOT NULL,
  image_url          text,
  price              numeric(12,2) NOT NULL,
  previous_price     numeric(12,2),
  discount_pct       int NOT NULL DEFAULT 0,
  commission_pct     numeric(5,2),
  extra_commission   boolean NOT NULL DEFAULT false,
  best_seller        boolean NOT NULL DEFAULT false,
  sold_label         text,
  first_seen_at      timestamptz NOT NULL DEFAULT now(),
  last_seen_at       timestamptz NOT NULL DEFAULT now()
);

-- Só grava quando o preço muda (base para detectar "falso desconto" e menor preço)
CREATE TABLE IF NOT EXISTS price_history (
  id             bigserial PRIMARY KEY,
  product_key    text NOT NULL REFERENCES products(product_key) ON DELETE CASCADE,
  price          numeric(12,2) NOT NULL,
  previous_price numeric(12,2),
  seen_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS price_history_key_time ON price_history (product_key, seen_at DESC);

-- Links de afiliado já gerados (o ML devolve sempre o mesmo link por produto)
CREATE TABLE IF NOT EXISTS affiliate_links (
  link_key    text PRIMARY KEY,                 -- chave normalizada (MLB…/MLBU…/url)
  short_url   text NOT NULL,
  title       text,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Ofertas selecionadas e publicadas na fila de envio
CREATE TABLE IF NOT EXISTS offers (
  id              bigserial PRIMARY KEY,
  product_key     text NOT NULL REFERENCES products(product_key) ON DELETE CASCADE,
  price           numeric(12,2) NOT NULL,
  previous_price  numeric(12,2),
  discount_pct    int NOT NULL,
  commission_pct  numeric(5,2),
  score           numeric(8,2) NOT NULL,
  affiliate_url   text NOT NULL,
  source          text NOT NULL,
  status          text NOT NULL DEFAULT 'queued',  -- queued | sent | expired | failed
  created_at      timestamptz NOT NULL DEFAULT now(),
  sent_at         timestamptz
);
CREATE INDEX IF NOT EXISTS offers_product_time ON offers (product_key, created_at DESC);

-- Estado do coletor (ex.: rotação de categorias)
CREATE TABLE IF NOT EXISTS kv_state (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Histórico de execuções do coletor (alimenta o painel)
CREATE TABLE IF NOT EXISTS collect_cycles (
  id               bigserial PRIMARY KEY,
  started_at       timestamptz NOT NULL DEFAULT now(),
  finished_at      timestamptz,
  status           text NOT NULL DEFAULT 'running',  -- running | ok | error | session_expired
  queries          int,
  fetched          int,
  unique_products  int,
  candidates       int,
  skipped_cooldown int,
  published        int,
  error            text
);
ALTER TABLE offers ADD COLUMN IF NOT EXISTS cycle_id bigint REFERENCES collect_cycles(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS offers_cycle ON offers (cycle_id);

-- WhatsApp: grupos em que o número do bot participa (sincronizados pelo sender)
CREATE TABLE IF NOT EXISTS wa_groups (
  jid           text PRIMARY KEY,
  subject       text NOT NULL,
  participants  int,
  is_admin      boolean NOT NULL DEFAULT false,
  announce      boolean NOT NULL DEFAULT false,      -- "só admins enviam"
  enabled       boolean NOT NULL DEFAULT false,      -- recebe ofertas? (ligado pelo painel)
  updated_at    timestamptz NOT NULL DEFAULT now(),
  left_at       timestamptz                          -- bot saiu/foi removido
);

-- WhatsApp: cada envio de oferta para um grupo
CREATE TABLE IF NOT EXISTS wa_sends (
  id          bigserial PRIMARY KEY,
  offer_id    bigint NOT NULL REFERENCES offers(id) ON DELETE CASCADE,
  group_jid   text NOT NULL,
  status      text NOT NULL,                         -- sent | failed
  message_id  text,
  error       text,
  sent_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS wa_sends_offer ON wa_sends (offer_id, group_jid);
CREATE INDEX IF NOT EXISTS wa_sends_time ON wa_sends (sent_at DESC);
