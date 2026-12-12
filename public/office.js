// The office floor: who's here and where, desks, the morning forecast, a noticeboard and the lounge chat
// (where you can @mention an AI teammate).
import {
  $, $$, ago, api, avatar, clock, COND_ICON, COND_LABEL, dialog, esc, ICONS, me, md, onPresence, painter, presenceState,
  setMe, setStatus, startPresence, stream, toast, visible,
} from "./lib.js";
import { openAuth } from "./auth.js";

const ROOMS = {
  office: ["🏢", "Office floor", ""],
  standup: ["☀️", "Standup room", "/standup"],
  jobs: ["📋", "Project room", "/jobs"],
  reports: ["📚", "Report library", "/reports"],
  trading: ["📈", "Trading floor", "/trading"],
  ai: ["✳️", "AI lab", "/ai"],
  focus: ["🎧", "Focus booth", null],
};

let ctx, ws, data, timers = [], unsub = null;
let lastMsg = 0, sending = false, forecasting = false;

const alive = () => ws && location.pathname.replace(/\/$/, "") === `/w/${ws.id}`;

// Signing in or out changes who "you" are on the floor.
window.addEventListener("session", () => {
  if (!alive()) return;
  startPresence(ws.id, presenceState().room);
  paintPresenceBar();
  refresh();
});
const isAgent = (name) => data.agents.some((a) => a.name.toLowerCase() === String(name).toLowerCase());

export async function renderOffice(id, c) {
  ctx = c;
  timers.forEach(clearInterval);
  timers = [];
  unsub?.();
  const app = $("#app");
  app.innerHTML = `<div class="loading"><span class="spin"></span> Opening the office…</div>`;
  try {
    data = await api(`workspaces/${id}/office`);
  } catch (err) {
    app.innerHTML = `<div class="empty-state"><h2>We couldn't find that office.</h2><p>${esc(err.message)}</p>
      <a class="btn primary" href="/" data-link>Back to start</a></div>`;
    return;
  }
  ws = data.workspace;
  document.title = `${ws.name} — Barometer office`;
  ctx.setupShare(ws);
  ctx.setSky(data.forecast?.condition || "partly");

  app.innerHTML = `
    ${ctx.wsHeader(ws, "office", ws.is_demo ? `<div class="demo-note glass"><b>Your private demo office.</b> Six people, three AI teammates and two live jobs.
      Take a desk, say hi in the Lounge, or ask <b>@Atlas</b> something. Every tab is live.</div>` : "")}
    <div class="presence-bar glass" id="presence-bar"></div>

    <div class="office-grid">
      <div class="office-main">
        <section class="panel fc-mini" id="fc-mini"></section>
        <section class="panel">
          <div class="panel-head"><h2>Office floor</h2><span class="muted" id="floor-count"></span></div>
          <div class="rooms" id="rooms"></div>
          <div class="desks" id="desks"></div>
        </section>
        <section class="panel">
          <div class="panel-head"><h2>Noticeboard</h2><span class="muted">Everything that happened, newest first</span></div>
          <ol class="feed" id="feed"></ol>
        </section>
      </div>
      <aside class="office-side">
        <section class="panel lounge">
          <div class="panel-head"><h2>Lounge</h2><span class="muted">Team chat · @mention an AI teammate to ask it</span></div>
          <div class="chat" id="chat" role="log" aria-live="polite"></div>
          <div class="mention-chips" id="mention-chips"></div>
          <form class="chat-form" id="chat-form" autocomplete="off">
            <input name="body" maxlength="2000" placeholder="Message the office…" aria-label="Message the office" />
            <button class="btn primary">Send</button>
          </form>
        </section>
        <section class="panel">
          <div class="panel-head"><h2>Active jobs</h2><a href="/w/${ws.id}/jobs" data-link class="muted small">Open the board →</a></div>
          <div id="jobs-mini" class="jobs-mini"></div>
        </section>
      </aside>
    </div>`;

  paintPresenceBar();
  paintForecast();
  paintFloor(data.online);
  paintFeed();
  paintJobs();
  paintChat(true);
  setupChat();

  unsub = onPresence((online) => alive() && paintFloor(online));
  timers.push(setInterval(() => (alive() ? pollChat() : timers.forEach(clearInterval)), 4000));
  timers.push(setInterval(() => alive() && !document.hidden && refresh(), 30000));

  // Fresh demo: the morning forecast writes itself so the first click shows the AI at work.
  if (sessionStorage.getItem("barometer:autoforecast") === ws.id) {
    sessionStorage.removeItem("barometer:autoforecast");
    if (!data.forecast && data.members.some((m) => m.energy)) setTimeout(writeForecast, 700);
  }
}

