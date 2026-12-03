-- 007: cada código de cupom fica reservado para UM cliente por 24 h (grupos de clientes diferentes
-- não recebem os mesmos cupons). A reserva é feita pelo coletor, um cliente por vez.
CREATE TABLE coupon_claims (
  code       text PRIMARY KEY,
  client_id  bigint NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  claimed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX coupon_claims_client ON coupon_claims (client_id, claimed_at DESC);
