#!/usr/bin/env node
/**
 * Tests for the hosted `llmLive` Cloud Function (functions-side/index.js), the
 * ApexAI Live AI proxy that forwards to your own open-weight model.
 *
 * A fake OpenAI-compatible model server (what Ollama / vLLM expose) stands in
 * for the real one. The function's request handler is called directly with
 * mock req/res objects: no emulator, no network beyond loopback.
 *
 * Run: node scripts/test-llm-live-function.mjs  (needs functions-side deps installed)
 */
import http from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { existsSync } from 'node:fs';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SIDE = join(ROOT, 'functions-side');
if (!existsSync(join(SIDE, 'node_modules', 'firebase-functions'))) {
  console.log('skip — run `npm --prefix functions-side install` first');
  process.exit(0);
}

let lastRequest = null;
const fake = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/v1/models') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'apexai:latest' }] }));
    return;
  }
  if (req.method === 'POST' && req.url === '/v1/chat/completions') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      lastRequest = JSON.parse(body);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const piece of ['Good evening', ' — ApexAI', ' here.']) {
        res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: piece } }] }) + '\n\n');
      }
      res.end('data: [DONE]\n\n');
    });
    return;
  }
  res.writeHead(404).end();
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));

// Config is read at module load, as it would be from functions-side/.env.
process.env.LLM_BASE_URL = `http://127.0.0.1:${fake.address().port}/v1`;
process.env.LLM_MODEL = 'apexai';
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-test';
const require = createRequire(join(SIDE, 'index.js'));
const { llmLive } = require(join(SIDE, 'index.js'));

function mockRes() {
  const r = Object.assign(new EventEmitter(), {
    statusCode: 200, headers: {}, body: '', headersSent: false, done: null,
    set(k, v) { r.headers[k.toLowerCase()] = v; return r; },
    status(c) { r.statusCode = c; return r; },
    write(t) { r.headersSent = true; r.body += t; return true; },
    send(t) { r.body += t; return r.end(); },
    json(o) { r.headers['content-type'] = 'application/json'; return r.send(JSON.stringify(o)); },
    getHeader(k) { return r.headers[k.toLowerCase()]; },
    setHeader(k, v) { r.headers[k.toLowerCase()] = v; },
    end() { r.headersSent = true; r._resolve && r._resolve(); r.emit('finish'); return r; },
  });
  r.done = new Promise((res) => (r._resolve = res));
  return r;
}
async function call(req) {
  const res = mockRes();
  const headers = { origin: 'https://refayethossain28.github.io' };
  const rq = Object.assign(new EventEmitter(), { headers, url: '/', get: (k) => headers[k.toLowerCase()], header: (k) => headers[k.toLowerCase()] }, req);
  await llmLive(rq, res);
  await res.done;
  return res;
}

let passed = 0;
const tests = [];
const test = (n, f) => tests.push([n, f]);

test('health: live, ApexAI, open provider', async () => {
  const r = await call({ method: 'GET', url: '/health' });
  const j = JSON.parse(r.body);
  assert.equal(j.ok, true); assert.equal(j.live, true); assert.equal(j.model, 'ApexAI'); assert.equal(j.provider, 'open');
  assert.equal(r.headers['access-control-allow-origin'], 'https://refayethossain28.github.io');
});

test('ai: forwards to the open model and streams plain text', async () => {
  const r = await call({ method: 'POST', body: { prompt: 'Hi', temperature: 0.4, maxTokens: 9999 } });
  assert.equal(r.statusCode, 200);
  assert.equal(r.body, 'Good evening — ApexAI here.');
  assert.equal(lastRequest.model, 'apexai');
  assert.equal(lastRequest.stream, true);
  assert.equal(lastRequest.max_tokens, 512, 'max_tokens is capped');
  assert.deepEqual(lastRequest.messages, [{ role: 'user', content: 'Hi' }]);
});

test('chat: /chat streams NDJSON events through the shared agent', async () => {
  const r = await call({ method: 'POST', path: '/chat', url: '/chat', body: { messages: [{ role: 'user', content: 'Hello' }], memory: ['Name is Rafa.'] } });
  assert.match(r.headers['content-type'], /ndjson/);
  const ev = r.body.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(ev.filter((e) => e.t === 'text').map((e) => e.v).join(''), 'Good evening — ApexAI here.');
  assert.deepEqual(ev[ev.length - 1], { t: 'done' });
  assert.equal(lastRequest.messages[0].role, 'system');
  assert.match(lastRequest.messages[0].content, /Name is Rafa/);
  assert.deepEqual(lastRequest.tools.map((t) => t.function.name), ['remember'], 'no search configured → no web_search');
});

test('health: advertises chat', async () => {
  const j = JSON.parse((await call({ method: 'GET', url: '/health' })).body);
  assert.equal(j.chat, true);
  assert.equal(j.search, false);
});

test('preflight: 204', async () => {
  const r = await call({ method: 'OPTIONS' });
  assert.equal(r.statusCode, 204);
});

try {
  for (const [name, fn] of tests) {
    try { await fn(); passed++; console.log('ok -', name); }
    catch (e) { console.log('FAIL -', name, '\n ', e.message); }
  }
} finally { fake.close(); }
console.log(`\n${passed}/${tests.length} llmLive function tests passed`);
process.exit(passed === tests.length ? 0 : 1);
