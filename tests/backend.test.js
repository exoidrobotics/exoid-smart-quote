// Backend tests: the real Apps Script code against simulated Google services. Made-up data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { makeBackend } from './gas-harness.js';

const PW = 'made-up-password-123';
function ready() {
  const b = makeBackend(); b.addUser('TEST1', 'Test User', PW); b.addUser('TEST2', 'Second User', 'another-made-up-pass');
  const t1 = b.login('TEST1', PW).data.token, t2 = b.login('TEST2', 'another-made-up-pass').data.token;
  return { b, t1, t2 };
}
const settings = () => ({ company: { name: 'Demo Co' }, defaults: { quotePrefix: 'EXR', nextNumber: 1, validityDays: 30 }, systemTypes: [], signatories: [] });
const quote = (extra = {}) => ({ client: { name: 'Client A' }, project: { name: 'Home A' }, systems: [], summary: { total: 123456 }, ...extra });

test('PBKDF2 matches the standard implementation', () => {
  const { b } = ready();
  for (const iter of [1, 2, 50, 1500]) {
    const got = b.run('pbkdf2_')(b.run('toBytes_')('pässword'), [1, 2, 3, 250, 255, 0, 9, 8], iter);
    const want = crypto.pbkdf2Sync('pässword', Buffer.from([1, 2, 3, 250, 255, 0, 9, 8]), iter, 32, 'sha256');
    assert.equal(Buffer.from(got.map((x) => x & 255)).toString('hex'), want.toString('hex'), `iterations ${iter}`);
  }
});

test('passwords: minimum length, only salted hash stored, nothing readable', () => {
  const b = makeBackend();
  assert.throws(() => b.addUser('AB', 'x', 'long-enough-password'), /User code/);
  assert.throws(() => b.addUser('OWNER', 'x', 'short'), /at least 10/);
  b.addUser('OWNER', 'Owner', 'a very long made-up password');
  const raw = b.props.get('user:OWNER'); const rec = JSON.parse(raw);
  assert.deepEqual(Object.keys(rec).sort(), ['hash', 'iter', 'name', 'salt', 'v']);
  assert.ok(!raw.includes('very long'));
  assert.ok(rec.iter >= 2000);
  b.addUser('OWNER', 'Owner', 'a very long made-up password');       // same password again: different salt, different hash
  assert.notEqual(JSON.parse(b.props.get('user:OWNER')).hash, rec.hash);
});

test('login: wrong code or password gives the same message and slows the guess', () => {
  const b = makeBackend(); b.addUser('TEST1', 'Test User', PW);
  const a = b.login('NOBODY', PW), c = b.login('TEST1', 'wrong-password-xx');
  for (const r of [a, c]) { assert.equal(r.ok, false); assert.equal(r.error.code, 'bad-login'); assert.equal(r.error.message, 'Wrong user code or password.'); }
  assert.equal(b.calls.sleep.length, 2);
  assert.equal(b.login('test1', PW).ok, true, 'code is not case sensitive');
  for (let i = 0; i < 12; i++) b.login('TEST1', 'wrong-' + i);        // many failures never lock the owner out
  assert.equal(b.login('TEST1', PW).ok, true);
});

test('token: random, long, only its hash is cached', () => {
  const { b, t1, t2 } = ready();
  assert.ok(t1.length >= 60 && t1 !== t2);
  for (const k of b.cache.keys()) { assert.ok(k.startsWith('s:') && !k.includes(t1) && !k.includes(t2)); }
  for (const e of b.cache.values()) assert.ok(!e.v.includes(t1));
});

test('no data without a valid token: every action, GET, bad tokens', () => {
  const { b } = ready();
  const actions = Object.keys(b.run('ACTIONS_'));
  assert.ok(actions.length >= 15);
  for (const a of [...actions, 'doesNotExist']) for (const tok of [undefined, '', 'x'.repeat(60), 12345, null]) {
    const r = b.call(a, { id: 'q_abcdef12' }, tok);
    assert.equal(r.ok, false, a); assert.equal(r.error.code, 'auth', `${a} with ${String(tok).slice(0, 5)}`); assert.equal(r.data, undefined);
  }
  const g = b.get(); assert.deepEqual(Object.keys(g.data).sort(), ['api', 'service']);
  assert.equal(b.post('not json').ok, false); assert.equal(b.post('{"action":').ok, false);
});

