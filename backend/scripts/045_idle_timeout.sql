ALTER TABLE site_branding
  ADD COLUMN idle_timeout_minutes INT NOT NULL DEFAULT 15
  COMMENT 'Minutes of no screen activity before the web app signs the user out. 0 disables idle logout.';
