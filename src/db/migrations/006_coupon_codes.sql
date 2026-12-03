-- 006: cupons COM CÓDIGO (digitado no carrinho), vindos do Promobit. Substitui os cupons de "Aplicar"
-- da página do ML, que são personalizados por conta e não funcionavam para quem está no grupo.
DROP TABLE coupons;
DELETE FROM coupon_products;

CREATE TABLE coupon_codes (
  code          text PRIMARY KEY,
  title         text NOT NULL,
  discount      text,            -- "10% OFF", "R$ 30 OFF"
  discount_on   text,            -- "produtos Mercado Livre", "Pet Shop"
  instructions  text,
  valid_until   timestamptz,
  published_at  timestamptz,
  source_url    text,            -- redirecionamento do Promobit
  ml_url        text,            -- página do ML onde o cupom vale (resolvida seguindo o redirecionamento)
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX coupon_codes_seen ON coupon_codes (last_seen_at DESC);
