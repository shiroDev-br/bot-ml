-- 008: cada código é validado no próprio ML (POST /cupons/api/input-code) antes de ir para o grupo.
-- Muitos códigos do Promobit já esgotaram ("O cupom esgotou") e continuam listados lá.
ALTER TABLE coupon_codes ADD COLUMN campaign_id   text;        -- campanha do cupom no ML (lista de produtos)
ALTER TABLE coupon_codes ADD COLUMN ml_status     text;        -- valid | sold_out | invalid | unavailable | error
ALTER TABLE coupon_codes ADD COLUMN ml_message    text;
ALTER TABLE coupon_codes ADD COLUMN ml_checked_at timestamptz;
DELETE FROM coupon_claims;
DELETE FROM coupon_products;
