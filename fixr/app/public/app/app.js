// Fixr operator console — talks to the real REST API in server.js.
const $ = (id) => document.getElementById(id);
const opKey = () => localStorage.getItem("fixr_operator_key") || "";
const api = (p, opts) => fetch(p, {
  ...opts,
  headers: { "Content-Type": "application/json", ...(opKey() ? { "x-operator-key": opKey() } : {}), ...(opts?.headers || {}) },
}).then((r) => {
  if (r.status === 401) { showLogin(); return Promise.reject(new Error("operator key required")); }
  if (!r.ok) return r.json().then((e) => Promise.reject(new Error(e.error || r.statusText)));
  return r.json();
});

function showLogin() { document.getElementById("login-bg").style.display = "grid"; }

const STAGES = ["quoted", "confirmed", "assigned", "in_progress", "completed"];
const STAGE_LABEL = { quoted: "Quoted", confirmed: "Confirmed", assigned: "Assigned", in_progress: "En route", completed: "Completed" };
const SAMPLES = [
  { label: "✈ JFK airport run", text: "Need a Suburban to JFK Thursday 6am for Mr. Alvarez, 2 passengers 3 bags, flight DL472" },
  { label: "⏱ Hourly / as-directed", text: "S-Class for Mrs. Lin tomorrow 7pm, as directed about 4 hours, dinner then theater downtown" },
  { label: "🚘 Point to point", text: "Sedan from The Peninsula to 432 Park Ave at 9:15am, just one passenger" },
  { label: "🍽 Concierge (Phase 3)", text: "Can you get Mr. Alvarez a table for 4 at Carbone Friday 8pm, quiet corner booth" },
];

let draft = null;
let requests = [];
let drivers = [];
let clients = [];
let stats = null;
let notifications = [];
let vendors = [];

async function refresh() {
  [requests, drivers, clients, stats, notifications, vendors] = await Promise.all([
    api("/api/requests"), api("/api/resources"), api("/api/clients"), api("/api/stats"),
    api("/api/notifications").catch(() => []), api("/api/vendors").catch(() => []),
  ]);
  render();
}

// Live updates: one SSE stream; any change re-renders the board within ~150ms.
function subscribeLive() {
  try {
    const es = new EventSource("/api/events");
    let t;
    es.onmessage = () => { clearTimeout(t); t = setTimeout(refresh, 150); };
    es.onopen = () => $("live-dot").classList.remove("off");
    es.onerror = () => $("live-dot").classList.add("off");
  } catch { $("live-dot").classList.add("off"); }
}

async function boot() {
  $("samples").innerHTML = SAMPLES.map((s, i) => `<span class="chip" data-i="${i}">${s.label}</span>`).join("");
  $("samples").onclick = (e) => { const i = e.target.dataset.i; if (i != null) { $("inbound").value = SAMPLES[i].text; doParse(); } };
  $("parse-btn").onclick = doParse;
  $("confirm-btn").onclick = doConfirm;
  $("modal-bg").onclick = (e) => { if (e.target === $("modal-bg")) closeModal(); };
  $("demo-btn").onclick = async () => {
    $("demo-btn").disabled = true;
    try { await api("/api/demo/seed", { method: "POST" }); await refresh(); }
    catch (e) { alert(e.message); } finally { $("demo-btn").disabled = false; }
  };
  $("opkey-btn").onclick = async () => {
    localStorage.setItem("fixr_operator_key", $("opkey").value.trim());
    try {
      await api("/api/stats");
      $("login-bg").style.display = "none"; $("opkey-err").textContent = "";
      await refresh();
    } catch { $("opkey-err").textContent = "That key was not accepted."; }
  };
  $("opkey").addEventListener("keydown", (e) => { if (e.key === "Enter") $("opkey-btn").click(); });
  $("digest-btn").onclick = async (e) => {
    e.preventDefault();
    $("m-title").textContent = "Owner digest";
    $("m-body").innerHTML = '<div class="note">Writing…</div>';
    $("modal-bg").style.display = "grid";
    try {
      const d = await api("/api/digest");
      $("m-body").innerHTML = `<div class="draftbox" style="display:block">${esc(d.text)}</div>
        <div class="actions"><button class="btn-ghost" onclick="navigator.clipboard.writeText(this.parentElement.previousElementSibling.textContent)">📋 Copy</button>
        <button class="btn-ghost" onclick="document.getElementById('modal-bg').style.display='none'">Close</button></div>
        <div class="note">${d.engine === "llm" ? "Written by Claude from today's numbers." : "Template summary — set ANTHROPIC_API_KEY for the AI-written version."}</div>`;
    } catch (err) { $("m-body").innerHTML = `<div class="note">${esc(err.message)}</div>`; }
  };
  $("vendor-add").onclick = async (e) => {
    e.preventDefault();
    const name = prompt("Vendor name (restaurant, venue, charter…):"); if (!name) return;
    const category = prompt("Category (dining / tickets / aviation / yacht / other):") || "";
    const contact = prompt("Contact (phone / email / maître d'):") || "";
    const notes = prompt("Notes (what they can do for your clients):") || "";
    await api("/api/vendors", { method: "POST", body: JSON.stringify({ name, category, contact, notes }) });
    await refresh();
  };
  try {
    const h = await api("/api/health");
    $("s-mode").textContent = h.intake === "llm" ? "Claude" : "Heuristic";
    $("notify-mode").textContent = h.notify === "twilio" ? "SMS live" : "logged (set TWILIO_*)";
    $("foot").innerHTML += ` &middot; live mode: intake=<code>${h.intake}</code> payments=<code>${h.payments}</code> notify=<code>${h.notify}</code> auth=<code>${h.auth}</code>`;
  } catch {}
  await refresh();
  subscribeLive();
}

