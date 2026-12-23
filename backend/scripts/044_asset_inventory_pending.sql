ALTER TABLE assets
  MODIFY COLUMN asset_inventory_status
    ENUM('in_inventory','missing','not_in_inventory','pending')
    NOT NULL DEFAULT 'pending'
    COMMENT 'pending=created on web, waiting for reader scan; in_inventory=confirmed by scan; missing=not located; not_in_inventory=excluded from cycle count';
