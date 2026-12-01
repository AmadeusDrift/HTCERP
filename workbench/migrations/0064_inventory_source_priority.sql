-- J1T is listed first. Its partial index serves that scan; JIT uses the existing
-- (generation,sku) primary key in SKU order without maintaining a second index entry.
CREATE INDEX inventory_source_rows_j1t ON inventory_source_rows(generation,sku) WHERE channel='J1T';
DROP INDEX inventory_source_rows_priority;
