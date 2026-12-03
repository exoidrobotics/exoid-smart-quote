/**
 * Storage in the owner's private Google Sheet, and the action handlers.
 *
 * Tabs:
 *   Quotes     one readable row per quote (index for the list)
 *   QuoteData  the full quote as JSON, split into chunks of at most CHUNK characters per cell
 *              (a Sheets cell holds 50,000); key "<id>|cur" is the working copy, "<id>|<rev>" a frozen sent revision
 *   Catalog    one readable row per catalog item
 *   Config     key/part/text: "settings" and "packages" as JSON (chunked the same way)
 *   Log        who changed what, and when
 * Text columns are formatted as plain text, so a value like "=HYPERLINK(...)" can never run as a formula.
 */
var CHUNK = 40000;
var MAX_QUOTE_JSON = 1000000;
var QUOTE_COLS = ['id', 'number', 'rev', 'status', 'deleted', 'client', 'project', 'total_cents', 'quote_date', 'updated_at', 'updated_by', 'prepared_by', 'version', 'revisions'];
var CATALOG_COLS = ['id', 'system', 'kind', 'name', 'brand', 'model', 'unit', 'unit_cost', 'device', 'active', 'notes', 'updated_at'];
var TEXT_COLS_ = { Quotes: [1, 2, 4, 6, 7, 9, 10, 11, 12], Catalog: [1, 2, 3, 4, 5, 6, 7, 11, 12] };

function ss_() { return SpreadsheetApp.getActiveSpreadsheet(); }
function sheet_(name) { var s = ss_().getSheetByName(name); if (!s) { ensureSheets_(true); s = ss_().getSheetByName(name); } return s; }

function ensureSheets_(force) {
  var props = PropertiesService.getScriptProperties();
  if (!force && props.getProperty('sheetsReady') === '1') return;
  var defs = [['Quotes', QUOTE_COLS], ['QuoteData', ['key', 'part', 'json']], ['Catalog', CATALOG_COLS], ['Config', ['key', 'part', 'json']], ['Log', ['time', 'user', 'action', 'detail']]];
  defs.forEach(function (d) {
    var sh = ss_().getSheetByName(d[0]) || ss_().insertSheet(d[0]);
    if (sh.getLastRow() < 1) {
      sh.getRange(1, 1, 1, d[1].length).setValues([d[1]]);
      if (sh.getRange(1, 1, 1, d[1].length).setFontWeight) sh.getRange(1, 1, 1, d[1].length).setFontWeight('bold');
      if (sh.setFrozenRows) sh.setFrozenRows(1);
    }
    var maxRows = sh.getMaxRows();
    if (d[0] === 'QuoteData' || d[0] === 'Config') sh.getRange(1, 1, maxRows, 3).setNumberFormat('@');
    (TEXT_COLS_[d[0]] || []).forEach(function (c) { sh.getRange(1, c, maxRows, 1).setNumberFormat('@'); });
  });
  props.setProperty('sheetsReady', '1');
}

function nowIso_() { return new Date().toISOString(); }
function log_(user, action, detail) {
  try { var sh = sheet_('Log'); ensureRows_(sh, 1); sh.getRange(sh.getLastRow() + 1, 1, 1, 4).setValues([[nowIso_(), user ? user.code : '', action, String(detail || '').slice(0, 200)]]); } catch (e) { /* logging must never break a save */ }
}
function ensureRows_(sh, n) {
  var need = sh.getLastRow() + n - sh.getMaxRows();
  if (need > 0) sh.insertRowsAfter(sh.getMaxRows(), Math.max(need, 50));
}
function str_(v, max) { return v === undefined || v === null ? '' : String(v).slice(0, max || 500); }
function num_(v) { var n = Number(v); return isFinite(n) ? n : 0; }