async function doParse() {
  const text = $("inbound").value.trim();
  if (!text) return $("inbound").focus();
  const btn = $("parse-btn");
  btn.disabled = true; btn.textContent = "⚡ Parsing…";
  try {
    const { parsed, quote, client_profile } = await api("/api/parse", { method: "POST", body: JSON.stringify({ text }) });
    draft = { parsed, quote, client_profile };
    renderDraft();
  } catch (e) { alert("Parse failed: " + e.message); }
  finally { btn.disabled = false; btn.textContent = "⚡ Parse into a booking"; }
}

function renderDraft() {
  const { parsed: p, quote } = draft;
  $("intake-type").textContent = p.type + (p._engine ? " · " + p._engine : "");
  $("intake-type").className = "typetag t-" + p.type;
  const row = (k, v, extra = "") => v ? `<div class="field"><span>${k}</span><b>${esc(v)}${extra}</b></div>` : "";
  $("fields").innerHTML =
    row("Client", p.client) +
    (p.type === "concierge"
      ? row("Venue", p.venue || "—") + row("Party size", p.pax) + row("When", p.datetime)
      : row("When", p.datetime) +
        row("Route", [p.pickup, p.dropoff].filter(Boolean).join("  →  ") || "—") +
        row("Vehicle", p.vehicle, p._vehicle_auto ? ' <span class="star">· auto from prefs</span>' : "") + row("Passengers", p.pax) +
        (p.flight ? row("Flight (auto-tracked)", p.flight) : "") +
        (p.hours ? row("Hours", p.hours) : ""));
  // Client memory: recognize repeat clients at parse time.
  const cp = draft.client_profile;
  if (cp) {
    $("fields").innerHTML += `<div class="knownbox">★ <b>${esc(cp.name)}</b> — trip #${(cp.trips || 0) + 1}` +
      (cp.spend ? ` · $${Number(cp.spend).toLocaleString()} lifetime` : "") +
      (cp.preferences ? `<br>Prefs: ${esc(cp.preferences)}` : "") + `</div>`;
  }
  const q = $("quote");
  q.style.display = "block";
  q.innerHTML = quote
    ? quote.lines.map((l) => `<div class="line"><span>${esc(l[0])}</span><span>$${l[1]}</span></div>`).join("") +
      `<div class="total"><span>Instant quote</span><span>$${quote.total}</span></div>`
    : `<div class="line"><span>Concierge — service fee set on confirm</span></div><div class="total"><span>Type</span><span>Concierge</span></div>`;
  $("parsed").style.display = "block";
}

async function doConfirm() {
  if (!draft) return;
  await api("/api/requests", { method: "POST", body: JSON.stringify({ parsed: draft.parsed, source: "intake" }) });
  draft = null;
  $("parsed").style.display = "none";
  $("inbound").value = "";
  $("intake-type").textContent = "—"; $("intake-type").className = "typetag t-transfer";
  await refresh();
}

