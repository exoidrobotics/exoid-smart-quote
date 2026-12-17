/**
 * EXOID SMART QUOTE: backend (Google Apps Script), one file.
 * Paste this whole file into Extensions > Apps Script of your private Sheet. No secrets, IDs or URLs are in it.
 * Sections: 1 Request router, 2 Passwords and sessions, 3 Storage and actions, 4 Owner tools and backups.
 */

// ======================================================================
// 1. REQUEST ROUTER
// ======================================================================
/**
 * Exoid Smart Quote: web app entry and request router.
 *
 * Every request is a POST with a text/plain JSON body: { action, token, payload }.
 * Every action except "login" needs a valid session token. GET returns no data at all.
 * No secrets, IDs or URLs live in this file; the password hashes are in Script Properties.
 */
var API_VERSION = 1;
var MAX_BODY = 4 * 1024 * 1024;

function doGet() {
  // Deliberately empty: no data without a token.
  return json_({ ok: true, data: { service: 'exoid-smart-quote', api: API_VERSION } });
}

function doPost(e) {
  var req;
  try {
    var body = (e && e.postData && e.postData.contents) || '';
    if (body.length > MAX_BODY) throw fail_('too-big', 'Request is too large.');
    req = JSON.parse(body);
  } catch (err) {
    return json_({ ok: false, error: { code: err.code || 'bad', message: err.code ? err.message : 'Invalid request.' } });
  }
  try {
    return json_({ ok: true, data: handle_(req || {}) });
  } catch (err) {
    if (err && err.code) return json_({ ok: false, error: { code: err.code, message: err.message, data: err.data } });
    console.error(err && err.stack ? err.stack : String(err));
    return json_({ ok: false, error: { code: 'server', message: 'Something went wrong on the server. Try again.' } });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
function fail_(code, message, data) {
  var e = new Error(message); e.code = code; e.data = data; return e;
}

// action -> [needsLock, handler]
var ACTIONS_ = {
  logout:         [false, function (u, p, t) { return logout_(t); }],
  bootstrap:      [false, function (u) { return bootstrap_(u); }],
  listQuotes:     [false, function (u, p) { return listQuotes_(p); }],
  getQuote:       [false, function (u, p) { return getQuote_(p); }],
  getRevision:    [false, function (u, p) { return getRevision_(p); }],
  exportAll:      [false, function () { return exportAll_(); }],
  saveQuote:      [true,  function (u, p) { return saveQuote_(u, p); }],
  markSent:       [true,  function (u, p) { return markSent_(u, p); }],
  newRevision:    [true,  function (u, p) { return newRevision_(u, p); }],
  setStatus:      [true,  function (u, p) { return setStatus_(u, p); }],
  duplicateQuote: [true,  function (u, p) { return duplicateQuote_(u, p); }],
  deleteQuote:    [true,  function (u, p) { return setDeleted_(u, p, true); }],
  restoreQuote:   [true,  function (u, p) { return setDeleted_(u, p, false); }],
  saveCatalog:    [true,  function (u, p) { return saveCatalog_(p); }],
  deleteCatalog:  [true,  function (u, p) { return deleteCatalog_(u, p); }],
  listReceipts:   [false, function (u, p) { return listReceipts_(p); }],
  saveReceipt:    [true,  function (u, p) { return saveReceipt_(u, p); }],
  voidReceipt:    [true,  function (u, p) { return voidReceipt_(u, p); }],
  getStatement:   [false, function (u, p) { return getStatement_(p); }],
  saveStatement:  [true,  function (u, p) { return saveStatement_(u, p); }],
  savePackages:   [true,  function (u, p) { return savePackages_(p); }],
  saveSettings:   [true,  function (u, p) { return saveSettings_(p); }],
  importAll:      [true,  function (u, p) { return importAll_(u, p); }]
};

function handle_(req) {
  var action = String(req.action || '');
  var payload = (req.payload && typeof req.payload === 'object') ? req.payload : {};
  if (action === 'login') return login_(payload);
  var def = Object.prototype.hasOwnProperty.call(ACTIONS_, action) ? ACTIONS_[action] : null;
  var user = requireSession_(req.token);            // checked before anything else, for every action
  if (!def) throw fail_('bad', 'Unknown action.');
  ensureSheets_();
  if (!def[0]) return def[1](user, payload, req.token);
  var lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try { return def[1](user, payload, req.token); } finally { lock.releaseLock(); }
}

// ======================================================================
// 2. PASSWORDS AND SESSIONS
// ======================================================================
/**
 * Passwords and sessions.
 * - Passwords: PBKDF2-HMAC-SHA256 with a random salt per user. Only salt, iteration count and hash are stored,
 *   in Script Properties (key "user:<CODE>"). The password itself is never stored or logged.
 * - Sessions: a random token (two UUIDv4 from the platform's secure generator). Only its SHA-256 is kept,
 *   in the script cache with a sliding idle time, plus a hard expiry inside the record.
 */
var SESSION_HOURS = 12;
var SESSION_IDLE_SECONDS = 6 * 3600;      // cache limit is 6 hours; every use renews it
var PBKDF2_TARGET_MS = 600;
var MIN_PASSWORD = 10;

function toBytes_(s) { return Utilities.newBlob(s).getBytes(); }
function hmac_(msg, key) { return Utilities.computeHmacSha256Signature(msg, key); }
function sha256Hex_(s) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s).map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
}

