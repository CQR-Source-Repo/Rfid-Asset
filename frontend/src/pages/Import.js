import React, { useEffect, useMemo, useState } from 'react';
import XLSX from 'xlsx-js-style';
import api, { getTagTypes, getVendors } from '../api';
import { toastApiFailure } from '../apiErrorHandling';
import { useToast } from '../Toast';

const RFID_DUP_FILE_MSG = 'Duplicate RFID tag in import file';
const ASSET_CODE_DUP_FILE_MSG = 'Duplicate Asset ID / Asset Serial in import file';

function normalizeHeader(h) {
  return String(h).toLowerCase().replace(/\s+/g, '');
}

/** Preview renders at most this many rows; import still processes every row. */
const PREVIEW_RENDER_LIMIT = 500;

/**
 * Shrink the sheet's declared range to the cells that actually exist.
 * Excel often declares ranges like A1:Z1048576 when whole columns are formatted, and
 * converting that range row-by-row freezes the browser tab.
 */
function trimSheetToUsedRange(ws) {
  let maxR = -1;
  let maxC = -1;
  Object.keys(ws).forEach((key) => {
    if (key[0] === '!') return;
    const cell = ws[key];
    if (!cell || cell.v === undefined || cell.v === null || cell.v === '') return;
    const { r, c } = XLSX.utils.decode_cell(key);
    if (r > maxR) maxR = r;
    if (c > maxC) maxC = c;
  });
  if (maxR < 0) return false;
  ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: maxR, c: maxC } });
  return true;
}

function appendImportPreviewError(row, message) {
  if (!row._errors) row._errors = [];
  if (!row._errors.includes(message)) row._errors.push(message);
  row._status = 'error';
}

/** Duplicates across preview batches (backend only checks within each batch). */
/** Row cannot be imported (validation / duplicate errors). */
function isImportPreviewErrorRow(row) {
  if (!row) return true;
  if (row._status === 'error') return true;
  return Array.isArray(row._errors) && row._errors.length > 0;
}

/** Row is eligible for execute (insert or update, no errors). */
function isImportPreviewImportableRow(row) {
  if (!row || isImportPreviewErrorRow(row)) return false;
  return row._status === 'insert' || row._status === 'update';
}

function markImportFileDuplicates(rows) {
  const rfidSeen = new Map();
  const codeSeen = new Map();
  rows.forEach((row, index) => {
    const code = row.asset_code != null ? String(row.asset_code).trim().toLowerCase() : '';
    if (code) {
      if (codeSeen.has(code)) {
        appendImportPreviewError(row, ASSET_CODE_DUP_FILE_MSG);
        appendImportPreviewError(rows[codeSeen.get(code)], ASSET_CODE_DUP_FILE_MSG);
      } else {
        codeSeen.set(code, index);
      }
    }
    const rfid = row.rfid_tag != null ? String(row.rfid_tag).trim() : '';
    if (rfid.length === 24) {
      if (rfidSeen.has(rfid)) {
        appendImportPreviewError(row, RFID_DUP_FILE_MSG);
        appendImportPreviewError(rows[rfidSeen.get(rfid)], RFID_DUP_FILE_MSG);
      } else {
        rfidSeen.set(rfid, index);
      }
    }
  });
}

const SAMPLE_CONFIG = {
  assets: {
    headers: [
      { label: 'Asset ID / Asset Serial', required: true },
      { label: 'Asset Name', required: true },
      { label: 'RFID', required: false },
      { label: 'Asset Type', required: true },
      { label: 'Tag Type', required: false },
      { label: 'Vendor', required: false },
      { label: 'Location', required: true },
      { label: 'Status', required: false },
      { label: 'Description', required: false },
      { label: 'Attribute1', required: false },
      { label: 'Attribute2', required: false },
    ],
    exampleRow: ['SN-10001', 'Office Laptop 01', '', 'Laptop', 'RFID', 'Acme Supplies', 'Main Warehouse', 'active', 'Sample row', 'Value 1', 'Value 2'],
  },
  'asset-types': {
    headers: [
      { label: 'Asset Type', required: true },
      { label: 'Parent Asset Type', required: false },
      { label: 'Description', required: false },
      { label: 'Warranty', required: false },
      { label: 'Brand', required: false },
    ],
    // List cells: comma-separated options, and optional default after | (e.g. yes,no | yes).
    exampleRow: ['Laptop', 'IT Equipment', 'Company laptops', 'yes,no | yes', 'Dell,HP,Lenovo | Dell'],
  },
  locations: {
    headers: [
      { label: 'Location', required: true },
      { label: 'Parent Location', required: false },
      { label: 'Description', required: false },
    ],
    exampleRow: ['Main Warehouse', 'Head Office', 'Primary storage'],
  },
};

function styleSampleHeaderRow(ws, headers) {
  headers.forEach((h, col) => {
    const addr = XLSX.utils.encode_cell({ r: 0, c: col });
    if (!ws[addr]) return;
    ws[addr].s = {
      font: {
        bold: true,
        color: { rgb: h.required ? 'FF0000' : '000000' },
      },
      alignment: { vertical: 'center', horizontal: 'center' },
    };
  });
  ws['!cols'] = headers.map((h) => ({ wch: Math.max(h.label.length + 2, 14) }));
}