async function refresh() {
  try {
    const next = await api(`workspaces/${ws.id}/office`);
    if (!alive()) return;
    data = { ...next, messages: data.messages };
    paintFloor(next.online);
    paintFeed();
    paintJobs();
    if (!forecasting) paintForecast();
  } catch { /* keep the current view */ }
}

/* ---------------- You ---------------- */

function paintPresenceBar() {
  const bar = $("#presence-bar");
  const name = me();
  if (!name) {
    bar.innerHTML = `<form class="join" id="join">
        <span class="join-lead"><b>Take a desk.</b> <span class="muted">Tell the office who you are. No account needed.</span></span>
        <input name="name" maxlength="40" placeholder="Your name" aria-label="Your name" required />
        <input name="role" maxlength="60" placeholder="Role (optional)" aria-label="Your role" />
        <button class="btn primary">Join</button>
        <button type="button" class="btn ghost" id="join-signin">Sign in instead</button>
      </form>`;
    $("#join-signin").onclick = () => openAuth("signin");
    $("#join").onsubmit = async (e) => {
      e.preventDefault();
      const fd = Object.fromEntries(new FormData(e.target));
      try {
        await api(`workspaces/${ws.id}/members`, { method: "POST", body: JSON.stringify(fd) });
        setMe(fd.name.trim());
        startPresence(ws.id, "office");
        toast(`Welcome to ${ws.name}, ${fd.name.trim()}.`);
        await refresh();
        paintPresenceBar();
      } catch (err) { toast(err.message, "error"); }
    };
    return;
  }
  const st = presenceState();
  const focus = st.room === "focus";
  bar.innerHTML = `
    <div class="you">${avatar(name, { size: 30, online: true })}<span>You're <b>${esc(name)}</b></span></div>
    <input id="status" maxlength="80" placeholder="What are you working on?" value="${esc(st.status)}" aria-label="Your status" />
    <button class="btn ${focus ? "primary" : "ghost"}" id="focus" aria-pressed="${focus}">🎧 ${focus ? "In the focus booth" : "Focus mode"}</button>
    <span class="online-count" id="online-count"></span>`;
  const status = $("#status");
  status.onchange = () => { setStatus(status.value.trim()); toast("Status updated."); };
  status.onkeydown = (e) => e.key === "Enter" && status.blur();
  $("#focus").onclick = async () => {
    await setStatus(status.value.trim(), focus ? "office" : "focus");
    paintPresenceBar();
  };
}

/* ---------------- Floor ---------------- */

