// Jobs & tasks: describe a job, let AI split it into owned, estimated tasks, run them on a board,
// and hand tasks to AI teammates who write the deliverable.
import { $, $$, api, avatar, dialog, esc, ICONS, md, me, painter, stream, toast, visible } from "./lib.js";

const COLS = [["todo", "To do"], ["doing", "Doing"], ["review", "Review"], ["done", "Done"]];
const NEXT = { todo: "doing", doing: "review", review: "done" };

let ctx, ws, data, sel = null, who = "", allJobs = false, splitting = false;

const alive = () => ws && location.pathname.startsWith(`/w/${ws.id}/jobs`);
const agentNamed = (n) => data.agents.find((a) => a.name.toLowerCase() === String(n || "").toLowerCase());
const fmtH = (h) => (h ? `${Number(h) % 1 ? Number(h).toFixed(1) : h}h` : "");

export async function renderJobs(id, c) {
  ctx = c;
  const app = $("#app");
  app.innerHTML = `<div class="loading"><span class="spin"></span> Opening the project room…</div>`;
  try {
    data = await api(`workspaces/${id}/jobs`);
    ws = data.workspace;
  } catch (err) {
    app.innerHTML = `<div class="empty-state"><h2>We couldn't open the project room.</h2><p>${esc(err.message)}</p><a class="btn primary" href="/" data-link>Back to start</a></div>`;
    return;
  }
  document.title = `Jobs — ${ws.name}`;
  ctx.setupShare(ws);
  ctx.setSky("partly");
  const q = new URLSearchParams(location.search);
  sel = Number(q.get("job")) || data.jobs.find((j) => j.status !== "done")?.id || data.jobs[0]?.id || null;
  who = q.get("assignee") || "";
  allJobs = !!who;

  app.innerHTML = `
    ${ctx.wsHeader(ws, "jobs")}
    <div class="jobs-grid">
      <aside class="jobs-side">
        <section class="panel">
          <div class="panel-head"><h2>Jobs</h2><button class="btn small" id="new-job">＋ New job</button></div>
          <form id="job-form" class="job-form" hidden autocomplete="off">
            <input name="title" maxlength="120" placeholder="What needs to get done?" required aria-label="Job title" />
            <textarea name="brief" rows="3" maxlength="2000" placeholder="Brief: goal, constraints, what done looks like. The more context, the better the split."></textarea>
            <label class="inline">Due <input name="due_on" type="date" /></label>
            <div class="row-btns"><button class="btn primary" data-split="1">✳️ Create &amp; split with AI</button><button class="btn ghost" data-split="0">Create</button></div>
          </form>
          <div id="job-list" class="job-list"></div>
        </section>
        <section class="panel">
          <div class="panel-head"><h2>Workload</h2><span class="muted">Open hours · today's energy</span></div>
          <div id="workload" class="workload"></div>
        </section>
      </aside>
      <div class="jobs-main">
        <section class="panel job-head" id="job-head"></section>
        <section class="panel">
          <div class="panel-head"><h2>Board</h2>
            <div class="board-filters">
              <label class="inline small">Show <select id="who"><option value="">Everyone</option></select></label>
              <label class="inline small"><input type="checkbox" id="all-jobs" ${allJobs ? "checked" : ""}/> All jobs</label>
            </div>
          </div>
          <div class="board" id="board"></div>
        </section>
      </div>
    </div>`;

  $("#new-job").onclick = () => {
    const f = $("#job-form");
    f.hidden = !f.hidden;
    if (!f.hidden) f.title.focus();
  };
  $("#job-form").onsubmit = (e) => e.preventDefault();
  $$("#job-form button").forEach((b) => (b.onclick = () => createJob(b.dataset.split === "1")));
  $("#who").onchange = (e) => { who = e.target.value; paintBoard(); };
  $("#all-jobs").onchange = (e) => { allJobs = e.target.checked; paintBoard(); };
  paint();
}

async function reload() {
  data = await api(`workspaces/${ws.id}/jobs`);
  if (alive()) paint();
}

function paint() {
  paintList();
  paintHead();
  paintBoard();
  paintWorkload();
  const names = [...data.members.map((m) => m.name), ...data.agents.map((a) => a.name)];
  $("#who").innerHTML = `<option value="">Everyone</option>` + names.map((n) => `<option ${n === who ? "selected" : ""}>${esc(n)}</option>`).join("");
}

function select(id) {
  sel = id;
  history.replaceState({}, "", `/w/${ws.id}/jobs?job=${id}`);
  allJobs = false;
  $("#all-jobs").checked = false;
  paint();
}

