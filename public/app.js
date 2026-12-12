// Barometer front end: plain JS modules, no build step.
import { renderTrading } from "./trading.js";
import { renderOffice } from "./office.js";
import { renderJobs } from "./jobs.js";
import { renderReports } from "./reports.js";
import { renderAgents } from "./agents.js";
import { loadSession, paintAccount } from "./auth.js";
import { sparkline } from "./charts.js";
import {
  $, api, COND_ICON, COND_LABEL, ENERGY_LABEL, esc, ICONS, localDay, md, me, prettyDay, session, setMe, startPresence,
  stopPresence, stream, toast, visible,
} from "./lib.js";
const app = $("#app");
void stream;

function setSky(condition) {
  document.body.dataset.condition = condition || "partly";
}

/* ---------------- Router ---------------- */

const TABS = [
  ["office", "", "Office"],
  ["standup", "/standup", "Standup"],
  ["jobs", "/jobs", "Jobs"],
  ["reports", "/reports", "Reports"],
  ["trading", "/trading", "Trading"],
  ["ai", "/ai", "AI team"],
];

/** Header shared by a team's pages: name, date and the office tabs. */
function wsHeader(ws, active, note = "") {
  return `
    <div class="ws-head">
      <div>
        <p class="eyebrow">${esc(prettyDay(localDay()))}</p>
        <h1 class="ws-title">${esc(ws.name)}</h1>
      </div>
      ${note}
    </div>
    <nav class="tabs" aria-label="Office pages">
      ${TABS.map(([key, path, label]) => `<a href="/w/${ws.id}${path}" data-link class="tab ${active === key ? "on" : ""}" ${active === key ? 'aria-current="page"' : ""}>${label}</a>`).join("")}
    </nav>`;
}

function setupShare(ws) {
  $("#nav-extra").innerHTML = `<button class="btn ghost" id="share">Share<span class="hide-sm"> office link</span></button>`;
  $("#share").onclick = async () => {
    const link = `${location.origin}/w/${ws.id}`;
    try { await navigator.clipboard.writeText(link); toast("Link copied. Send it to your team."); }
    catch { toast(link); }
  };
}

function route() {
  stopPolling();
  stopPresence();
  $("#toast").className = ""; // don't carry a message onto the next page
  document.querySelectorAll("dialog.dlg").forEach((d) => d.close());
  const m = location.pathname.match(/^\/w\/([a-z0-9-]+)(?:\/(standup|jobs|reports|trading|ai|stock))?\/?$/);
  if (!m) return renderLanding();
  let [, id, page = "office"] = m;
  if (page === "stock") {
    page = "trading";
    history.replaceState({}, "", `/w/${id}/trading`); // old links
  }
  startPresence(id, page);
  const ctx = { api, esc, toast, go, setSky, wsHeader, setupShare, stopPolling, md, visible };
  if (page === "standup") return renderWorkspace(id);
  if (page === "trading") return renderTrading(id, ctx);
  if (page === "jobs") return renderJobs(id, ctx);
  if (page === "reports") return renderReports(id, ctx);
  if (page === "ai") return renderAgents(id, ctx);
  return renderOffice(id, ctx);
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
  btn.innerHTML = `<span class="spin"></span> Opening your demo office…`;
  try {
    const { id } = await api("demo", { method: "POST" });
    sessionStorage.setItem("barometer:autoforecast", id);
    go(`/w/${id}`);
    loadSession(); // a signed-in visitor now owns this demo office
  } catch (err) {
    btn.disabled = false;
    btn.textContent = "Walk into the demo office";
    toast(err.message, "error");
  }
}

function renderLanding() {
  setSky("partly");
  document.title = "Barometer — the online office that forecasts your team's week";
  $("#nav-extra").innerHTML = "";
  app.innerHTML = `
    <section class="hero">
      <p class="eyebrow">The online office for async teams</p>
      <h1>Your team's office,<br/>with a weather report.</h1>
      <p class="lede">Check-ins, chat, jobs and weekly reports in one place, plus AI teammates you choose. Every morning a 60-second
        forecast shows <strong>who's blocked on whom</strong>. AI <strong>splits jobs into tasks</strong>, <strong>summarises the work you link</strong>
        and <strong>writes the weekly report</strong>.</p>
      <div class="cta">
        <button class="btn primary big" id="demo-btn">Walk into the demo office <small>1 click, no sign-up</small></button>
        <form id="create" class="create">
          <input name="name" maxlength="60" placeholder="or name your own office…" aria-label="Office name" required />
          <button class="btn">Create</button>
        </form>
      </div>
      <div class="pulse" id="pulse"><span class="dot"></span> Loading the live pulse…</div>
    </section>

    <section class="mine" id="mine" hidden>
      <h2>Your offices</h2>
      <div class="mine-grid" id="mine-grid"></div>
    </section>

    <section class="how six">
      <div class="step"><span>1</span><h3>Check in async</h3><p>Pick your weather (energy 1–5), say what you did, what's next, and what's in the way.</p></div>
      <div class="step"><span>2</span><h3>Forecast streams in</h3><p>AI connects what no single check-in shows: dependency chains, slipping blockers, quiet strain.</p></div>
      <div class="step"><span>3</span><h3>Jobs split themselves</h3><p>Describe a job; AI breaks it into owned, estimated tasks, steering work away from people running low on energy.</p></div>
      <div class="step"><span>4</span><h3>Bring your own AI</h3><p>Add AI teammates on Claude, GPT or Gemini through Netlify AI Gateway, or connect your own endpoint.</p></div>
      <div class="step"><span>5</span><h3>Link your work</h3><p>Paste a GitHub PR, repo or doc. AI reads it, and your weekly summary and the team report write themselves.</p></div>
      <div class="step"><span>6</span><h3>Trade real stocks, together</h3><p>A shared paper portfolio with TradingView live charts, AI pre-trade checks and a desk briefing.</p></div>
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
      toast("Office created. Share the link with your team.");
      go(`/w/${id}`);
    } catch (err) { toast(err.message, "error"); }
  };
  paintMine();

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

/** Signed-in visitors see the offices they belong to. */
function paintMine() {
  const box = $("#mine");
  if (!box) return;
  box.hidden = !session.offices.length;
  $("#mine-grid").innerHTML = session.offices
    .map((o) => `<a class="mini office-link" href="/w/${esc(o.id)}" data-link><span class="mini-icon">🏢</span>
      <div><b>${esc(o.name)}</b><p>${o.role === "owner" ? "Owner" : "Member"}${o.is_demo ? " · demo" : ""}</p></div><span class="mini-p">→</span></a>`)
    .join("");
}
window.addEventListener("session", () => { paintMine(); });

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
    ${wsHeader(ws, "standup", ws.is_demo ? `<div class="demo-note glass"><b>Standup room.</b> Five teammates checked in this morning. Add yourself, then hit <b>Regenerate</b> and watch the forecast change.</div>` : "")}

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
  form.author.value = me();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(form));
    const btn = form.querySelector("button");
    btn.disabled = true;
    try {
      await api(`workspaces/${ws.id}/checkins`, { method: "POST", body: JSON.stringify(fd) });
      setMe(fd.author);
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

paintAccount();
loadSession().finally(route);

/* ---------------- Interactive glass ---------------- */

// Light follows the pointer across glass surfaces.
document.addEventListener("pointermove", (e) => {
  const el = e.target.closest?.(".panel, .glass, .step, .mini, .tile, .desk");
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
