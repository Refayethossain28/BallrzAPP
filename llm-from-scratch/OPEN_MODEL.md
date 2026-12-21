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

## 2. Configuration (`server.mjs` env vars)

| var | default | what |
|---|---|---|
| `LLM_PROVIDER` | `open` if `LLM_BASE_URL` is set, else `anthropic` if `ANTHROPIC_API_KEY` is set, else `open` | which upstream |
| `LLM_BASE_URL` | `http://localhost:11434/v1` | OpenAI-compatible base URL |
| `LLM_MODEL` | `apexai` | model id on that server |
| `LLM_DISPLAY_NAME` | `ApexAI` | name shown on the toggle and in chat |
| `LLM_API_KEY` | none | Bearer key, only for hosted open-model APIs |
| `LLM_SYSTEM` | none | system prompt sent per request. Use it when the server has no Modelfile, e.g. vLLM |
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