function downloadSample(type) {
  const config = SAMPLE_CONFIG[type];
  if (!config) return;
  const headerLabels = config.headers.map((h) => h.label);
  const ws = XLSX.utils.aoa_to_sheet([headerLabels, config.exampleRow || headerLabels.map(() => '')]);
  styleSampleHeaderRow(ws, config.headers);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
  XLSX.writeFile(wb, `sample-${type}.xlsx`);
}

const IMPORT_BATCH_SIZE = 500;
/** Hard cap for one spreadsheet upload. */
const IMPORT_MAX_ROWS = 100000;

function uniqueImportNames(list) {
  return [...new Set((list || []).map((n) => String(n || '').trim()).filter(Boolean))];
}

async function postImportRowBatches(url, rows, onBatch) {
  const totalBatches = Math.ceil(rows.length / IMPORT_BATCH_SIZE) || 1;
  const results = [];
  for (let i = 0; i < rows.length; i += IMPORT_BATCH_SIZE) {
    const batchIndex = Math.floor(i / IMPORT_BATCH_SIZE) + 1;
    if (onBatch) onBatch(batchIndex, totalBatches);
    const chunk = rows.slice(i, i + IMPORT_BATCH_SIZE);
    const res = await api.post(url, { rows: chunk });
    results.push(res.data || {});
  }
  return results;
}

const STATUS_BG = { insert: '#c6f6d5', update: '#dbeafe', error: '#fff5f5', skipped: '#e2e8f0' };
const STATUS_COLOR = { insert: '#276749', update: '#1a56db', error: '#9b2c2c', skipped: '#555' };

function StatusBadge({ status }) {
  return (
    <span style={{ background: STATUS_BG[status] || '#e2e8f0', color: STATUS_COLOR[status] || '#555', padding: '2px 8px', borderRadius: 10, fontSize: 11, fontWeight: 600, textTransform: 'uppercase' }}>
      {status}
    </span>
  );
}

// ── Smart Fix Dialog ───────────────────────────────────────────
function SmartFixDialog({
  missingTypes,
  missingParents,
  missingLocations,
  missingTagTypes,
  missingVendors,
  attributeCols,
  onSmartFix,
  onIgnore,
  onAbort,
}) {
  const columns = [
    { label: 'Asset Types', items: missingTypes || [] },
    { label: 'Parent Asset Types', items: missingParents || [] },
    { label: 'Locations', items: missingLocations || [] },
    { label: 'Tag Types', items: missingTagTypes || [] },
    { label: 'Vendors', items: missingVendors || [] },
    { label: 'Attributes', items: attributeCols || [] },
  ].filter((c) => c.items.length > 0);
  const totalMissing =
    (missingTypes?.length || 0) +
    (missingParents?.length || 0) +
    (missingLocations?.length || 0) +
    (missingTagTypes?.length || 0) +
    (missingVendors?.length || 0);
  const colCount = Math.max(columns.length, 1);
  const createLabels = columns
    .filter((c) => c.label !== 'Attributes')
    .map((c) => c.label)
    .join(', ');
  return (
    <div className="modal-overlay" style={{ zIndex: 300 }}>
      <div style={{ background: '#fff', borderRadius: 8, width: 900, maxWidth: '95vw', boxShadow: '0 4px 24px rgba(0,0,0,0.18)', overflow: 'hidden' }}>
        <div style={{ background: '#f7f8fc', padding: '10px 16px', borderBottom: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontSize: 13, fontWeight: 600 }}>
            {totalMissing} master record(s) not in the system — Smart Fix can create them automatically
          </span>
          <button onClick={onAbort} style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 16, color: '#888' }}>×</button>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: `repeat(${colCount}, 1fr)`, borderBottom: '1px solid #e2e8f0' }}>
          {columns.map(({ label, items }) => (
            <div key={label} style={{ borderRight: '1px solid #e2e8f0' }}>
              <div style={{ fontWeight: 600, fontSize: 13, padding: '8px 12px', borderBottom: '1px solid #e2e8f0', background: '#fafafa' }}>{label}</div>
              <div style={{ minHeight: 200, maxHeight: 260, overflowY: 'auto' }}>
                {items.map((item, i) => (
                  <div key={i} style={{ padding: '6px 12px', fontSize: 13, background: i === 0 ? '#fffde7' : 'inherit', borderBottom: '1px solid #f7f8fc' }}>{item}</div>
                ))}
              </div>
            </div>
          ))}
        </div>
        <div style={{ padding: '12px 16px' }}>
          <div style={{ fontSize: 12, color: '#666', marginBottom: 12 }}>
            * Smart Fix will create missing {createLabels || 'master records'}
            {attributeCols?.length ? ' and attribute definitions' : ''}
          </div>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button className="btn btn-primary btn-sm" onClick={onSmartFix}>Smart Fix</button>
            <button className="btn btn-secondary btn-sm" onClick={onIgnore}>Ignore</button>
            <button className="btn btn-secondary btn-sm" onClick={onAbort}>Abort</button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Ensure each CSV column is assigned to at most one system field. */