/** PBKDF2 (RFC 8018) with HMAC-SHA256, 32-byte output. Inputs are byte arrays; returns a byte array. */
function pbkdf2_(passwordBytes, saltBytes, iterations) {
  var u = hmac_(saltBytes.concat([0, 0, 0, 1]), passwordBytes);
  var t = u.slice();
  for (var i = 1; i < iterations; i++) {
    u = hmac_(u, passwordBytes);
    for (var j = 0; j < t.length; j++) t[j] = ((t[j] ^ u[j]) << 24) >> 24;   // keep signed bytes
  }
  return t;
}

function randomBytes_(n) {
  var out = [];
  while (out.length < n) {
    var hex = Utilities.getUuid().replace(/-/g, '');
    for (var i = 0; i + 1 < hex.length && out.length < n; i += 2) out.push(parseInt(hex.substr(i, 2), 16));
  }
  return out;
}
function b64_(bytes) { return Utilities.base64Encode(bytes); }
function sameBytes_(a, b) {
  if (a.length !== b.length) return false;
  var d = 0;
  for (var i = 0; i < a.length; i++) d |= (a[i] ^ b[i]) & 255;
  return d === 0;
}

/** How many iterations take about PBKDF2_TARGET_MS on this account. Measured once when a password is set. */
function calibrateIterations_() {
  var key = toBytes_('calibration'), msg = toBytes_('x'), n = 150, t0 = Date.now();
  for (var i = 0; i < n; i++) msg = hmac_(msg, key);
  var perCall = Math.max((Date.now() - t0) / n, 0.01);
  return Math.max(2000, Math.min(200000, Math.floor(PBKDF2_TARGET_MS / perCall)));
}

function normCode_(code) { return String(code || '').trim().toUpperCase(); }
function validCode_(code) { return /^[A-Z0-9_-]{3,24}$/.test(code); }

function userKey_(code) { return 'user:' + code; }
function getUser_(code) {
  var raw = PropertiesService.getScriptProperties().getProperty(userKey_(code));
  return raw ? JSON.parse(raw) : null;
}

/** Create or reset a user. Called only from the owner's setup dialog, never from the web API. */
function saveUserPassword_(code, name, password) {
  code = normCode_(code);
  if (!validCode_(code)) throw new Error('User code: 3 to 24 letters, digits, - or _.');
  if (String(password || '').length < MIN_PASSWORD) throw new Error('Password must be at least ' + MIN_PASSWORD + ' characters.');
  var salt = randomBytes_(16), iter = calibrateIterations_();
  var hash = pbkdf2_(toBytes_(password), salt, iter);
  var rec = { name: String(name || code).slice(0, 60), salt: b64_(salt), hash: b64_(hash), iter: iter, v: 1 };
  PropertiesService.getScriptProperties().setProperty(userKey_(code), JSON.stringify(rec));
  return code;
}
function removeUser_(code) {
  code = normCode_(code);
  PropertiesService.getScriptProperties().deleteProperty(userKey_(code));
}
function listUserCodes_() {
  var props = PropertiesService.getScriptProperties().getKeys();
  return props.filter(function (k) { return k.indexOf('user:') === 0; }).map(function (k) { return k.slice(5); }).sort();
}

