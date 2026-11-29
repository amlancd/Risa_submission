// Minimal .xlsx reader for the assignment's dataset layout (same sheets and columns as the
// original "Attendee Dataset.xlsx"). Uses only browser built-ins: the zip is read by hand and
// inflated with DecompressionStream, sheets are parsed with DOMParser.

const SHEETS = {
  'Event': ['event', ['event_name', 'history_start', 'history_end', 'event_starts_at', 'event_ends_at', 'timezone', 'currency', 'fictional']],
  'Targets': ['targets', ['effective_at', 'identified_external_people_goal', 'registration_goal', 'unique_external_visitors_goal', 'marketing_budget_inr', 'target_version']],
  'Campaigns': ['campaigns', ['campaign_id', 'campaign_name', 'channel', 'target_audience', 'objective', 'owner_id', 'owner_name', 'created_at', 'planned_start_at', 'planned_end_at']],
  'Daily Marketing': ['daily', ['activity_id', 'campaign_id', 'activity_date', 'impressions', 'clicks', 'reported_reach', 'landing_page_sessions', 'registration_starts', 'marketing_spend_inr', 'platform']],
  'People': ['people', ['person_id', 'person_name', 'person_type', 'first_seen_at', 'first_touch_source', 'first_campaign_id', 'owner_id']],
  'Interest and Engagement': ['interactions', ['interaction_id', 'person_id', 'campaign_id', 'occurred_at', 'event_type']],
  'Registrations': ['registrations', ['registration_id', 'person_id', 'campaign_id', 'registered_at']],
  'Registration History': ['history', ['history_id', 'registration_id', 'person_id', 'effective_at', 'status']],
  'Check-ins': ['checkins', ['event_id', 'person_id', 'registration_id', 'campaign_id', 'occurred_at', 'result', 'verification', 'source']],
};
const DATE_ONLY = new Set(['activity_date', 'history_start', 'history_end']);
const DATETIME = new Set(['event_starts_at', 'event_ends_at', 'effective_at', 'created_at', 'planned_start_at', 'planned_end_at', 'first_seen_at', 'occurred_at', 'registered_at']);

async function inflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function unzip(buffer) {
  const dv = new DataView(buffer);
  const u8 = new Uint8Array(buffer);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('Not a valid .xlsx file (zip directory not found).');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const files = new Map();
  const dec = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('Corrupt .xlsx file (bad zip entry).');
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true), extraLen = dv.getUint16(p + 30, true), commentLen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = dec.decode(u8.subarray(p + 46, p + 46 + nameLen));
    const dataStart = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    files.set(name, { method, bytes: u8.subarray(dataStart, dataStart + csize) });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return {
    has: (name) => files.has(name),
    async text(name) {
      const f = files.get(name);
      if (!f) throw new Error(`Missing part in .xlsx: ${name}`);
      const raw = f.method === 0 ? f.bytes : f.method === 8 ? await inflate(f.bytes) : null;
      if (!raw) throw new Error(`Unsupported zip compression in ${name}`);
      return dec.decode(raw);
    },
  };
}

const xml = (text) => new DOMParser().parseFromString(text, 'application/xml');

function serialToIso(serial, dateOnly) { // Excel serial day number -> naive ISO text
  const ms = Math.round(serial * 86400) * 1000 + Date.UTC(1899, 11, 30);
  const iso = new Date(ms).toISOString();
  return dateOnly ? iso.slice(0, 10) : iso.slice(0, 19);
}
function normaliseDate(col, v) {
  if (v == null || v === '') return null;
  const dateOnly = DATE_ONLY.has(col);
  if (typeof v === 'number') return serialToIso(v, dateOnly);
  const s = String(v).trim().replace(' ', 'T'); // ISO text, possibly with +05:30
  if (!/^\d{4}-\d{2}-\d{2}/.test(s)) throw new Error(`Column "${col}" has a value that is not a date: "${v}"`);
  return dateOnly ? s.slice(0, 10) : (s.length >= 19 ? s.slice(0, 19) : `${s.slice(0, 10)}T00:00:00`);
}
function colIndex(ref) { // "BC12" -> 54
  let n = 0;
  for (const ch of ref) { if (ch >= 'A' && ch <= 'Z') n = n * 26 + (ch.charCodeAt(0) - 64); else break; }
  return n - 1;
}

export async function parseDatasetXlsx(arrayBuffer) {
  const zip = await unzip(arrayBuffer);
  const wb = xml(await zip.text('xl/workbook.xml'));
  const rels = xml(await zip.text('xl/_rels/workbook.xml.rels'));
  const target = new Map([...rels.getElementsByTagName('Relationship')].map((r) => [r.getAttribute('Id'), r.getAttribute('Target')]));
  const shared = zip.has('xl/sharedStrings.xml')
    ? [...xml(await zip.text('xl/sharedStrings.xml')).getElementsByTagName('si')].map((si) => [...si.getElementsByTagName('t')].map((t) => t.textContent).join(''))
    : [];
  const sheetPath = new Map();
  for (const s of wb.getElementsByTagName('sheet')) {
    const rid = s.getAttribute('r:id') || s.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
    let t = target.get(rid) || '';
    t = t.startsWith('/') ? t.slice(1) : `xl/${t}`;
    sheetPath.set(s.getAttribute('name'), t);
  }
  const missing = Object.keys(SHEETS).filter((n) => !sheetPath.has(n));
  if (missing.length) throw new Error(`The file is missing these sheets: ${missing.join(', ')}. Expected the same layout as the original Attendee Dataset.`);

  const tables = {};
  const owners = new Map();
  for (const [sheet, [table, cols]] of Object.entries(SHEETS)) {
    const doc = xml(await zip.text(sheetPath.get(sheet)));
    const grid = [];
    for (const row of doc.getElementsByTagName('row')) {
      const cells = [];
      for (const c of row.getElementsByTagName('c')) {
        const i = colIndex(c.getAttribute('r') || '');
        const t = c.getAttribute('t');
        const v = c.getElementsByTagName('v')[0]?.textContent;
        let val = null;
        if (t === 's') val = shared[Number(v)] ?? null;
        else if (t === 'inlineStr') val = [...c.getElementsByTagName('t')].map((x) => x.textContent).join('');
        else if (t === 'b') val = v === '1';
        else if (t === 'str') val = v ?? null;
        else if (v != null && v !== '') val = Number(v);
        cells[i < 0 ? cells.length : i] = val;
      }
      grid.push(cells);
    }
    const header = (grid.shift() || []).map((h) => (h == null ? '' : String(h).trim()));
    const lacking = cols.filter((c) => !header.includes(c));
    if (lacking.length) throw new Error(`Sheet "${sheet}" is missing columns: ${lacking.join(', ')}`);
    const idx = cols.map((c) => header.indexOf(c));
    const oi = header.indexOf('owner_id'), on = header.indexOf('owner_name');
    const rows = [];
    for (const r of grid) {
      if (!r.some((x) => x != null && x !== '')) continue;
      const o = {};
      cols.forEach((c, k) => {
        let v = r[idx[k]] ?? null;
        if (DATE_ONLY.has(c) || DATETIME.has(c)) v = normaliseDate(c, v);
        o[c] = v;
      });
      rows.push(o);
      if (oi >= 0 && on >= 0 && r[oi]) owners.set(r[oi], r[on]);
    }
    tables[table] = rows;
  }
  if (tables.event.length !== 1) throw new Error('The Event sheet must have exactly one data row.');
  tables.event = tables.event[0];
  tables.owners = [...owners].sort().map(([owner_id, owner_name]) => ({ owner_id, owner_name }));
  return tables;
}
