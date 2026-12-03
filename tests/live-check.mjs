// Safety check for the DEPLOYED backend. Usage:  node tests/live-check.mjs <web app URL> [USER_CODE]
// It never prints or stores your password. For the sign-in part it asks for it (typing is hidden), or reads EXOID_PASSWORD.
import readline from 'node:readline';
const url = process.argv[2], code = process.argv[3];
if (!url || !/^(https:\/\/script\.google\.com\/|http:\/\/127\.0\.0\.1[:/])/.test(url)) { console.log('Usage: node tests/live-check.mjs https://script.google.com/macros/s/.../exec [USER_CODE]'); process.exit(1); }
const post = async (action, token, payload = {}) => { const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action, token, payload }), redirect: 'follow' }); return r.json(); };
let bad = 0; const ok = (label, v) => { console.log((v ? 'PASS  ' : 'FAIL  ') + label); if (!v) bad++; };
const askHidden = (q) => new Promise((res) => { const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true }); rl._writeToOutput = (s) => { if (s.includes(q)) process.stdout.write(s); }; rl.question(q, (a) => { rl.close(); process.stdout.write('\n'); res(a); }); });

const g = await (await fetch(url)).json();
ok('GET returns no business data', g.ok && Object.keys(g.data || {}).sort().join() === 'api,service');
for (const a of ['bootstrap', 'listQuotes', 'getQuote', 'exportAll', 'saveQuote', 'saveCatalog', 'importAll']) {
  const r = await post(a, undefined, { id: 'q_abcdef123456' }); ok(`${a} without a token is refused`, !r.ok && r.error.code === 'auth' && r.data === undefined);
}
let r = await post('bootstrap', 'x'.repeat(64)); ok('a made-up token is refused', !r.ok && r.error.code === 'auth');
r = await post('login', undefined, { code: 'NOT-A-USER', password: 'definitely-wrong-123' }); ok('wrong user code and password are refused', !r.ok && r.error.code === 'bad-login');
if (code) {
  const pw = process.env.EXOID_PASSWORD || await askHidden(`Password for ${code} (hidden, not stored): `);
  r = await post('login', undefined, { code, password: 'definitely-wrong-123' }); ok('right user code, wrong password is refused', !r.ok && r.error.code === 'bad-login');
  r = await post('login', undefined, { code, password: pw }); ok('your password signs in and returns a token', r.ok && r.data && r.data.token && r.data.token.length >= 60);
  if (r.ok) {
    const t = r.data.token; const b = await post('bootstrap', t); ok('the token can read data', b.ok === true);
    await post('logout', t); const after = await post('bootstrap', t); ok('after logout the same token is refused', !after.ok && after.error.code === 'auth');
  }
}
console.log(bad ? `\n${bad} check(s) FAILED. Fix these before sharing the link. (If only the sign-in check failed, you most likely mistyped the password.)` : '\nAll checks passed.'); process.exit(bad ? 1 : 0);
