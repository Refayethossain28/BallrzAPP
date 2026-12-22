# ApexAI as your own open model

ApexAI's **⚡ Live AI** engine can run on an open-weight model **you** host. The
weights sit on your machine, the persona is yours, and no AI provider is in the
loop. `server.mjs` talks to any server that speaks the OpenAI-compatible chat
API, so the same app works with Ollama, vLLM, llama.cpp, LM Studio or a hosted
open-model API.

```
browser (web/index.html) ──► server.mjs ──► Ollama / vLLM / llama-server ──► apexai weights
```

The from-scratch 10M-parameter GPT is still the on-device default. Live AI is
now ApexAI, your full-size model.

## 1. Run it locally (Ollama, about 5 minutes)

```bash
# install: https://ollama.com/download   (macOS, Windows, Linux)
ollama pull qwen2.5:7b-instruct          # the base model, ~4.7 GB
cd llm-from-scratch
ollama create apexai -f Modelfile        # bakes in the ApexAI persona + settings
ollama run apexai "Who are you?"         # sanity check in the terminal

LLM_BASE_URL=http://localhost:11434/v1 node server.mjs
# open http://localhost:8789 → flip on "⚡ Live AI (ApexAI)"
```

To change ApexAI's personality, voice or rules, edit the `SYSTEM` block in
[`Modelfile`](./Modelfile) and run `ollama create` again. To use a different
base, change `FROM`. The file lists options from a 3B laptop model up to 14B.

## Chat with memory and web search

With **⚡ Live AI** and **💬 Chat** both on, ApexAI is a full chat assistant:

- **Conversations are saved.** Pick an old chat from the list or start a new one.
  Chats are kept in the browser on that device only.
