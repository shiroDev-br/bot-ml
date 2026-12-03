-- 003: lista de produtos do ML do cliente (ex.: "Lista Nazaré Ranch") entra na fila de ofertas,
-- mesmo sem desconto. O coletor lê a lista com a sessão do cliente a cada ciclo.
ALTER TABLE clients ADD COLUMN ml_list_name      text NOT NULL DEFAULT '';
ALTER TABLE clients ADD COLUMN ml_list_synced_at timestamptz;
ALTER TABLE clients ADD COLUMN ml_list_items     int;
ALTER TABLE clients ADD COLUMN ml_list_error     text;