function paintFloor(online = []) {
  if (!$("#desks")) return;
  const here = new Map(online.map((p) => [p.member.toLowerCase(), p]));
  $("#online-count") && ($("#online-count").innerHTML = `<span class="dot live"></span> ${here.size} online now`);
  $("#floor-count").textContent = `${data.members.length} people · ${data.agents.length} AI teammates · ${here.size} online`;

  $("#rooms").innerHTML = Object.entries(ROOMS).map(([key, [icon, label, path]]) => {
    const people = online.filter((p) => p.room === key);
    const inner = `<span class="room-i">${icon}</span><span class="room-l">${label}</span>
      <span class="room-av">${people.slice(0, 3).map((p) => avatar(p.member, { size: 20 })).join("")}${people.length > 3 ? `<small>+${people.length - 3}</small>` : ""}</span>
      <span class="room-n">${people.length || ""}</span>`;
    return path == null || path === ""
      ? `<div class="room ${people.length ? "busy" : ""}" title="${label}">${inner}</div>`
      : `<a class="room ${people.length ? "busy" : ""}" href="/w/${ws.id}${path}" data-link title="Go to the ${label.toLowerCase()}">${inner}</a>`;
  }).join("");

  const desks = data.members.map((m) => {
    const p = here.get(m.name.toLowerCase());
    const now = p
      ? p.status || `In the ${ROOMS[p.room]?.[1].toLowerCase() || "office"}`
      : m.doing ? `Working on: ${m.doing}` : m.plan ? `Today: ${m.plan}` : "Hasn't checked in today";
    return `<button class="desk ${p ? "here" : ""} ${m.blockers ? "blocked" : ""}" data-name="${esc(m.name)}">
        <div class="desk-top">${avatar(m.name, { online: !!p })}
          <span class="desk-id"><b>${esc(m.name)}</b><small>${esc(m.role || "Teammate")}</small></span>
          <span class="desk-w" title="${m.energy ? `Energy ${m.energy}/5` : "No check-in yet"}">${m.energy ? ICONS[m.energy] : "·"}</span></div>
        <p class="desk-now">${esc(now)}</p>
        <div class="desk-meta">
          <span>${m.open_tasks} open task${m.open_tasks === 1 ? "" : "s"}</span>
          ${m.links ? `<span>🔗 ${m.links}</span>` : ""}
          ${m.blockers ? `<span class="bad-text">Blocked</span>` : ""}
          ${p ? `<span class="ok-text">Online</span>` : m.checked_in_at ? `<span>In at ${clock(m.checked_in_at)}</span>` : ""}
        </div>
      </button>`;
  });
  const bots = data.agents.map((a) => `<a class="desk ai" href="/w/${ws.id}/ai?agent=${a.id}" data-link>
      <div class="desk-top">${avatar(a.name, { ai: true })}
        <span class="desk-id"><b>${esc(a.name)}</b><small>${esc(a.role || "AI teammate")}</small></span>
        <span class="desk-w ai-tag">AI</span></div>
      <p class="desk-now">${a.open_tasks ? `${a.open_tasks} task${a.open_tasks === 1 ? "" : "s"} on the board` : "Ready for a task"}</p>
      <div class="desk-meta"><span>${a.provider === "webhook" ? "Your endpoint" : { claude: "Claude", gpt: "GPT", gemini: "Gemini" }[a.provider]} · ${a.tier}</span><span class="ok-text">Always on</span></div>
    </a>`);
  $("#desks").innerHTML = [...desks, ...bots].join("") ||
    `<p class="muted pad">No one has a desk yet. Take one above, or post a check-in in the Standup room.</p>`;
  $$("#desks .desk[data-name]").forEach((d) => (d.onclick = () => openPerson(d.dataset.name)));
}