function normalizeSystemFieldMapping(mapping, fields, columns) {
  const columnSet = new Set(columns);
  const usedColumns = new Set();
  const next = {};

  fields.forEach((f) => {
    const col = mapping[f.key];
    if (!col || !columnSet.has(col) || usedColumns.has(col)) {
      next[f.key] = '';
      return;
    }
    usedColumns.add(col);
    next[f.key] = col;
  });

  return next;
}

function applySystemFieldMapping(mapping, fields, fieldKey, csvColumn) {
  const next = { ...mapping, [fieldKey]: csvColumn || '' };
  if (csvColumn) {
    fields.forEach((f) => {
      if (f.key !== fieldKey && next[f.key] === csvColumn) {
        next[f.key] = '';
      }
    });
  }
  return next;
}

function csvColumnOptionsForField(fieldKey, columns, mapping, fields) {
  return columns.filter((c) => !fields.some((f) => f.key !== fieldKey && mapping[f.key] === c));
}

// ── Field Mapper ───────────────────────────────────────────────
function FieldMapper({ fields, columns, mapping, attrMapping, attrTypes, onMappingChange, onAttrMappingChange, onAttrTypeChange }) {
  const mappedCols = Object.values(mapping).filter(Boolean);
  const unmappedCols = columns.filter(c => !mappedCols.includes(c));

  const handleSystemMapping = (fieldKey, csvColumn) => {
    onMappingChange(applySystemFieldMapping(mapping, fields, fieldKey, csvColumn));
  };

  return (
    <div style={{ background: '#fff', borderRadius: 8, padding: 20, boxShadow: '0 1px 4px rgba(0,0,0,0.08)', marginBottom: 20 }}>
      <div className="import-field-mapper">
        <div style={{ fontWeight: 600, fontSize: 13, color: '#333' }}>CSV Keys</div>
        <div style={{ fontWeight: 600, fontSize: 13, color: '#333' }}>System Keys</div>
        <div />

        {fields.map(f => (
          <React.Fragment key={f.key}>
            <label style={{ fontSize: 13, fontWeight: 500, color: '#555' }}>
              {f.label}{f.required && <span style={{ color: '#e53e3e' }}> *</span>}
            </label>
            <select
              value={mapping[f.key] || ''}
              onChange={e => handleSystemMapping(f.key, e.target.value)}
              style={{ padding: '6px 10px', border: '1px solid #d1d5db', borderRadius: 6, fontSize: 13 }}
            >
              <option value="">-Select-</option>
              {csvColumnOptionsForField(f.key, columns, mapping, fields).map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
            <div />
          </React.Fragment>
        ))}

        {unmappedCols.map(col => (
          <React.Fragment key={col}>
            <label style={{ fontSize: 13, fontWeight: 500, color: '#7c8cf8' }}>{col}</label>
            <select
              value={attrMapping[col] || 'attribute'}
              onChange={e => onAttrMappingChange({ ...attrMapping, [col]: e.target.value })}
              style={{ padding: '6px 10px', border: '1px solid #d1d5db', borderRadius: 6, fontSize: 13 }}
            >
              <option value="attribute">Attribute</option>
              <option value="skip">-Skip-</option>
            </select>
            {(attrMapping[col] || 'attribute') === 'attribute' ? (
              <select
                value={attrTypes[col] || 'string'}
                onChange={e => onAttrTypeChange({ ...attrTypes, [col]: e.target.value })}
                style={{ padding: '6px 10px', border: '1px solid #d1d5db', borderRadius: 6, fontSize: 13 }}
              >
                <option value="string">String</option>
                <option value="double">Double</option>
                <option value="date">Date</option>
                <option value="list">List</option>
              </select>
            ) : <div />}
          </React.Fragment>
        ))}
      </div>
    </div>
  );
}

function PreviewStatusLegend({ rows }) {
  const counts = { insert: 0, update: 0, error: 0, skipped: 0 };
  rows.forEach((r) => {
    if (isImportPreviewErrorRow(r)) {
      counts.error++;
      return;
    }
    if (counts[r._status] !== undefined) counts[r._status]++;
  });

  return (
    <div className="import-preview-legend">
      <span><span className="import-preview-legend-swatch import-preview-legend-swatch--all" />All ({rows.length})</span>
      <span><span className="import-preview-legend-swatch import-preview-legend-swatch--insert" />Insert ({counts.insert})</span>
      <span><span className="import-preview-legend-swatch import-preview-legend-swatch--update" />Update ({counts.update})</span>
      <span><span className="import-preview-legend-swatch import-preview-legend-swatch--error" />Error ({counts.error})</span>
    </div>
  );
}

// ── Preview Table (scrollable body — footer/actions stay fixed below) ──
function PreviewTable({ rows, columns, attrCols, fieldLabels }) {
  const labelFor = (key) => fieldLabels?.[key] || key;
  const [showAll, setShowAll] = useState(false);
  const visibleRows = useMemo(() => {
    if (showAll || rows.length <= PREVIEW_RENDER_LIMIT) return rows;
    // Error rows first so problems stay visible when the list is truncated.
    const errors = rows.filter(isImportPreviewErrorRow);
    const rest = rows.filter((r) => !isImportPreviewErrorRow(r));
    return [...errors, ...rest].slice(0, PREVIEW_RENDER_LIMIT);
  }, [rows, showAll]);
  const hidden = rows.length - visibleRows.length;

  return (
    <>
    {hidden > 0 && (
      <div className="import-preview-truncated">
        Showing {visibleRows.length} of {rows.length} rows (errors first). All rows will be imported.
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowAll(true)}>
          Show all rows
        </button>
      </div>
    )}
    <table className="import-preview-table">
      <thead>
        <tr>
          <th style={{ width: 80 }}>Status</th>
          {columns.map((c) => <th key={c}>{labelFor(c)}</th>)}
          {attrCols.map((c) => <th key={c}>{c}</th>)}
          <th>Notes</th>
        </tr>
      </thead>
      <tbody>
        {visibleRows.map((row, i) => (
          <tr key={i} style={{ background: STATUS_BG[row._status] || 'inherit' }}>
            <td><StatusBadge status={row._status} /></td>
            {columns.map((c) => <td key={c} style={{ fontSize: 13 }}>{row[c] ?? ''}</td>)}
            {attrCols.map((c) => <td key={c} style={{ fontSize: 13 }}>{row.attributes?.[c] || ''}</td>)}
            <td style={{ fontSize: 12 }}>
              {(row._errors || []).length > 0 && <div style={{ color: '#e53e3e' }}>{row._errors.join('; ')}</div>}
              {(row._notes || []).length > 0 && <div style={{ color: '#b45309' }}>{row._notes.join('; ')}</div>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
    </>
  );
}

// ── Import Wizard ──────────────────────────────────────────────
function ImportWizard({ title, fields, endpoint }) {
  const { showToast } = useToast();
  const [step, setStep] = useState(1);
  const [columns, setColumns] = useState([]);
  const [rawRows, setRawRows] = useState([]);
  const [mapping, setMapping] = useState({});
  const [attrMapping, setAttrMapping] = useState({});
  const [attrTypes, setAttrTypes] = useState({});
  const [preview, setPreview] = useState([]);
  const [attrCols, setAttrCols] = useState([]);
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [fileName, setFileName] = useState('');
  const [smartFixDialog, setSmartFixDialog] = useState(null);
  const [importProgress, setImportProgress] = useState(null);
  const [tagTypes, setTagTypes] = useState([]);
  const [vendors, setVendors] = useState([]);
  const [parsing, setParsing] = useState(false);

  const fieldLabels = Object.fromEntries(fields.map((f) => [f.key, f.label]));

  useEffect(() => {
    if (endpoint !== 'assets') return;
    Promise.all([getTagTypes(), getVendors()])
      .then(([tt, vv]) => {
        setTagTypes(tt.data || []);
        setVendors(vv.data || []);
      })
      .catch((e) => toastApiFailure(e, 'Import · Masters'));
  }, [endpoint]);

  const loadSaved = (headers) => {
    try {
      const saved = JSON.parse(localStorage.getItem(`import_mapping_${endpoint}`) || '{}');
      const auto = {};
      fields.forEach(f => {
        if (saved.mapping?.[f.key] && headers.includes(saved.mapping[f.key])) {
          auto[f.key] = saved.mapping[f.key];
        } else {
          const labels = [f.label, ...(f.aliases || [])].map(normalizeHeader);
          const match = headers.find(h => labels.includes(normalizeHeader(h)));
          if (match) auto[f.key] = match;
        }
      });
      const normalizedAuto = normalizeSystemFieldMapping(auto, fields, headers);
      const savedAttrTypes = {};
      const savedAttrMapping = {};
      headers.forEach(h => {
        if (saved.attrTypes?.[h]) savedAttrTypes[h] = saved.attrTypes[h];
        if (saved.attrMapping?.[h]) savedAttrMapping[h] = saved.attrMapping[h];
      });
      return { auto: normalizedAuto, savedAttrTypes, savedAttrMapping };
    } catch { return { auto: {}, savedAttrTypes: {}, savedAttrMapping: {} }; }
  };

  const saveMapping = (m, at, am) => {
    try { localStorage.setItem(`import_mapping_${endpoint}`, JSON.stringify({ mapping: m, attrTypes: at, attrMapping: am })); } catch {}
  };

  const reset = () => {
    setStep(1); setColumns([]); setRawRows([]); setMapping({});
    setAttrMapping({}); setAttrTypes({}); setPreview([]); setAttrCols([]);
    setResult(null); setFileName(''); setSmartFixDialog(null);
  };

  const handleFile = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    setFileName(file.name);
    setParsing(true);
    const reader = new FileReader();
    reader.onerror = () => {
      setParsing(false);
      showToast('Could not read the file', 'error');
    };
    reader.onload = (evt) => {
      // Let the "Reading file…" state paint before the synchronous parse.
      setTimeout(() => {
        try {
          const wb = XLSX.read(new Uint8Array(evt.target.result), { type: 'array', cellStyles: false, cellHTML: false });
          const ws = wb.Sheets[wb.SheetNames[0]];
          if (!ws || !trimSheetToUsedRange(ws)) {
            showToast('The file has no data', 'warning');
            return;
          }
          const data = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', blankrows: false });
          if (data.length < 1) return;
          const headerRow = data[0].map((h) => String(h).trim());
          const headers = headerRow.filter(Boolean);
          const headerIdx = headers.map((h) => headerRow.indexOf(h));
          const rows = [];
          for (let r = 1; r < data.length; r++) {
            const line = data[r];
            if (!line.some((c) => c !== '' && c != null)) continue;
            const obj = {};
            headers.forEach((h, i) => {
              const v = line[headerIdx[i]];
              obj[h] = v === undefined || v === null ? '' : String(v).trim();
            });
            rows.push(obj);
          }
          if (rows.length > IMPORT_MAX_ROWS) {
            showToast(
              `This file has ${rows.length.toLocaleString('en-IN')} rows. Import supports up to ${IMPORT_MAX_ROWS.toLocaleString('en-IN')} rows (1 lakh). Split the file and try again.`,
              'error'
            );
            return;
          }
          setColumns(headers);
          setRawRows(rows);
          const { auto, savedAttrTypes, savedAttrMapping } = loadSaved(headers);
          setMapping(auto);
          setAttrTypes(savedAttrTypes);
          setAttrMapping(savedAttrMapping);
          setStep(2);
        } catch (err) {
          showToast(`Could not read the file: ${err.message || err}`, 'error');
        } finally {
          setParsing(false);
        }
      }, 30);
    };
    reader.readAsArrayBuffer(file);
    e.target.value = '';
  };

  const buildMappedRows = () => {
    const mappedCols = Object.values(mapping).filter(Boolean);
    const unmapped = columns.filter(c => !mappedCols.includes(c) && (attrMapping[c] || 'attribute') === 'attribute');
    const mapped = rawRows.map(row => {
      const obj = {};
      fields.forEach(f => {
        if (!mapping[f.key]) return;
        const raw = row[mapping[f.key]];
        obj[f.key] = raw == null || raw === '' ? '' : String(raw).trim();
      });
      if (unmapped.length) {
        obj.attributes = {};
        obj.attrTypes = {};
        unmapped.forEach(c => { obj.attributes[c] = row[c] || ''; obj.attrTypes[c] = attrTypes[c] || 'string'; });
      }
      return obj;
    });
    return { unmapped, mapped };
  };

  const beginBusy = (message) => {
    setLoading(true);
    setImportProgress(message);
  };

  const endBusy = () => {
    setLoading(false);
    setImportProgress(null);
  };

  const normalizePreviewPayload = (data) => {
    if (Array.isArray(data)) return { rows: data, missingParents: [] };
    return {
      rows: Array.isArray(data?.rows) ? data.rows : [],
      missingParents: data?.missingParents || [],
    };
  };

  const applyPreviewRows = (rows, unmapped) => {
    setPreview(rows);
    setAttrCols(unmapped || []);
    setStep(3);
  };

  const runPreview = async (mapped, unmapped) => {
    try {
      if (endpoint === 'assets') {
        setImportProgress('Loading masters…');
        const [tt, vv] = await Promise.all([getTagTypes(), getVendors()]);
        setTagTypes(tt.data || []);
        setVendors(vv.data || []);
      }
      const combined = [];
      const totalBatches = Math.ceil(mapped.length / IMPORT_BATCH_SIZE) || 1;
      for (let i = 0; i < mapped.length; i += IMPORT_BATCH_SIZE) {
        const batchIndex = Math.floor(i / IMPORT_BATCH_SIZE) + 1;
        setImportProgress(
          totalBatches > 1
            ? `Building preview · batch ${batchIndex} of ${totalBatches}…`
            : 'Building preview…'
        );
        const chunk = mapped.slice(i, i + IMPORT_BATCH_SIZE);
        const res = await api.post(`/import/${endpoint}/preview`, { rows: chunk });
        const { rows } = normalizePreviewPayload(res.data);
        combined.push(...rows);
      }
      if (endpoint === 'assets') markImportFileDuplicates(combined);
      applyPreviewRows(combined, unmapped);
      return { missingParents: [] };
    } catch (e) {
      toastApiFailure(e, 'Import · Preview');
      return { missingParents: [] };
    }
  };

  const handlePreviewClick = async () => {
    saveMapping(mapping, attrTypes, attrMapping);
    const missingRequired = fields.filter((f) => f.required && !mapping[f.key]);
    if (missingRequired.length) {
      toastApiFailure(
        { response: { data: { message: `Map required fields: ${missingRequired.map((f) => f.label).join(', ')}` } } },
        'Import · Map fields'
      );
      return;
    }
    if (endpoint !== 'assets' && endpoint !== 'asset-types') {
      beginBusy('Building preview…');
      const { mapped, unmapped } = buildMappedRows();
      await runPreview(mapped, unmapped);
      endBusy();
      return;
    }
    const { unmapped, mapped } = buildMappedRows();
    try {
      if (endpoint === 'asset-types') {
        // Single round-trip: preview also returns missingParents for Smart Fix.
        beginBusy('Building preview…');
        const combined = [];
        let missingParents = [];
        const totalBatches = Math.ceil(mapped.length / IMPORT_BATCH_SIZE) || 1;
        for (let i = 0; i < mapped.length; i += IMPORT_BATCH_SIZE) {
          const batchIndex = Math.floor(i / IMPORT_BATCH_SIZE) + 1;
          setImportProgress(
            totalBatches > 1
              ? `Building preview · batch ${batchIndex} of ${totalBatches}…`
              : 'Building preview…'
          );
          const chunk = mapped.slice(i, i + IMPORT_BATCH_SIZE);
          const res = await api.post('/import/asset-types/preview', { rows: chunk });
          const payload = normalizePreviewPayload(res.data);
          if (payload.missingParents.length) {
            missingParents = [...new Set([...missingParents, ...payload.missingParents])];
          }
          combined.push(...payload.rows);
        }
        if (missingParents.length > 0) {
          setSmartFixDialog({
            missingTypes: [],
            missingParents,
            missingLocations: [],
            missingTagTypes: [],
            missingVendors: [],
            attributeCols: unmapped,
            mappedRows: mapped,
            unmapped,
          });
          endBusy();
          return;
        }
        applyPreviewRows(combined, unmapped);
        endBusy();
        return;
      }
      beginBusy('Checking import…');
      const checkResults = await postImportRowBatches('/import/assets/check', mapped, (batchIndex, totalBatches) => {
        setImportProgress(
          totalBatches > 1
            ? `Checking import · batch ${batchIndex} of ${totalBatches}…`
            : 'Checking import…'
        );
      });
      const missingTypes = uniqueImportNames(checkResults.flatMap((d) => d.missingTypes || []));
      const missingLocations = uniqueImportNames(checkResults.flatMap((d) => d.missingLocations || []));
      const missingTagTypes = uniqueImportNames(checkResults.flatMap((d) => d.missingTagTypes || []));
      const missingVendors = uniqueImportNames(checkResults.flatMap((d) => d.missingVendors || []));
      const needsFix =
        missingTypes.length > 0 ||
        missingLocations.length > 0 ||
        missingTagTypes.length > 0 ||
        missingVendors.length > 0;
      if (needsFix) {
        setSmartFixDialog({
          missingTypes,
          missingParents: [],
          missingLocations,
          missingTagTypes: missingTagTypes || [],
          missingVendors: missingVendors || [],
          attributeCols: unmapped,
          mappedRows: mapped,
          unmapped,
        });
        endBusy();
        return;
      }
      await runPreview(mapped, unmapped);
    } catch (e) { toastApiFailure(e, 'Import · Check'); }
    endBusy();
  };

  const handleSmartFix = async () => {
    const { mappedRows, unmapped } = smartFixDialog;
    setSmartFixDialog(null);
    beginBusy('Applying Smart Fix…');
    try {
      if (endpoint === 'asset-types') {
        const fixResults = await postImportRowBatches('/import/asset-types/smartfix', mappedRows, (batchIndex, totalBatches) => {
          setImportProgress(
            totalBatches > 1
              ? `Applying Smart Fix · batch ${batchIndex} of ${totalBatches}…`
              : 'Applying Smart Fix…'
          );
        });
        const createdParents = uniqueImportNames(fixResults.flatMap((d) => d.createdParents || []));
        if (createdParents.length) {
          showToast(`Created ${createdParents.length} parent asset type(s)`, 'success');
        }
        await runPreview(mappedRows, unmapped);
        endBusy();
        return;
      }
      const fixResults = await postImportRowBatches('/import/assets/smartfix', mappedRows, (batchIndex, totalBatches) => {
        setImportProgress(
          totalBatches > 1
            ? `Applying Smart Fix · batch ${batchIndex} of ${totalBatches}…`
            : 'Applying Smart Fix…'
        );
      });
      const created = {
        createdTypes: uniqueImportNames(fixResults.flatMap((d) => d.createdTypes || [])),
        createdLocations: uniqueImportNames(fixResults.flatMap((d) => d.createdLocations || [])),
        createdTagTypes: uniqueImportNames(fixResults.flatMap((d) => d.createdTagTypes || [])),
        createdVendors: uniqueImportNames(fixResults.flatMap((d) => d.createdVendors || [])),
      };
      const checkResults = await postImportRowBatches('/import/assets/check', mappedRows, (batchIndex, totalBatches) => {
        setImportProgress(
          totalBatches > 1
            ? `Rechecking import · batch ${batchIndex} of ${totalBatches}…`
            : 'Rechecking import…'
        );
      });
      const stillMissing = uniqueImportNames([
        ...checkResults.flatMap((d) => d.missingTagTypes || []),
        ...checkResults.flatMap((d) => d.missingVendors || []),
        ...checkResults.flatMap((d) => d.missingTypes || []),
        ...checkResults.flatMap((d) => d.missingLocations || []),
      ]);
      if (stillMissing.length) {
        toastApiFailure(
          { response: { data: { message: `Could not create: ${stillMissing.join(', ')}` } } },
          'Import · Smart fix'
        );
        endBusy();
        return;
      }
      const parts = [];
      if (created.createdTagTypes?.length) parts.push(`${created.createdTagTypes.length} tag type(s)`);
      if (created.createdVendors?.length) parts.push(`${created.createdVendors.length} vendor(s)`);
      if (created.createdTypes?.length) parts.push(`${created.createdTypes.length} asset type(s)`);
      if (created.createdLocations?.length) parts.push(`${created.createdLocations.length} location(s)`);
      if (parts.length) showToast(`Created ${parts.join(', ')}`, 'success');
      await runPreview(mappedRows, unmapped);
    } catch (e) { toastApiFailure(e, 'Import · Smart fix'); }
    endBusy();
  };

  const handleIgnore = async () => {
    const { mappedRows, unmapped } = smartFixDialog;
    setSmartFixDialog(null);
    beginBusy('Building preview…');
    try {
      await runPreview(mappedRows, unmapped);
    } catch (e) {
      toastApiFailure(e, 'Import · Preview');
    }
    endBusy();
  };

  const importableCount = preview.filter(isImportPreviewImportableRow).length;
  const canImport = importableCount > 0;

  const executeImport = async () => {
    const toImport = preview.filter(isImportPreviewImportableRow);
    if (!toImport.length) {
      showToast('Cannot import: every row has errors. Fix the spreadsheet and run Preview again.', 'error');
      return;
    }
    beginBusy('Importing…');
    const batches = [];
    for (let i = 0; i < toImport.length; i += IMPORT_BATCH_SIZE) {
      batches.push(toImport.slice(i, i + IMPORT_BATCH_SIZE));
    }
    const merged = { inserted: 0, updated: 0, errors: 0, skipped: 0 };
    try {
      for (let i = 0; i < batches.length; i++) {
        setImportProgress(
          batches.length > 1
            ? `Importing batch ${i + 1} of ${batches.length}…`
            : `Importing ${toImport.length} row${toImport.length === 1 ? '' : 's'}…`
        );
        const res = await api.post(`/import/${endpoint}/execute`, { rows: batches[i] });
        const data = res.data || {};
        merged.inserted += data.inserted || 0;
        merged.updated += data.updated || 0;
        merged.errors += data.errors || 0;
        merged.skipped += data.skipped || 0;
      }
      setResult(merged);
      setStep(4);
    } catch (e) {
      const partial = merged.inserted + merged.updated + merged.errors + merged.skipped;
      if (partial > 0) {
        setResult(merged);
        setStep(4);
        showToast(
          `Import stopped early after partial success (${merged.inserted} inserted, ${merged.updated} updated). ${e.response?.data?.message || e.message || 'See details.'}`,
          'error'
        );
      } else {
        toastApiFailure(e, 'Import · Execute');
      }
    }
    endBusy();
  };

  const previewColumns = fields.filter(f => mapping[f.key]).map(f => f.key);

  return (
    <div className="import-wizard">
      {loading && (
        <div className="import-loading-overlay" role="status" aria-live="polite">
          <div className="import-loading-spinner" aria-hidden="true" />
          <div className="import-loading-text">{importProgress || 'Working…'}</div>
        </div>
      )}
      {smartFixDialog && (
        <SmartFixDialog
          missingTypes={smartFixDialog.missingTypes}
          missingParents={smartFixDialog.missingParents}
          missingLocations={smartFixDialog.missingLocations}
          missingTagTypes={smartFixDialog.missingTagTypes}
          missingVendors={smartFixDialog.missingVendors}
          attributeCols={smartFixDialog.attributeCols}
          onSmartFix={handleSmartFix}
          onIgnore={handleIgnore}
          onAbort={() => setSmartFixDialog(null)}
        />
      )}

      <div className="import-wizard-header">
        <span>{title}</span>
        <div style={{ display: 'flex', gap: 8 }}>
          {['Upload', 'Map Fields', 'Preview'].map((label, i) => (
            <span key={i} style={{ padding: '2px 10px', borderRadius: 12, background: step >= i + 1 ? '#7c8cf8' : '#e2e8f0', color: step >= i + 1 ? '#fff' : '#888', fontSize: 12 }}>{label}</span>
          ))}
        </div>
      </div>

      <div className={`import-wizard-body${step === 3 ? ' import-wizard-body--preview' : ''}`}>
        {step === 1 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
            <label style={{ fontWeight: 500, fontSize: 14 }}>Upload File :</label>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input type="text" readOnly value={fileName} placeholder="No file selected"
                style={{ width: 240, padding: '6px 10px', border: '1px solid #d1d5db', borderRadius: 6, fontSize: 13 }} />
              <label className="btn btn-secondary btn-sm" style={{ cursor: parsing ? 'wait' : 'pointer', marginBottom: 0, opacity: parsing ? 0.6 : 1 }}>
                ...
                <input type="file" accept=".csv,.xls,.xlsx" style={{ display: 'none' }} onChange={handleFile} disabled={parsing} />
              </label>
              {parsing && <span style={{ fontSize: 13, color: '#5a67d8' }}>Reading file…</span>}
            </div>
            <button className="btn btn-secondary btn-sm" style={{ color: '#7c8cf8' }} onClick={() => downloadSample(endpoint)}>
              ⬇ Download sample spreadsheet
            </button>
            <div style={{ width: '100%', fontSize: 12, color: '#888', marginTop: 4 }}>
              Supports *.csv, *.xls, *.xlsx · Maximum {IMPORT_MAX_ROWS.toLocaleString('en-IN')} rows (1 lakh) · Sample file uses <span style={{ color: '#e53e3e', fontWeight: 600 }}>red headers</span> for required columns
            </div>
          </div>
        )}

        {step === 2 && (
          <div>
            <FieldMapper
              fields={fields} columns={columns}
              mapping={mapping} attrMapping={attrMapping} attrTypes={attrTypes}
              onMappingChange={setMapping} onAttrMappingChange={setAttrMapping} onAttrTypeChange={setAttrTypes}
            />
            {Object.values(attrTypes).includes('list') && (
              <p style={{ fontSize: 12, color: '#64748b', margin: '0 0 12px' }}>
                List attributes: comma-separated options, and an optional default after |. Example: yes,no | yes
              </p>
            )}
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button className="btn btn-secondary" onClick={reset} disabled={loading}>Back</button>
              <button className="btn btn-primary" onClick={handlePreviewClick} disabled={loading}>
                {loading ? (importProgress || 'Working…') : 'Preview →'}
              </button>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="import-preview-step">
            <div className="import-preview-scroll">
              <PreviewTable rows={preview} columns={previewColumns} attrCols={attrCols} fieldLabels={fieldLabels} />
            </div>
            <div className="import-preview-footer">
              <PreviewStatusLegend rows={preview} />
              {!canImport && preview.length > 0 && (
                <p className="import-preview-hint" role="status">
                  All rows have errors — correct the file and run Preview again before importing.
                </p>
              )}
              {importProgress && (
                <p className="import-preview-progress">{importProgress}</p>
              )}
              <div className="import-preview-actions">
                <button type="button" className="btn btn-secondary" onClick={() => setStep(2)} disabled={loading}>Back</button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={executeImport}
                  disabled={loading || !canImport}
                  title={!canImport && preview.length > 0 ? 'No valid rows to import' : undefined}
                >
                  {loading ? (importProgress || 'Importing…') : 'Import'}
                </button>
                <button type="button" className="btn btn-secondary" onClick={reset} disabled={loading}>Cancel</button>
              </div>
            </div>
          </div>
        )}

        {step === 4 && result && (
          <div style={{ textAlign: 'center', padding: '20px 0' }}>
            <div style={{ fontSize: 40, marginBottom: 12 }}>✅</div>
            <div style={{ fontSize: 16, fontWeight: 600, marginBottom: 16 }}>Import Complete</div>
            <div style={{ display: 'flex', gap: 24, justifyContent: 'center', fontSize: 14, marginBottom: 24 }}>
              <span style={{ color: '#276749' }}>Inserted: {result.inserted}</span>
              <span style={{ color: '#1a56db' }}>Updated: {result.updated}</span>
              <span style={{ color: '#9b2c2c' }}>Errors: {result.errors}</span>
            </div>
            <button className="btn btn-primary" onClick={reset}>Import Another File</button>
          </div>
        )}
      </div>
    </div>
  );
}

// ── Field definitions (aligned with Add Asset form) ─────────────
const ASSET_FIELDS = [
  { key: 'asset_code', label: 'Asset ID / Asset Serial', required: true, aliases: ['Asset ID'] },
  { key: 'name', label: 'Asset Name', required: true },
  { key: 'rfid_tag', label: 'RFID' },
  { key: 'asset_type', label: 'Asset Type', required: true },
  { key: 'tag_type', label: 'Tag Type' },
  { key: 'vendor', label: 'Vendor' },
  { key: 'location', label: 'Location', required: true },
  { key: 'status', label: 'Status' },
  { key: 'description', label: 'Description' },
];

const ASSET_TYPE_FIELDS = [
  { key: 'name', label: 'Asset Type', required: true },
  { key: 'parent_name', label: 'Parent Asset Type' },
  { key: 'description', label: 'Description' },
];

const LOCATION_FIELDS = [
  { key: 'name', label: 'Location', required: true },
  { key: 'parent_name', label: 'Parent Location' },
  { key: 'description', label: 'Description' },
];

export default function Import() {
  const [tab, setTab] = useState('assets');
  return (
    <div>
      <div className="page-header"><h1>Import</h1></div>
      <div className="detail-tabs" style={{ marginBottom: 24 }}>
        {[['assets', 'Import Assets'], ['asset-types', 'Import Asset Types'], ['locations', 'Import Locations']].map(([key, label]) => (
          <button key={key} className={`tab-btn ${tab === key ? 'active' : ''}`} onClick={() => setTab(key)}>{label}</button>
        ))}
      </div>
      {tab === 'assets' && <ImportWizard title="Import Assets" endpoint="assets" fields={ASSET_FIELDS} />}
      {tab === 'asset-types' && <ImportWizard title="Import Asset Types" endpoint="asset-types" fields={ASSET_TYPE_FIELDS} />}
      {tab === 'locations' && <ImportWizard title="Import Locations" endpoint="locations" fields={LOCATION_FIELDS} />}
    </div>
  );
}
