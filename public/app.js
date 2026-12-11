// Barometer front end: plain JS, no build step.
import { renderTrading } from "./trading.js";
import { sparkline } from "./charts.js";
const $ = (sel, el = document) => el.querySelector(sel);
const app = $("#app");

const ICONS = { 1: "⛈️", 2: "🌧️", 3: "☁️", 4: "⛅", 5: "☀️" };
const ENERGY_LABEL = { 1: "Stormy", 2: "Drizzly", 3: "Overcast", 4: "Bright", 5: "Sunny" };
const COND_ICON = { sunny: "☀️", partly: "⛅", cloudy: "☁️", rain: "🌧️", storm: "⛈️" };
const COND_LABEL = { sunny: "Clear skies", partly: "Partly cloudy", cloudy: "Overcast", rain: "Showers", storm: "Storm watch" };

const localDay = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};
const prettyDay = (day, opts = { weekday: "long", month: "long", day: "numeric" }) =>
  new Date(day + "T12:00:00").toLocaleDateString(undefined, opts);

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function toast(msg, kind = "") {
  const t = $("#toast");
  t.textContent = msg;
  t.className = "show " + kind;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.className = ""), 3200);
}

async function api(path, opts = {}) {
  const sep = path.includes("?") ? "&" : "?";
  const res = await fetch(`/api/${path}${sep}day=${localDay()}`, {
    ...opts,
    headers: { "content-type": "application/json", ...(opts.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

// Tiny, safe Markdown renderer for the forecast (escape first, then format).
function md(src) {
  const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/→/g, '<span class="arrow">→</span>');
  const out = [];
  let list = null;
  const close = () => list && (out.push(`</${list}>`), (list = null));
  for (const raw of src.split("\n")) {
    const line = raw.trimEnd();
    let m;
    if ((m = line.match(/^##\s+(.*)/)) && !line.startsWith("###")) { close(); out.push(`<h2>${inline(m[1])}</h2>`); }
    else if ((m = line.match(/^###\s+(.*)/))) { close(); out.push(`<h3>${inline(m[1])}</h3>`); }
    else if ((m = line.match(/^\s*[-*]\s+(.*)/))) { if (list !== "ul") { close(); out.push("<ul>"); list = "ul"; } out.push(`<li>${inline(m[1])}</li>`); }
    else if ((m = line.match(/^\s*\d+[.)]\s+(.*)/))) { if (list !== "ol") { close(); out.push("<ol>"); list = "ol"; } out.push(`<li>${inline(m[1])}</li>`); }
    else if (line.trim() === "") close();
    else { close(); out.push(`<p>${inline(line)}</p>`); }
  }
  close();
  return out.join("");
}

// Strip the machine-readable meta line (and any partial marker at the end of a stream).
const visible = (text) => {
  let t = text.split("@@META")[0].replace(/@@?M?E?T?A?$/, "");
  const lastLine = t.slice(t.lastIndexOf("\n") + 1);
  if ((lastLine.match(/\*\*/g) || []).length % 2) t = t.replace(/\*\*([^*]*)\*?$/, "$1");
  return t;
};

function setSky(condition) {
  document.body.dataset.condition = condition || "partly";
}

/* ---------------- Router ---------------- */

/** Header shared by a team's pages: name, date and the Standup / Trading desk tabs. */
function wsHeader(ws, active, note = "") {
  return `
    <div class="ws-head">
      <div>
        <p class="eyebrow">${esc(prettyDay(localDay()))}</p>
        <h1 class="ws-title">${esc(ws.name)}</h1>
      </div>
      ${note}
    </div>
    <nav class="tabs" aria-label="Team pages">
      <a href="/w/${ws.id}" data-link class="tab ${active === "standup" ? "on" : ""}" ${active === "standup" ? 'aria-current="page"' : ""}>Standup</a>
      <a href="/w/${ws.id}/trading" data-link class="tab ${active === "trading" ? "on" : ""}" ${active === "trading" ? 'aria-current="page"' : ""}>Trading desk</a>
    </nav>`;
}

function setupShare(ws) {
  $("#topnav").innerHTML = `<button class="btn ghost" id="share">Share team link</button>`;
  $("#share").onclick = async () => {
    const link = `${location.origin}/w/${ws.id}`;
    try { await navigator.clipboard.writeText(link); toast("Link copied. Send it to your team."); }
    catch { toast(link); }
  };
}

function route() {
  stopPolling();
  $("#toast").className = ""; // don't carry a message onto the next page
  const m = location.pathname.match(/^\/w\/([a-z0-9-]+)(\/(?:trading|stock))?\/?$/);
  if (m && m[2]) {
    if (m[2] === "/stock") history.replaceState({}, "", `/w/${m[1]}/trading`); // old links
    return renderTrading(m[1], { api, esc, toast, go, setSky, wsHeader, setupShare, stopPolling, md, visible });
  }
  if (m) return renderWorkspace(m[1]);
  return renderLanding();
}
window.addEventListener("popstate", route);
function go(path) {
  history.pushState({}, "", path);
  route();
}
document.addEventListener("click", (e) => {
  const a = e.target.closest("a[data-link]");
  if (a) { e.preventDefault(); go(a.getAttribute("href")); }
});

/* ---------------- Landing ---------------- */

async function startDemo(btn) {
  btn.disabled = true;
  btn.innerHTML = `<span class="spin"></span> Setting up your demo team…`;
  try {
    const { id } = await api("demo", { method: "POST" });
    sessionStorage.setItem("barometer:autoforecast", id);
    go(`/w/${id}`);
  } catch (err) {
    btn.disabled = false;
    btn.textContent = "Try the demo team";
    toast(err.message, "error");
  }
}

function renderLanding() {
  setSky("partly");
  $("#topnav").innerHTML = "";
  app.innerHTML = `
    <section class="hero">
      <p class="eyebrow">A morning standup tool</p>
      <h1>Your team's<br/>morning weather report.</h1>
      <p class="lede">Everyone drops a 20-second check-in. Barometer reads them alongside your team's history and writes a
        60-second forecast: <strong>who's blocked on whom</strong>, <strong>who's been under pressure for days</strong>,
        and <strong>what to unblock first</strong>. Then the team runs a shared paper-trading desk on real market prices,
        with the same forecaster watching the book.</p>
      <div class="cta">
        <button class="btn primary big" id="demo-btn">Try the demo team <small>1 click, no sign-up</small></button>
        <form id="create" class="create">
          <input name="name" maxlength="60" placeholder="or name your own team…" aria-label="Team name" required />
          <button class="btn">Create</button>
        </form>
      </div>
      <div class="pulse" id="pulse"><span class="dot"></span> Loading the live pulse…</div>
    </section>

    <section class="how">
      <div class="step"><span>1</span><h3>Check in async</h3><p>Pick your weather (energy 1–5), say what you did, what's next, and what's in the way.</p></div>
      <div class="step"><span>2</span><h3>Forecast streams in</h3><p>AI connects the dots no one check-in shows: dependency chains, slipping blockers, quiet strain.</p></div>
      <div class="step"><span>3</span><h3>Climate builds up</h3><p>Every day is saved. Trends feed tomorrow's forecast and the 14-day climate strip.</p></div>
      <div class="step"><span>4</span><h3>Trade real stocks, together</h3><p>A shared paper portfolio on live market prices: AI pre-trade checks, a desk briefing, and performance vs the S&amp;P 500.</p></div>
    </section>

    <section class="recent" id="recent" hidden>
      <h2>Fresh forecasts from other teams</h2>
      <div class="recent-grid" id="recent-grid"></div>
    </section>`;

  $("#demo-btn").onclick = (e) => startDemo(e.currentTarget);
  $("#create").onsubmit = async (e) => {
    e.preventDefault();
    const name = new FormData(e.target).get("name");
    try {
      const { id } = await api("workspaces", { method: "POST", body: JSON.stringify({ name }) });
      toast("Team created — share the link with your teammates.");
      go(`/w/${id}`);
    } catch (err) { toast(err.message, "error"); }
  };

  api("pulse").then((p) => {
    $("#pulse").innerHTML = `<span class="dot live"></span> Live: <strong>${p.checkins}</strong> check-ins from
      <strong>${p.teams}</strong> team${p.teams === 1 ? "" : "s"} today · <strong>${p.forecasts}</strong> forecasts written
      ${p.avg_energy ? `· today's average energy ${ICONS[Math.round(p.avg_energy)]} ${p.avg_energy.toFixed(1)}/5` : ""}`;
    if (p.recent?.length) {
      $("#recent").hidden = false;
      $("#recent-grid").innerHTML = p.recent
        .map((r) => `<div class="mini"><span class="mini-icon">${COND_ICON[r.condition] || "⛅"}</span>
          <div><b>${esc(r.name)}</b><p>${esc(r.headline)}</p></div><span class="mini-p">${r.pressure}</span></div>`)
        .join("");
    }
  }).catch(() => ($("#pulse").innerHTML = `<span class="dot"></span> Live pulse unavailable right now.`));
}

/* ---------------- Workspace ---------------- */

let state = null;
let pollTimer = null;
let streaming = false;
let viewingDay = null; // null = today

function stopPolling() { clearInterval(pollTimer); pollTimer = null; }

async function renderWorkspace(id) {
  app.innerHTML = `<div class="loading"><span class="spin"></span> Reading the barometer…</div>`;
  viewingDay = null;
  try {
    state = await api(`workspaces/${id}`);
  } catch (err) {
    app.innerHTML = `<div class="empty-state"><h2>Hmm, no weather here.</h2><p>${esc(err.message)}</p>
      <a class="btn primary" href="/" data-link>Back to start</a></div>`;
    return;
  }
  const ws = state.workspace;
  document.title = `${ws.name} — Barometer`;
  setupShare(ws);

  app.innerHTML = `
    ${wsHeader(ws, "standup", ws.is_demo ? `<div class="demo-note glass"><b>Your private demo team.</b> Five teammates checked in this morning and the forecast is writing itself. Add yourself, then hit <b>Regenerate</b>. The <b>Trading desk</b> tab runs the team's paper portfolio on real market prices.</div>` : "")}

    <div class="grid">
      <section class="panel forecast-panel" id="forecast-panel"></section>
      <aside class="side">
        <section class="panel">
          <div class="panel-head"><h2>Check in</h2><span class="muted">20 seconds</span></div>
          <form id="checkin" class="checkin-form" autocomplete="off">
            <input name="author" maxlength="40" placeholder="Your name" required />
            <fieldset class="energy" aria-label="Your energy today">
              <legend>Your weather today</legend>
              ${[1, 2, 3, 4, 5].map((n) => `<label title="${ENERGY_LABEL[n]}"><input type="radio" name="energy" value="${n}" ${n === 4 ? "checked" : ""}/><span>${ICONS[n]}</span><small>${ENERGY_LABEL[n]}</small></label>`).join("")}
            </fieldset>
            <textarea name="yesterday" rows="2" maxlength="600" placeholder="Yesterday I…"></textarea>
            <textarea name="today" rows="2" maxlength="600" placeholder="Today I'll…"></textarea>
            <textarea name="blockers" rows="2" maxlength="600" placeholder="Blocked by… (name people — the forecaster connects the dots)"></textarea>
            <button class="btn primary">Post check-in</button>
          </form>
        </section>
        <section class="panel">
          <div class="panel-head"><h2>Today's check-ins</h2><span class="muted" id="count"></span></div>
          <div id="checkins" class="checkins"></div>
        </section>
      </aside>
    </div>

    <section class="panel climate-panel">
      <div class="panel-head"><h2>14-day climate</h2><span class="muted">Pressure per day. Tap a day to read its forecast.</span></div>
      <div id="climate" class="climate"></div>
    </section>`;

  const form = $("#checkin");
  form.author.value = localStorage.getItem("barometer:name") || "";
  form.onsubmit = async (e) => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(form));
    const btn = form.querySelector("button");
    btn.disabled = true;
    try {
      await api(`workspaces/${ws.id}/checkins`, { method: "POST", body: JSON.stringify(fd) });
      localStorage.setItem("barometer:name", fd.author);
      form.yesterday.value = form.today.value = form.blockers.value = "";
      toast("Checked in ✓ — regenerate the forecast to include it.");
      await refresh();
    } catch (err) { toast(err.message, "error"); }
    finally { btn.disabled = false; }
  };

  paintCheckins();
  paintClimate();
  paintForecast(state.forecast);

  pollTimer = setInterval(() => !streaming && !document.hidden && refresh(true), 8000);

  // Fresh demo: start the forecast straight away so the first click shows the whole loop.
  if (sessionStorage.getItem("barometer:autoforecast") === ws.id) {
    sessionStorage.removeItem("barometer:autoforecast");
    if (!state.forecast && state.checkins.length) setTimeout(generate, 700);
  }
}

async function refresh(quiet = false) {
  if (!state) return;
  try {
    const next = await api(`workspaces/${state.workspace.id}`);
    const newCount = next.checkins.length - state.checkins.length;
    state = next;
    paintCheckins();
    paintClimate();
    if (quiet && newCount > 0) toast(`${newCount} new check-in${newCount > 1 ? "s" : ""} arrived.`);
    if (!viewingDay && !streaming) paintForecast(state.forecast, true);
  } catch { /* keep the current view on transient errors */ }
}

/** Sparkline of this person's recent energy (stored history + today), tinted when it's falling. */
function trendFor(c) {
  const series = [...(state.trends?.[c.author] ?? []), c.energy];
  if (series.length < 3) return "";
  const falling = series.at(-1) < series[0] && series.at(-1) <= 2;
  return `<span class="trend" title="Energy over the last ${series.length} check-ins: ${series.join(" → ")}">${sparkline(series, { w: 46, h: 16, cls: falling ? "down" : "" })}</span>`;
}

function paintCheckins() {
  const list = $("#checkins");
  if (!list) return;
  $("#count").textContent = `${state.checkins.length} in`;
  if (!state.checkins.length) {
    list.innerHTML = `<p class="muted pad">No one has checked in yet today. Be the first — the forecast needs at least one check-in.</p>`;
    return;
  }
  list.innerHTML = state.checkins
    .map((c) => `
      <article class="card ${c.blockers ? "blocked" : ""}">
        <div class="card-top"><span class="w" title="${ENERGY_LABEL[c.energy]}">${ICONS[c.energy]}</span><b>${esc(c.author)}</b>
          ${trendFor(c)}
          <span class="muted">${new Date(c.created_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span></div>
        ${c.yesterday ? `<p><span class="k">Yesterday</span> ${esc(c.yesterday)}</p>` : ""}
        ${c.today ? `<p><span class="k">Today</span> ${esc(c.today)}</p>` : ""}
        ${c.blockers ? `<p class="blocker"><span class="k">Blocked</span> ${esc(c.blockers)}</p>` : ""}
      </article>`)
    .join("");
}

function paintClimate() {
  const el = $("#climate");
  if (!el) return;
  el.innerHTML = state.climate
    .map((d) => {
      const isToday = d.day === state.day;
      const has = d.pressure != null;
      const h = has ? Math.max(8, d.pressure) : d.checkins ? 6 : 2;
      const label = prettyDay(d.day, { weekday: "short" }).slice(0, 2);
      return `<button class="bar ${has ? "c-" + d.condition : "none"} ${isToday ? "today" : ""} ${viewingDay === d.day ? "sel" : ""}"
          data-day="${d.day}" ${has || isToday ? "" : "disabled"}
          title="${esc(prettyDay(d.day))}${has ? ` · pressure ${d.pressure} · ${esc(d.headline)}` : d.checkins ? ` · ${d.checkins} check-ins, no forecast` : " · no data"}">
          <span class="bar-icon">${has ? COND_ICON[d.condition] : ""}</span>
          <span class="bar-fill" style="height:${h}%"></span>
          <span class="bar-day">${isToday ? "Today" : label}</span>
        </button>`;
    })
    .join("");
  el.querySelectorAll(".bar").forEach((b) => (b.onclick = () => openDay(b.dataset.day)));
}

async function openDay(day) {
  if (streaming) return;
  if (day === state.day) { viewingDay = null; paintClimate(); return paintForecast(state.forecast); }
  viewingDay = day;
  paintClimate();
  try {
    const res = await fetch(`/api/workspaces/${state.workspace.id}/forecast?day=${day}`);
    if (!res.ok) throw new Error();
    const data = await res.json();
    if (viewingDay === day) {
      paintForecast(data.forecast, false, day);
      $("#forecast-panel").scrollIntoView({ behavior: "smooth", block: "start" });
    }
  } catch { toast("Couldn't load that day.", "error"); }
}

function gauge(pressure, condition) {
  const p = Math.max(0, Math.min(100, pressure ?? 0));
  const angle = -120 + (p / 100) * 240;
  return `
    <div class="gauge" role="img" aria-label="Team pressure ${p} of 100">
      <svg viewBox="0 0 120 64">
        <defs><linearGradient id="g" x1="0" x2="1"><stop offset="0" stop-color="#d8c49a"/><stop offset=".5" stop-color="#9aa5ad"/><stop offset="1" stop-color="#2f3337"/></linearGradient></defs>
        <path d="M14 70 A48 48 0 1 1 106 70" fill="none" stroke="url(#g)" stroke-width="9" stroke-linecap="round" opacity=".9"/>
        <g style="transform: rotate(${angle}deg); transform-origin: 60px 52px; transition: transform 1s cubic-bezier(.2,1.4,.4,1)">
          <line x1="60" y1="52" x2="60" y2="20" stroke="currentColor" stroke-width="3" stroke-linecap="round"/>
        </g>
        <circle cx="60" cy="52" r="5" fill="currentColor"/>
      </svg>
      <div class="gauge-num">${pressure == null ? "–" : p}<small>pressure</small></div>
      <div class="gauge-cond">${COND_ICON[condition] || "⛅"} ${COND_LABEL[condition] || "Awaiting forecast"}</div>
    </div>`;
}

function paintForecast(f, soft = false, pastDay = null) {
  const panel = $("#forecast-panel");
  if (!panel) return;
  if (soft && panel.dataset.day === state.day && panel.dataset.stamp === (f?.created_at || "")) return;
  panel.dataset.day = pastDay || state.day;
  panel.dataset.stamp = f?.created_at || "";
  setSky(f?.condition || "partly");

  const actions = pastDay
    ? `<button class="btn ghost" id="back-today">← Back to today</button>`
    : `<button class="btn primary big" id="gen" ${state.checkins.length ? "" : "disabled"}>
         ${f ? "↻ Regenerate forecast" : "✨ Generate this morning's forecast"}</button>
       ${f ? `<button class="btn ghost" id="copy">📋 Copy for Slack</button>` : ""}`;

  panel.innerHTML = `
    <div class="fc-top">
      ${gauge(f?.pressure, f?.condition)}
      <div class="fc-actions">
        <p class="eyebrow">${pastDay ? "Archive · " + esc(prettyDay(pastDay)) : "This morning's forecast"}</p>
        ${actions}
        ${f && f.source === "offline" ? `<p class="muted small">Backup forecast, written without AI because the gateway was busy.</p>` : ""}
      </div>
    </div>
    <div class="fc-body" id="fc-body">
      ${f ? md(f.body) : pastDay ? `<p class="muted">No forecast was written that day.</p>` : emptyForecast()}
    </div>`;

  $("#back-today")?.addEventListener("click", () => openDay(state.day));
  $("#gen")?.addEventListener("click", generate);
  $("#copy")?.addEventListener("click", () => copyForSlack(f));
}

function emptyForecast() {
  return `<div class="fc-empty">
    <div class="clouds">☁️ ⛅ ☁️</div>
    <p><b>No forecast yet today.</b></p>
    <p class="muted">${state.checkins.length
      ? `${state.checkins.length} check-in${state.checkins.length > 1 ? "s are" : " is"} in. Generate the forecast to see blockers, strain and today's plan.`
      : "Post the first check-in, then generate the forecast."}</p>
  </div>`;
}

function copyForSlack(f) {
  if (!f) return;
  const text = f.body.replace(/^##\s+/gm, "*").replace(/^###\s+(.*)$/gm, "*$1*").replace(/\*\*(.+?)\*\*/g, "*$1*");
  navigator.clipboard.writeText(`${COND_ICON[f.condition]} ${text}\n\n— Barometer · pressure ${f.pressure}/100`)
    .then(() => toast("Copied. Paste it into your standup channel."))
    .catch(() => toast("Couldn't copy: your browser blocked clipboard access.", "error"));
}

async function generate() {
  if (streaming) return;
  streaming = true;
  const btn = $("#gen");
  btn.disabled = true;
  btn.innerHTML = `<span class="spin"></span> Reading the skies…`;
  const body = $("#fc-body");
  body.innerHTML = `<div class="thinking"><span class="spin"></span> Comparing ${state.checkins.length} check-ins with last week's climate…</div>`;
  let text = "";
  let done = null;
  let notice = "";

  try {
    const res = await fetch(`/api/workspaces/${state.workspace.id}/forecast?day=${state.day}`, { method: "POST" });
    if (!res.ok || !res.body) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `The forecaster didn't answer (${res.status}).`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    let frame = 0;
    for (;;) {
      const { value, done: end } = await reader.read();
      if (end) break;
      buf += decoder.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        if (msg.type === "delta") text += msg.text;
        else if (msg.type === "notice") notice = msg.text;
        else if (msg.type === "done") done = msg.forecast;
        else if (msg.type === "error") throw new Error(msg.error);
      }
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        body.innerHTML = (notice ? `<p class="notice">${esc(notice)}</p>` : "") + md(visible(text)) + `<span class="caret"></span>`;
      });
    }
    cancelAnimationFrame(frame);
    if (!done) throw new Error("The forecast stream ended early. Please try again.");
    streaming = false;
    state.forecast = { ...done, created_at: new Date().toISOString() };
    paintForecast(state.forecast);
    toast(`${COND_ICON[done.condition]} Forecast saved to your team's climate.`);
    refresh();
  } catch (err) {
    streaming = false;
    body.innerHTML = (text ? md(visible(text)) : "") +
      `<div class="notice error">${esc(err.message || "Something went wrong.")} <button class="btn small" id="retry">Try again</button></div>`;
    btn.disabled = false;
    btn.textContent = "↻ Try again";
    $("#retry").onclick = generate;
  }
}

route();

/* ---------------- Interactive glass ---------------- */

// Light follows the pointer across glass surfaces.
document.addEventListener("pointermove", (e) => {
  const el = e.target.closest?.(".panel, .glass, .step, .mini, .tile");
  if (!el) return;
  const r = el.getBoundingClientRect();
  el.style.setProperty("--mx", `${e.clientX - r.left}px`);
  el.style.setProperty("--my", `${e.clientY - r.top}px`);
  if (el.classList.contains("step") && matchMedia("(hover: hover)").matches) {
    const x = (e.clientX - r.left) / r.width - 0.5;
    const y = (e.clientY - r.top) / r.height - 0.5;
    el.style.transform = `perspective(700px) rotateX(${(-y * 6).toFixed(2)}deg) rotateY(${(x * 6).toFixed(2)}deg) translateY(-2px)`;
  }
}, { passive: true });
document.addEventListener("pointerout", (e) => {
  const el = e.target.closest?.(".step");
  if (el && !el.contains(e.relatedTarget)) el.style.transform = "";
});
