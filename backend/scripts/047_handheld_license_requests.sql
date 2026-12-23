ALTER TABLE handheld_devices
  ADD COLUMN device_uid VARCHAR(128) NULL DEFAULT NULL AFTER platform;

ALTER TABLE handheld_devices
  ADD COLUMN license_expires_at DATE NULL DEFAULT NULL AFTER license_issued_at;

ALTER TABLE handheld_devices
  ADD UNIQUE KEY uq_handheld_device_uid (device_uid);

CREATE TABLE IF NOT EXISTS handheld_license_requests (
  id INT AUTO_INCREMENT PRIMARY KEY,
  handheld_id INT NOT NULL,
  device_name VARCHAR(255) NOT NULL,
  device_uid VARCHAR(128) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'pending',
  expires_at DATE NULL,
  requested_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reviewed_at DATETIME NULL,
  reviewed_by VARCHAR(100) NULL,
  KEY idx_hlr_status (status),
  KEY idx_hlr_handheld (handheld_id),
  CONSTRAINT fk_hlr_handheld FOREIGN KEY (handheld_id) REFERENCES handheld_devices(id) ON DELETE CASCADE
);
