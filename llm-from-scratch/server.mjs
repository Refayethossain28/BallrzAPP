// server.mjs — the "Live AI" proxy for ApexAI.
//
// The app ships with a tiny GPT trained from scratch (runs 100% in the browser).
// This proxy adds a second, much bigger engine behind the "⚡ Live AI" toggle.
// Two upstreams are supported:
//
//   • open (default when LLM_BASE_URL is set) — YOUR OWN open-weight model,
//     served by anything that speaks the OpenAI-compatible chat API: Ollama,
//     vLLM, llama.cpp's llama-server, LM Studio, TGI, Together, Fireworks…
//     See OPEN_MODEL.md and the Modelfile that builds the "apexai" model.
//   • anthropic — Claude via the Anthropic API (the original behaviour).
//
// Zero dependencies: Node 18+ built-in `fetch` + `http`. Any key stays
// server-side, and tokens are streamed back as plain text as they arrive.
//
// Run your own model:
//   ollama create apexai -f Modelfile
//   LLM_BASE_URL=http://localhost:11434/v1 node server.mjs
// Or Claude:
//   ANTHROPIC_API_KEY=sk-ant-... node server.mjs
// Then open http://localhost:8789 and flip on "⚡ Live AI".

import http from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join, extname } from "node:path";
import agent from "./chat-agent.cjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const WEB_DIR = join(__dirname, "web");
const PORT = process.env.PORT || 8789;
const API_KEY = process.env.ANTHROPIC_API_KEY || "";

// Which upstream: "open" (OpenAI-compatible, your own model) or "anthropic".
// Auto: open if LLM_BASE_URL is set, else anthropic if a key is set, else open
// against a local Ollama (so `ollama serve` + `node server.mjs` just works).
const OPEN_BASE_URL = (process.env.LLM_BASE_URL || "http://localhost:11434/v1").replace(/\/+$/, "");
const PROVIDER = (process.env.LLM_PROVIDER ||
  (process.env.LLM_BASE_URL ? "open" : API_KEY ? "anthropic" : "open")).toLowerCase();
const OPEN_API_KEY = process.env.LLM_API_KEY || "";   // only for hosted open-model APIs
// Upstream model id. Open: the name you gave `ollama create` (or the vLLM
// --served-model-name). Anthropic: a Claude id. LLM_LIVE_MODEL kept for compat.
const MODEL = process.env.LLM_MODEL || process.env.LLM_LIVE_MODEL ||
  (PROVIDER === "anthropic" ? "claude-fable-5" : "apexai");
// The name the app shows on the toggle and in chat bubbles.
const DISPLAY_NAME = process.env.LLM_DISPLAY_NAME || (PROVIDER === "anthropic" ? MODEL : "ApexAI");

// Cap generation length server-side. A public proxy holds YOUR key, so keep the
// blast radius small: short replies + a per-IP rate limit (below).
const MAX_TOKENS_CAP = Number(process.env.LLM_MAX_TOKENS || 512);

// CORS: when this proxy is hosted (e.g. Render) and called from the GitHub Pages
// app, requests are cross-origin. Allow only known origins by default; override
// with ALLOW_ORIGINS="https://a.com,https://b.com" or "*" (not recommended).
const ALLOW_ORIGINS = (process.env.ALLOW_ORIGINS ||
  "https://refayethossain28.github.io,http://localhost:8789,http://localhost:8000")
  .split(",").map((s) => s.trim()).filter(Boolean);
function allowOrigin(origin) {
  if (ALLOW_ORIGINS.includes("*")) return "*";
  if (origin && ALLOW_ORIGINS.includes(origin)) return origin;
  return ALLOW_ORIGINS[0] || "*";
}
function corsHeaders(req) {
  return {
    "access-control-allow-origin": allowOrigin(req.headers.origin),
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type",
    "access-control-max-age": "86400",
    "vary": "origin",
  };
}

// Tiny in-memory per-IP rate limit (best-effort abuse brake; resets on restart).
const RATE_MAX = Number(process.env.LLM_RATE_MAX || 20);      // requests
const RATE_WINDOW_MS = Number(process.env.LLM_RATE_WINDOW_MS || 60_000); // per window
const hits = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const rec = hits.get(ip);
  if (!rec || now > rec.reset) { hits.set(ip, { n: 1, reset: now + RATE_WINDOW_MS }); return false; }
  rec.n += 1;
  return rec.n > RATE_MAX;
}

// Web search for chat (open provider): "searxng" (SEARCH_URL of your own
// instance, no key), "brave" or "tavily" (SEARCH_API_KEY). Unset = no search.
const SEARCH = {
  provider: (process.env.SEARCH_PROVIDER || "").toLowerCase(),
  url: process.env.SEARCH_URL || "",
  key: process.env.SEARCH_API_KEY || "",
};
const CHAT_MAX_TOKENS = Number(process.env.LLM_CHAT_MAX_TOKENS || 1024);
// A vision model on the same server for chats with photos, e.g. "qwen2.5vl:7b"
// (Ollama) or a vLLM --served-model-name. Unset = images are not understood.
const VISION_MODEL = process.env.LLM_VISION_MODEL || "";