/* ---------------- Job list ---------------- */

function dueText(j) {
  if (!j.due_on) return "No due date";
  const d = Math.round((new Date(j.due_on + "T12:00:00") - Date.now()) / 86400000);
  return j.status === "done" ? "Shipped" : d < 0 ? `${-d}d overdue` : d === 0 ? "Due today" : `Due in ${d}d`;
}

function paintList() {
  $("#job-list").innerHTML = data.jobs.map((j) => {
    const pct = j.total ? Math.round((j.done / j.total) * 100) : 0;
    return `<button class="job-card ${j.id === sel ? "on" : ""} ${j.status === "done" ? "shipped" : ""}" data-id="${j.id}">
        <span class="jm-top"><b>${esc(j.title)}</b><small>${j.done}/${j.total}</small></span>
        <span class="bar-track"><span class="bar-done" style="width:${pct}%"></span></span>
        <small class="muted">${dueText(j)}${j.hours ? ` · ${fmtH(Math.round(j.hours))} planned` : ""}</small>
      </button>`;
  }).join("") || `<p class="muted">No jobs yet. Create one: describe it, and AI splits it into tasks with owners.</p>`;
  $$("#job-list .job-card").forEach((b) => (b.onclick = () => select(Number(b.dataset.id))));
}

async function createJob(split) {
  const f = $("#job-form");
  const body = Object.fromEntries(new FormData(f));
  if (!body.title.trim()) return f.title.focus();
  try {
    const { job } = await api(`workspaces/${ws.id}/jobs`, { method: "POST", body: JSON.stringify({ ...body, by: me() }) });
    f.reset();
    f.hidden = true;
    data.jobs.unshift({ ...job, total: 0, done: 0, doing: 0, review: 0, hours: 0 });
    select(job.id);
    if (split) splitJob();
    else toast("Job created. Add tasks, or let AI split it.");
  } catch (err) { toast(err.message, "error"); }
}

/* ---------------- Selected job ---------------- */

function paintHead(streamText = null, notice = "") {
  const box = $("#job-head");
  const j = data.jobs.find((x) => x.id === sel);
  if (!j) {
    box.innerHTML = `<div class="fc-none"><span class="fc-big">📋</span><div><h2>Start a job</h2><p class="muted">Describe the outcome you want. AI splits it into tasks,
      assigns owners by role and today's energy, and can hand research or writing to an AI teammate.</p></div>
      <div class="fc-acts"><button class="btn primary" id="first-job">＋ New job</button></div></div>`;
    $("#first-job").onclick = () => $("#new-job").click();
    return;
  }
  const pct = j.total ? Math.round((j.done / j.total) * 100) : 0;
  const plan = streamText != null
    ? `<div class="plan streaming">${notice ? `<p class="notice">${esc(notice)}</p>` : ""}${streamText ? md(visible(streamText)) : `<div class="thinking"><span class="spin"></span> Reading the brief, the roster and everyone's energy today…</div>`}<span class="caret"></span></div>`
    : j.plan ? `<details class="plan" ${j.total ? "" : "open"}><summary>AI plan${j.plan_source === "offline" ? " (built-in, AI was busy)" : ""}</summary>${md(j.plan)}</details>` : "";
  box.innerHTML = `
    <div class="jh-top">
      <div><p class="eyebrow">${dueText(j)}${j.created_by ? ` · created by ${esc(j.created_by)}` : ""}</p><h2>${esc(j.title)}</h2></div>
      <div class="jh-acts">
        <button class="btn ${j.total ? "ghost" : "primary"}" id="split" ${splitting ? "disabled" : ""}>${splitting ? `<span class="spin"></span> Splitting…` : j.total ? "↻ Re-plan with AI" : "✳️ Split with AI"}</button>
        <button class="btn ghost" id="ship">${j.status === "done" ? "Reopen" : "Mark shipped"}</button>
        <button class="btn ghost danger" id="del-job" aria-label="Delete job">Delete</button>
      </div>
    </div>
    ${j.brief ? `<p class="brief">${esc(j.brief)}</p>` : ""}
    <div class="jh-progress"><span class="bar-track"><span class="bar-done" style="width:${pct}%"></span></span><small>${j.done}/${j.total} done · ${j.doing} doing · ${j.review} in review${j.hours ? ` · ${fmtH(Math.round(j.hours))} planned` : ""}</small></div>
    ${plan}`;
  $("#split").onclick = splitJob;
  $("#ship").onclick = async () => {
    try {
      await api(`workspaces/${ws.id}/jobs/${j.id}`, { method: "PATCH", body: JSON.stringify({ status: j.status === "done" ? "active" : "done" }) });
      toast(j.status === "done" ? "Job reopened." : "🚀 Shipped! It'll show up in this week's report.");
      reload();
    } catch (err) { toast(err.message, "error"); }
  };
  $("#del-job").onclick = async () => {
    if (!confirm(`Delete "${j.title}" and its ${j.total} tasks?`)) return;
    await api(`workspaces/${ws.id}/jobs/${j.id}`, { method: "DELETE" }).catch((e) => toast(e.message, "error"));
    sel = null;
    history.replaceState({}, "", `/w/${ws.id}/jobs`);
    reload();
  };
}

