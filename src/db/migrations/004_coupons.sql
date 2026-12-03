-- 004: cupons de desconto do ML postados periodicamente nos grupos (opcional por cliente).
CREATE TABLE coupons (
  campaign_id    text PRIMARY KEY,
  title          text NOT NULL,
  subtitle       text,
  min_amount     text,
  cap_amount     text,
  expires_text   text,
  expires_at     timestamptz,
  starts_at      timestamptz,
  image_url      text,
  store_specific boolean NOT NULL DEFAULT false,  -- "Em produtos de <loja>"
  follower_only  boolean NOT NULL DEFAULT false,  -- exige seguir a loja
  first_seen_at  timestamptz NOT NULL DEFAULT now(),
  last_seen_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX coupons_seen ON coupons (last_seen_at DESC);

CREATE TABLE coupon_posts (
  id          bigserial PRIMARY KEY,
  client_id   bigint NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  number_id   bigint NOT NULL REFERENCES wa_numbers(id) ON DELETE CASCADE,
  campaign_id text NOT NULL,
  group_jid   text NOT NULL,
  ok          boolean NOT NULL,
  error       text,
  sent_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX coupon_posts_number ON coupon_posts (number_id, sent_at DESC);
CREATE INDEX coupon_posts_client ON coupon_posts (client_id, campaign_id, sent_at DESC);

ALTER TABLE clients ADD COLUMN coupons_enabled     boolean NOT NULL DEFAULT false;
ALTER TABLE clients ADD COLUMN coupon_interval_min int NOT NULL DEFAULT 60 CHECK (coupon_interval_min BETWEEN 15 AND 1440);