// ---------- chunked JSON blobs ----------
function blobRows_(sh, key) {
  var last = sh.getLastRow();
  if (last < 2) return [];
  var keys = sh.getRange(2, 1, last - 1, 2).getValues(), rows = [];
  for (var i = 0; i < keys.length; i++) if (String(keys[i][0]) === key) rows.push({ row: i + 2, part: Number(keys[i][1]) });
  rows.sort(function (a, b) { return a.part - b.part; });
  return rows;
}
function blobRead_(sh, key) {
  var rows = blobRows_(sh, key);
  if (!rows.length) return null;
  return rows.map(function (r) { return String(sh.getRange(r.row, 3).getValue()); }).join('');
}
function blobWrite_(sh, key, text) {
  var chunks = [];
  for (var i = 0; i < text.length; i += CHUNK) chunks.push(text.slice(i, i + CHUNK));
  if (!chunks.length) chunks.push('');
  var existing = blobRows_(sh, key), appendRows = [];
  chunks.forEach(function (c, i) {
    if (i < existing.length) sh.getRange(existing[i].row, 1, 1, 3).setValues([[key, i, c]]);
    else appendRows.push([key, i, c]);
  });
  for (var j = chunks.length; j < existing.length; j++) sh.getRange(existing[j].row, 1, 1, 3).clearContent();   // leftover rows from a longer earlier version
  if (appendRows.length) {
    ensureRows_(sh, appendRows.length);
    sh.getRange(sh.getLastRow() + 1, 1, appendRows.length, 3).setValues(appendRows);
  }
}
function readJson_(sh, key) { var t = blobRead_(sh, key); return t ? JSON.parse(t) : null; }
function writeJson_(sh, key, obj) { blobWrite_(sh, key, JSON.stringify(obj)); }

// ---------- settings, packages, catalog ----------
function getSettings_() { return readJson_(sheet_('Config'), 'settings'); }
function getPackages_() { return readJson_(sheet_('Config'), 'packages') || []; }
function catalogRead_() {
  var sh = sheet_('Catalog'), last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, CATALOG_COLS.length).getValues().filter(function (r) { return String(r[0]); }).map(function (r) {
    return { id: String(r[0]), system: String(r[1]), kind: String(r[2]), name: String(r[3]), brand: String(r[4]), model: String(r[5]), unit: String(r[6]),
      unitCost: num_(r[7]), device: num_(r[8]) === 1 || r[8] === true || r[8] === 'TRUE', active: !(num_(r[9]) === 0 && r[9] !== '' && r[9] !== true) && r[9] !== false && r[9] !== 'FALSE', notes: String(r[10]), updatedAt: String(r[11]) };
  });
}
function catalogRow_(it) {
  return [str_(it.id, 60), str_(it.system, 80), str_(it.kind, 20), str_(it.name, 300), str_(it.brand, 120), str_(it.model, 120), str_(it.unit, 40),
    num_(it.unitCost), it.device ? 1 : 0, it.active === false ? 0 : 1, str_(it.notes, 1000), str_(it.updatedAt, 40)];
}
function catalogWriteAll_(items) {
  var sh = sheet_('Catalog'), last = sh.getLastRow();
  if (last > 1) sh.getRange(2, 1, last - 1, CATALOG_COLS.length).clearContent();
  if (!items.length) return;
  ensureRows_(sh, items.length);
  sh.getRange(2, 1, items.length, CATALOG_COLS.length).setValues(items.map(catalogRow_));
}
function saveCatalog_(p) {
  if (!Array.isArray(p.items) || p.items.length > 5000) throw fail_('bad', 'Invalid catalog data.');
  var cur = catalogRead_(), byId = {};
  cur.forEach(function (c, i) { byId[c.id] = i; });
  p.items.forEach(function (it) {
    if (!it || typeof it !== 'object') return;
    var item = { id: str_(it.id, 60) || 'cat_' + Utilities.getUuid().replace(/-/g, '').slice(0, 12), system: it.system, kind: it.kind, name: it.name, brand: it.brand, model: it.model, unit: it.unit,
      unitCost: it.unitCost, device: !!it.device, active: it.active !== false, notes: it.notes, updatedAt: nowIso_() };
    if (!item.name) return;
    if (Object.prototype.hasOwnProperty.call(byId, item.id)) cur[byId[item.id]] = item; else { byId[item.id] = cur.length; cur.push(item); }
  });
  catalogWriteAll_(cur);
  return catalogRead_();
}
function savePackages_(p) {
  if (!Array.isArray(p.packages) || p.packages.length > 1000) throw fail_('bad', 'Invalid packages.');
  var json = JSON.stringify(p.packages);
  if (json.length > MAX_QUOTE_JSON) throw fail_('too-big', 'Packages are too large.');
  blobWrite_(sheet_('Config'), 'packages', json);
  return p.packages;
}
function saveSettings_(p) {
  var s = p.settings;
  if (!s || typeof s !== 'object' || Array.isArray(s)) throw fail_('bad', 'Invalid settings.');
  var json = JSON.stringify(s);
  if (json.length > MAX_QUOTE_JSON) throw fail_('too-big', 'Settings are too large.');
  // The quote number counter belongs to the server: a stale browser must not move it backwards.
  var cur = getSettings_();
  if (cur && cur.defaults && s.defaults && Number(cur.defaults.nextNumber) > Number(s.defaults.nextNumber)) s.defaults.nextNumber = cur.defaults.nextNumber;
  blobWrite_(sheet_('Config'), 'settings', JSON.stringify(s));
  return s;
}
function bootstrap_(user) {
  return { settings: getSettings_(), catalog: catalogRead_(), packages: getPackages_(), user: user };
}

