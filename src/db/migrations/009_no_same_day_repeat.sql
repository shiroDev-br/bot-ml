-- 009: "não repetir o mesmo produto no mesmo dia" (por cliente). Bloqueia por produto, anúncio
-- ou título igual, sem a exceção de queda de preço do cooldown normal. Ligado para o Nazaré Ranch.
ALTER TABLE clients ADD COLUMN no_same_day_repeat boolean NOT NULL DEFAULT false;
UPDATE clients SET no_same_day_repeat = true WHERE ml_list_name ILIKE '%nazar%' OR name ILIKE '%nazar%';