// For the open model the persona normally lives in the Modelfile; set
// LLM_SYSTEM to override it here (or to give a vLLM-served model one).
const SYSTEM = process.env.LLM_SYSTEM ||
  "You are a brilliant, helpful AI assistant. Answer the user's prompt directly " +
  "and well. If the prompt is an unfinished piece of text, continue it naturally " +
  "in the same voice. Be concise unless asked for depth.";

/* ---- stream a completion from Claude straight to the browser as plain text ----
   We ask the Anthropic API for an SSE stream and forward only the text deltas,
   so the front-end can append them to the output as they land. */
async function streamClaude({ prompt, temperature, maxTokens }, req, res) {
  if (!API_KEY) throw new Error("no ANTHROPIC_API_KEY in env");
  const body = {
    model: MODEL,
    max_tokens: Math.max(16, Math.min(MAX_TOKENS_CAP, (maxTokens | 0) || MAX_TOKENS_CAP)),
    temperature: Math.max(0, Math.min(1, Number(temperature) || 0.8)),
    system: SYSTEM,
    stream: true,
    messages: [{ role: "user", content: String(prompt || "").slice(0, 8000) || "Hello!" }],
  };
  const upstream = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": API_KEY,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify(body),
  });
  if (!upstream.ok || !upstream.body) {
    throw new Error("anthropic " + upstream.status + ": " + (await upstream.text()));
  }

  res.writeHead(200, {
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "no-cache",
    "x-model": MODEL,
    ...corsHeaders(req),
  });

  // Parse the SSE byte stream, emit content_block_delta text as it arrives.
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of upstream.body) {
    buf += decoder.decode(chunk, { stream: true });
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (payload === "[DONE]") continue;
      try {
        const evt = JSON.parse(payload);
        if (evt.type === "content_block_delta" && evt.delta && evt.delta.type === "text_delta") {
          res.write(evt.delta.text);
        }
      } catch { /* ignore keep-alive / non-JSON lines */ }
    }
  }
  res.end();
}

/* ---- stream from an OpenAI-compatible server (Ollama, vLLM, llama.cpp…) ----
   POST {base}/chat/completions with stream:true returns SSE lines of
   `data: {"choices":[{"delta":{"content":"…"}}]}`, ending with `data: [DONE]`. */
async function streamOpen({ prompt, temperature, maxTokens }, req, res) {
  const messages = [];
  if (process.env.LLM_SYSTEM) messages.push({ role: "system", content: SYSTEM });
  messages.push({ role: "user", content: String(prompt || "").slice(0, 8000) || "Hello!" });
  const headers = { "content-type": "application/json" };
  if (OPEN_API_KEY) headers.authorization = "Bearer " + OPEN_API_KEY;
  const upstream = await fetch(OPEN_BASE_URL + "/chat/completions", {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: MODEL,
      stream: true,
      max_tokens: Math.max(16, Math.min(MAX_TOKENS_CAP, (maxTokens | 0) || MAX_TOKENS_CAP)),
      temperature: Math.max(0, Math.min(2, Number(temperature) || 0.8)),
      messages,
    }),
  });
  if (!upstream.ok || !upstream.body) {
    throw new Error("model server " + upstream.status + ": " + (await upstream.text()).slice(0, 300));
  }
  res.writeHead(200, {
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "no-cache",
    "x-model": DISPLAY_NAME,
    ...corsHeaders(req),
  });
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of upstream.body) {
    buf += decoder.decode(chunk, { stream: true });
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (payload === "[DONE]") continue;
      try {
        const evt = JSON.parse(payload);
        const text = evt.choices && evt.choices[0] && evt.choices[0].delta && evt.choices[0].delta.content;
        if (text) res.write(text);
      } catch { /* ignore keep-alive / non-JSON lines */ }
    }
  }
  res.end();
}

// Is the open-model server up and serving MODEL? Cached briefly so the health
// probe stays cheap.
let openUp = { at: 0, ok: false };
async function openReachable() {
  if (Date.now() - openUp.at < 10_000) return openUp.ok;
  let ok = false;
  try {
    const headers = OPEN_API_KEY ? { authorization: "Bearer " + OPEN_API_KEY } : {};
    const r = await fetch(OPEN_BASE_URL + "/models", { headers, signal: AbortSignal.timeout(3000) });
    if (r.ok) {
      const j = await r.json().catch(() => null);
      const ids = (j && Array.isArray(j.data) ? j.data : []).map((m) => String(m.id));
      // Ollama lists "apexai:latest" for a model created as "apexai".
      ok = ids.length === 0 || ids.some((id) => id === MODEL || id === MODEL + ":latest" || id.split(":")[0] === MODEL);
    }
  } catch { ok = false; }
  openUp = { at: Date.now(), ok };
  return ok;
}

const liveAvailable = () => (PROVIDER === "anthropic" ? Promise.resolve(!!API_KEY) : openReachable());

/* ---- /chat: multi-turn chat with memory + web search (open provider) ----
   Streams newline-delimited JSON events; see chat-agent.cjs. */
