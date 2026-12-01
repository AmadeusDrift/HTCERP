CREATE TABLE notification_infringement_scan_gaps (
  seller TEXT NOT NULL,
  start_ms INTEGER NOT NULL,
  end_ms INTEGER NOT NULL,
  severity TEXT NOT NULL,
  reported INTEGER NOT NULL,
  received INTEGER NOT NULL,
  observed_at TEXT NOT NULL,
  PRIMARY KEY(seller,start_ms,end_ms,severity)
);