- **Memory.** When you tell it something worth keeping ("remember I prefer the
  S-Class"), it saves the fact and uses it in every later chat. You can view,
  add, delete or clear memories with **🧠 Memory**. They're stored on the device
  and sent along with each chat message.
- **Web search.** For anything current, such as news, prices, flights or opening
  hours, it searches the web, answers, and cites sources as [1], [2] with links
  under the reply. You can switch this off per device with **🌐 Web**.

The model decides when to search or save a memory by calling tools
([`chat-agent.cjs`](./chat-agent.cjs)). The model needs to support tool calling.
Qwen 2.5, Llama 3.1+ and Mistral Nemo do in Ollama. On vLLM, add
`--enable-auto-tool-choice --tool-call-parser hermes` for Qwen.

### Turn on web search
Pick a search provider and set it on the server (`server.mjs` env vars, or
`functions-side/.env` for the hosted page):

- **SearXNG** (free, self-hosted, no key, the most "your own" option):
  ```bash
  docker run -d -p 8888:8080 --name searxng searxng/searxng
  # then enable JSON output: add `- json` under `search: formats:` in the
  # container's /etc/searxng/settings.yml and restart it
  SEARCH_PROVIDER=searxng SEARCH_URL=http://localhost:8888
  ```
- **Brave Search API** (free tier available, key):
  `SEARCH_PROVIDER=brave SEARCH_API_KEY=…`
- **Tavily** (made for AI, free tier, key): `SEARCH_PROVIDER=tavily SEARCH_API_KEY=…`

For the hosted function, keys go in Secret Manager, never in `.env`:
`firebase functions:secrets:set SEARCH_API_KEY`. The function only asks for that
secret when `SEARCH_PROVIDER` is `brave` or `tavily`.

## Files and photos

In a Live AI chat, tap **📎 Attach**. You can also drag files onto the page, or
paste a photo into the message box.

- **Documents** (PDF, Word .docx, text, Markdown, CSV, JSON, code): the text is
  read in the browser, and the file never leaves the device. For each question,
  ApexAI is sent the passages most relevant to it, up to about 12,000
  characters, so it can work with long documents. Files belong to the chat:
  follow-up questions keep using them, and they come back when you reopen the
  chat (they're stored in the browser's IndexedDB). The PDF and Word readers
  load from a CDN the first time you use them. Scanned PDFs have no text, so
  send their pages as photos instead.
- **Photos** need a **vision model** on your model server. Without one, ApexAI
  replies that it can't see images. With Ollama:
  ```bash
  ollama pull qwen2.5vl:7b
  LLM_VISION_MODEL=qwen2.5vl:7b LLM_BASE_URL=http://localhost:11434/v1 node server.mjs
  ```
  For the hosted page, set `LLM_VISION_MODEL` in `functions-side/.env`. Messages
  with a photo go to the vision model and everything else goes to `apexai`.
  Photos are shrunk to 1024 px before sending, and only small thumbnails are
  saved in the chat history. If the vision model doesn't support tools, that
  turn runs without web search or memory.

## 2. Configuration (`server.mjs` env vars)

| var | default | what |
|---|---|---|
| `LLM_PROVIDER` | `open` if `LLM_BASE_URL` is set, else `anthropic` if `ANTHROPIC_API_KEY` is set, else `open` | which upstream |
| `LLM_BASE_URL` | `http://localhost:11434/v1` | OpenAI-compatible base URL |
| `LLM_MODEL` | `apexai` | model id on that server |
| `LLM_DISPLAY_NAME` | `ApexAI` | name shown on the toggle and in chat |
| `LLM_API_KEY` | none | Bearer key, only for hosted open-model APIs |
| `LLM_SYSTEM` | none | persona sent per request. Chat always sends one, so set this to customise chat's persona (the built-in default matches the Modelfile) |
| `LLM_CHAT_MAX_TOKENS` | `1024` | cap on each chat reply |
| `LLM_VISION_MODEL` | none | vision model on the same server, for chats with photos, e.g. `qwen2.5vl:7b` |
| `SEARCH_PROVIDER` | none | `searxng`, `brave` or `tavily`, for chat web search |
| `SEARCH_URL` / `SEARCH_API_KEY` | none | the SearXNG address / the Brave or Tavily key |
| `LLM_MAX_TOKENS`, `LLM_RATE_MAX`, `LLM_RATE_WINDOW_MS`, `ALLOW_ORIGINS` | as before | abuse brakes, see DEPLOY.md |

`/health` reports `live: true` only when the model server is reachable **and**
lists `LLM_MODEL`. Otherwise the toggle stays grey and the page falls back to
the on-device model.

## 3. Host it for the public page

A 7B model needs a machine with a GPU, or at least 8 GB of RAM for slow CPU
inference. Free web hosts like Render's free tier can't run it. Options:

- **GPU box with vLLM** (RunPod, Lambda, Vast, or a cloud VM with one GPU):
  ```bash
  pip install vllm
  vllm serve Qwen/Qwen2.5-7B-Instruct --served-model-name apexai --port 8000
  LLM_BASE_URL=http://localhost:8000/v1 \
  LLM_SYSTEM="You are ApexAI, the AI assistant built by Ballrz…" \
  node server.mjs
  ```
- **Your own computer**: run Ollama + `server.mjs`, then expose port 8789 over
  HTTPS with a tunnel such as Cloudflare Tunnel or Tailscale Funnel.
- **Hosted open-model API** (Together, Fireworks, Groq, OpenRouter):
  `LLM_BASE_URL=https://api.together.xyz/v1 LLM_API_KEY=… LLM_MODEL=Qwen/Qwen2.5-7B-Instruct-Turbo`.
  The weights are still open, but someone else runs them.

**Wire it to the hosted page.** The page's default proxy, the Firebase
`llmLive` function, forwards to your model. Put your model server's public
HTTPS address in [`functions-side/.env`](../functions-side/.env) and push to
`main`, and CI redeploys it:

```
LLM_BASE_URL=https://your-model-host/v1
LLM_MODEL=apexai
```

`llmLive` speaks the OpenAI-compatible API to its upstream, so point it at
the model server itself (Ollama, vLLM or llama-server, ending in `/v1`), not at
`server.mjs`. While `LLM_BASE_URL` is empty, Live AI stays off on the hosted
page and the app uses its on-device model. `functions-side/.env` is committed,
so the address is public. Lock the model server down with the protections
under "Protect the model server" below.

**Protect the model server.** Anyone with the address can call it directly,
skipping the function's caps. Use a hard-to-guess tunnel hostname, firewall it
to Google Cloud's egress ranges, or rate-limit it at the tunnel or reverse proxy.

To skip Firebase, tap **“connect Live AI proxy”** on the page and paste the
HTTPS URL of a `server.mjs` you host. That always wins over the default.

Set `ALLOW_ORIGINS` to your page's origin, and keep the rate limit on. The
model is yours, but so is the GPU bill.

## 4. Make it truly *yours*: fine-tune

The Modelfile changes the persona. Fine-tuning changes the model itself:
its knowledge of ApexVIP, its house style, and what it does by default.

1. **Collect data.** Write a few hundred to a few thousand chat examples in JSONL:
   `{"messages":[{"role":"user","content":"…"},{"role":"assistant","content":"…"}]}`.
   Good sources include concierge transcripts (anonymised), brand microcopy, FAQs,
   and booking flows. Quality beats quantity.
2. **Train a LoRA** on a single GPU (a free Colab T4 works for 3B–7B with QLoRA)
   using [Unsloth](https://github.com/unslothai/unsloth) or
   [Axolotl](https://github.com/axolotl-ai-cloud/axolotl), starting from
   `Qwen/Qwen2.5-7B-Instruct`. It takes 1–3 epochs and usually under an hour.
3. **Export to GGUF.** Unsloth's `model.save_pretrained_gguf("apexai", quantization_method="q4_k_m")`,
   or llama.cpp's `convert_hf_to_gguf.py` followed by `llama-quantize`.
4. **Load it:** set `FROM ./apexai.Q4_K_M.gguf` in the Modelfile and run
   `ollama create apexai -f Modelfile`. Nothing else changes, because the app and
   proxy already point at `apexai`.

Keep a held-out set of 50–100 prompts and compare base and fine-tune side by side
before you swap them in.

## Licences and responsibility

Qwen 2.5 (most sizes) and Mistral are Apache-2.0. Llama has its own community
licence with an acceptable-use policy. Self-hosting removes the provider's
filters, which makes **you** the operator. Whatever ApexAI says to your users is
on the product, so keep the guardrails your users and the law need: in the
system prompt, in your fine-tuning data, or as a moderation step in `server.mjs`.