async function handleChat(input, req, res) {
  res.writeHead(200, {
    "content-type": "application/x-ndjson; charset=utf-8",
    "cache-control": "no-cache",
    "x-model": DISPLAY_NAME,
    ...corsHeaders(req),
  });
  const emit = (e) => res.write(JSON.stringify(e) + "\n");
  try {
    await agent.runChat({
      baseUrl: OPEN_BASE_URL, model: MODEL, apiKey: OPEN_API_KEY,
      persona: process.env.LLM_SYSTEM || agent.DEFAULT_PERSONA,
      search: SEARCH, maxTokens: CHAT_MAX_TOKENS, visionModel: VISION_MODEL,
    }, input, emit);
  } catch (err) {
    emit({ t: "error", v: String(err.message || err) });
    emit({ t: "done" });
  }
  res.end();
}

/* ---- static file serving so the page is same-origin (no CORS) ---- */
const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml",
  ".png": "image/png", ".webmanifest": "application/manifest+json",
};
async function serveStatic(req, res) {
  let path = decodeURIComponent((req.url || "/").split("?")[0]);
  if (path === "/" || path === "") path = "/index.html";
  if (path.includes("..")) { res.writeHead(403).end("nope"); return; }
  try {
    const file = await readFile(join(WEB_DIR, path));
    res.writeHead(200, { "content-type": TYPES[extname(path)] || "application/octet-stream" });
    res.end(file);
  } catch {
    res.writeHead(404).end("not found");
  }
}

const server = http.createServer(async (req, res) => {
  // CORS preflight for the cross-origin POST from the hosted app.
  if (req.method === "OPTIONS") {
    res.writeHead(204, corsHeaders(req));
    res.end();
    return;
  }
  if (req.method === "GET" && (req.url === "/health" || req.url.startsWith("/health?"))) {
    res.writeHead(200, { "content-type": "application/json", ...corsHeaders(req) });
    res.end(JSON.stringify({
      ok: true, live: await liveAvailable(), model: DISPLAY_NAME, provider: PROVIDER,
      chat: PROVIDER === "open", search: PROVIDER === "open" && agent.searchConfigured(SEARCH),
      vision: PROVIDER === "open" && !!VISION_MODEL, files: PROVIDER === "open",
    }));
    return;
  }
  if (req.method === "POST" && (req.url === "/ai" || (req.url === "/chat" && PROVIDER === "open"))) {
    const ip = (req.headers["x-forwarded-for"] || "").split(",")[0].trim() ||
      req.socket.remoteAddress || "unknown";
    if (rateLimited(ip)) {
      res.writeHead(429, { "content-type": "application/json", ...corsHeaders(req) });
      res.end(JSON.stringify({ ok: false, error: "rate limit — try again in a minute" }));
      return;
    }
    let body = "";
    req.on("data", (c) => {
      body += c;
      // Chat requests can carry photos (a few MB of base64); /ai never needs much.
      if (body.length > (req.url === "/chat" ? 12_000_000 : 400_000)) { res.writeHead(413).end("too large"); req.destroy(); }
    });
    req.on("end", async () => {
      try {
        const input = JSON.parse(body || "{}");
        if (req.url === "/chat") await handleChat(input, req, res);
        else if (PROVIDER === "anthropic") await streamClaude(input, req, res);
        else await streamOpen(input, req, res);
      } catch (err) {
        // If streaming already started we can only cut the connection; otherwise
        // return a JSON error the browser surfaces in the status line.
        if (res.headersSent) {
          res.end();
        } else {
          res.writeHead(502, { "content-type": "application/json", ...corsHeaders(req) });
          res.end(JSON.stringify({ ok: false, error: String(err.message || err) }));
        }
      }
    });
    return;
  }
  if (req.method === "GET") return serveStatic(req, res);
  res.writeHead(404).end("not found");
});

server.listen(PORT, () => {
  console.log(`ApexAI proxy on port ${PORT}`);
  if (PROVIDER === "anthropic") {
    console.log(API_KEY
      ? `→ Live AI: Claude (${MODEL}); max_tokens<=${MAX_TOKENS_CAP}, rate ${RATE_MAX}/${RATE_WINDOW_MS / 1000}s/IP`
      : "→ no ANTHROPIC_API_KEY set: only the on-device model is available");
  } else {
    console.log(`→ Live AI: your open model "${MODEL}" at ${OPEN_BASE_URL} (shown as "${DISPLAY_NAME}")`);
    console.log(agent.searchConfigured(SEARCH)
      ? `→ chat web search: ${SEARCH.provider}`
      : "→ chat web search off (set SEARCH_PROVIDER + SEARCH_URL or SEARCH_API_KEY)");
    openReachable().then((ok) => console.log(ok
      ? "→ model server reachable ✓"
      : `→ model server not reachable yet — start it (e.g. \`ollama serve\` + \`ollama create ${MODEL} -f Modelfile\`)`));
  }
  console.log(`→ allowed origins: ${ALLOW_ORIGINS.join(", ")}`);
});