function render() {
  $("lanes").innerHTML = STAGES.map((st) => {
    const items = requests.filter((r) => r.status === st);
    return `<div class="lane"><h3>${STAGE_LABEL[st]} <i>${items.length}</i></h3>${items.map(reqCard).join("")}</div>`;
  }).join("");
  document.querySelectorAll(".req").forEach((el) => (el.onclick = () => openReq(el.dataset.id)));
  $("empty-board").style.display = requests.length === 0 ? "block" : "none";

  // Today dashboard.
  if (stats?.today) {
    const t = stats.today;
    const sb = (v, l) => `<div class="sb"><b>${v}</b><span>${l}</span></div>`;
    $("statsbar").innerHTML =
      sb(t.trips || 0, "Trips today") +
      sb("$" + Number(t.booked || 0).toLocaleString(), "Booked") +
      sb("$" + Number(t.captured || 0).toLocaleString(), "Captured") +
      sb("$" + Number(t.driver_paid || 0).toLocaleString(), "To drivers") +
      sb("$" + Number(t.platform_fees || 0).toFixed(2), "Platform fees") +
      sb(stats.open_requests || 0, "Open");
  }

  // Client memory list.
  $("clients").innerHTML = clients.length ? clients.map((c) => `
    <div class="clientrow"><div class="av">${esc(initials(c.name))}</div>
      <div class="meta"><b>${esc(c.name)}</b>
        <span class="prefs" data-cid="${c.id}" title="Click to edit preferences">${esc(c.preferences || "add preferences…")}</span>
      </div>
      <span class="star">★ ${c.trips || 0} trip${c.trips === 1 ? "" : "s"}${c.spend ? ` · $${Number(c.spend).toLocaleString()}` : ""}</span>
    </div>`).join("")
    : '<div class="note">No clients yet — they\'re remembered automatically from bookings.</div>';
  $("clients").querySelectorAll("[data-cid]").forEach((el) => el.onclick = async () => {
    const c = clients.find((x) => x.id === el.dataset.cid);
    const next = prompt(`Preferences for ${c.name}:`, c.preferences || "");
    if (next === null) return;
    await api(`/api/clients/${c.id}/prefs`, { method: "POST", body: JSON.stringify({ preferences: next }) });
    await refresh();
  });

  $("drivers").innerHTML = drivers.map((d) => `
    <div class="driver"><div class="av">${esc(initials(d.name))}</div>
      <div class="meta"><b>${esc(d.name)}</b>
        <span>${esc(d.vehicle)} ·
          ${d.stripe_account_id ? '<span style="color:var(--green)">payouts ✓</span>'
            : `<a href="#" data-onboard="${d.id}">set up payouts</a>`}
          · <a href="/driver/?d=${d.id}" target="_blank">driver app ↗</a></span>
      </div>
      <span class="pill ${d.status === "available" ? "p-av" : "p-on"}">${d.status === "available" ? "Available" : "On trip"}</span></div>`).join("");
  $("drivers").querySelectorAll("[data-onboard]").forEach((a) => a.onclick = async (e) => {
    e.preventDefault();
    const link = await api(`/api/drivers/${a.dataset.onboard}/connect/onboard`, { method: "POST" });
    window.open(link.url, "_blank");
    setTimeout(refresh, 800);
  });

  // Vendor rolodex.
  $("vendors").innerHTML = vendors.length ? vendors.map((v) => `
    <div class="vrow"><div><b>${esc(v.name)}</b><div class="vmeta">${esc([v.contact, v.notes].filter(Boolean).join(" · "))}</div></div>
    ${v.category ? `<span class="vcat">${esc(v.category)}</span>` : ""}</div>`).join("")
    : '<div class="note">Your black book — restaurants, charters, box seats. Tap + add.</div>';

  // Outbound client notifications feed.
  $("notifications").innerHTML = notifications.length ? notifications.slice(0, 12).map((n) => `
    <div class="nrow"><span class="nb">${esc(n.body)}</span>
      <div class="nm"><span class="${n.status === "sent" ? "sent" : "logged"}">${n.status === "sent" ? "✓ SMS sent" : "logged"}</span>
      ${n.recipient ? " · " + esc(n.recipient) : ""} · ${fmt(n.created_at)}</div></div>`).join("")
    : '<div class="note">Client texts appear here as trips progress (real SMS when TWILIO_* is set).</div>';

  renderMap();

  $("s-open").textContent = requests.filter((r) => r.status !== "completed").length;
  $("s-rev").textContent = "$" + requests.reduce((s, r) => s + (r.quote_amount || 0), 0).toLocaleString();
  renderAudit();
}

