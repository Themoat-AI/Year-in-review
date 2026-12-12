// AI team: add your own AI teammates (Claude, GPT or Gemini through Netlify AI Gateway, or your own endpoint),
// chat with them one-to-one, and review what they've delivered.
import { $, $$, ago, api, avatar, clock, dialog, esc, md, me, painter, stream, toast } from "./lib.js";

const TEMPLATES = [
  ["Research analyst", "Atlas", "Answer with evidence from the office data first, then reasoning. Lead with the answer. Flag what you're unsure of."],
  ["Writer & editor", "Quill", "Turn rough notes into clear docs, announcements and runbooks. Plain words, short sentences, active voice."],
  ["Code reviewer", "Lint", "Review plans and code changes for risk: what could break, what's untested, what to ship behind a flag. Be specific and brief."],
  ["Project manager", "Pilot", "Keep jobs moving: spot blocked tasks, suggest who should pick up what given workload and energy, and draft crisp status updates."],
  ["Customer support", "Echo", "Draft friendly, accurate replies to customers based on what the team is shipping. Never promise dates the team hasn't committed to."],
  ["Desk risk analyst", "Ledger", "Watch the paper-trading desk for concentration, overlap and theses that need revisiting. Never give buy or sell advice."],
];
const ENGINE = { claude: "Claude", gpt: "GPT", gemini: "Gemini", webhook: "Your endpoint" };
const TIER = { fast: "Fast", balanced: "Balanced", deep: "Deep" };
const PROMPTS = ["What's the riskiest thing in the office right now?", "Draft a status update for our manager.", "Which open tasks could you take off our plate?"];

let ctx, ws, data, current = null, talking = false;
const alive = () => ws && location.pathname.startsWith(`/w/${ws.id}/ai`);

export async function renderAgents(id, c) {
  ctx = c;
  const app = $("#app");
  app.innerHTML = `<div class="loading"><span class="spin"></span> Opening the AI lab…</div>`;
  try {
    data = await api(`workspaces/${id}/agents`);
  } catch (err) {
    app.innerHTML = `<div class="empty-state"><h2>We couldn't open the AI lab.</h2><p>${esc(err.message)}</p><a class="btn primary" href="/" data-link>Back to start</a></div>`;
    return;
  }
  ws = data.workspace;
  document.title = `AI team — ${ws.name}`;
  ctx.setupShare(ws);
  ctx.setSky("partly");
  current = Number(new URLSearchParams(location.search).get("agent")) || data.agents[0]?.id || null;
  app.innerHTML = `
    ${ctx.wsHeader(ws, "ai")}
    <p class="ai-intro glass"><b>Bring your own AI.</b> Give a teammate a name, a role and instructions, then pick its engine: Claude, GPT or Gemini
      through Netlify AI Gateway (no API keys needed), or connect <b>your own AI endpoint</b>. Every teammate reads the live office (check-ins,
      jobs, tasks and chat), answers <b>@mentions</b> in the Lounge, and can take tasks from the job board.</p>
    <div class="ai-grid">
      <div class="ai-main">
        <div class="agents" id="agents"></div>
        <section class="panel">
          <div class="panel-head"><h2>Recent AI work</h2><span class="muted">Deliverables waiting for a human to approve</span></div>
          <div id="ai-work" class="ai-work-list"></div>
        </section>
      </div>
      <aside class="ai-side"><section class="panel dm" id="dm"></section></aside>
    </div>`;
  paintAgents();
  paintWork();
  openDM(current);
}

async function reload() {
  data = await api(`workspaces/${ws.id}/agents`);
  if (alive()) {
    paintAgents();
    paintWork();
  }
}

function engineText(a) {
  if (a.provider === "webhook") return `Your endpoint · ${esc(safeHost(a.webhook_url))}`;
  const off = !data.engines[a.provider];
  return `${ENGINE[a.provider]} · ${TIER[a.tier] || a.tier} · via Netlify AI Gateway${off ? ` <span class="warn-text" title="Not switched on in this site's AI Gateway; Claude stands in">(Claude standing in)</span>` : ""}`;
}
const safeHost = (u) => { try { return new URL(u).host; } catch { return "custom"; } };