// ---------- quotes ----------
function indexRead_() {
  var sh = sheet_('Quotes'), last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, QUOTE_COLS.length).getValues().map(function (r, i) {
    return { row: i + 2, id: String(r[0]), number: String(r[1]), rev: num_(r[2]), status: String(r[3]), deleted: num_(r[4]) === 1, client: String(r[5]), project: String(r[6]),
      total: num_(r[7]), quoteDate: String(r[8]), updatedAt: String(r[9]), updatedBy: String(r[10]), preparedBy: String(r[11]), version: num_(r[12]), revisions: num_(r[13]) };
  }).filter(function (q) { return q.id; });
}
function indexFind_(id) { var all = indexRead_(); for (var i = 0; i < all.length; i++) if (all[i].id === id) return all[i]; return null; }
function indexSave_(q) {
  var sh = sheet_('Quotes'), ex = indexFind_(q.id);
  var row = [q.id, str_(q.number, 40), num_(q.rev), str_(q.status, 20), q.deleted ? 1 : 0, str_(q.client && q.client.name, 200), str_(q.project && q.project.name, 200),
    Math.round(num_(q.summary && q.summary.total)), str_(q.quoteDate, 20), str_(q.updatedAt, 40), str_(q.updatedBy, 40), str_(q.preparedBy, 60), num_(q.version), (q.revisions || []).length];
  if (ex) sh.getRange(ex.row, 1, 1, QUOTE_COLS.length).setValues([row]);
  else { ensureRows_(sh, 1); sh.getRange(sh.getLastRow() + 1, 1, 1, QUOTE_COLS.length).setValues([row]); }
}
function summary_(r) {
  return { id: r.id, number: r.number, rev: r.rev, status: r.status, deleted: r.deleted, client: r.client, project: r.project, total: r.total, quoteDate: r.quoteDate,
    updatedAt: r.updatedAt, updatedBy: r.updatedBy, preparedBy: r.preparedBy, revisions: r.revisions };
}
function listQuotes_(p) {
  var trash = !!(p && p.trash);
  return indexRead_().filter(function (r) { return trash ? r.deleted : !r.deleted; }).map(summary_)
    .sort(function (a, b) { return a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0; });
}
function validId_(id) { return typeof id === 'string' && /^q_[a-z0-9]{6,40}$/.test(id); }
function loadQuote_(id) {
  if (!validId_(id)) throw fail_('not-found', 'Quote not found.');
  var q = readJson_(sheet_('QuoteData'), id + '|cur');
  if (!q) throw fail_('not-found', 'Quote not found.');
  return q;
}
function storeQuote_(q) { writeJson_(sheet_('QuoteData'), q.id + '|cur', q); indexSave_(q); }
function getQuote_(p) { return loadQuote_(p.id); }
function getRevision_(p) {
  if (!validId_(p.id)) throw fail_('not-found', 'Revision not found.');
  var r = readJson_(sheet_('QuoteData'), p.id + '|' + Math.floor(num_(p.rev)));
  if (!r) throw fail_('not-found', 'Revision not found.');
  return r;
}
function newQuoteNumber_() {
  var s = getSettings_() || {}, d = s.defaults || {};
  var prefix = String(d.quotePrefix || 'EXR').replace(/[^A-Za-z0-9-]/g, '').slice(0, 10) || 'EXR';
  var n = Number(d.nextNumber) > 0 ? Math.floor(Number(d.nextNumber)) : indexRead_().length + 1;
  var taken = {}; indexRead_().forEach(function (r) { taken[r.number] = 1; });
  var year = new Date().getFullYear(), number;
  do { number = prefix + '-' + year + '-' + ('0000' + n).slice(-4); n++; } while (taken[number]);   // never reuse a number
  if (s.defaults) { s.defaults.nextNumber = n; blobWrite_(sheet_('Config'), 'settings', JSON.stringify(s)); }
  return number;
}
function newQuoteId_() { return 'q_' + Utilities.getUuid().replace(/-/g, '').slice(0, 16); }

