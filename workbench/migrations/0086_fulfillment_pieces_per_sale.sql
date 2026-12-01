ALTER TABLE order_fulfillment_rules
  ADD COLUMN pieces_per_sale INTEGER NOT NULL DEFAULT 1 CHECK (pieces_per_sale >= 1);

UPDATE order_fulfillment_rules
SET pieces_per_sale = 2
WHERE code IN ('HUCYXYKL', 'HUC.YXYKL');
