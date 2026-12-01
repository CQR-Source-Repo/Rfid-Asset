/**
 * Asset "last seen": the latest of its last movement and its last RFID read.
 * Fixed-reader reads at the asset's current location only update
 * assets.rfid_last_seen_at, so movements alone would miss them.
 */

/** Last movement time for the asset row aliased `alias`. */
function lastMovedSql(alias = 'a') {
  return `(SELECT MAX(mh.moved_at) FROM movement_history mh WHERE mh.asset_id = ${alias}.id)`;
}

/** Last seen time for the asset row aliased `alias` (NULL when never moved or read). */
function lastSeenSql(alias = 'a') {
  const moved = lastMovedSql(alias);
  const read = `${alias}.rfid_last_seen_at`;
  return `COALESCE(GREATEST(${moved}, ${read}), ${moved}, ${read})`;
}

module.exports = { lastMovedSql, lastSeenSql };
