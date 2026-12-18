-- Site-wide license (singleton) + per-device license slots
-- asset_limit / max_handheld / max_fixed: NULL = unlimited
-- expires_at: NULL = no expiry (soft warn when past date)
-- license_issued_at NULL on device/reader = unlicensed (hard block for APIs)

CREATE TABLE IF NOT EXISTS site_license (
  id            INT PRIMARY KEY DEFAULT 1,
  asset_limit   INT DEFAULT NULL,
  max_handheld  INT DEFAULT NULL,
  max_fixed     INT DEFAULT NULL,
  expires_at    DATE DEFAULT NULL,
  updated_at    TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  updated_by    VARCHAR(120) DEFAULT NULL,
  CONSTRAINT chk_site_license_singleton CHECK (id = 1)
);

INSERT IGNORE INTO site_license (id, asset_limit, max_handheld, max_fixed, expires_at)
VALUES (1, NULL, NULL, NULL, NULL);

-- Handheld: issued slot when license_issued_at is set
ALTER TABLE handheld_devices
  ADD COLUMN license_issued_at DATETIME NULL DEFAULT NULL AFTER is_active;

-- Fixed readers: same slot model
ALTER TABLE readers
  ADD COLUMN license_issued_at DATETIME NULL DEFAULT NULL AFTER updated_at;

-- Existing devices/readers stay usable after upgrade (admin can revoke later)
UPDATE handheld_devices
  SET license_issued_at = COALESCE(created_at, NOW())
  WHERE license_issued_at IS NULL;

UPDATE readers
  SET license_issued_at = COALESCE(created_at, NOW())
  WHERE license_issued_at IS NULL;