function login_(p) {
  var code = normCode_(p.code), password = String(p.password || '');
  var rec = validCode_(code) ? getUser_(code) : null;
  // Do the same amount of work whether or not the code exists.
  var salt = rec ? Utilities.base64Decode(rec.salt) : randomBytes_(16);
  var iter = rec ? rec.iter : 5000;
  var got = pbkdf2_(toBytes_(password.slice(0, 256)), salt, iter);
  var ok = rec && sameBytes_(got, Utilities.base64Decode(rec.hash));
  if (!ok) {
    Utilities.sleep(800);                              // slows guessing; no lockout, so the owner can never be locked out
    throw fail_('bad-login', 'Wrong user code or password.');
  }
  var token = Utilities.getUuid() + Utilities.getUuid().replace(/-/g, '');
  var expires = Date.now() + SESSION_HOURS * 3600 * 1000;
  putSession_(token, { code: code, name: rec.name, expires: expires });
  return { token: token, expires: expires, user: { code: code, name: rec.name } };
}

function sessionKey_(token) { return 's:' + sha256Hex_(String(token)); }
function putSession_(token, rec) { CacheService.getScriptCache().put(sessionKey_(token), JSON.stringify(rec), SESSION_IDLE_SECONDS); }

function requireSession_(token) {
  if (!token || typeof token !== 'string' || token.length < 40 || token.length > 200) throw fail_('auth', 'Please sign in again.');
  var raw = CacheService.getScriptCache().get(sessionKey_(token));
  var rec = raw ? JSON.parse(raw) : null;
  if (!rec || rec.expires < Date.now() || !getUser_(rec.code)) {       // a removed user loses access immediately
    if (rec) CacheService.getScriptCache().remove(sessionKey_(token));
    throw fail_('auth', 'Please sign in again.');
  }
  putSession_(token, rec);                                              // slide the idle window
  return { code: rec.code, name: rec.name };
}
function logout_(token) { CacheService.getScriptCache().remove(sessionKey_(token)); return true; }

// ======================================================================
// 3. STORAGE AND ACTIONS
// ======================================================================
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
var RECEIPT_COLS = ['id', 'number', 'date', 'quote_id', 'quote_number', 'client', 'project', 'amount_cents', 'method', 'reference', 'description', 'stage_id', 'stage_name',
  'received_by_name', 'received_by_position', 'notes', 'status', 'void_reason', 'created_at', 'created_by', 'updated_at', 'updated_by', 'version'];
var TEXT_COLS_ = { Quotes: [1, 2, 4, 6, 7, 9, 10, 11, 12], Catalog: [1, 2, 3, 4, 5, 6, 7, 11, 12], Receipts: [1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22] };

function ss_() { return SpreadsheetApp.getActiveSpreadsheet(); }
function sheet_(name) { var s = ss_().getSheetByName(name); if (!s) { ensureSheets_(true); s = ss_().getSheetByName(name); } return s; }