function reqCard(r) {
  const p = r.parsed_payload || {};
  const sub = r.type === "concierge" ? (p.venue || "Concierge request")
    : r.type === "airport" ? ((p.dropoff || "Airport") + (p.flight ? " · " + p.flight : ""))
    : [p.pickup, p.dropoff].filter(Boolean).join(" → ") || "Point to point";
  const mins = minsToSla(r.sla_due_at);
  const slaCls = mins == null ? "ok" : mins > 30 ? "ok" : mins > 12 ? "warn" : "late";
  const driver = drivers.find((d) => d.id === r.assigned_resource_id);
  return `<div class="req ${r.type === "concierge" ? "concierge" : ""}" data-id="${r.id}">
    <div class="top"><span class="who">${esc(r.client_name)}</span><span class="typetag t-${esc(r.type)}">${esc(r.type)}</span></div>
    <div class="rt">${esc(sub)}</div>
    <div class="top" style="margin:6px 0 0">
      <span class="amt">${r.quote_amount ? "$" + r.quote_amount : "—"}</span>
      <span class="sla"><span class="dot ${slaCls}"></span>${driver ? esc(driver.name.split(" ")[0]) : mins == null ? "—" : "pickup in " + mins + "m"}</span>
    </div></div>`;
}

function openReq(id) {
  const r = requests.find((x) => x.id === id); if (!r) return;
  const p = r.parsed_payload || {};
  const avail = drivers.filter((d) => d.status === "available");
  $("m-title").textContent = `${r.client_name} · ${r.type}`;
  const f = (k, v) => v ? `<div class="field"><span>${k}</span><b>${esc(v)}</b></div>` : "";
  $("m-body").innerHTML = `
    ${f("Stage", STAGE_LABEL[r.status])}${f("When", p.datetime)}
    ${r.type !== "concierge" ? f("Route", [p.pickup, p.dropoff].filter(Boolean).join(" → ") || p.dropoff) + f("Vehicle", p.vehicle) : f("Venue", p.venue)}
    ${p.flight ? `<div class="field"><span>Flight</span><b id="flightline">checking…</b></div>` : ""}
    ${f("Quote", r.quote_amount ? "$" + r.quote_amount : "set fee")}
    ${clientBadge(r)}
    <div class="field"><span>Original message</span></div>
    <div class="raw">“${esc(r.raw_inbound_text)}”</div>
    <button class="btn-ghost" data-act="draftmsg" style="margin-top:12px;width:100%">✉ Draft client message</button>
    <div class="draftbox" id="draftbox"></div>
    ${!r.quote_amount && r.status !== "completed"
      ? `<div style="margin-top:14px"><span style="color:var(--muted);font-size:12px">Set service fee ($)</span>
         <div style="display:flex;gap:8px;margin-top:5px">
           <input id="feeInput" type="number" min="1" placeholder="e.g. 250" style="flex:1;background:var(--panel2);border:1px solid var(--line);color:var(--ink);border-radius:8px;padding:9px" />
           <button class="btn-gold" style="flex:0 0 auto;width:auto;margin:0" data-act="fee">Set</button></div></div>` : ""}
    ${(r.status === "confirmed" || r.status === "quoted") && avail.length
      ? `<div style="margin-top:14px"><span style="color:var(--muted);font-size:12px">Assign resource</span>
         <select id="assignSel">${avail.map((d) => `<option value="${d.id}">${esc(d.name)} — ${esc(d.vehicle)}</option>`).join("")}</select></div>` : ""}
    <div class="actions">
      ${r.status === "quoted" ? `<button class="btn-gold" data-act="confirm">Mark client confirmed</button>` : ""}
      ${r.status === "confirmed" && avail.length ? `<button class="btn-gold" data-act="assign">Assign &amp; dispatch</button>` : ""}
      ${r.status === "assigned" ? `<button class="btn-gold" data-act="enroute">Driver en route</button>` : ""}
      ${r.status === "in_progress" ? `<button class="btn-gold" data-act="complete">Complete &amp; capture payment</button>` : ""}
      <button class="btn-ghost" data-act="close">Close</button>
    </div>
    ${r.status === "completed" ? '<div class="note">Completed — payment captured. Phase 1.5 settles the driver payout via Stripe Connect.</div>' : ""}`;
  $("m-body").onclick = (e) => act(e.target.dataset.act, r.id);
  $("modal-bg").style.display = "grid";

  // Live flight status for airport pickups.
  if (r.type === "airport" && p.flight) {
    api(`/api/flight/${encodeURIComponent(p.flight)}`).then((s) => {
      const el = document.getElementById("flightline");
      if (!el) return;
      const late = s.delayMinutes > 0;
      el.innerHTML = `<b>${esc(s.flight)}</b> · <span style="color:${late ? "var(--amber)" : "var(--green)"}">${esc(s.status)}</span>`
        + (s.gate ? ` · gate ${esc(s.gate)}` : "")
        + (late ? ` · +${s.delayMinutes}m, pickup auto-adjusted` : "")
        + ` <span style="color:var(--muted)">(${s.source})</span>`;
    }).catch(() => {});
  }
}

