INSERT INTO order_fulfillment_rules (code, factory, craft, pod, excluded)
VALUES ('HUC.DKH', '高璐工厂', 'UV', 1, 0)
ON CONFLICT(code) DO UPDATE SET
  factory = excluded.factory,
  craft = excluded.craft,
  pod = excluded.pod,
  excluded = excluded.excluded;

UPDATE order_fulfillment_rules
SET pod = 1
WHERE factory = '高璐工厂' AND craft = 'UV' AND excluded = 0 AND pod = 0;

CREATE TRIGGER IF NOT EXISTS gaolu_uv_badianban_on_insert
AFTER INSERT ON order_fulfillment_rules
WHEN NEW.factory = '高璐工厂' AND NEW.craft = 'UV' AND NEW.excluded = 0 AND NEW.pod = 0
BEGIN
  UPDATE order_fulfillment_rules SET pod = 1 WHERE code = NEW.code;
END;

CREATE TRIGGER IF NOT EXISTS gaolu_uv_badianban_on_update
AFTER UPDATE OF factory, craft, pod, excluded ON order_fulfillment_rules
WHEN NEW.factory = '高璐工厂' AND NEW.craft = 'UV' AND NEW.excluded = 0 AND NEW.pod = 0
BEGIN
  UPDATE order_fulfillment_rules SET pod = 1 WHERE code = NEW.code;
END;