function paintAgents() {
  $("#agents").innerHTML = data.agents.map((a) => `
    <article class="agent-card glass ${a.id === current ? "on" : ""}" data-id="${a.id}">
      <div class="ag-head">${avatar(a.name, { ai: true, size: 44 })}<div><b>${esc(a.name)}</b><small>${esc(a.role || "AI teammate")}</small></div></div>
      <p class="ag-engine">${engineText(a)}</p>
      <p class="ag-ins">${esc(a.instructions || "No instructions yet: it'll act as a helpful generalist.")}</p>
      <div class="ag-stats"><span>${a.open_tasks} open task${a.open_tasks === 1 ? "" : "s"}</span><span>${a.done_tasks} delivered</span>${a.created_by ? `<span>added by ${esc(a.created_by)}</span>` : ""}</div>
      <div class="row-btns"><button class="btn small primary" data-chat="${a.id}">Chat</button><button class="btn small ghost" data-edit="${a.id}">Edit</button><button class="btn small ghost danger" data-del="${a.id}">Remove</button></div>
    </article>`).join("") + `
    <button class="agent-card add" id="add-agent"><span class="plus">＋</span><b>Add your AI</b><small>Claude, GPT, Gemini or your own endpoint</small></button>`;
  $("#add-agent").onclick = () => editAgent(null);
  $$("#agents [data-chat]").forEach((b) => (b.onclick = () => openDM(Number(b.dataset.chat))));
  $$("#agents [data-edit]").forEach((b) => (b.onclick = () => editAgent(data.agents.find((a) => a.id === Number(b.dataset.edit)))));
  $$("#agents [data-del]").forEach((b) => (b.onclick = async () => {
    const a = data.agents.find((x) => x.id === Number(b.dataset.del));
    if (!confirm(`Remove ${a.name}? Its unfinished tasks become unassigned.`)) return;
    await api(`workspaces/${ws.id}/agents/${a.id}`, { method: "DELETE" }).catch((e) => toast(e.message, "error"));
    if (current === a.id) current = null;
    await reload();
    openDM(current ?? data.agents[0]?.id);
  }));
}

function paintWork() {
  $("#ai-work").innerHTML = data.work.map((t) => `
    <details class="aw-item">
      <summary>${avatar(t.output_by, { ai: true, size: 22 })}<b>${esc(t.title)}</b><span class="st st-${t.status}">${t.status}</span><time>${ago(t.updated_at)}</time></summary>
      <div class="aw-out">${md(t.output)}</div>
      <a class="btn small ghost" href="/w/${ws.id}/jobs?job=${t.job_id ?? ""}" data-link>Open on the board →</a>
    </details>`).join("") || `<p class="muted">Nothing yet. On the job board, assign a task to an AI teammate and click <b>Have it do this</b>.</p>`;
}

/* ---------------- One-to-one chat ---------------- */

