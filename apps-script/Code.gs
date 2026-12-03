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
