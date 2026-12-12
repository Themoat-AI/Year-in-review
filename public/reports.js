// Reports: the AI weekly report, the week day by day, linked work with AI summaries, and a work summary per person.
import { sparkline } from "./charts.js";
import { $, $$, ago, api, avatar, COND_ICON, COND_LABEL, dialog, esc, ICONS, md, me, painter, prettyDay, stream, toast, visible } from "./lib.js";

let ctx, ws, data, week = null, focus = "", writing = false;
const busy = new Set();

const alive = () => ws && location.pathname.startsWith(`/w/${ws.id}/reports`);
const addDays = (d, n) => {
  const x = new Date(d + "T12:00:00Z");
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};

export async function renderReports(id, c) {
  ctx = c;
  const q = new URLSearchParams(location.search);
  week = q.get("week");
  focus = q.get("member") || "";
  const app = $("#app");
  app.innerHTML = `<div class="loading"><span class="spin"></span> Opening the report library…</div>`;
  try {
    data = await api(`workspaces/${id}/reports${week ? `?week=${week}` : ""}`);
  } catch (err) {
    app.innerHTML = `<div class="empty-state"><h2>We couldn't open the reports.</h2><p>${esc(err.message)}</p><a class="btn primary" href="/" data-link>Back to start</a></div>`;
    return;
  }
  ws = data.workspace;
  document.title = `Reports — ${ws.name}`;
  ctx.setupShare(ws);
  app.innerHTML = `
    ${ctx.wsHeader(ws, "reports")}
    <div class="week-bar" id="weeks" role="tablist" aria-label="Week"></div>
    <section class="tiles rep-tiles" id="rep-tiles"></section>
    <div class="rep-grid">
      <section class="panel report-panel" id="report"></section>
      <aside class="rep-side">
        <section class="panel">
          <div class="panel-head"><h2>Day by day</h2><span class="muted">Energy, check-ins and forecast pressure</span></div>
          <div class="days" id="days"></div>
        </section>
        <section class="panel">
          <div class="panel-head"><h2>Linked work</h2><button class="btn small" id="link-btn">＋ Link work</button></div>
          <div class="links" id="links"></div>
        </section>
      </aside>
    </div>
    <section class="panel">
      <div class="panel-head"><h2>Work summaries</h2><span class="muted">One per person: check-ins, tasks and the work they linked</span></div>
      <div class="people-grid" id="people"></div>
    </section>`;
  $("#link-btn").onclick = () => openLink(me());
  paint();
  if (focus) setTimeout(() => $(`.person-card[data-n="${CSS.escape(focus)}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" }), 300);
}

async function load(w = week) {
  week = w;
  data = await api(`workspaces/${ws.id}/reports${w ? `?week=${w}` : ""}`);
  if (alive()) paint();
}

function paint() {
  ctx.setSky(data.report?.condition || "partly");
  paintWeeks();
  paintTiles();
  paintReport();
  paintDays();
  paintLinks();
  paintPeople();
}

function weekLabel(w) {
  if (w === data.this_week) return "This week";
  if (w === addDays(data.this_week, -7)) return "Last week";
  return `Week of ${new Date(w + "T12:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
}

function paintWeeks() {
  const weeks = new Set([0, 1, 2, 3, 4, 5].map((i) => addDays(data.this_week, -7 * i)));
  data.archive.forEach((a) => weeks.add(a.week_start));
  const saved = new Map(data.archive.map((a) => [a.week_start, a]));
  $("#weeks").innerHTML = [...weeks].sort().reverse().slice(0, 8).map((w) => {
    const a = saved.get(w);
    return `<button role="tab" class="wk ${w === data.week_start ? "on" : ""}" data-w="${w}" aria-selected="${w === data.week_start}">
      ${a ? `<span>${COND_ICON[a.condition] || "⛅"}</span>` : ""}${weekLabel(w)}</button>`;
  }).join("");
  $$("#weeks .wk").forEach((b) => (b.onclick = () => {
    history.replaceState({}, "", `/w/${ws.id}/reports?week=${b.dataset.w}`);
    load(b.dataset.w).catch((e) => toast(e.message, "error"));
  }));
}

function paintTiles() {
  const s = data.stats;
  const tile = (k, v, sub = "") => `<div class="tile glass"><span class="tile-k">${k}</span><b>${v}</b><span class="tile-sub">${sub}</span></div>`;
  $("#rep-tiles").innerHTML = [
    tile("Check-ins", s.checkins, `${s.people} people · ${s.blocked_checkins} with blockers`),
    tile("Average energy", s.avg_energy == null ? "–" : `${ICONS[Math.round(s.avg_energy)]} ${s.avg_energy}`, "out of 5"),
    tile("Tasks shipped", s.tasks.done, `${s.tasks.created} created this week`),
    tile("Still open", s.tasks.open, `${s.tasks.doing} doing · ${s.tasks.review} in review`),
    tile("Avg pressure", s.avg_pressure ?? "–", "from daily forecasts"),
    tile("Desk trades", s.desk.trades, s.desk.trades ? `realized ${s.desk.realized >= 0 ? "+" : "−"}$${Math.abs(s.desk.realized).toLocaleString()}` : "paper trading"),
  ].join("");
}

function paintReport(streamText = null, notice = "") {
  const box = $("#report");
  const r = data.report;
  const range = `${prettyDay(data.stats.week_start, { month: "short", day: "numeric" })} – ${prettyDay(data.stats.week_end, { month: "short", day: "numeric" })}`;
  const head = `<div class="rp-head">
      ${r && streamText == null ? `<div class="fc-badge c-${esc(r.condition)}"><span>${COND_ICON[r.condition] || "⛅"}</span><b>${r.pressure}</b><small>pressure</small></div>` : ""}
      <div class="rp-title"><p class="eyebrow">Weekly report · ${esc(range)}${r && streamText == null ? ` · ${COND_LABEL[r.condition] || ""}` : ""}</p>
        ${r && streamText == null ? `<p class="muted small">Written ${ago(r.created_at)}${r.source === "offline" ? " · built-in (AI was busy)" : " · AI"}</p>` : ""}</div>
      <div class="rp-acts">
        <button class="btn ${r ? "ghost" : "primary"}" id="write" ${writing ? "disabled" : ""}>${writing ? `<span class="spin"></span> Writing…` : r ? "↻ Rewrite" : "✳️ Write this week's report"}</button>
        ${r && streamText == null ? `<button class="btn ghost" id="copy-rep">📋 Copy</button>` : ""}
      </div></div>`;
  const body = streamText != null
    ? `<div class="rp-body streaming">${notice ? `<p class="notice">${esc(notice)}</p>` : ""}${streamText ? md(visible(streamText)) : `<div class="thinking"><span class="spin"></span> Reading ${data.stats.checkins} check-ins, ${data.stats.tasks.done} shipped tasks and ${data.stats.jobs.length} jobs…</div>`}<span class="caret"></span></div>`
    : r ? `<div class="rp-body">${md(r.body)}</div>`
    : `<div class="fc-none"><span class="fc-big">📰</span><div><h2>No report for this week yet</h2><p class="muted">The AI reads every check-in, forecast, shipped task, job and trade from the week and writes the note a lead would send on Friday.</p></div></div>`;
  box.innerHTML = head + body;
  $("#write").onclick = writeReport;
  $("#copy-rep")?.addEventListener("click", () => {
    const text = r.body.replace(/^##\s+/gm, "*").replace(/^###\s+(.*)$/gm, "*$1*").replace(/\*\*(.+?)\*\*/g, "*$1*");
    navigator.clipboard.writeText(`${COND_ICON[r.condition] || ""} ${text}\n\n— Barometer weekly report`).then(() => toast("Copied. Paste it into Slack or an email.")).catch(() => toast("Your browser blocked the clipboard.", "error"));
  });
  if (streamText != null) {
    const b = $(".rp-body", box);
    b.scrollTop = b.scrollHeight;
  }
}

async function writeReport() {
  if (writing) return;
  writing = true;
  paintReport("");
  const paint = painter((t, n) => alive() && paintReport(t, n));
  try {
    const { result } = await stream(`workspaces/${ws.id}/reports/weekly?week=${data.week_start}`, {}, paint);
    data.report = result.report;
    toast(`${COND_ICON[result.report.condition] || "📰"} Weekly report saved.`);
    writing = false;
    await load(data.week_start);
  } catch (err) {
    writing = false;
    toast(err.message, "error");
    if (alive()) paintReport();
  }
}

function paintDays() {
  $("#days").innerHTML = data.stats.daily.map((d) => {
    const h = d.avg_energy ? Math.round((d.avg_energy / 5) * 100) : 0;
    return `<div class="day ${d.checkins ? "" : "empty"}" title="${esc(prettyDay(d.day))}: ${d.checkins} check-ins${d.avg_energy ? `, energy ${d.avg_energy}` : ""}${d.pressure != null ? `, pressure ${d.pressure}` : ""}">
      <span class="day-i">${d.condition ? COND_ICON[d.condition] : d.avg_energy ? ICONS[Math.round(d.avg_energy)] : ""}</span>
      <span class="day-bar"><span style="height:${h}%"></span></span>
      <small>${prettyDay(d.day, { weekday: "short" })}</small><small class="muted">${d.checkins || ""}</small></div>`;
  }).join("");
}

const KIND_ICON = { github: "⌥", url: "🌐", note: "📝" };

function paintLinks() {
  $("#links").innerHTML = data.links.slice(0, 14).map((l) => `
    <article class="link-item" data-id="${l.id}">
      <div class="li-top"><span class="li-k" title="${l.kind}">${KIND_ICON[l.kind] || "🔗"}</span>
        ${l.url ? `<a href="${esc(l.url)}" target="_blank" rel="noopener nofollow"><b>${esc(l.title)}</b></a>` : `<b>${esc(l.title)}</b>`}
        <button class="x" data-rm="${l.id}" aria-label="Remove link">×</button></div>
      <small class="muted">${esc(l.member)} · ${ago(l.created_at)}</small>
      ${l.summary ? `<div class="li-sum">${md(l.summary)}</div>` : `<button class="btn small ghost" data-sum="${l.id}">✳️ Summarise with AI</button>`}
    </article>`).join("") || `<p class="muted">Link a GitHub PR, repo or profile, a doc, or a note. The AI reads it and folds it into that person's weekly summary.</p>`;
  $$("#links [data-rm]").forEach((b) => (b.onclick = async () => {
    await api(`workspaces/${ws.id}/links/${b.dataset.rm}`, { method: "DELETE" }).catch((e) => toast(e.message, "error"));
    load(data.week_start);
  }));
  $$("#links [data-sum]").forEach((b) => (b.onclick = () => summariseLink(Number(b.dataset.sum), b.closest(".link-item"))));
}

async function summariseLink(id, el, outEl) {
  const box = outEl || document.createElement("div");
  box.className = "li-sum streaming";
  if (!outEl) el.querySelector("[data-sum]").replaceWith(box);
  box.innerHTML = `<div class="thinking"><span class="spin"></span> Reading…</div>`;
  try {
    const { result } = await stream(`workspaces/${ws.id}/links/${id}/summarize`, {}, painter((t) => (box.innerHTML = md(t) + `<span class="caret"></span>`)));
    box.className = "li-sum";
    box.innerHTML = md(result.link.summary);
    const l = data.links.find((x) => x.id === id);
    if (l && result.source !== "offline") l.summary = result.link.summary;
  } catch (err) {
    box.innerHTML = `<p class="bad-text small">${esc(err.message)}</p>`;
  }
}

function paintPeople() {
  const people = new Map();
  for (const m of data.members) people.set(m.name.toLowerCase(), { name: m.name, role: m.role, week: null });
  const ai = new Set((data.agents ?? []).map((n) => n.toLowerCase())); // AI work lives on the AI team tab
  for (const p of data.stats.per_person) {
    if (ai.has(p.name.toLowerCase())) continue;
    const cur = people.get(p.name.toLowerCase()) ?? { name: p.name, role: "" };
    people.set(p.name.toLowerCase(), { ...cur, week: p });
  }
  const sums = new Map(data.summaries.map((s) => [s.member.toLowerCase(), s]));
  const links = (n) => data.links.filter((l) => l.member.toLowerCase() === n.toLowerCase());
  $("#people").innerHTML = [...people.values()].map((p) => {
    const s = sums.get(p.name.toLowerCase());
    const energies = p.week?.checkins.map((c) => c.energy) ?? [];
    const falling = energies.length > 2 && energies.at(-1) < energies[0] && energies.at(-1) <= 2;
    const l = links(p.name);
    return `<article class="person-card ${focus.toLowerCase() === p.name.toLowerCase() ? "focus" : ""}" data-n="${esc(p.name)}">
      <div class="pc-head">${avatar(p.name, { size: 38 })}<div><b>${esc(p.name)}</b><small class="muted">${esc(p.role || "Teammate")}</small></div>
        ${energies.length > 1 ? `<span class="trend" title="Energy this week: ${energies.join(" → ")}">${sparkline(energies, { w: 64, h: 20, cls: falling ? "down" : "" })}</span>` : ""}</div>
      <div class="pc-stats"><span>${energies.length} check-ins</span><span>${p.week?.tasks_done.length ?? 0} shipped</span><span>${l.length} linked</span></div>
      <div class="pc-body" id="sum-${esc(p.name)}">${s ? `<h4>${esc(s.headline)}</h4>${md(s.body.replace(/^##\s+.*$/m, ""))}<p class="muted small">${s.source === "offline" ? "Built-in summary" : "AI summary"} · ${ago(s.created_at)}</p>` : `<p class="muted small">No summary yet for this week.</p>`}</div>
      <div class="row-btns"><button class="btn small ${s ? "ghost" : "primary"}" data-summ="${esc(p.name)}">${s ? "↻ Refresh" : "✳️ Summarise week"}</button>
        <button class="btn small ghost" data-link="${esc(p.name)}">＋ Link work</button></div>
    </article>`;
  }).join("") || `<p class="muted">Nobody has checked in yet.</p>`;
  $$("#people [data-summ]").forEach((b) => (b.onclick = () => summarise(b.dataset.summ, b)));
  $$("#people [data-link]").forEach((b) => (b.onclick = () => openLink(b.dataset.link)));
}

async function summarise(name, btn) {
  if (busy.has(name)) return;
  busy.add(name);
  btn.disabled = true;
  const box = btn.closest(".person-card").querySelector(".pc-body");
  box.classList.add("streaming");
  box.innerHTML = `<div class="thinking"><span class="spin"></span> Reading ${esc(name)}'s check-ins, tasks and linked work…</div>`;
  try {
    const { result, notice } = await stream(`workspaces/${ws.id}/reports/summary?week=${data.week_start}`, { member: name },
      painter((t, n) => (box.innerHTML = (n ? `<p class="notice">${esc(n)}</p>` : "") + md(t) + `<span class="caret"></span>`)));
    data.summaries = [...data.summaries.filter((s) => s.member.toLowerCase() !== name.toLowerCase()), result.summary];
    if (notice) toast(notice, "warn");
    toast(`✳️ ${name}'s week summarised.`);
  } catch (err) {
    toast(err.message, "error");
  } finally {
    busy.delete(name);
    if (alive()) paintPeople();
  }
}

/* ---------------- Link work ---------------- */

function openLink(member) {
  const names = [...new Set([...data.members.map((m) => m.name), ...(me() ? [me()] : [])])];
  const d = dialog(`
    <form class="dlg-form" id="link-form" autocomplete="off">
      <h2>Link your work</h2>
      <p class="muted small">The AI reads what you link and folds it into the weekly summary. GitHub repos, PRs, issues and profiles are read through
        GitHub's API; any other public page is read as text. Private pages: add a note instead.</p>
      <label>Whose work<select name="member">${names.map((n) => `<option ${n.toLowerCase() === String(member).toLowerCase() ? "selected" : ""}>${esc(n)}</option>`).join("")}</select></label>
      <div class="seg" id="lk-mode"><button type="button" data-m="url" class="on">Link</button><button type="button" data-m="note">Note</button></div>
      <label data-mode="url">URL<input name="url" placeholder="github.com/org/repo/pull/123 or https://…" /></label>
      <label data-mode="note" hidden>What did you do?<textarea name="note" rows="4" maxlength="4000" placeholder="Shipped the retry policy for billing webhooks; PR #482 merged Tuesday…"></textarea></label>
      <div class="li-sum" id="lk-out" hidden></div>
      <div class="dlg-actions"><button type="button" class="btn ghost" id="lk-close">Close</button><button class="btn primary" id="lk-go">Link &amp; summarise</button></div>
    </form>`);
  const form = $("#link-form", d);
  let mode = "url";
  $$("#lk-mode button", d).forEach((b) => (b.onclick = () => {
    mode = b.dataset.m;
    $$("#lk-mode button", d).forEach((x) => x.classList.toggle("on", x === b));
    $$("[data-mode]", d).forEach((el) => (el.hidden = el.dataset.mode !== mode));
  }));
  $("#lk-close", d).onclick = () => d.close();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const go = $("#lk-go", d);
    const body = { member: form.member.value, ...(mode === "url" ? { url: form.url.value.trim() } : { note: form.note.value.trim() }) };
    if (!(body.url || body.note)) return toast(mode === "url" ? "Paste a link first." : "Write a note first.", "warn");
    go.disabled = true;
    go.innerHTML = `<span class="spin"></span> Reading…`;
    try {
      const { link } = await api(`workspaces/${ws.id}/links`, { method: "POST", body: JSON.stringify(body) });
      const out = $("#lk-out", d);
      out.hidden = false;
      out.innerHTML = `<b>${esc(link.title)}</b>`;
      const sum = document.createElement("div");
      out.appendChild(sum);
      go.innerHTML = `<span class="spin"></span> Summarising…`;
      await summariseLink(link.id, null, sum);
      go.hidden = true;
      $("#lk-close", d).textContent = "Done";
      $("#lk-close", d).classList.replace("ghost", "primary");
      load(data.week_start);
    } catch (err) {
      toast(err.message, "error");
      go.disabled = false;
      go.textContent = "Link & summarise";
    }
  };
}
