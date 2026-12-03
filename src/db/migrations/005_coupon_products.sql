-- 005: produtos onde cada cupom vale, com o link de afiliado DO CLIENTE (preparados pelo coletor).
ALTER TABLE coupons ADD COLUMN listing_url text;  -- "Conferir" (só vem em cupom ativado); senão usa _Container_<id>

CREATE TABLE coupon_products (
  client_id   bigint NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  campaign_id text NOT NULL,
  products    jsonb NOT NULL,            -- [{title, price, shortUrl}] (vazio = cupom sem produtos achados)
  prepared_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (client_id, campaign_id)
);
