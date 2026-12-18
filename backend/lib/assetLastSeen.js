/**
 * Asset "last seen": only set by Android / fixed-reader RFID APIs
 * (assets.rfid_last_seen_at). Creation and web location changes must not
 * populate last seen — use assets.created_at for created time instead.
 */

/** Last movement time for the asset row aliased `alias`. */
function lastMovedSql(alias = 'a') {
  return `(SELECT MAX(mh.moved_at) FROM movement_history mh WHERE mh.asset_id = ${alias}.id)`;
}

/** Last seen time for the asset row aliased `alias` (NULL until an RFID read). */
function lastSeenSql(alias = 'a') {
  return `${alias}.rfid_last_seen_at`;
}

module.exports = { lastMovedSql, lastSeenSql };