test('logout, expiry, idle timeout and removed users', () => {
  const { b, t1, t2 } = ready();
  assert.equal(b.call('bootstrap', {}, t1).ok, true);
  assert.equal(b.call('logout', {}, t1).data, true);
  assert.equal(b.call('bootstrap', {}, t1).error.code, 'auth', 'logged-out token');
  // sliding idle window: use every 5 hours, still fine; hard stop at 12 hours
  b.clock.t += 5 * 3600e3; assert.equal(b.call('bootstrap', {}, t2).ok, true);
  b.clock.t += 5 * 3600e3; assert.equal(b.call('bootstrap', {}, t2).ok, true);
  b.clock.t += 3 * 3600e3; assert.equal(b.call('bootstrap', {}, t2).error.code, 'auth', 'expired after 12 hours');
  const t3 = b.login('TEST1', PW).data.token; b.clock.t += 7 * 3600e3;
  assert.equal(b.call('bootstrap', {}, t3).error.code, 'auth', 'idle for 7 hours');
  const t4 = b.login('TEST2', 'another-made-up-pass').data.token; b.run('removeUser_')('TEST2');
  assert.equal(b.call('bootstrap', {}, t4).error.code, 'auth', 'removed user is out immediately');
});

test('quotes: create, number, save, conflict, freeze, revisions', () => {
  const { b, t1, t2 } = ready();
  b.call('saveSettings', { settings: settings() }, t1);
  const n1 = b.call('saveQuote', { quote: quote() }, t1).data, n2 = b.call('saveQuote', { quote: quote() }, t2).data;
  assert.match(n1.number, /^EXR-2026-0001$/); assert.match(n2.number, /^EXR-2026-0002$/);
  assert.equal(n1.createdBy, 'TEST1'); assert.equal(n1.version, 1); assert.equal(n1.status, 'draft');
  const s1 = b.call('saveQuote', { quote: { ...n1, client: { name: 'Edited' } } }, t1).data; assert.equal(s1.version, 2);
  const clash = b.call('saveQuote', { quote: { ...n1, client: { name: 'Stale edit' } } }, t2);          // t2 still holds version 1
  assert.equal(clash.error.code, 'conflict'); assert.match(clash.error.message, /TEST1/);
  assert.equal(b.call('getQuote', { id: n1.id }, t2).data.client.name, 'Edited', 'a conflicting save changes nothing');
  assert.equal(b.call('saveQuote', { quote: { ...s1, number: 'HACK-1', rev: 9, status: 'accepted', createdBy: 'X' } }, t1).data.number, n1.number, 'server owns number/rev/status');
  const cur = b.call('getQuote', { id: n1.id }, t1).data;
  assert.equal(cur.rev, 0); assert.equal(cur.status, 'draft'); assert.equal(cur.createdBy, 'TEST1');
  // send, freeze, revise
  assert.equal(b.call('markSent', { id: n1.id, version: 1 }, t1).error.code, 'conflict', 'stale version cannot be marked as sent');
  const sent = b.call('markSent', { id: n1.id, version: cur.version }, t1).data;
  assert.equal(sent.status, 'sent'); assert.equal(sent.revisions.length, 1); assert.equal(sent.revisions[0].total, 123456);
  assert.equal(b.call('saveQuote', { quote: { ...sent, client: { name: 'Changed after sending' } } }, t1).error.code, 'frozen');
  const rev1 = b.call('newRevision', { id: n1.id }, t1).data; assert.equal(rev1.rev, 1); assert.equal(rev1.status, 'draft');
  b.call('saveQuote', { quote: { ...rev1, client: { name: 'Revision 1 edit' } } }, t1);
  assert.equal(b.call('getRevision', { id: n1.id, rev: 0 }, t1).data.client.name, 'Edited', 'the sent copy is exactly what was sent');
  assert.equal(b.call('getRevision', { id: n1.id, rev: 5 }, t1).error.code, 'not-found');
  const sent1 = b.call('markSent', { id: n1.id, version: b.call('getQuote', { id: n1.id }, t1).data.version }, t1).data;
  assert.equal(b.call('setStatus', { id: n1.id, status: 'accepted', version: sent1.version }, t1).data.status, 'accepted');
  assert.equal(b.call('setStatus', { id: n1.id, status: 'hacked', version: 99 }, t1).error.code, 'bad');
  assert.equal(b.call('setStatus', { id: n2.id, status: 'accepted', version: 1 }, t1).error.code, 'bad', 'a draft must be sent first');
});