function openPerson(name) {
  const m = data.members.find((x) => x.name === name);
  if (!m) return;
  const tasks = data.tasks.filter((t) => t.assignee.toLowerCase() === name.toLowerCase() && t.status !== "done");
  const d = dialog(`
    <div class="dlg-form person">
      <div class="person-head">${avatar(m.name, { size: 52 })}<div><h2>${esc(m.name)}</h2><p class="muted">${esc(m.role || "Teammate")}${m.has_account ? " · has an account" : ""}</p></div>
        <span class="person-w">${m.energy ? `${ICONS[m.energy]} ${m.energy}/5` : "No check-in today"}</span></div>
      ${m.plan ? `<p><span class="k">Today</span> ${esc(m.plan)}</p>` : ""}
      ${m.blockers ? `<p class="blocker"><span class="k">Blocked</span> ${esc(m.blockers)}</p>` : ""}
      <h3>On their plate</h3>
      ${tasks.length ? `<ul class="plain">${tasks.map((t) => `<li><span class="st st-${t.status}">${t.status}</span> ${esc(t.title)}</li>`).join("")}</ul>` : `<p class="muted">No open tasks.</p>`}
      <div class="dlg-actions">
        <a class="btn ghost" href="/w/${ws.id}/reports?member=${encodeURIComponent(m.name)}" data-link>Week summary & linked work</a>
        <a class="btn primary" href="/w/${ws.id}/jobs?assignee=${encodeURIComponent(m.name)}" data-link>Their tasks</a>
      </div>
    </div>`);
  d.querySelectorAll("a[data-link]").forEach((a) => a.addEventListener("click", () => d.close()));
}

/* ---------------- Forecast ---------------- */

function paintForecast(streamText = null, notice = "") {
  const box = $("#fc-mini");
  if (!box) return;
  const f = data.forecast;
  const checkedIn = data.members.filter((m) => m.energy).length;
  if (streamText != null) {
    box.innerHTML = `<div class="panel-head"><h2>This morning's forecast</h2><span class="muted">Streaming from the AI</span></div>
      <div class="fc-mini-body streaming">${notice ? `<p class="notice">${esc(notice)}</p>` : ""}${streamText ? md(visible(streamText)) : `<div class="thinking"><span class="spin"></span> Reading ${checkedIn} check-ins and last week's climate…</div>`}<span class="caret"></span></div>`;
    const body = $(".fc-mini-body", box);
    body.scrollTop = body.scrollHeight;
    return;
  }
  if (!f) {
    box.innerHTML = `<div class="fc-none"><span class="fc-big">⛅</span><div><h2>No forecast yet today</h2>
        <p class="muted">${checkedIn ? `${checkedIn} check-in${checkedIn === 1 ? " is" : "s are"} in.` : "Nobody has checked in yet."} The forecast finds dependency chains, slipping blockers and quiet strain.</p></div>
        <div class="fc-acts">${checkedIn ? `<button class="btn primary" id="fc-write">Write this morning's forecast</button>` : ""}
        <a class="btn ghost" href="/w/${ws.id}/standup" data-link>Check in</a></div></div>`;
    $("#fc-write")?.addEventListener("click", writeForecast);
    return;
  }
  const conditions = f.body.match(/###\s+Current conditions\s*\n([\s\S]*?)(?:\n###|$)/)?.[1]?.trim() ?? "";
  const plan = f.body.match(/###\s+Today's flight plan\s*\n([\s\S]*?)(?:\n###|$)/)?.[1]?.trim() ?? "";
  box.innerHTML = `<div class="fc-row">
      <div class="fc-badge c-${esc(f.condition)}"><span>${COND_ICON[f.condition] || "⛅"}</span><b>${f.pressure}</b><small>pressure</small></div>
      <div class="fc-text"><p class="eyebrow">This morning's forecast · ${COND_LABEL[f.condition] || ""}</p><h2>${esc(f.headline)}</h2>
        ${conditions ? `<div class="muted">${md(conditions)}</div>` : ""}</div>
    </div>
    ${plan ? `<div class="fc-plan"><h3>Today's flight plan</h3>${md(plan)}</div>` : ""}
    <div class="fc-acts"><a class="btn ghost" href="/w/${ws.id}/standup" data-link>Full forecast & check-ins</a>
      <button class="btn ghost" id="fc-write">↻ Regenerate</button>
      ${f.source === "offline" ? `<span class="muted small">Backup forecast (AI was busy)</span>` : ""}</div>`;
  $("#fc-write").onclick = writeForecast;
}

async function writeForecast() {
  if (forecasting) return;
  forecasting = true;
  paintForecast("");
  const paint = painter((t, n) => alive() && paintForecast(t, n));
  try {
    const { result } = await stream(`workspaces/${ws.id}/forecast`, {}, paint);
    data.forecast = { ...result, created_at: new Date().toISOString() };
    ctx.setSky(result.condition);
    toast(`${COND_ICON[result.condition] || "⛅"} Forecast saved to the team's climate.`);
  } catch (err) {
    toast(err.message, "error");
  } finally {
    forecasting = false;
    if (alive()) paintForecast();
  }
}