async function splitJob() {
  if (splitting || !sel) return;
  const j = data.jobs.find((x) => x.id === sel);
  if (j.total && !confirm("Re-plan this job? Untouched AI-created tasks are replaced; anything someone started is kept.")) return;
  splitting = true;
  paintHead("");
  const paint = painter((t, n) => alive() && paintHead(t, n));
  try {
    const { result } = await stream(`workspaces/${ws.id}/jobs/${sel}/split`, {}, paint);
    toast(`✳️ ${result.tasks.length} tasks created and assigned.`);
  } catch (err) {
    toast(err.message, "error");
  } finally {
    splitting = false;
    await reload();
  }
}

/* ---------------- Board ---------------- */

function visibleTasks() {
  return data.tasks.filter((t) => (allJobs || t.job_id === sel) && (!who || t.assignee.toLowerCase() === who.toLowerCase()));
}

function cardHtml(t) {
  const ag = agentNamed(t.assignee);
  const job = allJobs ? data.jobs.find((j) => j.id === t.job_id) : null;
  return `<article class="tcard ${t.output ? "has-out" : ""}" draggable="true" data-id="${t.id}" tabindex="0" aria-label="${esc(t.title)}, ${t.status}">
      <p class="tc-title">${esc(t.title)}</p>
      ${job ? `<small class="muted tc-job">${esc(job.title)}</small>` : ""}
      <div class="tc-meta">
        ${t.assignee ? `<span class="tc-who">${avatar(t.assignee, { ai: !!ag, size: 20 })}${esc(t.assignee)}</span>` : `<span class="muted">Unassigned</span>`}
        ${t.estimate_h ? `<span class="muted">${fmtH(t.estimate_h)}</span>` : ""}
        ${t.output ? `<span class="pill-s">Draft ready</span>` : ag && t.status !== "done" ? `<span class="pill-s ghosty">AI can do this</span>` : ""}
        ${NEXT[t.status] ? `<button class="tc-next" data-next="${t.id}" title="Move to ${NEXT[t.status]}" aria-label="Move to ${NEXT[t.status]}">→</button>` : ""}
      </div>
    </article>`;
}

function paintBoard() {
  const tasks = visibleTasks();
  const board = $("#board");
  board.innerHTML = COLS.map(([key, label]) => {
    const list = tasks.filter((t) => t.status === key);
    const hours = list.reduce((a, t) => a + (Number(t.estimate_h) || 0), 0);
    return `<div class="col" data-status="${key}">
        <div class="col-h"><b>${label}</b><small>${list.length}${hours ? ` · ${fmtH(Math.round(hours))}` : ""}</small></div>
        <div class="col-list">${list.map(cardHtml).join("") || `<p class="col-empty">Drop tasks here</p>`}</div>
        ${key === "todo" && sel && !allJobs ? `<form class="add-task" autocomplete="off"><input name="title" maxlength="120" placeholder="＋ Add a task" aria-label="Add a task" /></form>` : ""}
      </div>`;
  }).join("");

  $$(".tcard", board).forEach((card) => {
    card.onclick = (e) => !e.target.closest(".tc-next") && openTask(Number(card.dataset.id));
    card.onkeydown = (e) => e.key === "Enter" && openTask(Number(card.dataset.id));
    card.ondragstart = (e) => { e.dataTransfer.setData("text/plain", card.dataset.id); card.classList.add("dragging"); };
    card.ondragend = () => card.classList.remove("dragging");
  });
  $$(".tc-next", board).forEach((b) => (b.onclick = () => {
    const t = data.tasks.find((x) => x.id === Number(b.dataset.next));
    move(t, NEXT[t.status]);
  }));
  $$(".col", board).forEach((col) => {
    col.ondragover = (e) => { e.preventDefault(); col.classList.add("over"); };
    col.ondragleave = () => col.classList.remove("over");
    col.ondrop = (e) => {
      e.preventDefault();
      col.classList.remove("over");
      const t = data.tasks.find((x) => x.id === Number(e.dataTransfer.getData("text/plain")));
      if (t && t.status !== col.dataset.status) move(t, col.dataset.status);
    };
  });
  const add = $(".add-task", board);
  if (add) add.onsubmit = async (e) => {
    e.preventDefault();
    const title = add.title.value.trim();
    if (!title) return;
    try {
      await api(`workspaces/${ws.id}/tasks`, { method: "POST", body: JSON.stringify({ title, job_id: sel, by: me() }) });
      await reload();
      $(".add-task input")?.focus();
    } catch (err) { toast(err.message, "error"); }
  };
}