function ensureSheets_(force) {
  var props = PropertiesService.getScriptProperties();
  if (!force && props.getProperty('sheetsReady') === '1') return;
  var defs = [['Quotes', QUOTE_COLS], ['QuoteData', ['key', 'part', 'json']], ['Catalog', CATALOG_COLS], ['Config', ['key', 'part', 'json']], ['Receipts', RECEIPT_COLS], ['Log', ['time', 'user', 'action', 'detail']]];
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
function deleteCatalog_(user, p) {
  var ids = Array.isArray(p.ids) ? p.ids.map(String).filter(Boolean) : [];
  if (!ids.length || ids.length > 2000) throw fail_('bad', 'Nothing to delete.');
  var drop = {}; ids.forEach(function (i) { drop[i] = 1; });
  var cur = catalogRead_(), keep = cur.filter(function (c) { return !drop[c.id]; });
  catalogWriteAll_(keep);
  // Packages must not point at deleted items. Saved quotes keep their own copy of every line, so they are not touched.
  var packages = getPackages_(), changed = false;
  packages.forEach(function (k) {
    var before = (k.lines || []).length;
    k.lines = (k.lines || []).filter(function (l) { return !drop[l.catalogId]; });
    if (k.lines.length !== before) changed = true;
  });
  if (changed) blobWrite_(sheet_('Config'), 'packages', JSON.stringify(packages));
  log_(user, 'catalog-delete', (cur.length - keep.length) + ' item(s)');
  return { removed: cur.length - keep.length, packages: packages };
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
  if (cur && cur.defaults && s.defaults && Number(cur.defaults.nextReceiptNumber) > Number(s.defaults.nextReceiptNumber || 0)) s.defaults.nextReceiptNumber = cur.defaults.nextReceiptNumber;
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

// ---------- receipts and statements of account ----------
// Receipts are never deleted: a wrong one is voided (with a reason) so the numbering and the audit trail stay intact.
function receiptFromRow_(r) {
  return { id: String(r[0]), number: String(r[1]), date: String(r[2]), quoteId: String(r[3]), quoteNumber: String(r[4]), client: String(r[5]), project: String(r[6]),
    amountCents: Math.round(num_(r[7])), method: String(r[8]), reference: String(r[9]), description: String(r[10]), stageId: String(r[11]), stageName: String(r[12]),
    receivedByName: String(r[13]), receivedByPosition: String(r[14]), notes: String(r[15]), status: String(r[16]) === 'void' ? 'void' : 'active', voidReason: String(r[17]),
    createdAt: String(r[18]), createdBy: String(r[19]), updatedAt: String(r[20]), updatedBy: String(r[21]), version: num_(r[22]) };
}
function receiptToRow_(x) {
  return [x.id, x.number, x.date, x.quoteId, x.quoteNumber, x.client, x.project, Math.round(num_(x.amountCents)), x.method, x.reference, x.description, x.stageId, x.stageName,
    x.receivedByName, x.receivedByPosition, x.notes, x.status, x.voidReason, x.createdAt, x.createdBy, x.updatedAt, x.updatedBy, num_(x.version)];
}
function receiptsRead_() {
  var sh = sheet_('Receipts'), last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, RECEIPT_COLS.length).getValues().map(function (r, i) { var x = receiptFromRow_(r); x.row = i + 2; return x; }).filter(function (x) { return x.id; });
}
function receiptFind_(id) { var all = receiptsRead_(); for (var i = 0; i < all.length; i++) if (all[i].id === id) return all[i]; return null; }
function receiptPublic_(x) { var o = {}; Object.keys(x).forEach(function (k) { if (k !== 'row') o[k] = x[k]; }); return o; }
function receiptStore_(x) {
  var sh = sheet_('Receipts'), row = receiptToRow_(x);
  if (x.row) sh.getRange(x.row, 1, 1, RECEIPT_COLS.length).setValues([row]);
  else { ensureRows_(sh, 1); sh.getRange(sh.getLastRow() + 1, 1, 1, RECEIPT_COLS.length).setValues([row]); }
}
function listReceipts_(p) {
  var qid = p && p.quoteId ? String(p.quoteId) : '';
  return receiptsRead_().filter(function (x) { return !qid || x.quoteId === qid; }).map(receiptPublic_)
    .sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : (a.number < b.number ? 1 : -1); });
}
function newReceiptNumber_() {
  var s = getSettings_() || {}, d = s.defaults || {};
  var prefix = String(d.receiptPrefix || 'AR').replace(/[^A-Za-z0-9-]/g, '').slice(0, 10) || 'AR';
  var all = receiptsRead_(), taken = {}; all.forEach(function (r) { taken[r.number] = 1; });
  var n = Number(d.nextReceiptNumber) > 0 ? Math.floor(Number(d.nextReceiptNumber)) : all.length + 1;
  var year = new Date().getFullYear(), number;
  do { number = prefix + '-' + year + '-' + ('0000' + n).slice(-4); n++; } while (taken[number]);   // a number is never reused, even after a void
  if (s.defaults) { s.defaults.nextReceiptNumber = n; blobWrite_(sheet_('Config'), 'settings', JSON.stringify(s)); }
  return number;
}
function isDate_(v) { return /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !isNaN(new Date(v + 'T00:00:00Z').getTime()); }
function saveReceipt_(user, p) {
  var r = p.receipt;
  if (!r || typeof r !== 'object' || Array.isArray(r)) throw fail_('bad', 'Invalid receipt.');
  if (!validId_(r.quoteId)) throw fail_('bad', 'Choose the quote this payment is for.');
  var idx = indexFind_(r.quoteId);
  if (!idx) throw fail_('not-found', 'Quote not found.');
  if (!isDate_(r.date)) throw fail_('bad', 'Enter the date the payment was received.');
  var amount = Math.round(num_(r.amountCents));
  if (!(amount > 0) || amount > 100000000000) throw fail_('bad', 'The amount must be more than zero.');
  var now = nowIso_(), x;
  if (!r.id) {
    x = { id: 'r_' + Utilities.getUuid().replace(/-/g, '').slice(0, 16), number: newReceiptNumber_(), status: 'active', voidReason: '', createdAt: now, createdBy: user.code, version: 0 };
  } else {
    x = receiptFind_(String(r.id));
    if (!x) throw fail_('not-found', 'Receipt not found.');
    if (x.version !== num_(r.version)) throw fail_('conflict', 'This receipt was changed by ' + (x.updatedBy || 'someone else') + ' at ' + x.updatedAt + '. Reload it first.', { updatedBy: x.updatedBy, updatedAt: x.updatedAt });
    if (x.status === 'void') throw fail_('frozen', 'This receipt is void. Restore it first to change it.');
  }
  x.date = r.date; x.quoteId = r.quoteId; x.quoteNumber = idx.number; x.client = idx.client; x.project = idx.project; x.amountCents = amount;
  x.method = str_(r.method, 40); x.reference = str_(r.reference, 80); x.description = str_(r.description, 200); x.stageId = str_(r.stageId, 60); x.stageName = str_(r.stageName, 120);
  x.receivedByName = str_(r.receivedByName, 80); x.receivedByPosition = str_(r.receivedByPosition, 80); x.notes = str_(r.notes, 1000);
  x.version = num_(x.version) + 1; x.updatedAt = now; x.updatedBy = user.code;
  receiptStore_(x); log_(user, 'receipt-save', x.number + ' ' + amount);
  return receiptPublic_(x);
}
function voidReceipt_(user, p) {
  var x = receiptFind_(String(p.id || ''));
  if (!x) throw fail_('not-found', 'Receipt not found.');
  if (x.version !== num_(p.version)) throw fail_('conflict', 'Reload this receipt first.');
  var doVoid = p.void !== false;
  if (doVoid && !String(p.reason || '').trim()) throw fail_('bad', 'Say why this receipt is being voided.');
  x.status = doVoid ? 'void' : 'active'; x.voidReason = doVoid ? str_(p.reason, 300) : '';
  x.version = x.version + 1; x.updatedAt = nowIso_(); x.updatedBy = user.code;
  receiptStore_(x); log_(user, doVoid ? 'receipt-void' : 'receipt-restore', x.number);
  return receiptPublic_(x);
}
function emptyStatement_(qid) { return { quoteId: qid, statementDate: '', dueDate: '', billingStageId: '', note: '', preparedBy: '', extras: [], version: 0, updatedAt: '', updatedBy: '' }; }
function getStatement_(p) {
  if (!validId_(p.quoteId)) throw fail_('not-found', 'Quote not found.');
  return readJson_(sheet_('Config'), 'statement:' + p.quoteId) || emptyStatement_(p.quoteId);
}
function saveStatement_(user, p) {
  var st = p.statement;
  if (!st || typeof st !== 'object' || Array.isArray(st) || !validId_(st.quoteId)) throw fail_('bad', 'Invalid statement.');
  if (!indexFind_(st.quoteId)) throw fail_('not-found', 'Quote not found.');
  var cur = getStatement_({ quoteId: st.quoteId });
  if (num_(cur.version) !== num_(st.version)) throw fail_('conflict', 'This statement was changed by ' + (cur.updatedBy || 'someone else') + '. Reload it first.', { updatedBy: cur.updatedBy, updatedAt: cur.updatedAt });
  var extras = Array.isArray(st.extras) ? st.extras : [];
  if (extras.length > 200) throw fail_('bad', 'Too many extra lines.');
  var out = {
    quoteId: st.quoteId, statementDate: isDate_(st.statementDate) ? st.statementDate : '', dueDate: isDate_(st.dueDate) ? st.dueDate : '', billingStageId: str_(st.billingStageId, 60),
    note: str_(st.note, 2000), preparedBy: str_(st.preparedBy, 60), version: num_(cur.version) + 1, updatedAt: nowIso_(), updatedBy: user.code,
    extras: extras.map(function (e) {
      var a = Math.round(num_(e && e.amount));
      if (Math.abs(a) > 100000000000) throw fail_('bad', 'An extra line has too large an amount.');
      return { id: str_(e && e.id, 40), date: isDate_(e && e.date) ? e.date : '', description: str_(e && e.description, 200), amount: a };
    })
  };
  writeJson_(sheet_('Config'), 'statement:' + st.quoteId, out);
  log_(user, 'statement-save', st.quoteId);
  return out;
}
function allStatements_() {
  var sh = sheet_('Config'), last = sh.getLastRow(), out = {};
  if (last < 2) return out;
  var keys = {};
  sh.getRange(2, 1, last - 1, 1).getValues().forEach(function (r) { var k = String(r[0]); if (k.indexOf('statement:') === 0) keys[k] = 1; });
  Object.keys(keys).forEach(function (k) { var j = readJson_(sh, k); if (j) out[k.slice(10)] = j; });
  return out;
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
  return { format: 'exoid-smart-quote', version: 1, exportedAt: nowIso_(), settings: getSettings_(), catalog: catalogRead_(), packages: getPackages_(), quotes: quotes, revisions: revisions,
    receipts: receiptsRead_().map(receiptPublic_), statements: allStatements_() };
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
  if (Array.isArray(d.receipts)) {
    var have = {}; receiptsRead_().forEach(function (x) { have[x.id] = x; });
    d.receipts.forEach(function (r) {
      if (!r || !/^r_[a-z0-9]{6,40}$/.test(String(r.id))) return;
      var x = { id: String(r.id), number: str_(r.number, 40), date: str_(r.date, 10), quoteId: str_(r.quoteId, 60), quoteNumber: str_(r.quoteNumber, 40), client: str_(r.client, 200), project: str_(r.project, 200),
        amountCents: Math.round(num_(r.amountCents)), method: str_(r.method, 40), reference: str_(r.reference, 80), description: str_(r.description, 200), stageId: str_(r.stageId, 60), stageName: str_(r.stageName, 120),
        receivedByName: str_(r.receivedByName, 80), receivedByPosition: str_(r.receivedByPosition, 80), notes: str_(r.notes, 1000), status: r.status === 'void' ? 'void' : 'active', voidReason: str_(r.voidReason, 300),
        createdAt: str_(r.createdAt, 40), createdBy: str_(r.createdBy, 40), updatedAt: str_(r.updatedAt, 40), updatedBy: str_(r.updatedBy, 40), version: num_(r.version) };
      if (have[x.id]) x.row = have[x.id].row;
      receiptStore_(x);
    });
  }
  if (d.statements && typeof d.statements === 'object') {
    Object.keys(d.statements).forEach(function (qid) { if (validId_(qid) && d.statements[qid] && d.statements[qid].quoteId === qid) writeJson_(sheet_('Config'), 'statement:' + qid, d.statements[qid]); });
  }
  log_(user, 'import', Object.keys(d).join(','));
  return true;
}