/* ---------------- Noticeboard & jobs ---------------- */

const FEED = {
  checkin: (f) => [ICONS[Number(f.detail)] || "☀️", `<b>${esc(f.who)}</b> checked in${f.title ? `: ${esc(f.title)}` : ""}`],
  task_done: (f) => ["✅", `<b>${esc(f.who || "Someone")}</b> finished <i>${esc(f.title)}</i>`],
  ai_work: (f) => ["✳️", `<b>${esc(f.who)}</b> (AI) delivered <i>${esc(f.title)}</i> for review`],
  job: (f) => ["📋", `New job: <b>${esc(f.title)}</b>${f.who ? ` by ${esc(f.who)}` : ""}`],
  trade: (f) => ["📈", `<b>${esc(f.who || "Desk")}</b> traded: ${esc(f.title)}`],
  link: (f) => ["🔗", `<b>${esc(f.who)}</b> linked <i>${esc(f.title)}</i>`],
  report: (f) => [COND_ICON[f.detail] || "📰", `Weekly report: <i>${esc(f.title)}</i>`],
  forecast: (f) => [COND_ICON[f.detail] || "⛅", `Forecast: <i>${esc(f.title)}</i>`],
};

function paintFeed() {
  $("#feed").innerHTML = data.feed.map((f) => {
    const [icon, text] = (FEED[f.kind] || (() => ["•", esc(f.title)]))(f);
    return `<li><span class="feed-i">${icon}</span><span class="feed-t">${text}</span><time>${ago(f.at)}</time></li>`;
  }).join("") || `<li class="muted">Quiet so far. Check in, chat or create a job and it'll show up here.</li>`;
}

function paintJobs() {
  const active = data.jobs.filter((j) => j.status !== "done");
  $("#jobs-mini").innerHTML = active.map((j) => {
    const pct = j.total ? Math.round((j.done / j.total) * 100) : 0;
    const due = j.due_on ? Math.round((new Date(j.due_on + "T12:00:00") - Date.now()) / 86400000) : null;
    return `<a class="job-mini" href="/w/${ws.id}/jobs?job=${j.id}" data-link>
        <span class="jm-top"><b>${esc(j.title)}</b><small>${j.done}/${j.total}</small></span>
        <span class="bar-track"><span class="bar-done" style="width:${pct}%"></span></span>
        <small class="muted">${due == null ? "No due date" : due < 0 ? `${-due}d overdue` : due === 0 ? "Due today" : `Due in ${due}d`} · ${j.doing} in progress · ${j.review} in review</small>
      </a>`;
  }).join("") || `<p class="muted">No active jobs. <a href="/w/${ws.id}/jobs" data-link>Create one</a> and let AI split it into tasks.</p>`;
}

/* ---------------- Lounge ---------------- */

function messageHtml(m) {
  const ai = m.kind === "ai" || isAgent(m.author);
  const body = ai ? md(m.body) : `<p>${esc(m.body).replace(/(^|\s)@([\p{L}\p{N}._-]+)/gu, '$1<span class="mention">@$2</span>')}</p>`;
  return `<div class="msg ${ai ? "ai" : ""} ${m.author === me() ? "mine" : ""}" data-id="${m.id}">
      ${avatar(m.author, { ai, size: 28 })}
      <div class="msg-b"><div class="msg-h"><b>${esc(m.author)}</b>${ai ? `<span class="ai-tag">AI</span>` : ""}<time>${clock(m.created_at)}</time></div>${body}</div>
    </div>`;
}