async function openDM(id) {
  current = id;
  if (id) history.replaceState({}, "", `/w/${ws.id}/ai?agent=${id}`);
  $$("#agents .agent-card").forEach((c) => c.classList.toggle("on", Number(c.dataset.id) === id));
  const a = data.agents.find((x) => x.id === id);
  const box = $("#dm");
  if (!a) {
    box.innerHTML = `<div class="fc-none"><span class="fc-big">✳️</span><div><h2>No AI teammates yet</h2><p class="muted">Add one to chat with it here.</p></div></div>`;
    return;
  }
  box.innerHTML = `
    <div class="dm-head">${avatar(a.name, { ai: true, size: 36 })}<div><b>${esc(a.name)}</b><small class="muted">${esc(a.role || "AI teammate")} · private chat</small></div></div>
    <div class="chat dm-chat" id="dm-chat"><div class="loading small"><span class="spin"></span></div></div>
    <div class="mention-chips">${PROMPTS.map((p) => `<button type="button" data-p="${esc(p)}">${esc(p)}</button>`).join("")}</div>
    <form class="chat-form" id="dm-form" autocomplete="off"><input name="m" maxlength="2000" placeholder="Ask ${esc(a.name)}…" aria-label="Message ${esc(a.name)}" /><button class="btn primary">Send</button></form>`;
  $$("#dm .mention-chips button").forEach((b) => (b.onclick = () => send(a, b.dataset.p)));
  $("#dm-form").onsubmit = (e) => {
    e.preventDefault();
    const v = e.target.m.value.trim();
    if (v) send(a, v);
  };
  try {
    const { messages } = await api(`workspaces/${ws.id}/agents/${a.id}/messages`);
    if (current !== id) return;
    const chat = $("#dm-chat");
    chat.innerHTML = messages.map(bubble).join("") || `<p class="muted pad">Ask ${esc(a.name)} anything about the office. It can see today's check-ins, jobs, tasks and recent chat.</p>`;
    chat.scrollTop = chat.scrollHeight;
  } catch (err) {
    $("#dm-chat").innerHTML = `<p class="bad-text">${esc(err.message)}</p>`;
  }
}

function bubble(m) {
  const ai = m.kind === "ai";
  return `<div class="msg ${ai ? "ai" : "mine"}">${avatar(m.author, { ai, size: 26 })}
    <div class="msg-b"><div class="msg-h"><b>${esc(m.author)}</b><time>${clock(m.created_at)}</time></div>${ai ? md(m.body) : `<p>${esc(m.body)}</p>`}</div></div>`;
}

async function send(a, text) {
  if (talking) return;
  talking = true;
  const form = $("#dm-form");
  form.m.value = "";
  form.querySelector("button").disabled = true;
  const chat = $("#dm-chat");
  chat.querySelector(".pad")?.remove();
  chat.insertAdjacentHTML("beforeend", bubble({ author: me() || "You", kind: "human", body: text, created_at: new Date().toISOString() }));
  const b = document.createElement("div");
  b.className = "msg ai pending";
  b.innerHTML = `${avatar(a.name, { ai: true, size: 26 })}<div class="msg-b"><div class="msg-h"><b>${esc(a.name)}</b><time>thinking…</time></div><div class="msg-stream"><span class="spin"></span></div></div>`;
  chat.appendChild(b);
  chat.scrollTop = chat.scrollHeight;
  const out = $(".msg-stream", b);
  try {
    const { result } = await stream(`workspaces/${ws.id}/agents/${a.id}/chat`, { author: me() || "Teammate", message: text, channel: "dm" },
      painter((t, n) => {
        out.innerHTML = (n ? `<p class="notice">${esc(n)}</p>` : "") + md(t) + `<span class="caret"></span>`;
        chat.scrollTop = chat.scrollHeight;
      }));
    b.outerHTML = bubble(result.message);
    chat.scrollTop = chat.scrollHeight;
  } catch (err) {
    out.innerHTML = `<p class="bad-text">${esc(err.message)}</p>`;
  } finally {
    talking = false;
    form.querySelector("button").disabled = false;
    form.m.focus();
  }
}

/* ---------------- Add / edit ---------------- */