async function move(t, status) {
  const prev = t.status;
  t.status = status;
  paintBoard();
  try {
    const { task } = await api(`workspaces/${ws.id}/tasks/${t.id}`, { method: "PATCH", body: JSON.stringify({ status }) });
    Object.assign(t, task);
    if (status === "done") toast(`✅ ${t.title}`);
    reload();
  } catch (err) {
    t.status = prev;
    paintBoard();
    toast(err.message, "error");
  }
}

function paintWorkload() {
  const open = data.tasks.filter((t) => t.status !== "done");
  const rows = [
    ...data.members.map((m) => ({ name: m.name, ai: false, energy: m.energy })),
    ...data.agents.map((a) => ({ name: a.name, ai: true, energy: null })),
  ].map((p) => {
    const mine = open.filter((t) => t.assignee.toLowerCase() === p.name.toLowerCase());
    return { ...p, count: mine.length, hours: mine.reduce((a, t) => a + (Number(t.estimate_h) || 0), 0) };
  });
  const max = Math.max(8, ...rows.map((r) => r.hours));
  $("#workload").innerHTML = rows.map((r) => `
    <button class="wl ${who === r.name ? "on" : ""}" data-n="${esc(r.name)}" title="Show ${esc(r.name)}'s tasks">
      ${avatar(r.name, { ai: r.ai, size: 24 })}<span class="wl-n">${esc(r.name)}</span>
      <span class="wl-bar"><span style="width:${Math.round((r.hours / max) * 100)}%" class="${r.energy && r.energy <= 2 && r.hours > 6 ? "hot" : ""}"></span></span>
      <span class="wl-h">${r.count} · ${fmtH(Math.round(r.hours)) || "0h"}</span><span class="wl-e">${r.ai ? "AI" : r.energy ? ICONS[r.energy] : "·"}</span>
    </button>`).join("") || `<p class="muted">Nobody here yet.</p>`;
  $$("#workload .wl").forEach((b) => (b.onclick = () => {
    who = who === b.dataset.n ? "" : b.dataset.n;
    allJobs = !!who;
    $("#all-jobs").checked = allJobs;
    paint();
  }));
}

/* ---------------- Task dialog ---------------- */

