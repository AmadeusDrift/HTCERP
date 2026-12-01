-- Flex dates stay on the import ledger. Weekend factory dates belong to the entire Transfer ID.
-- An explicit NULL confirms that the order uses the usual merged group.
CREATE TABLE pack_factory_order_days (
  scope_key TEXT NOT NULL,
  transfer_id TEXT NOT NULL,
  factory_order_date TEXT CHECK (factory_order_date IS NULL OR
    COALESCE(date(factory_order_date, '+0 days') = factory_order_date
      AND strftime('%w', factory_order_date) IN ('0', '6'), 0)),
  PRIMARY KEY (scope_key, transfer_id)
);

ALTER TABLE fulfillment_exports ADD COLUMN factory_order_date TEXT;
CREATE INDEX fulfillment_dispatch_by_transfer ON fulfillment_dispatch_orders(scope_key, transfer_id);