function editAgent(a) {
  const isNew = !a;
  a = a || { name: "", role: "", instructions: "", provider: "claude", tier: "balanced", webhook_url: "" };
  const d = dialog(`
    <form class="dlg-form" id="ag-form" autocomplete="off">
      <h2>${isNew ? "Add your AI" : `Edit ${esc(a.name)}`}</h2>
      ${isNew ? `<div class="templates">${TEMPLATES.map(([role], i) => `<button type="button" data-t="${i}">${esc(role)}</button>`).join("")}</div>` : ""}
      <div class="two">
        <label>Name<input name="name" maxlength="24" value="${esc(a.name)}" required placeholder="e.g. Atlas" /></label>
        <label>Role<input name="role" maxlength="60" value="${esc(a.role)}" placeholder="e.g. Research analyst" /></label>
      </div>
      <label>Instructions<textarea name="instructions" rows="4" maxlength="2000" placeholder="How should it work? Tone, focus, what to avoid.">${esc(a.instructions)}</textarea></label>
      <label>Engine</label>
      <div class="seg" id="ag-engine">${Object.entries(ENGINE).map(([k, l]) => `<button type="button" data-v="${k}" class="${a.provider === k ? "on" : ""}">${l}</button>`).join("")}</div>
      <p class="muted small" id="ag-engine-note"></p>
      <div id="ag-tier-wrap"><label>Speed vs depth</label>
        <div class="seg" id="ag-tier">${Object.entries(TIER).map(([k, l]) => `<button type="button" data-v="${k}" class="${a.tier === k ? "on" : ""}">${l}</button>`).join("")}</div></div>
      <label id="ag-hook" hidden>Your AI's endpoint URL<input name="webhook_url" value="${esc(a.webhook_url)}" placeholder="https://your-agent.example.com/reply" /></label>
      <div class="dlg-actions"><button type="button" class="btn ghost" id="ag-cancel">Cancel</button><button class="btn primary">${isNew ? "Add to the office" : "Save"}</button></div>
    </form>`, { wide: true });
  const form = $("#ag-form", d);
  let provider = a.provider, tier = a.tier;
  const sync = () => {
    $$("#ag-engine button", d).forEach((b) => b.classList.toggle("on", b.dataset.v === provider));
    $$("#ag-tier button", d).forEach((b) => b.classList.toggle("on", b.dataset.v === tier));
    $("#ag-hook", d).hidden = provider !== "webhook";
    $("#ag-tier-wrap", d).hidden = provider === "webhook";
    $("#ag-engine-note", d).innerHTML = provider === "webhook"
      ? `We POST JSON <code>{kind, office, agent, instructions, input}</code> to your URL and accept <code>{"reply": "…"}</code>, plain text or server-sent events. It must be a public http(s) address; if it doesn't answer in 25s, Claude stands in.`
      : data.engines[provider]
        ? `Runs on ${ENGINE[provider]} through this site's Netlify AI Gateway. No API key needed.`
        : `${ENGINE[provider]} isn't switched on in this site's AI Gateway yet, so Claude will stand in (and say so) until it is.`;
  };
  $$("#ag-engine button", d).forEach((b) => (b.onclick = () => { provider = b.dataset.v; sync(); }));
  $$("#ag-tier button", d).forEach((b) => (b.onclick = () => { tier = b.dataset.v; sync(); }));
  $$(".templates button", d).forEach((b) => (b.onclick = () => {
    const [role, name, ins] = TEMPLATES[Number(b.dataset.t)];
    const taken = data.agents.some((x) => x.name.toLowerCase() === name.toLowerCase());
    form.name.value = taken ? `${name} 2` : name;
    form.role.value = role;
    form.instructions.value = ins;
    $$(".templates button", d).forEach((x) => x.classList.toggle("on", x === b));
  }));
  sync();
  $("#ag-cancel", d).onclick = () => d.close();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const body = { ...Object.fromEntries(new FormData(form)), provider, tier, by: me() };
    try {
      const { agent } = isNew
        ? await api(`workspaces/${ws.id}/agents`, { method: "POST", body: JSON.stringify(body) })
        : await api(`workspaces/${ws.id}/agents/${a.id}`, { method: "PATCH", body: JSON.stringify(body) });
      d.close();
      toast(isNew ? `${agent.name} joined the office. Say hi in the Lounge with @${agent.name}.` : `${agent.name} updated.`);
      await reload();
      openDM(agent.id);
    } catch (err) { toast(err.message, "error"); }
  };
}