function openTask(id) {
  const t = data.tasks.find((x) => x.id === id);
  if (!t) return;
  const people = data.members.map((m) => m.name);
  const d = dialog(`
    <form class="dlg-form task-dlg" id="task-form" autocomplete="off">
      <input class="title-in" name="title" maxlength="120" value="${esc(t.title)}" aria-label="Task title" required />
      <div class="seg" id="t-status" role="group" aria-label="Status">${COLS.map(([k, l]) => `<button type="button" data-s="${k}" class="${t.status === k ? "on" : ""}">${l}</button>`).join("")}</div>
      <div class="two">
        <label>Owner<select name="assignee"><option value="">Unassigned</option>
          <optgroup label="People">${people.map((n) => `<option ${n.toLowerCase() === t.assignee.toLowerCase() ? "selected" : ""}>${esc(n)}</option>`).join("")}</optgroup>
          <optgroup label="AI teammates">${data.agents.map((a) => `<option ${a.name.toLowerCase() === t.assignee.toLowerCase() ? "selected" : ""}>${esc(a.name)}</option>`).join("")}</optgroup>
        </select></label>
        <label>Estimate (hours)<input name="estimate_h" type="number" min="0" max="200" step="0.5" value="${t.estimate_h ?? ""}" /></label>
      </div>
      <label>Definition of done<textarea name="detail" rows="2" maxlength="2000">${esc(t.detail)}</textarea></label>
      <div class="ai-work" id="ai-work"></div>
      <div class="dlg-actions">
        <button type="button" class="btn ghost danger" id="t-del">Delete</button>
        <span class="spacer"></span>
        <button type="button" class="btn ghost" id="t-cancel">Close</button>
        <button class="btn primary">Save</button>
      </div>
    </form>`, { wide: true });
  const form = $("#task-form", d);
  let status = t.status;
  $$("#t-status button", d).forEach((b) => (b.onclick = () => {
    status = b.dataset.s;
    $$("#t-status button", d).forEach((x) => x.classList.toggle("on", x === b));
  }));
  const paintAI = (streamText = null, notice = "") => {
    const ag = agentNamed(form.assignee.value);
    const box = $("#ai-work", d);
    if (!ag && !t.output) { box.innerHTML = ""; return; }
    box.innerHTML = `<div class="aw-head">${ag ? avatar(ag.name, { ai: true, size: 22 }) : ""}<b>${ag ? `${esc(ag.name)}'s work` : "AI draft"}</b>
        ${t.output_by ? `<small class="muted">by ${esc(t.output_by)}${t.output_source === "ai-partial" ? " (cut short)" : ""}</small>` : ""}
        <span class="spacer"></span>
        ${ag && t.assignee.toLowerCase() === ag.name.toLowerCase() ? `<button type="button" class="btn small ${t.output ? "ghost" : "primary"}" id="t-ai">${t.output ? "↻ Redo" : `✳️ Have ${esc(ag.name)} do this`}</button>` : ag ? `<small class="muted">Save to hand it to ${esc(ag.name)}</small>` : ""}</div>
      <div class="aw-out ${streamText != null ? "streaming" : ""}">${streamText != null
        ? (notice ? `<p class="notice">${esc(notice)}</p>` : "") + (streamText ? md(streamText) : `<div class="thinking"><span class="spin"></span> ${esc(ag.name)} is reading the job and the office…</div>`) + `<span class="caret"></span>`
        : t.output ? md(t.output) : `<p class="muted small">${ag ? `${esc(ag.name)} writes the deliverable, then it lands in Review for a human to approve.` : ""}</p>`}</div>
      ${t.output && streamText == null ? `<div class="row-btns"><button type="button" class="btn small primary" id="t-approve">Approve → Done</button><button type="button" class="btn small ghost" id="t-back">Send back → Doing</button><button type="button" class="btn small ghost" id="t-copy">Copy</button></div>` : ""}`;
    $("#t-ai", d)?.addEventListener("click", () => runAI(ag));
    $("#t-approve", d)?.addEventListener("click", () => quick("done"));
    $("#t-back", d)?.addEventListener("click", () => quick("doing"));
    $("#t-copy", d)?.addEventListener("click", () => navigator.clipboard.writeText(t.output).then(() => toast("Copied.")));
  };
  const quick = async (s) => {
    await move(t, s);
    d.close();
  };
  const runAI = async (ag) => {
    const btn = $("#t-ai", d);
    if (btn) btn.disabled = true;
    paintAI("");
    const paint = painter((text, n) => d.open && paintAI(text, n));
    try {
      const { result, notice } = await stream(`workspaces/${ws.id}/tasks/${t.id}/work`, {}, paint);
      if (result.source === "offline") {
        toast(`${ag.name} couldn't reach the AI right now. Try again in a minute.`, "warn");
      } else {
        Object.assign(t, result.task);
        toast(`✳️ ${ag.name} finished. It's in Review.`);
        if (notice) toast(notice, "warn");
      }
      if (d.open) paintAI();
      reload();
    } catch (err) {
      toast(err.message, "error");
      if (d.open) paintAI();
    }
  };
  form.assignee.onchange = () => paintAI();
  paintAI();
  $("#t-cancel", d).onclick = () => d.close();
  $("#t-del", d).onclick = async () => {
    if (!confirm("Delete this task?")) return;
    await api(`workspaces/${ws.id}/tasks/${t.id}`, { method: "DELETE" }).catch((e) => toast(e.message, "error"));
    d.close();
    reload();
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(form));
    try {
      const { task } = await api(`workspaces/${ws.id}/tasks/${t.id}`, { method: "PATCH", body: JSON.stringify({ ...body, status }) });
      Object.assign(t, task);
      toast("Task saved.");
      const ag = agentNamed(task.assignee);
      if (ag && !task.output && task.status !== "done") paintAI();
      else d.close();
      reload();
    } catch (err) { toast(err.message, "error"); }
  };
}