function saveQuote_(user, p) {
  var q = p.quote;
  if (!q || typeof q !== 'object' || Array.isArray(q)) throw fail_('bad', 'Invalid quote.');
  var json = JSON.stringify(q);
  if (json.length > MAX_QUOTE_JSON) throw fail_('too-big', 'This quote is too large to save.');
  q = JSON.parse(json);
  var now = nowIso_();
  if (!q.id) {
    q.id = newQuoteId_(); q.number = newQuoteNumber_(); q.rev = 0; q.status = 'draft'; q.version = 0;
    q.createdAt = now; q.createdBy = user.code; q.revisions = [];
    q.quoteDate = /^\d{4}-\d{2}-\d{2}$/.test(String(q.quoteDate || '')) ? q.quoteDate : now.slice(0, 10);
    q.deleted = false;
  } else {
    if (!validId_(q.id)) throw fail_('bad', 'Invalid quote id.');
    var idx = indexFind_(q.id), cur = idx ? loadQuote_(q.id) : null;
    if (!cur) throw fail_('not-found', 'Quote not found.');
    if (idx.version !== num_(q.version)) throw fail_('conflict', 'This quote was changed by ' + (idx.updatedBy || 'someone else') + ' at ' + idx.updatedAt + '. Reload it, or save your version as a copy.', { updatedBy: idx.updatedBy, updatedAt: idx.updatedAt });
    if (cur.status !== 'draft') throw fail_('frozen', 'This revision was sent and is frozen. Create a new revision to change it.');
    q.number = cur.number; q.rev = cur.rev; q.quoteDate = cur.quoteDate; q.createdAt = cur.createdAt; q.createdBy = cur.createdBy; q.revisions = cur.revisions || []; q.status = cur.status;
    q.deleted = !!cur.deleted; q.sentAt = cur.sentAt || null;
  }
  q.version = num_(q.version) + 1; q.updatedAt = now; q.updatedBy = user.code;
  storeQuote_(q);
  log_(user, 'save', q.number + ' v' + q.version);
  return q;
}
function markSent_(user, p) {
  var q = loadQuote_(p.id), idx = indexFind_(p.id);
  if (!idx || idx.version !== num_(p.version)) throw fail_('conflict', 'Save or reload before marking as sent.');
  var now = nowIso_();
  q.status = 'sent'; q.sentAt = now; q.version = idx.version + 1; q.updatedAt = now; q.updatedBy = user.code;
  q.revisions = (q.revisions || []).concat([{ rev: q.rev, sentAt: now, total: num_(q.summary && q.summary.total) }]);
  writeJson_(sheet_('QuoteData'), q.id + '|' + q.rev, q);           // frozen copy of exactly what was sent
  storeQuote_(q); log_(user, 'sent', q.number + ' rev ' + q.rev);
  return q;
}
function newRevision_(user, p) {
  var q = loadQuote_(p.id), idx = indexFind_(p.id);
  if (q.status === 'draft') throw fail_('bad', 'This revision is still a draft.');
  q.rev = num_(q.rev) + 1; q.status = 'draft'; q.sentAt = null; q.version = idx.version + 1; q.updatedAt = nowIso_(); q.updatedBy = user.code;
  storeQuote_(q); log_(user, 'revision', q.number + ' rev ' + q.rev);
  return q;
}
function setStatus_(user, p) {
  var allowed = { sent: 1, accepted: 1, lost: 1 };
  if (!allowed[p.status]) throw fail_('bad', 'Invalid status.');
  var q = loadQuote_(p.id), idx = indexFind_(p.id);
  if (!idx || idx.version !== num_(p.version)) throw fail_('conflict', 'Reload first.');
  if (q.status === 'draft') throw fail_('bad', 'Mark the quote as sent first.');
  q.status = p.status; q.version = idx.version + 1; q.updatedAt = nowIso_(); q.updatedBy = user.code;
  storeQuote_(q); log_(user, 'status', q.number + ' ' + p.status);
  return q;
}
function duplicateQuote_(user, p) {
  var src = loadQuote_(p.id), now = nowIso_();
  src.id = newQuoteId_(); src.number = newQuoteNumber_(); src.rev = 0; src.status = 'draft'; src.version = 1; src.revisions = []; src.createdAt = now; src.createdBy = user.code;
  src.quoteDate = now.slice(0, 10); src.updatedAt = now; src.updatedBy = user.code; src.sentAt = null; src.deleted = false;
  src.project = Object.assign({}, src.project, { name: String((src.project && src.project.name) || '') + ' (copy)' });
  storeQuote_(src); log_(user, 'duplicate', src.number);
  return src;
}
function setDeleted_(user, p, flag) {
  var q = loadQuote_(p.id), idx = indexFind_(p.id);
  q.deleted = flag; q.updatedAt = nowIso_(); q.updatedBy = user.code; q.version = idx.version;     // deleting does not bump the version
  storeQuote_(q); log_(user, flag ? 'delete' : 'restore', q.number);
  return true;
}