function clientBadge(r) {
  const c = r.client_id ? clients.find((x) => x.id === r.client_id) : null;
  if (!c) return "";
  return `<div class="knownbox">★ <b>${esc(c.name)}</b> — ${c.trips || 0} trip${c.trips === 1 ? "" : "s"}` +
    (c.spend ? ` · $${Number(c.spend).toLocaleString()} lifetime` : "") +
    (c.preferences ? `<br>Prefs: ${esc(c.preferences)}` : "") + `</div>`;
}

async function act(a, id) {
  if (!a) return;
  if (a === "close") return closeModal();
  try {
    if (a === "draftmsg") {
      const box = document.getElementById("draftbox");
      box.style.display = "block";
      box.textContent = "Drafting…";
      const d = await api(`/api/requests/${id}/draft`, { method: "POST" });
      box.innerHTML = "";
      box.textContent = d.text;
      const copy = document.createElement("button");
      copy.className = "btn-ghost"; copy.style.cssText = "margin-top:8px;width:100%";
      copy.textContent = "📋 Copy";
      copy.onclick = async (ev) => {
        ev.stopPropagation();
        try { await navigator.clipboard.writeText(d.text); copy.textContent = "✓ Copied"; } catch {}
      };
      box.appendChild(copy);
      return; // keep modal open, no refresh needed
    }
    if (a === "fee") {
      const amt = Number(document.getElementById("feeInput").value);
      if (!(amt > 0)) return alert("Enter a fee amount");
      await api(`/api/requests/${id}/fee`, { method: "POST", body: JSON.stringify({ amount: amt }) });
    } else if (a === "assign") {
      const sel = document.getElementById("assignSel");
      await api(`/api/requests/${id}/assign`, { method: "POST", body: JSON.stringify({ resource_id: sel.value }) });
    } else if (a === "complete") {
      const { payment: pay } = await api(`/api/requests/${id}/complete`, { method: "POST" });
      if (pay.driverShare) alert(`Fare captured.\nDriver settled: $${pay.driverShare}\nPlatform fee: $${pay.platformFee}\nOperator net: $${pay.operatorNet}`);
    } else {
      await api(`/api/requests/${id}/${a === "confirm" ? "confirm" : a}`, { method: "POST" });
    }
    await refresh();
    openReq(id);
  } catch (e) { alert(e.message); }
}

function closeModal() { $("modal-bg").style.display = "none"; }

function renderAudit() {
  const all = [];
  for (const r of requests) for (const e of (r.audit_log || [])) all.push({ who: r.client_name, ...e });
  all.sort((a, b) => (a.t < b.t ? 1 : -1));
  $("audit").innerHTML = all.slice(0, 40).map((e) =>
    `<div class="e"><time>${fmt(e.t)}</time><div class="a"><em>${esc(e.who)}</em> · ${esc(e.action)}</div></div>`).join("")
    || '<div class="note">No activity yet — parse a sample on the left.</div>';
}

const initials = (n) => n.split(" ").map((x) => x[0]).join("");
const fmt = (iso) => { try { return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); } catch { return ""; } };
const minsToSla = (iso) => iso ? Math.max(0, Math.round((new Date(iso) - Date.now()) / 60000)) : null;

/* Live driver map — Leaflet from CDN; graceful fallback when unreachable. */
let map = null, markers = {};
function renderMap() {
  const located = drivers.filter((d) => d.last_lat != null && d.last_lng != null);
  if (typeof L === "undefined") {
    document.getElementById("map").style.display = "none";
    const fb = document.getElementById("map-fallback");
    fb.style.display = "block";
    fb.textContent = located.length
      ? located.map((d) => `${d.name}: ${Number(d.last_lat).toFixed(4)}, ${Number(d.last_lng).toFixed(4)}`).join(" · ")
      : "Driver positions appear when drivers share location.";
    return;
  }
  if (!map) {
    map = L.map("map", { zoomControl: false, attributionControl: false }).setView([40.7484, -73.9857], 12);
    L.tileLayer("https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png", { maxZoom: 19 }).addTo(map);
  }
  for (const d of located) {
    const pos = [d.last_lat, d.last_lng];
    if (markers[d.id]) markers[d.id].setLatLng(pos);
    else markers[d.id] = L.marker(pos).addTo(map).bindPopup(esc(d.name));
  }
  if (located.length) map.setView([located[0].last_lat, located[0].last_lng], 12);
}

boot();