// ======================================================================
// 4. OWNER TOOLS AND BACKUPS
// ======================================================================
/**
 * Owner tools, run from the Sheet's "Exoid" menu. None of these are reachable from the web API.
 */
var BACKUP_KEEP = 30;
var BACKUP_FOLDER_NAME = 'Exoid Smart Quote backups';

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Exoid')
    .addItem('1. Set up the sheets', 'menuSetupSheets')
    .addItem('2. Add a user or change a password', 'menuUserDialog')
    .addItem('3. Show user codes', 'menuListUsers')
    .addItem('4. Remove a user', 'menuRemoveUser')
    .addSeparator()
    .addItem('Turn on daily backups', 'menuEnableBackups')
    .addItem('Back up now', 'menuBackupNow')
    .addToUi();
}

function menuSetupSheets() {
  ensureSheets_(true);
  SpreadsheetApp.getUi().alert('Done. The Quotes, QuoteData, Catalog, Config, Receipts and Log tabs are ready.\n\nNext: Exoid > Add a user or change a password.');
}

function menuUserDialog() {
  var html = HtmlService.createHtmlOutput(SETUP_DIALOG_HTML_).setWidth(420).setHeight(380);
  SpreadsheetApp.getUi().showModalDialog(html, 'Add a user or change a password');
}