test('quotes: list, duplicate, trash and restore; numbers are never reused', () => {
  const { b, t1 } = ready(); b.call('saveSettings', { settings: settings() }, t1);
  const a = b.call('saveQuote', { quote: quote() }, t1).data;
  const dup = b.call('duplicateQuote', { id: a.id }, t1).data;
  assert.notEqual(dup.number, a.number); assert.match(dup.project.name, /\(copy\)$/); assert.equal(dup.status, 'draft');
  assert.equal(b.call('listQuotes', {}, t1).data.length, 2);
  assert.equal(b.call('deleteQuote', { id: a.id }, t1).data, true);
  assert.equal(b.call('listQuotes', {}, t1).data.length, 1); assert.equal(b.call('listQuotes', { trash: true }, t1).data[0].id, a.id);
  assert.equal(b.call('restoreQuote', { id: a.id }, t1).data, true); assert.equal(b.call('listQuotes', {}, t1).data.length, 2);
  const after = b.call('saveQuote', { quote: b.call('getQuote', { id: a.id }, t1).data }, t1);
  assert.equal(after.ok, true, 'deleting and restoring does not break the version');
  const nums = new Set(b.call('listQuotes', {}, t1).data.map((q) => q.number)); assert.equal(nums.size, 2);
  b.call('saveSettings', { settings: { ...settings(), defaults: { quotePrefix: 'EXR', nextNumber: 1 } } }, t1);       // a stale browser tries to rewind the counter
  const next = b.call('saveQuote', { quote: quote() }, t1).data; assert.ok(!nums.has(next.number));
  assert.equal(b.call('getQuote', { id: 'q_nope1234' }, t1).error.code, 'not-found'); assert.equal(b.call('getQuote', { id: '../x' }, t1).error.code, 'not-found');
});

test('large quotes are split into cells under the 50,000 character limit, and shrink cleanly', () => {
  const { b, t1 } = ready(); b.call('saveSettings', { settings: settings() }, t1);
  const big = quote({ systems: Array.from({ length: 60 }, (_, i) => ({ name: 'System ' + i, lines: Array.from({ length: 40 }, (_, j) => ({ name: 'Line ' + j + ' ' + 'x'.repeat(60), qty: j })) })) });
  assert.ok(JSON.stringify(big).length > 150000);
  const saved = b.call('saveQuote', { quote: big }, t1);
  assert.equal(saved.ok, true, saved.error && saved.error.message);
  const back = b.call('getQuote', { id: saved.data.id }, t1).data; assert.equal(back.systems.length, 60); assert.equal(back.systems[59].lines[39].name, big.systems[59].lines[39].name);
  const rows = (id) => b.run('blobRows_')(b.sheets.get('QuoteData'), id + '|cur').length;
  const many = rows(saved.data.id); assert.ok(many >= 4);
  const small = b.call('saveQuote', { quote: { ...back, systems: [{ name: 'only one' }] } }, t1).data;
  assert.equal(b.call('getQuote', { id: small.id }, t1).data.systems.length, 1);
  assert.equal(rows(small.id), 1, 'leftover chunks are cleared');
  const huge = quote({ blob: 'y'.repeat(1100000) }); assert.equal(b.call('saveQuote', { quote: huge }, t1).error.code, 'too-big');
});

