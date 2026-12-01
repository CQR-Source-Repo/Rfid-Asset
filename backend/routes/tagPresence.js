const express = require('express');
const router = express.Router();
const db = require('../db');
const {
  ok,
  validationError,
  notFound,
  envelopeNotFound,
  envelopeErrorHandler,
} = require('../lib/apiEnvelope');
const { isoSql } = require('../lib/rfidTime');

/**
 * GET /api/tag-presence?readerId= — IN/OUT live status per EPC for one reader,
 * built from tag_events recorded in IN/OUT mode. The latest event per EPC decides
 * Inside (IN) or Outside (OUT); tags are sorted by last detection, newest first.
 */
router.get('/', async (req, res) => {
  const raw = req.query.readerId;
  if (raw === undefined || String(raw).trim() === '') throw validationError('Choose a reader.', 'readerId');
  const readerId = Number(String(raw).trim());
  if (!Number.isInteger(readerId) || readerId < 1) {
    throw validationError('readerId must be a number.', 'readerId');
  }

  const [[reader]] = await db.query('SELECT id, name FROM readers WHERE id = ?', [readerId]);
  if (!reader) throw notFound('Reader was not found.');

  const [rows] = await db.query(
    `SELECT epc, event_type, antenna_port, reader_name, in_count, out_count,
            ${isoSql('event_time')} AS last_detection
       FROM (
         SELECT epc, event_type, antenna_port, reader_name, event_time, id,
                ROW_NUMBER() OVER (PARTITION BY epc ORDER BY event_time DESC, id DESC) AS rn,
                SUM(event_type = 'IN')  OVER (PARTITION BY epc) AS in_count,
                SUM(event_type = 'OUT') OVER (PARTITION BY epc) AS out_count
           FROM tag_events
          WHERE reader_name = ? AND mode = 'IN/OUT' AND event_type IN ('IN', 'OUT')
       ) t
      WHERE rn = 1
      ORDER BY event_time DESC, id DESC`,
    [reader.name]
  );

  let inEvents = 0;
  let outEvents = 0;
  let inside = 0;
  const tags = rows.map((r) => {
    const inCount = Number(r.in_count) || 0;
    const outCount = Number(r.out_count) || 0;
    inEvents += inCount;
    outEvents += outCount;
    if (r.event_type === 'IN') inside += 1;
    return {
      epc: r.epc,
      lastEvent: r.event_type,
      status: r.event_type === 'IN' ? 'Inside' : 'Outside',
      antennaPort: r.antenna_port,
      lastDetection: r.last_detection,
      inCount,
      outCount,
      readerName: r.reader_name,
    };
  });

  ok(res, 'Success', {
    uniqueTags: tags.length,
    inEvents,
    outEvents,
    inside,
    outside: tags.length - inside,
    tags,
  });
});

router.use(envelopeNotFound);
router.use(envelopeErrorHandler);

module.exports = router;
