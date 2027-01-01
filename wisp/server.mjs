#!/usr/bin/env node
/* server.mjs — lets any phone or browser on your network watch a Wisp board.
 *
 * The board sends one text line per reading over UDP; this process checks each
 * with the same engine the page uses and streams the valid ones to browsers as
 * server-sent events. Nothing is stored and nothing leaves your network.
 * (With the board on USB and Chrome or Edge, you don't need this at all.)
 *
 * Run:  node wisp/server.mjs        (or: npm run wisp)
 * Then: open http://localhost:3001
 *
 *   PORT=3001        web page
 *   UDP_PORT=5566    where the board sends (PC_PORT in the sketch)
 *   HOST=127.0.0.1   set HOST=0.0.0.0 to open it from your phone. Anyone on your
 *                    Wi-Fi can then see whether you're home, hence off by default.
 *
 * Zero dependencies: Node 18+ built-ins only.
 */
import http from 'node:http';
import dgram from 'node:dgram';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const DIR = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 3001);
const UDP_PORT = Number(process.env.UDP_PORT ?? 5566);
const HOST = process.env.HOST || '127.0.0.1';

const sandbox = { module: { exports: {} } };
sandbox.self = sandbox;
vm.createContext(sandbox);
vm.runInContext(readFileSync(join(DIR, 'engine.js'), 'utf8'), sandbox, { filename: 'wisp/engine.js' });
const Engine = sandbox.module.exports;

// An explicit list: nothing else in the folder is reachable.
const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/engine.js': ['engine.js', 'text/javascript; charset=utf-8'],
  '/sw.js': ['sw.js', 'text/javascript; charset=utf-8'],
  '/manifest.json': ['manifest.json', 'application/manifest+json'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
  '/icon-180.png': ['icon-180.png', 'image/png'],
  '/icon-192.png': ['icon-192.png', 'image/png'],
  '/icon-512.png': ['icon-512.png', 'image/png']
};

const viewers = new Set();
let board = null;       // address of the board being followed
let lastFrame = 0;

const udp = dgram.createSocket('udp4');
udp.on('message', (buf, from) => {
  const line = buf.toString('latin1').trim();
  if (!Engine.parseLine(line)) return;
  const now = Date.now();
  // Two boards mixed together would look like constant movement: follow one,
  // and switch only after it has been silent for a while.
  if (board !== from.address && now - lastFrame < 5000) return;
  if (board !== from.address) { board = from.address; console.log('Receiving from board at ' + board); }
  lastFrame = now;
  for (const res of viewers) {
    if (res.writableLength < 65536) res.write('data: ' + line + '\n\n'); // skip stalled viewers
  }
});

const server = http.createServer((req, res) => {
  const path = (req.url || '/').split('?')[0];
  if (req.method !== 'GET') { res.writeHead(405).end(); return; }
  if (path === '/api/health') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ app: 'wisp', receiving: Date.now() - lastFrame < 3000 }));
    return;
  }
  if (path === '/api/stream') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    res.write(': hello\n\n');
    viewers.add(res);
    req.on('close', () => viewers.delete(res));
    return;
  }
  const file = Object.hasOwn(FILES, path) ? FILES[path] : null;
  if (!file) { res.writeHead(404).end('Not found'); return; }
  try {
    const body = readFileSync(join(DIR, file[0]));
    res.writeHead(200, { 'content-type': file[1], 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' });
    res.end(body);
  } catch { res.writeHead(404).end('Not found'); }
});

for (const s of [udp, server]) {
  s.on('error', (e) => {
    console.error(e.code === 'EADDRINUSE' ? `Port already in use (${e.port ?? UDP_PORT}). Is Wisp already running?` : e.message);
    process.exit(1);
  });
}
udp.bind(UDP_PORT, () => {
  server.listen(PORT, HOST, () => {
    console.log(`Wisp on http://localhost:${server.address().port} · waiting for a board on UDP ${udp.address().port}`);
  });
});
