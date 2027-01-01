#!/usr/bin/env node
/* End-to-end test for wisp/server.mjs: a pretend board sends UDP lines, a
 * pretend browser reads the event stream, and the detector on the far side
 * sees the movement. Also checks that junk and stray files don't get through.
 *
 * Run: node scripts/test-wisp-server.mjs
 */
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const sandbox = { module: { exports: {} } };
sandbox.self = sandbox;
vm.createContext(sandbox);
vm.runInContext(readFileSync(join(ROOT, 'wisp/engine.js'), 'utf8'), sandbox);
const E = sandbox.module.exports;

const proc = spawn(process.execPath, [join(ROOT, 'wisp/server.mjs')], {
  env: { ...process.env, PORT: '0', UDP_PORT: '0', HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'inherit']
});
const fail = setTimeout(() => { console.error('timed out'); proc.kill(); process.exit(1); }, 20000);
try {
  const [port, udpPort] = await new Promise((ok, no) => {
    let out = '';
    proc.stdout.on('data', (b) => { out += b; const m = /localhost:(\d+) .*UDP (\d+)/.exec(out); if (m) ok([m[1], +m[2]]); });
    proc.on('exit', () => no(new Error('server exited early')));
  });
  const base = 'http://127.0.0.1:' + port;

  assert.deepEqual(await (await fetch(base + '/api/health')).json(), { app: 'wisp', receiving: false });
  assert.match(await (await fetch(base + '/')).text(), /<title>Wisp/);
  for (const p of ['/server.mjs', '/firmware/wisp-node/wisp-node.ino', '/%2e%2e/package.json', '/constructor']) {
    assert.equal((await fetch(base + p)).status, 404, p);
  }

  const stream = await fetch(base + '/api/stream');
  const reader = stream.body.getReader();
  const sock = dgram.createSocket('udp4');
  const send = (s) => new Promise((r) => sock.send(s, udpPort, '127.0.0.1', r));
  await send('CSI,nonsense');
  await send('data: injected\n\n');
  const N = 100;
  for (let i = 0; i < N; i++) {
    await send(E.formatLine(E.frameAt('walk', i * 40, i)) + '\n');
    if (i % 10 === 9) await new Promise((r) => setTimeout(r, 5));
  }

  const det = E.createDetector({ floor: E.SAMPLE_FLOOR });
  let tail = '', got = 0;
  while (got < N * 0.9) { // UDP may drop a few
    const { value } = await reader.read();
    const r = E.splitLines(tail, new TextDecoder().decode(value));
    tail = r.tail;
    for (const l of r.lines) {
      if (!l.startsWith('data: ')) continue;
      const f = E.parseLine(l.slice(6));
      assert.ok(f, 'only valid frames are relayed'); got++;
      E.push(det, f);
    }
  }
  assert.equal(E.summarize(det).state, 'moving');
  assert.equal((await (await fetch(base + '/api/health')).json()).receiving, true);
  await reader.cancel(); sock.close();
  console.log('Wisp server: board → UDP → browser → “moving” ✓');
} finally { clearTimeout(fail); proc.removeAllListeners('exit'); proc.kill(); }
