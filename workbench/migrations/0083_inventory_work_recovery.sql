CREATE INDEX inventory_auto_device_recent ON inventory_automatic_jobs(device_id,scope_json,created_at DESC);
CREATE INDEX inventory_replenishment_state_lease ON inventory_replenishment_jobs(state,lease_until);
ALTER TABLE inventory_delta_cursors ADD COLUMN page_generation TEXT;
ALTER TABLE inventory_delta_cursors ADD COLUMN page_through INTEGER;
ALTER TABLE inventory_delta_cursors ADD COLUMN page_token TEXT;
ALTER TABLE inventory_delta_cursors ADD COLUMN page_count INTEGER NOT NULL DEFAULT 0;