/** Called by the dialog. The password goes straight to a salted hash; it is not stored or logged. */
function setupUser(code, name, password, confirm) {
  if (password !== confirm) throw new Error('The two passwords do not match.');
  ensureSheets_(true);
  var saved = saveUserPassword_(code, name, password);
  return 'Saved user ' + saved + '. You can sign in now.';
}

function menuListUsers() {
  var codes = listUserCodes_();
  SpreadsheetApp.getUi().alert(codes.length ? 'User codes:\n\n' + codes.join('\n') : 'No users yet. Use "Add a user or change a password".');
}
function menuRemoveUser() {
  var ui = SpreadsheetApp.getUi();
  var r = ui.prompt('Remove a user', 'User code to remove (they are signed out immediately):', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  var code = normCode_(r.getResponseText());
  if (listUserCodes_().indexOf(code) < 0) return ui.alert('No such user code.');
  if (listUserCodes_().length === 1) return ui.alert('That is the only user. Add another one first, so you are not locked out.');
  removeUser_(code);
  ui.alert('Removed ' + code + '.');
}

// ---------- backups ----------
function backupFolder_() {
  var props = PropertiesService.getScriptProperties(), id = props.getProperty('backupFolderId');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) { /* folder was deleted: make a new one */ } }
  var folder = DriveApp.createFolder(BACKUP_FOLDER_NAME);
  props.setProperty('backupFolderId', folder.getId());
  return folder;
}
function backupNow_(label) {
  var folder = backupFolder_();
  var stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HHmm');
  var name = 'Exoid Smart Quote backup ' + stamp + (label ? ' (' + label + ')' : '');
  DriveApp.getFileById(ss_().getId()).makeCopy(name, folder);
  var files = [], it = folder.getFiles();
  while (it.hasNext()) { var f = it.next(); if (f.getName().indexOf('Exoid Smart Quote backup ') === 0) files.push(f); }
  files.sort(function (a, b) { return b.getDateCreated() - a.getDateCreated(); });
  files.slice(BACKUP_KEEP).forEach(function (f) { f.setTrashed(true); });          // keep the newest BACKUP_KEEP
  return name;
}
function dailyBackup() { backupNow_('daily'); }
function menuBackupNow() { var n = backupNow_('manual'); SpreadsheetApp.getUi().alert('Backed up as:\n' + n + '\n\nIn the Drive folder "' + BACKUP_FOLDER_NAME + '".'); }
function menuEnableBackups() {
  ScriptApp.getProjectTriggers().filter(function (t) { return t.getHandlerFunction() === 'dailyBackup'; }).forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('dailyBackup').timeBased().everyDays(1).atHour(2).create();
  SpreadsheetApp.getUi().alert('Daily backups are on (about 2 AM). The newest ' + BACKUP_KEEP + ' are kept in the Drive folder "' + BACKUP_FOLDER_NAME + '".');
}

