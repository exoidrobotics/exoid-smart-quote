// Runs the real apps-script/*.gs files in a Node vm with in-memory stand-ins for the Google services.
// Used by the backend tests and by tests/dev-server.js. Made-up data only.
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'apps-script');
const signed = (buf) => Array.from(buf, (b) => (b << 24) >> 24);
const unsigned = (v) => (typeof v === 'string' ? Buffer.from(v, 'utf8') : Buffer.from(v.map((b) => b & 255)));

class MockSheet {
  constructor(name, rows = 1000, cols = 26) { this.name = name; this.rows = rows; this.cols = cols; this.cells = new Map(); this.textCols = new Set(); this.inserted = 0; }
  getMaxRows() { return this.rows; }
  insertRowsAfter(pos, n) { this.rows += n; this.inserted += n; }
  getLastRow() { let last = 0; for (const [k, v] of this.cells) if (v !== '' && v !== null && v !== undefined) last = Math.max(last, Number(k.split(':')[0])); return last; }
  setFrozenRows() {}
  getRange(r, c, nr = 1, nc = 1) {
    const sh = this, check = () => { if (r < 1 || c < 1 || r + nr - 1 > sh.rows || c + nc - 1 > sh.cols) throw new Error(`Range out of bounds on ${sh.name}: ${r},${c},${nr},${nc} (rows ${sh.rows})`); };
    return {
      getValues() { check(); const out = []; for (let i = 0; i < nr; i++) { const row = []; for (let j = 0; j < nc; j++) row.push(sh.cells.get(`${r + i}:${c + j}`) ?? ''); out.push(row); } return out; },
      getValue() { check(); return sh.cells.get(`${r}:${c}`) ?? ''; },
      setValues(vals) {
        check(); if (vals.length !== nr || vals.some((row) => row.length !== nc)) throw new Error('setValues: size mismatch');
        vals.forEach((row, i) => row.forEach((v, j) => {
          const col = c + j;
          if (typeof v === 'string' && v.length > 50000) throw new Error('Cell text exceeds the 50000 character limit');
          if (sh.textCols.has(col) && v !== '' && v !== null) v = String(v);                         // plain-text format keeps text as text
          else if (typeof v === 'string' && v.startsWith('=')) v = '#FORMULA:' + v;                   // anywhere else it would run as a formula
          sh.cells.set(`${r + i}:${col}`, v);
        }));
        return this;
      },
      clearContent() { check(); for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) sh.cells.delete(`${r + i}:${c + j}`); return this; },
      setNumberFormat(f) { if (f === '@') for (let j = 0; j < nc; j++) sh.textCols.add(c + j); return this; },
      setFontWeight() { return this; },
    };
  }
}

export function makeBackend() {
  const clock = { t: Date.UTC(2026, 11, 4, 8, 0, 0) };
  const RealDate = Date;
  class MockDate extends RealDate { constructor(...a) { super(...(a.length ? a : [clock.t])); } static now() { return clock.t; } }
  const calls = { sleep: [], lockWait: 0, lockRelease: 0, backups: [], errors: [] };
  const sheets = new Map(), props = new Map(), cache = new Map();
  const spreadsheet = { getId: () => 'SHEET_ID', getSheetByName: (n) => sheets.get(n) || null, insertSheet: (n) => { const s = new MockSheet(n); sheets.set(n, s); return s; } };
  let locked = false;
  const folderFiles = [];
  const folder = { getId: () => 'FOLDER_ID', getFiles: () => { let i = 0; return { hasNext: () => i < folderFiles.length, next: () => folderFiles[i++] }; } };
  const sandbox = {
    console: { log() {}, error: (m) => calls.errors.push(String(m)) },
    Date: MockDate, JSON, Math, Object, Array, String, Number, isFinite, parseInt, Error,
    Utilities: {
      getUuid: () => crypto.randomUUID(),
      computeHmacSha256Signature: (value, key) => signed(crypto.createHmac('sha256', unsigned(key)).update(unsigned(value)).digest()),
      computeDigest: (alg, value) => signed(crypto.createHash('sha256').update(unsigned(value)).digest()),
      DigestAlgorithm: { SHA_256: 'SHA_256' },
      base64Encode: (b) => unsigned(b).toString('base64'),
      base64Decode: (s) => signed(Buffer.from(s, 'base64')),
      newBlob: (s) => ({ getBytes: () => signed(Buffer.from(s, 'utf8')) }),
      sleep: (ms) => { calls.sleep.push(ms); },
      formatDate: (d) => d.toISOString().slice(0, 16).replace('T', ' ').replace(':', ''),
    },
    Session: { getScriptTimeZone: () => 'Asia/Manila' },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (props.has(k) ? props.get(k) : null), setProperty: (k, v) => props.set(k, String(v)), deleteProperty: (k) => props.delete(k), getKeys: () => [...props.keys()] }) },
    CacheService: { getScriptCache: () => ({
      get: (k) => { const e = cache.get(k); if (!e) return null; if (e.exp < clock.t) { cache.delete(k); return null; } return e.v; },
      put: (k, v, ttl) => { cache.set(k, { v, exp: clock.t + ttl * 1000 }); }, remove: (k) => cache.delete(k) }) },
    LockService: { getScriptLock: () => ({ waitLock: () => { if (locked) throw new Error('Could not obtain lock'); locked = true; calls.lockWait++; }, releaseLock: () => { locked = false; calls.lockRelease++; } }) },
    ContentService: { MimeType: { JSON: 'JSON' }, createTextOutput: (s) => ({ s, setMimeType() { return this; }, getContent() { return s; } }) },
    SpreadsheetApp: { getActiveSpreadsheet: () => spreadsheet },
    DriveApp: {
      createFolder: () => folder, getFolderById: () => folder,
      getFileById: () => ({ makeCopy: (name) => { const f = { getName: () => name, getDateCreated: () => new RealDate(clock.t + folderFiles.length), setTrashed: () => { folderFiles.splice(folderFiles.indexOf(f), 1); } }; folderFiles.push(f); calls.backups.push(name); return f; } }),
    },
    ScriptApp: { getProjectTriggers: () => [], newTrigger: () => ({ timeBased: () => ({ everyDays: () => ({ atHour: () => ({ create() {} }) }) }) }), deleteTrigger() {} },
  };
  const ctx = vm.createContext(sandbox);
  for (const f of ['Code.gs', 'Auth.gs', 'Store.gs', 'Setup.gs']) vm.runInContext(fs.readFileSync(path.join(DIR, f), 'utf8'), ctx, { filename: f });
  const run = (code) => vm.runInContext(code, ctx);
  const post = (obj) => JSON.parse(run('doPost').call(null, { postData: { contents: typeof obj === 'string' ? obj : JSON.stringify(obj) } }).getContent());
  const get = () => JSON.parse(run('doGet')().getContent());
  const call = (action, payload, token) => post({ action, token, payload });
  const addUser = (code = 'TEST1', name = 'Test User', pw = 'made-up-password-123') => run('saveUserPassword_').call(null, code, name, pw);
  const login = (code = 'TEST1', pw = 'made-up-password-123') => call('login', { code, password: pw });
  return { clock, calls, sheets, props, cache, run, post, get, call, addUser, login, ctx, folderFiles };
}