test('text that looks like a formula is stored as text and read back unchanged', () => {
  const { b, t1 } = ready(); b.call('saveSettings', { settings: settings() }, t1);
  const evil = '=HYPERLINK("http://example.com","click")';
  const q = b.call('saveQuote', { quote: quote({ client: { name: evil }, project: { name: '+SUM(1,1)' } }) }, t1).data;
  assert.equal(b.call('getQuote', { id: q.id }, t1).data.client.name, evil);
  const listed = b.call('listQuotes', {}, t1).data[0]; assert.equal(listed.client, evil); assert.equal(listed.project, '+SUM(1,1)');
  for (const sh of b.sheets.values()) for (const v of sh.cells.values()) assert.ok(!String(v).startsWith('#FORMULA:'), 'a cell would have become a formula');
  const cat = b.call('saveCatalog', { items: [{ name: '=cmd|calc', unit: '@x', unitCost: 5, kind: 'material', system: 's' }] }, t1).data;
  assert.equal(cat[0].name, '=cmd|calc');
  for (const sh of b.sheets.values()) for (const v of sh.cells.values()) assert.ok(!String(v).startsWith('#FORMULA:'));
});

test('catalog: upsert keeps flags, import/export round trip, backup before import', () => {
  const { b, t1 } = ready();
  const first = b.call('saveCatalog', { items: [{ name: 'Switch', kind: 'material', unit: 'pc', unitCost: 950.5, device: true, system: 'lighting' }, { name: 'Tech', kind: 'labor', unit: 'man-day', unitCost: 850 }] }, t1).data;
  assert.equal(first.length, 2); assert.equal(first[0].device, true); assert.equal(first[0].unitCost, 950.5); assert.equal(first[1].device, false); assert.equal(first[1].active, true);
  const upd = b.call('saveCatalog', { items: [{ ...first[0], unitCost: 1000, active: false, device: false }] }, t1).data;
  assert.equal(upd.length, 2); assert.equal(upd[0].unitCost, 1000); assert.equal(upd[0].active, false); assert.equal(upd[0].device, false);
  b.call('savePackages', { packages: [{ id: 'p1', name: 'Pkg', lines: [{ catalogId: first[0].id, qty: 3, days: 2 }] }] }, t1);
  b.call('saveSettings', { settings: settings() }, t1);
  const q = b.call('saveQuote', { quote: quote() }, t1).data; b.call('markSent', { id: q.id, version: q.version }, t1);
  const exp = b.call('exportAll', {}, t1).data;
  assert.equal(exp.format, 'exoid-smart-quote'); assert.equal(exp.catalog.length, 2); assert.equal(exp.packages[0].lines[0].days, 2); assert.ok(exp.quotes[q.id]); assert.ok(exp.revisions[q.id + ':0']);
  const b2 = makeBackend(); b2.addUser('TEST1', 'T', PW); const tt = b2.login('TEST1', PW).data.token;
  assert.equal(b2.call('importAll', { data: exp }, tt).data, true);
  assert.equal(b2.calls.backups.length, 1, 'a backup copy is made before importing');
  const again = b2.call('exportAll', {}, tt).data;
  assert.deepEqual(again.catalog.map((c) => c.name), ['Switch', 'Tech']); assert.equal(again.quotes[q.id].number, q.number); assert.equal(again.revisions[q.id + ':0'].status, 'sent');
  assert.equal(b2.call('importAll', { data: { format: 'other' } }, tt).error.code, 'bad');
  assert.equal(b2.call('getRevision', { id: q.id, rev: 0 }, tt).ok, true);
});

test('backup keeps only the newest 30 copies', () => {
  const b = makeBackend();
  for (let i = 0; i < 34; i++) b.run('backupNow_')('daily');
  assert.equal(b.folderFiles.length, 30); assert.equal(b.calls.backups.length, 34);
});

test('writes take the lock and always release it, reads do not lock', () => {
  const { b, t1 } = ready(); const w0 = b.calls.lockWait;
  b.call('bootstrap', {}, t1); b.call('listQuotes', {}, t1); assert.equal(b.calls.lockWait, w0);
  b.call('saveSettings', { settings: settings() }, t1); b.call('saveQuote', { quote: quote() }, t1); b.call('saveQuote', { quote: 'nonsense' }, t1); b.call('deleteQuote', { id: 'q_missing123' }, t1);
  assert.equal(b.calls.lockWait, w0 + 4); assert.equal(b.calls.lockRelease, b.calls.lockWait, 'lock released even when the handler fails');
});

