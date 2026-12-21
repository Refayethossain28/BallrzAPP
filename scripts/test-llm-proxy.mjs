#!/usr/bin/env node
/**
 * Integration test for llm-from-scratch/server.mjs in "open" mode — the
 * ApexAI Live AI proxy pointed at your own open-weight model.
 *
 * Spins up a fake OpenAI-compatible model server (what Ollama / vLLM /
 * llama-server expose), runs server.mjs in front of it, and checks that:
 *   • /health reports live:true and the ApexAI display name once the model is listed,
 *   • /ai forwards the prompt and streams the SSE deltas back as plain text,
 *   • /health reports live:false when the model isn't being served.
 *
 * Run: node scripts/test-llm-proxy.mjs
 */
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let lastRequest = null;

const fake = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/v1/models') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'apexai:latest' }] }));
    return;
  }
  if (req.method === 'POST' && req.url === '/v1/chat/completions') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      lastRequest = JSON.parse(body);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const piece of ['Hello', ', I am', ' ApexAI.']) {
        res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: piece } }] }) + '\n\n');
      }
      res.write('data: [DONE]\n\n');
      res.end();
    });
    return;
  }
  res.writeHead(404).end();
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
const fakeBase = `http://127.0.0.1:${fake.address().port}/v1`;

function startProxy(env) {
  return new Promise((resolve, reject) => {
    const port = 20000 + Math.floor(Math.random() * 20000);
    const child = spawn(process.execPath, [join(ROOT, 'llm-from-scratch', 'server.mjs')], {
      env: { PATH: process.env.PATH, PORT: String(port), ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (d) => { if (String(d).includes('proxy on port')) resolve({ child, base: `http://127.0.0.1:${port}` }); });
    child.on('exit', (code) => reject(new Error('server exited ' + code)));
    setTimeout(() => reject(new Error('server did not start')), 5000);
  });
}

let passed = 0;
const tests = [];
const test = (n, f) => tests.push([n, f]);

const { child, base } = await startProxy({ LLM_BASE_URL: fakeBase, LLM_MODEL: 'apexai' });

test('health: live with the ApexAI display name when the model is served', async () => {
  const j = await (await fetch(base + '/health')).json();
  assert.equal(j.ok, true);
  assert.equal(j.live, true);
  assert.equal(j.model, 'ApexAI');
  assert.equal(j.provider, 'open');
});

test('ai: forwards the prompt and streams the deltas as plain text', async () => {
  const r = await fetch(base + '/ai', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: 'Who are you?', temperature: 0.5, maxTokens: 64 }),
  });
  assert.equal(r.status, 200);
  assert.equal(await r.text(), 'Hello, I am ApexAI.');
  assert.equal(lastRequest.model, 'apexai');
  assert.equal(lastRequest.stream, true);
  assert.equal(lastRequest.max_tokens, 64);
  assert.equal(lastRequest.temperature, 0.5);
  assert.deepEqual(lastRequest.messages, [{ role: 'user', content: 'Who are you?' }]);
});

test('health: not live when the server does not serve that model', async () => {
  const other = await startProxy({ LLM_BASE_URL: fakeBase, LLM_MODEL: 'somethingelse' });
  try {
    const j = await (await fetch(other.base + '/health')).json();
    assert.equal(j.live, false);
  } finally { other.child.kill(); }
});

try {
  for (const [name, fn] of tests) {
    try { await fn(); passed++; console.log('ok -', name); }
    catch (e) { console.log('FAIL -', name, '\n ', e.message); }
  }
} finally {
  child.kill();
  fake.close();
}
console.log(`\n${passed}/${tests.length} llm proxy tests passed`);
process.exit(passed === tests.length ? 0 : 1);
