// Shared front-end helpers: API calls, NDJSON streaming, Markdown, avatars, identity and presence.
export const $ = (sel, el = document) => el.querySelector(sel);
export const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

export const ICONS = { 1: "⛈️", 2: "🌧️", 3: "☁️", 4: "⛅", 5: "☀️" };
export const ENERGY_LABEL = { 1: "Stormy", 2: "Drizzly", 3: "Overcast", 4: "Bright", 5: "Sunny" };
export const COND_ICON = { sunny: "☀️", partly: "⛅", cloudy: "☁️", rain: "🌧️", storm: "⛈️" };
export const COND_LABEL = { sunny: "Clear skies", partly: "Partly cloudy", cloudy: "Overcast", rain: "Showers", storm: "Storm watch" };

export const localDay = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};
export const prettyDay = (day, opts = { weekday: "long", month: "long", day: "numeric" }) =>
  new Date(day + "T12:00:00").toLocaleDateString(undefined, opts);

export const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export function ago(iso) {
  if (!iso) return "";
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.max(1, Math.floor(s / 60))}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export const clock = (iso) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

export function toast(msg, kind = "") {
  const t = $("#toast");
  t.textContent = msg;
  t.className = "show " + kind;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.className = ""), 3400);
}

export async function api(path, opts = {}) {
  const sep = path.includes("?") ? "&" : "?";
  const res = await fetch(`/api/${path}${sep}day=${localDay()}`, {
    ...opts,
    headers: { "content-type": "application/json", ...(opts.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

/** POSTs and reads an NDJSON stream: onText(text, notice) on every chunk; resolves with the final result. */
export async function stream(path, body, onText) {
  const sep = path.includes("?") ? "&" : "?";
  const res = await fetch(`/api/${path}${sep}day=${localDay()}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body || {}),
  });
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "", text = "", notice = "", result = null;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        if (msg.type === "delta") text += msg.text;
        else if (msg.type === "notice") notice = msg.text;
        else if (msg.type === "done") result = msg.result ?? msg.forecast ?? null;
        else if (msg.type === "error") throw new Error(msg.error);
      }
      onText?.(text, notice);
    }
  } finally {
    onText?.cancel?.(); // a frame queued by painter() must not repaint "streaming" over the final view
  }
  if (!result) throw new Error("The stream ended early. Please try again.");
  return { text, notice, result };
}

/** Throttles DOM writes while streaming to one per animation frame. */
export function painter(fn) {
  let frame = 0;
  const paint = (...args) => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => fn(...args));
  };
  paint.cancel = () => cancelAnimationFrame(frame);
  return paint;
}

// Tiny, safe Markdown: escape first, then format. Headings, lists, bold, inline code, links and tables.
export function md(src) {
  const inline = (s) =>
    esc(s)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener nofollow">$1</a>')
      .replace(/→/g, '<span class="arrow">→</span>');
  const out = [];
  let list = null;
  let table = null;
  const close = () => {
    if (list) out.push(`</${list}>`), (list = null);
    if (table) {
      const [head, ...rows] = table;
      out.push(`<div class="md-table"><table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`);
      table = null;
    }
  };
  for (const raw of String(src || "").split("\n")) {
    const line = raw.trimEnd();
    let m;
    if (/^\s*\|.*\|\s*$/.test(line)) {
      if (list) out.push(`</${list}>`), (list = null);
      const cells = line.trim().slice(1, -1).split("|").map((c) => c.trim());
      if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
      (table ??= []).push(cells);
      continue;
    }
    if ((m = line.match(/^##\s+(.*)/)) && !line.startsWith("###")) { close(); out.push(`<h2>${inline(m[1])}</h2>`); }
    else if ((m = line.match(/^###\s+(.*)/))) { close(); out.push(`<h3>${inline(m[1])}</h3>`); }
    else if ((m = line.match(/^\s*[-*]\s+(.*)/))) { if (table) close(); if (list !== "ul") { close(); out.push("<ul>"); list = "ul"; } out.push(`<li>${inline(m[1])}</li>`); }
    else if ((m = line.match(/^\s*\d+[.)]\s+(.*)/))) { if (table) close(); if (list !== "ol") { close(); out.push("<ol>"); list = "ol"; } out.push(`<li>${inline(m[1])}</li>`); }
    else if (line.trim() === "") close();
    else { close(); out.push(`<p>${inline(line)}</p>`); }
  }
  close();
  return out.join("");
}

// Strip the machine-readable meta line (and any partial marker at the end of a stream).
export const visible = (text) => {
  let t = String(text).split("@@META")[0].replace(/@@?M?E?T?A?$/, "");
  const lastLine = t.slice(t.lastIndexOf("\n") + 1);
  if ((lastLine.match(/\*\*/g) || []).length % 2) t = t.replace(/\*\*([^*]*)\*?$/, "$1");
  return t;
};

/* ---------------- People ---------------- */

const TINTS = ["#d9c7a4", "#bccbb6", "#c3cbd4", "#d4bcae", "#cfc6b4", "#b9c9c4", "#d6cdbd", "#c7c0b5"];
export function tintFor(name) {
  let h = 0;
  for (const ch of String(name).toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return TINTS[h % TINTS.length];
}
export const initials = (name) => String(name || "?").trim().split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();

/** A round avatar for people, a square ink one for AI teammates. */
export function avatar(name, { ai = false, size = 34, online = null } = {}) {
  return `<span class="av ${ai ? "ai" : ""}" style="--s:${size}px;${ai ? "" : `--tint:${tintFor(name)}`}" aria-hidden="true">${esc(initials(name))}${
    online == null ? "" : `<i class="dot-p ${online ? "on" : ""}"></i>`}</span>`;
}

export const session = { user: null, offices: [] };
export const me = () => session.user?.name || localStorage.getItem("barometer:name") || "";
export const setMe = (name) => name && localStorage.setItem("barometer:name", name);

/* ---------------- Presence ---------------- */

const hb = { ws: null, room: "office", status: "", timer: null, listeners: new Set() };
export function startPresence(ws, room) {
  hb.ws = ws;
  hb.room = room;
  clearInterval(hb.timer);
  hb.timer = setInterval(beat, 25000);
  beat();
}
export function stopPresence() {
  clearInterval(hb.timer);
  hb.ws = null;
}
export function setStatus(status, room) {
  hb.status = status;
  if (room) hb.room = room;
  return beat();
}
export const presenceState = () => ({ room: hb.room, status: hb.status });
export function onPresence(fn) {
  hb.listeners.add(fn);
  return () => hb.listeners.delete(fn);
}
async function beat() {
  const name = me();
  if (!hb.ws || !name || document.hidden) return;
  try {
    const r = await fetch(`/api/workspaces/${hb.ws}/presence`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, room: hb.room, status: hb.status }),
    });
    const d = await r.json();
    if (d.online) hb.listeners.forEach((f) => f(d.online));
  } catch {
    /* offline for a moment: try again on the next beat */
  }
}
document.addEventListener("visibilitychange", () => !document.hidden && hb.ws && beat());

/** A modal dialog built from HTML; returns the <dialog>. Closes on Escape or backdrop click. */
export function dialog(html, { wide = false } = {}) {
  const d = document.createElement("dialog");
  d.className = `dlg glass ${wide ? "wide" : ""}`;
  d.innerHTML = html;
  document.body.appendChild(d);
  d.addEventListener("close", () => d.remove());
  d.addEventListener("click", (e) => e.target === d && d.close());
  d.showModal();
  return d;
}
