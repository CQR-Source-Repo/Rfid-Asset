/** Movement note recorded when an RFID tag is assigned or changed. */
const RFID_TAG_MOVEMENT_NOTE = 'RFID tagged';

function normalizeRfidTag(value) {
  if (value == null || value === '') return '';
  return String(value).trim();
}

/** Any non-empty RFID value is accepted (no fixed length / hex rule). */
function isValidRfidTag(value) {
  return normalizeRfidTag(value).length > 0;
}

const RFID_TAG_LENGTH_ERROR = 'RFID tag is invalid';

/** Optional RFID: no length or character-set restriction. */
function validateOptionalRfidTag(_value, _errors) {
  return true;
}

/** True when the new tag is non-empty and different from the previous value. */
function shouldLogRfidTagMovement(previousTag, nextTag) {
  const next = normalizeRfidTag(nextTag);
  if (!next) return false;
  return normalizeRfidTag(previousTag) !== next;
}

/** movedAtMs: epoch milliseconds of the movement; defaults to now. */
async function insertRfidTagMovement(executor, assetId, locationId, movedAtMs = null) {
  if (!assetId || !locationId) return;
  await executor.query(
    `INSERT INTO movement_history (asset_id, from_location_id, to_location_id, notes, moved_at)
     VALUES (?, ?, ?, ?, COALESCE(FROM_UNIXTIME(? / 1000), CURRENT_TIMESTAMP))`,
    [assetId, locationId, locationId, RFID_TAG_MOVEMENT_NOTE, movedAtMs]
  );
}

module.exports = {
  RFID_TAG_MOVEMENT_NOTE,
  RFID_TAG_LENGTH_ERROR,
  normalizeRfidTag,
  isValidRfidTag,
  validateOptionalRfidTag,
  shouldLogRfidTagMovement,
  insertRfidTagMovement,
};
