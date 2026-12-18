-- Backfill licenses if 034 ran without the UPDATE (safe to re-run)
UPDATE handheld_devices SET license_issued_at = COALESCE(created_at, NOW()) WHERE license_issued_at IS NULL;
UPDATE readers SET license_issued_at = COALESCE(created_at, NOW()) WHERE license_issued_at IS NULL;

-- Separate web vs handheld refresh sessions; track recent use for SESSION_EXISTS
ALTER TABLE refresh_tokens ADD COLUMN device_id INT NULL AFTER user_id;
ALTER TABLE refresh_tokens ADD COLUMN last_used_at DATETIME NULL AFTER expires_at;
UPDATE refresh_tokens SET last_used_at = COALESCE(created_at, NOW()) WHERE last_used_at IS NULL;

-- Invalidate web access JWTs immediately on force-login
ALTER TABLE users ADD COLUMN web_sessions_revoked_at DATETIME NULL;