test('the setup dialog function checks the confirmation and hides nothing in logs', () => {
  const b = makeBackend();
  assert.throws(() => b.run('setupUser')('OWNER', 'Owner', 'a very long made-up password', 'different one'), /do not match/);
  assert.match(b.run('setupUser')('owner', 'Owner', 'a very long made-up password', 'a very long made-up password'), /Saved user OWNER/);
  assert.equal(b.login('OWNER', 'a very long made-up password').ok, true);
  assert.ok(!b.calls.errors.join('').includes('made-up password'));
});

test('catalog delete: removes rows, prunes packages, leaves saved quotes alone, needs a token', () => {
  const { b, t1 } = ready(); b.call('saveSettings', { settings: settings() }, t1);
  const items = b.call('saveCatalog', { items: ['A', 'B', 'C', 'D'].map((n) => ({ name: 'Item ' + n, kind: 'material', unit: 'pc', unitCost: 100, system: 's' })) }, t1).data;
  assert.equal(items.length, 4);
  b.call('savePackages', { packages: [{ id: 'p1', name: 'P', lines: [{ catalogId: items[0].id, qty: 1 }, { catalogId: items[1].id, qty: 2 }, { catalogId: items[2].id, qty: 3 }] }, { id: 'p2', name: 'Q', lines: [{ catalogId: items[0].id, qty: 1 }] }] }, t1);
  const q = b.call('saveQuote', { quote: quote({ systems: [{ name: 'S', lines: [{ name: 'Item A', unitCost: 100, qty: 4, catalogId: items[0].id }] }] }) }, t1).data;
  assert.equal(b.call('deleteCatalog', { ids: [items[0].id] }, undefined).error.code, 'auth');
  assert.equal(b.call('deleteCatalog', { ids: [] }, t1).error.code, 'bad');
  const r = b.call('deleteCatalog', { ids: [items[0].id, items[2].id, 'cat_does_not_exist'] }, t1).data;
  assert.equal(r.removed, 2);
  assert.deepEqual(b.call('bootstrap', {}, t1).data.catalog.map((c) => c.name), ['Item B', 'Item D']);
  assert.deepEqual(r.packages[0].lines.map((l) => l.catalogId), [items[1].id], 'package lines for deleted items are removed');
  assert.deepEqual(r.packages[1].lines, [], 'a package that only held deleted items is kept, now empty');
  assert.deepEqual(b.call('bootstrap', {}, t1).data.packages, r.packages, 'and the packages are saved');
  const kept = b.call('getQuote', { id: q.id }, t1).data; assert.equal(kept.systems[0].lines[0].name, 'Item A'); assert.equal(kept.systems[0].lines[0].unitCost, 100);
  assert.equal(b.call('saveCatalog', { items: [{ ...items[1], unitCost: 250.5 }] }, t1).data.find((c) => c.id === items[1].id).unitCost, 250.5, 'inline price edit saves one item');
  assert.equal(b.call('bootstrap', {}, t1).data.catalog.length, 2, 'and does not bring deleted items back');
});