// The password dialog (masked input), kept inside this file so only one file has to be pasted.
var SETUP_DIALOG_HTML_ = `<!DOCTYPE html>
<html>
<head>
<base target="_top">
<style>
  body { font: 14px/1.4 Arial, sans-serif; margin: 16px; color: #1b1b1f; }
  label { display: block; margin: 10px 0 3px; font-weight: bold; font-size: 12px; }
  input { width: 100%; box-sizing: border-box; padding: 7px; font-size: 14px; border: 1px solid #bbb; border-radius: 4px; }
  button { margin-top: 14px; padding: 8px 16px; font-size: 14px; background: #1b1b1f; color: #fff; border: 0; border-radius: 4px; cursor: pointer; }
  button:disabled { opacity: .5; }
  #msg { margin-top: 10px; min-height: 20px; }
  .err { color: #c53030; } .ok { color: #1e8e5a; }
  small { color: #666; }
</style>
</head>
<body>
  <label for="code">User code</label>
  <input id="code" autocomplete="off" placeholder="letters and digits">
  <label for="name">Name shown in the app</label>
  <input id="name" autocomplete="off">
  <label for="pw">Password <small>(at least 10 characters)</small></label>
  <input id="pw" type="password" autocomplete="new-password">
  <label for="pw2">Repeat password</label>
  <input id="pw2" type="password" autocomplete="new-password">
  <button id="go" onclick="save()">Save</button>
  <div id="msg"></div>
<script>
  function save() {
    var b = document.getElementById('go'), m = document.getElementById('msg');
    b.disabled = true; m.className = ''; m.textContent = 'Saving…';
    google.script.run
      .withSuccessHandler(function (t) { m.className = 'ok'; m.textContent = t; document.getElementById('pw').value = ''; document.getElementById('pw2').value = ''; b.disabled = false; })
      .withFailureHandler(function (e) { m.className = 'err'; m.textContent = e.message || String(e); b.disabled = false; })
      .setupUser(document.getElementById('code').value, document.getElementById('name').value, document.getElementById('pw').value, document.getElementById('pw2').value);
  }
</script>
</body>
</html>
`;
