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