test('receipts: numbering, validation, conflicts, void, export/import', () => {
  const { b, t1, t2 } = ready();
  b.call('saveSettings', { settings: settings() }, t1);
  const q = b.call('saveQuote', { quote: quote() }, t1).data;
  const rc = (extra = {}) => ({ quoteId: q.id, date: '2026-03-01', amountCents: 5000000, method: 'Cash', stageName: 'Down payment', receivedByName: 'Test Person', ...extra });
  assert.equal(b.call('saveReceipt', { receipt: rc({ quoteId: 'q_doesnotexist1' }) }, t1).ok, false);
  assert.equal(b.call('saveReceipt', { receipt: rc({ date: 'yesterday' }) }, t1).ok, false);
  assert.equal(b.call('saveReceipt', { receipt: rc({ amountCents: 0 }) }, t1).ok, false);
  assert.equal(b.call('saveReceipt', { receipt: rc({ amountCents: -5 }) }, t1).ok, false);
  const a = b.call('saveReceipt', { receipt: rc() }, t1).data, c = b.call('saveReceipt', { receipt: rc({ amountCents: 123456 }) }, t2).data;
  assert.match(a.number, /^AR-\d{4}-0001$/); assert.match(c.number, /^AR-\d{4}-0002$/);
  assert.equal(a.client, 'Client A'); assert.equal(a.quoteNumber, q.number); assert.equal(a.status, 'active');
  // server owns number / status; stale edits are refused and change nothing
  const e1 = b.call('saveReceipt', { receipt: { ...a, number: 'HACK', status: 'void', amountCents: 6000000 } }, t1).data;
  assert.equal(e1.number, a.number); assert.equal(e1.status, 'active'); assert.equal(e1.amountCents, 6000000);
  const stale = b.call('saveReceipt', { receipt: { ...a, amountCents: 1 } }, t2); assert.equal(stale.error.code, 'conflict');
  assert.equal(b.call('listReceipts', { quoteId: q.id }, t1).data.find((x) => x.id === a.id).amountCents, 6000000);
  // void needs a reason, keeps the number, blocks edits, and a new receipt never reuses the number
  assert.equal(b.call('voidReceipt', { id: c.id, version: c.version }, t1).ok, false);
  const v = b.call('voidReceipt', { id: c.id, version: c.version, reason: 'Entered twice' }, t1).data;
  assert.equal(v.status, 'void'); assert.equal(v.voidReason, 'Entered twice');
  assert.equal(b.call('saveReceipt', { receipt: { ...v, amountCents: 5 } }, t1).error.code, 'frozen');
  assert.match(b.call('saveReceipt', { receipt: rc() }, t1).data.number, /-0003$/);
  assert.equal(b.call('voidReceipt', { id: c.id, version: v.version, void: false }, t1).data.status, 'active');
  assert.equal(b.call('listReceipts', {}, t1).data.length, 3);
  assert.equal(b.call('listReceipts', { quoteId: 'q_other00000' }, t1).data.length, 0);
  // a stale browser cannot move the receipt counter backwards
  b.call('saveSettings', { settings: settings() }, t1);
  assert.match(b.call('saveReceipt', { receipt: rc() }, t1).data.number, /-0004$/);
  // export / import round trip
  const ex = b.call('exportAll', {}, t1).data; assert.equal(ex.receipts.length, 4);
  const b2 = ready(); b2.b.call('importAll', { data: JSON.parse(JSON.stringify(ex)) }, b2.t1);
  assert.equal(b2.b.call('listReceipts', {}, b2.t1).data.length, 4);
});

test('statement: save, versioning, validation, round trip', () => {
  const { b, t1, t2 } = ready();
  b.call('saveSettings', { settings: settings() }, t1);
  const q = b.call('saveQuote', { quote: quote() }, t1).data;
  const empty = b.call('getStatement', { quoteId: q.id }, t1).data; assert.equal(empty.version, 0); assert.deepEqual(empty.extras, []);
  assert.equal(b.call('getStatement', { quoteId: 'nope' }, t1).ok, false);
  const s1 = b.call('saveStatement', { statement: { ...empty, note: 'hello', dueDate: '2026-04-01', dueDateBad: 'x', extras: [{ id: 'e1', date: '2026-03-02', description: 'Extra', amount: 150000.4 }, { description: 'Credit', amount: -50000, date: 'bad' }] } }, t1).data;
  assert.equal(s1.version, 1); assert.equal(s1.extras[0].amount, 150000); assert.equal(s1.extras[1].date, ''); assert.equal(s1.dueDate, '2026-04-01'); assert.ok(!('dueDateBad' in s1));
  assert.equal(b.call('saveStatement', { statement: { ...empty, note: 'stale' } }, t2).error.code, 'conflict');
  assert.equal(b.call('saveStatement', { statement: { ...s1, quoteId: 'q_doesnotexist1' } }, t1).ok, false);
  assert.equal(b.call('saveStatement', { statement: { ...s1, extras: [{ amount: 1e15 }] } }, t1).ok, false);
  assert.equal(b.call('getStatement', { quoteId: q.id }, t2).data.note, 'hello');
  const ex = b.call('exportAll', {}, t1).data; assert.equal(ex.statements[q.id].note, 'hello');
  const b2 = ready(); b2.b.call('importAll', { data: JSON.parse(JSON.stringify(ex)) }, b2.t1);
  assert.equal(b2.b.call('getStatement', { quoteId: q.id }, b2.t1).data.extras.length, 2);
});
