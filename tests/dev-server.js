// Local stand-in for the deployed web app: serves the real Apps Script code (via the simulated Google services) over HTTP.
// For testing the real network path of the app. Made-up users and passwords only.  node tests/dev-server.js [port]
import http from 'node:http';
import { makeBackend } from './gas-harness.js';

export function startDevBackend(port = 8787) {
  const b = makeBackend();
  b.addUser('TEST1', 'Test User One', 'made-up-password-123'); b.addUser('TEST2', 'Test User Two', 'another-made-up-pass');
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' };
  const server = http.createServer((req, res) => {
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
    if (req.method === 'GET') { res.writeHead(200, { ...cors, 'Content-Type': 'application/json' }); return res.end(JSON.stringify(b.get())); }
    let body = ''; req.on('data', (c) => { body += c; });
    req.on('end', () => { const out = b.post(body); res.writeHead(200, { ...cors, 'Content-Type': 'application/json' }); res.end(JSON.stringify(out)); });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, backend: b, url: `http://127.0.0.1:${port}/` })));
}
if (process.argv[1] && process.argv[1].endsWith('dev-server.js')) startDevBackend(Number(process.argv[2]) || 8787).then((s) => console.log('dev backend on', s.url));