// ---------- export / import ----------
function allBlobs_() {
  var sh = sheet_('QuoteData'), last = sh.getLastRow(), out = {};
  if (last < 2) return out;
  sh.getRange(2, 1, last - 1, 3).getValues().forEach(function (r) { if (r[0] !== '') (out[r[0]] = out[r[0]] || []).push([Number(r[1]), String(r[2])]); });
  Object.keys(out).forEach(function (k) { out[k] = out[k].sort(function (a, b) { return a[0] - b[0]; }).map(function (c) { return c[1]; }).join(''); });
  return out;
}
function exportAll_() {
  var blobs = allBlobs_(), quotes = {}, revisions = {};
  Object.keys(blobs).forEach(function (k) {
    var parts = k.split('|'), obj = JSON.parse(blobs[k]);
    if (parts[1] === 'cur') quotes[parts[0]] = obj; else revisions[parts[0] + ':' + parts[1]] = obj;
  });
  return { format: 'exoid-smart-quote', version: 1, exportedAt: nowIso_(), settings: getSettings_(), catalog: catalogRead_(), packages: getPackages_(), quotes: quotes, revisions: revisions };
}
function importAll_(user, p) {
  var d = p.data;
  if (!d || d.format !== 'exoid-smart-quote') throw fail_('bad', 'Not an Exoid Smart Quote file.');
  try { backupNow_('before import'); } catch (e) { console.error('backup before import failed: ' + e); }
  if (d.settings && typeof d.settings === 'object') {
    var cur = getSettings_();
    if (cur && cur.defaults && d.settings.defaults && Number(cur.defaults.nextNumber) > Number(d.settings.defaults.nextNumber)) d.settings.defaults.nextNumber = cur.defaults.nextNumber;
    blobWrite_(sheet_('Config'), 'settings', JSON.stringify(d.settings));
  }
  if (Array.isArray(d.catalog)) catalogWriteAll_(d.catalog.filter(function (c) { return c && c.name; }).map(function (c) { c.updatedAt = c.updatedAt || nowIso_(); return c; }));
  if (Array.isArray(d.packages)) blobWrite_(sheet_('Config'), 'packages', JSON.stringify(d.packages));
  if (d.quotes && typeof d.quotes === 'object') {
    Object.keys(d.quotes).forEach(function (id) { var q = d.quotes[id]; if (validId_(id) && q && q.id === id) storeQuote_(q); });
  }
  if (d.revisions && typeof d.revisions === 'object') {
    Object.keys(d.revisions).forEach(function (k) { var m = /^(q_[a-z0-9]{6,40}):(\d+)$/.exec(k); if (m) writeJson_(sheet_('QuoteData'), m[1] + '|' + m[2], d.revisions[k]); });
  }
  log_(user, 'import', Object.keys(d).join(','));
  return true;
}