function paintChat(initial = false) {
  const chat = $("#chat");
  chat.innerHTML = data.messages.map(messageHtml).join("") || `<p class="muted pad">Say good morning. Mention an AI teammate (like <b>@${esc(data.agents[0]?.name || "Atlas")}</b>) to ask it something.</p>`;
  lastMsg = Math.max(0, ...data.messages.map((m) => m.id));
  if (initial) chat.scrollTop = chat.scrollHeight;
  $("#mention-chips").innerHTML = data.agents.slice(0, 5).map((a) => `<button type="button" data-n="${esc(a.name)}">${avatar(a.name, { ai: true, size: 18 })} Ask @${esc(a.name)}</button>`).join("");
  $$("#mention-chips button").forEach((b) => (b.onclick = () => {
    const input = $("#chat-form").body;
    input.value = `@${b.dataset.n} ${input.value.replace(/^@\S+\s*/, "")}`;
    input.focus();
  }));
}

function appendMessages(list) {
  const chat = $("#chat");
  if (!chat) return;
  const nearBottom = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 80;
  for (const m of list) {
    if (chat.querySelector(`.msg[data-id="${m.id}"]`)) continue;
    chat.querySelector(".pad")?.remove();
    chat.insertAdjacentHTML("beforeend", messageHtml(m));
    data.messages.push(m);
    lastMsg = Math.max(lastMsg, m.id);
  }
  if (nearBottom) chat.scrollTop = chat.scrollHeight;
}

async function pollChat() {
  if (document.hidden || sending) return;
  try {
    const r = await api(`workspaces/${ws.id}/messages?channel=lounge&after=${lastMsg}`);
    if (!alive()) return;
    if (r.messages.length) appendMessages(r.messages);
    paintFloor(r.online);
  } catch { /* try again next tick */ }
}

function setupChat() {
  const form = $("#chat-form");
  form.onsubmit = async (e) => {
    e.preventDefault();
    const body = form.body.value.trim();
    if (!body || sending) return;
    if (!me()) {
      toast("Take a desk first so the office knows who's talking.", "warn");
      $("#join")?.name.focus();
      return;
    }
    sending = true;
    form.querySelector("button").disabled = true;
    try {
      const { message, mentions } = await api(`workspaces/${ws.id}/messages`, { method: "POST", body: JSON.stringify({ author: me(), body }) });
      form.body.value = "";
      appendMessages([message]);
      for (const agentId of mentions) await askAgent(data.agents.find((a) => a.id === agentId), body);
    } catch (err) {
      toast(err.message, "error");
    } finally {
      sending = false;
      form.querySelector("button").disabled = false;
      form.body.focus();
    }
  };
}

async function askAgent(agent, message) {
  if (!agent) return;
  const chat = $("#chat");
  const bubble = document.createElement("div");
  bubble.className = "msg ai pending";
  bubble.innerHTML = `${avatar(agent.name, { ai: true, size: 28 })}<div class="msg-b"><div class="msg-h"><b>${esc(agent.name)}</b><span class="ai-tag">AI</span><time>typing…</time></div><div class="msg-stream"><span class="spin"></span></div></div>`;
  chat.appendChild(bubble);
  chat.scrollTop = chat.scrollHeight;
  const out = $(".msg-stream", bubble);
  const paint = painter((t, n) => {
    out.innerHTML = (n ? `<p class="notice">${esc(n)}</p>` : "") + md(t) + `<span class="caret"></span>`;
    chat.scrollTop = chat.scrollHeight;
  });
  try {
    const { result, notice } = await stream(`workspaces/${ws.id}/agents/${agent.id}/chat`, { author: me(), message, channel: "lounge" }, paint);
    bubble.remove();
    appendMessages([result.message]);
    if (notice) toast(notice, "warn");
  } catch (err) {
    out.innerHTML = `<p class="bad-text">${esc(err.message)}</p>`;
    bubble.classList.remove("pending");
  }
}
