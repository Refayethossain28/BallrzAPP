/* attach.js — files and photos for ApexAI chat, all in the browser.
 *
 *  • Documents: text is extracted on the device (plain text, Markdown, CSV,
 *    JSON, code; PDF via pdf.js; Word .docx via mammoth, both lazy-loaded from
 *    a CDN on first use and then cached by the service worker). Files stay on
 *    the device: only the passages most relevant to each question are sent.
 *  • Retrieval: documents are split into overlapping chunks; each question
 *    scores the chunks by TF-IDF overlap with its words and the best ones are
 *    sent, up to a character budget. A short document is sent whole.
 *  • Photos: downscaled to fit 1024 px and re-encoded as JPEG before sending,
 *    plus a tiny thumbnail that is kept in the saved chat.
 *
 * Exposes `AttachLib` (browser global, or module.exports under Node for tests).
 * The pure parts (chunk, terms, selectExcerpts, kindOf) need no DOM.
 */
(function (root) {
  "use strict";

  const PDFJS = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs";
  const PDFJS_WORKER = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs";
  const MAMMOTH = "https://cdn.jsdelivr.net/npm/mammoth@1.13.1/mammoth.browser.min.js";

  const MAX_FILE_BYTES = 25 * 1024 * 1024;   // refuse bigger files outright
  const MAX_DOC_CHARS = 2000000;             // keep at most this much text per file
  const CHUNK = 1200, OVERLAP = 200;
  const BUDGET = 12000;                      // characters of excerpts per question

  const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|jsonl|xml|html?|css|js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|java|kt|swift|c|cc|cpp|h|hpp|cs|php|sh|sql|ya?ml|toml|ini|log|srt|vtt|rtf)$/i;

  function kindOf(file) {
    const name = String(file.name || ""), type = String(file.type || "");
    if (/^image\/(png|jpeg|webp|gif)$/.test(type) || /\.(png|jpe?g|webp|gif)$/i.test(name)) return "image";
    if (type === "application/pdf" || /\.pdf$/i.test(name)) return "pdf";
    if (/\.docx$/i.test(name) || type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") return "docx";
    if (/^text\//.test(type) || type === "application/json" || TEXT_EXT.test(name)) return "text";
    return null;
  }

  /* ---------- retrieval ---------- */

  const STOP = new Set(("a an and are as at be but by can do does for from has have how i if in into is it its " +
    "me my of on or our so than that the their them then there these they this to was we were what when where " +
    "which who why will with you your about please tell give show find list summarise summarize explain").split(" "));

  function terms(text) {
    return (String(text).toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'-]*/gu) || [])
      .map((w) => w.replace(/'s$/, ""))
      .filter((w) => w.length > 1 && !STOP.has(w));
  }

  // Split into ~CHUNK-char pieces on paragraph/sentence boundaries, overlapping.
  function chunk(text, size, overlap) {
    size = size || CHUNK; overlap = overlap == null ? OVERLAP : overlap;
    const t = String(text).replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    if (t.length <= size) return t ? [t] : [];
    const out = [];
    let start = 0;
    while (start < t.length) {
      let end = Math.min(t.length, start + size);
      if (end < t.length) {
        const win = t.slice(start + Math.floor(size * 0.6), end);
        const cut = Math.max(win.lastIndexOf("\n\n"), win.lastIndexOf(". "), win.lastIndexOf("\n"));
        if (cut > 0) end = start + Math.floor(size * 0.6) + cut + 1;
      }
      out.push(t.slice(start, end).trim());
      if (end >= t.length) break;
      start = Math.max(end - overlap, start + 1);
    }
    return out.filter(Boolean);
  }

  /**
   * docs: [{name, text}]  query: the user's latest message (plus context)
   * → [{name, text}] excerpts within `budget` characters, best first per file.
   * Whole documents are sent when everything fits.
   */
  function selectExcerpts(docs, query, budget) {
    budget = budget || BUDGET;
    const list = (docs || []).filter((d) => d && d.text);
    if (!list.length) return [];
    const total = list.reduce((n, d) => n + d.text.length, 0);
    if (total <= budget) return list.map((d) => ({ name: d.name, text: d.text }));

    const pieces = [];
    list.forEach((d, di) => chunk(d.text).forEach((c, ci) => pieces.push({ di, ci, text: c, tf: tfOf(c) })));
    const df = new Map();
    pieces.forEach((p) => p.tf.forEach((_, w) => df.set(w, (df.get(w) || 0) + 1)));
    const q = [...new Set(terms(query))];
    const N = pieces.length;
    pieces.forEach((p) => {
      let s = 0;
      for (const w of q) {
        const f = p.tf.get(w);
        if (f) s += (1 + Math.log(f)) * Math.log(1 + N / df.get(w));
      }
      p.score = s;
    });
    // Nothing matched (e.g. "summarise this"): take each file's opening chunks.
    const matched = pieces.some((p) => p.score > 0);
    const ranked = matched
      ? pieces.slice().sort((a, b) => b.score - a.score || a.di - b.di || a.ci - b.ci)
      : roundRobinOpenings(pieces, list.length);
    const picked = [];
    let used = 0;
    for (const p of ranked) {
      if (matched && p.score <= 0) break;
      if (used + p.text.length > budget) { if (picked.length) continue; }
      picked.push(p); used += p.text.length;
      if (used >= budget) break;
    }
    // Group back by file, in document order, marking gaps.
    const out = [];
    list.forEach((d, di) => {
      const mine = picked.filter((p) => p.di === di).sort((a, b) => a.ci - b.ci);
      if (!mine.length) return;
      out.push({ name: d.name, text: mine.map((p) => p.text).join("\n[…]\n").slice(0, budget) });
    });
    return out;
  }
  function tfOf(text) {
    const m = new Map();
    for (const w of terms(text)) m.set(w, (m.get(w) || 0) + 1);
    return m;
  }
  function roundRobinOpenings(pieces, nDocs) {
    const out = [];
    for (let ci = 0; out.length < pieces.length; ci++) {
      let any = false;
      for (let di = 0; di < nDocs; di++) {
        const p = pieces.find((x) => x.di === di && x.ci === ci);
        if (p) { out.push(p); any = true; }
      }
      if (!any) break;
    }
    return out;
  }

  /* ---------- extraction (browser only) ---------- */

  let pdfjsP = null, mammothP = null;
  function loadPdfjs() {
    if (!pdfjsP) {
      pdfjsP = import(PDFJS).then((lib) => { lib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER; return lib; });
      pdfjsP.catch(() => { pdfjsP = null; });
    }
    return pdfjsP;
  }
  function loadMammoth() {
    if (!mammothP) {
      mammothP = new Promise((resolve, reject) => {
        if (root.mammoth) return resolve(root.mammoth);
        const s = document.createElement("script");
        s.src = MAMMOTH; s.async = true;
        s.onload = () => (root.mammoth ? resolve(root.mammoth) : reject(new Error("Word reader failed to load")));
        s.onerror = () => reject(new Error("could not load the Word reader (are you offline?)"));
        document.head.appendChild(s);
      });
      mammothP.catch(() => { mammothP = null; });
    }
    return mammothP;
  }

  async function extractText(file, onProgress) {
    if (file.size > MAX_FILE_BYTES) throw new Error(file.name + " is over 25 MB");
    const kind = kindOf(file);
    let text = "";
    if (kind === "text") {
      text = await file.text();
    } else if (kind === "pdf") {
      const lib = await loadPdfjs().catch(() => { throw new Error("could not load the PDF reader (are you offline?)"); });
      const pdf = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
      const pages = [];
      for (let i = 1; i <= pdf.numPages; i++) {
        const page = await pdf.getPage(i);
        const content = await page.getTextContent();
        let line = "", out = "";
        for (const it of content.items) {
          line += it.str;
          if (it.hasEOL) { out += line + "\n"; line = ""; } else if (it.str && !/\s$/.test(it.str)) line += " ";
        }
        pages.push("[Page " + i + "]\n" + (out + line).replace(/[ \t]+/g, " ").trim());
        if (onProgress) onProgress(i, pdf.numPages);
        if (pages.join("").length > MAX_DOC_CHARS) break;
      }
      text = pages.join("\n\n");
      if (!text.replace(/\[Page \d+\]/g, "").trim()) {
        throw new Error(file.name + " has no text layer (it's probably a scan). Try uploading the pages as photos instead.");
      }
    } else if (kind === "docx") {
      const mammoth = await loadMammoth();
      const res = await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
      text = res.value;
    } else {
      throw new Error("can't read " + file.name + " (try PDF, Word, text, CSV or a photo)");
    }
    text = String(text || "").slice(0, MAX_DOC_CHARS);
    if (!text.trim()) throw new Error(file.name + " looks empty");
    return text;
  }

  // Downscale a photo for the model (max side `max`) and make a thumbnail.
  async function prepareImage(file, max) {
    max = max || 1024;
    const bmp = await loadBitmap(file);
    const full = drawScaled(bmp, max, 0.85);
    const thumb = drawScaled(bmp, 160, 0.7);
    if (bmp.close) bmp.close();
    return { dataUrl: full, thumb, name: file.name };
  }
  function loadBitmap(file) {
    if (root.createImageBitmap) {
      return createImageBitmap(file, { imageOrientation: "from-image" }).catch(() => viaImg(file));
    }
    return viaImg(file);
  }
  function viaImg(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("can't read image " + file.name)); };
      img.src = url;
    });
  }
  function drawScaled(src, max, quality) {
    const w = src.width, h = src.height;
    const k = Math.min(1, max / Math.max(w, h));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
    const g = c.getContext("2d");
    g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);   // flatten transparency for JPEG
    g.drawImage(src, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", quality);
  }

  /* ---------- per-chat document store (IndexedDB) ---------- */

  const DB = "apexai", STORE = "docs";
  let dbP = null;
  function db() {
    if (!dbP) {
      dbP = new Promise((resolve, reject) => {
        const req = indexedDB.open(DB, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(STORE);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      dbP.catch(() => { dbP = null; });
    }
    return dbP;
  }
  async function idb(mode, fn) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const tx = d.transaction(STORE, mode);
      const r = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(r && r.result);
      tx.onerror = () => reject(tx.error);
    });
  }
  const docStore = {
    get: (chatId) => idb("readonly", (s) => s.get(chatId)).then((v) => v || []).catch(() => []),
    put: (chatId, docs) => idb("readwrite", (s) => s.put(docs, chatId)).catch(() => {}),
    del: (chatId) => idb("readwrite", (s) => s.delete(chatId)).catch(() => {}),
  };

  const api = { kindOf, terms, chunk, selectExcerpts, extractText, prepareImage, docStore, BUDGET, MAX_FILE_BYTES };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.AttachLib = api;
})(typeof self !== "undefined" ? self : globalThis);
