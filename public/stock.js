// Stock page: a shared inventory with receive/issue, low-stock alerts and a movement log.
const $ = (sel, el = document) => el.querySelector(sel);

let ctx = null;
let ws = null;
let items = [];
let moves = [];
let filter = { q: "", category: "", status: "all" };
let timer = null;
let busy = false;

const status = (it) => (it.quantity === 0 ? "out" : it.quantity <= it.reorder_point ? "low" : "ok");
const STATUS_LABEL = { ok: "In stock", low: "Low", out: "Out" };
const who = () => localStorage.getItem("barometer:name") || "";

function timeAgo(iso) {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function countUp(el, to) {
  const from = Number(el.dataset.v || 0);
  el.dataset.v = to;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches || from === to) return (el.textContent = to.toLocaleString());
  const start = performance.now();
  const step = (t) => {
    const k = Math.min(1, (t - start) / 600);
    el.textContent = Math.round(from + (to - from) * (1 - Math.pow(1 - k, 3))).toLocaleString();
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

export async function renderStock(id, context) {
  ctx = context;
  ctx.stopPolling();
  clearInterval(timer);
  ctx.setSky("partly");
  const app = $("#app");
  app.innerHTML = `<div class="loading"><span class="spin"></span> Counting the shelves…</div>`;
  try {
    const [board, stock] = await Promise.all([ctx.api(`workspaces/${id}`), ctx.api(`workspaces/${id}/stock`)]);
    ws = board.workspace;
    items = stock.items;
    moves = stock.moves;
  } catch (err) {
    app.innerHTML = `<div class="empty-state"><h2>We couldn't find that team.</h2><p>${ctx.esc(err.message)}</p>
      <a class="btn primary" href="/" data-link>Back to start</a></div>`;
    return;
  }
  document.title = `Stock · ${ws.name} — Barometer`;
  ctx.setupShare(ws);
  filter = { q: "", category: "", status: "all" };

  app.innerHTML = `
    ${ctx.wsHeader(ws, "stock")}
    <section class="tiles" id="tiles">
      <button class="tile glass" data-status="all"><span class="tile-k">Items</span><b data-n="items">0</b></button>
      <button class="tile glass" data-status="all"><span class="tile-k">Units on hand</span><b data-n="units">0</b></button>
      <button class="tile glass warn" data-status="low"><span class="tile-k">Low stock</span><b data-n="low">0</b></button>
      <button class="tile glass bad" data-status="out"><span class="tile-k">Out of stock</span><b data-n="out">0</b></button>
    </section>

    <div class="stock-grid">
      <section class="panel">
        <div class="toolbar">
          <input id="q" type="search" placeholder="Search name, SKU, shelf" aria-label="Search stock" />
          <select id="cat" aria-label="Filter by category"></select>
          <div class="seg" role="group" aria-label="Filter by status">
            ${["all", "low", "out"].map((s) => `<button data-seg="${s}" class="${s === "all" ? "on" : ""}">${s === "all" ? "All" : STATUS_LABEL[s]}</button>`).join("")}
          </div>
          <button class="btn primary" id="add">Add item</button>
        </div>
        <div id="items" class="items" role="list"></div>
      </section>
      <aside class="panel">
        <div class="panel-head"><h2>Activity</h2><span class="muted">Latest movements</span></div>
        <ol id="moves" class="moves"></ol>
      </aside>
    </div>

    <dialog id="dlg" class="dlg glass"></dialog>`;

  $("#q").oninput = (e) => { filter.q = e.target.value.trim().toLowerCase(); paintItems(); };
  $("#cat").onchange = (e) => { filter.category = e.target.value; paintItems(); };
  document.querySelectorAll("[data-seg]").forEach((b) => (b.onclick = () => setStatus(b.dataset.seg)));
  document.querySelectorAll(".tile").forEach((t) => (t.onclick = () => setStatus(t.dataset.status)));
  $("#add").onclick = () => openItemDialog(null);
  $("#items").addEventListener("click", onItemClick);

  paint();
  timer = setInterval(() => {
    if (!location.pathname.startsWith(`/w/${ws.id}/stock`)) return clearInterval(timer);
    if (!busy && !document.hidden && !$("#dlg")?.open) reload(true);
  }, 10000);
}

function setStatus(s) {
  filter.status = s;
  document.querySelectorAll("[data-seg]").forEach((b) => b.classList.toggle("on", b.dataset.seg === s));
  paintItems();
}

async function reload(quiet = false) {
  try {
    const data = await ctx.api(`workspaces/${ws.id}/stock`);
    const changed = data.moves[0]?.id !== moves[0]?.id || data.items.length !== items.length;
    items = data.items;
    moves = data.moves;
    if (changed) {
      paint();
      if (quiet) ctx.toast("Stock was updated by a teammate.");
    }
  } catch { /* keep current view */ }
}

function paint() {
  paintTiles();
  paintCategories();
  paintItems();
  paintMoves();
}

function paintTiles() {
  const n = (k) => $(`[data-n="${k}"]`);
  countUp(n("items"), items.length);
  countUp(n("units"), items.reduce((a, it) => a + it.quantity, 0));
  countUp(n("low"), items.filter((it) => status(it) === "low").length);
  countUp(n("out"), items.filter((it) => status(it) === "out").length);
}

function paintCategories() {
  const cats = [...new Set(items.map((it) => it.category).filter(Boolean))].sort();
  if (filter.category && !cats.includes(filter.category)) filter.category = "";
  $("#cat").innerHTML = `<option value="">All categories</option>` +
    cats.map((c) => `<option ${c === filter.category ? "selected" : ""}>${ctx.esc(c)}</option>`).join("");
}

function visibleItems() {
  return items.filter((it) =>
    (!filter.category || it.category === filter.category) &&
    (filter.status === "all" || status(it) === filter.status) &&
    (!filter.q || `${it.name} ${it.sku} ${it.location}`.toLowerCase().includes(filter.q)));
}

function paintItems() {
  const list = visibleItems();
  const el = $("#items");
  if (!items.length) {
    el.innerHTML = `<div class="empty"><p><b>No items yet.</b></p><p class="muted">Add the first thing your team keeps on the shelf.</p></div>`;
    return;
  }
  if (!list.length) {
    el.innerHTML = `<div class="empty"><p class="muted">Nothing matches these filters.</p></div>`;
    return;
  }
  el.innerHTML = list.map((it) => {
    const st = status(it);
    const cap = Math.max(it.reorder_point * 3, it.quantity, 1);
    return `
      <article class="item ${st}" role="listitem" data-id="${it.id}">
        <div class="item-main">
          <div class="item-name">${ctx.esc(it.name)}</div>
          <div class="item-meta"><span class="sku">${ctx.esc(it.sku)}</span>
            ${it.category ? `<span class="chip">${ctx.esc(it.category)}</span>` : ""}
            ${it.location ? `<span class="muted">${ctx.esc(it.location)}</span>` : ""}</div>
        </div>
        <div class="level" title="Reorder at ${it.reorder_point} ${ctx.esc(it.unit)}">
          <div class="level-bar"><span style="width:${Math.min(100, (it.quantity / cap) * 100)}%"></span>
            <i style="left:${Math.min(100, (it.reorder_point / cap) * 100)}%"></i></div>
          <span class="badge ${st}">${STATUS_LABEL[st]}</span>
        </div>
        <div class="qty"><b>${it.quantity.toLocaleString()}</b><small>${ctx.esc(it.unit)}</small></div>
        <div class="item-actions">
          <button class="icon-btn" data-act="dec" aria-label="Issue one ${ctx.esc(it.name)}" ${it.quantity === 0 ? "disabled" : ""}>−</button>
          <button class="icon-btn" data-act="inc" aria-label="Receive one ${ctx.esc(it.name)}">+</button>
          <button class="btn small ghost" data-act="adjust">Adjust</button>
          <button class="btn small ghost" data-act="edit">Edit</button>
        </div>
      </article>`;
  }).join("");
}

function paintMoves() {
  const el = $("#moves");
  if (!moves.length) {
    el.innerHTML = `<li class="muted">No movements yet.</li>`;
    return;
  }
  el.innerHTML = moves.map((m) => `
    <li>
      <span class="delta ${m.delta > 0 ? "in" : "out"}">${m.delta > 0 ? "+" : "−"}${Math.abs(m.delta)}</span>
      <div><b>${ctx.esc(m.item_name)}</b>
        <p class="muted">${ctx.esc(m.reason || (m.delta > 0 ? "Received" : "Issued"))}${m.author ? ` · ${ctx.esc(m.author)}` : ""} · ${timeAgo(m.created_at)}</p></div>
      <span class="after muted">${m.quantity_after}</span>
    </li>`).join("");
}

async function onItemClick(e) {
  const btn = e.target.closest("[data-act]");
  if (!btn) return;
  const id = Number(btn.closest(".item").dataset.id);
  const it = items.find((x) => x.id === id);
  if (!it) return;
  if (btn.dataset.act === "edit") return openItemDialog(it);
  if (btn.dataset.act === "adjust") return openAdjustDialog(it);
  await adjust(it, btn.dataset.act === "inc" ? 1 : -1, "Quick adjust");
}

async function adjust(it, delta, reason) {
  busy = true;
  const before = it.quantity;
  it.quantity = Math.max(0, before + delta); // optimistic
  paintTiles(); paintItems();
  try {
    const { item } = await ctx.api(`workspaces/${ws.id}/stock/${it.id}/adjust`, {
      method: "POST", body: JSON.stringify({ delta, reason, author: who() }),
    });
    Object.assign(it, item);
    const st = status(item);
    if (delta < 0 && st !== "ok") ctx.toast(st === "out" ? `${item.name} is now out of stock.` : `${item.name} is below its reorder point.`, "warn");
    await reload();
    paint();
  } catch (err) {
    it.quantity = before;
    paintTiles(); paintItems();
    ctx.toast(err.message, "error");
  } finally { busy = false; }
}

function openAdjustDialog(it) {
  const dlg = $("#dlg");
  dlg.innerHTML = `
    <form method="dialog" class="dlg-form" id="adj-form">
      <h2>Adjust ${ctx.esc(it.name)}</h2>
      <p class="muted">${it.quantity} ${ctx.esc(it.unit)} on hand · reorder at ${it.reorder_point}</p>
      <div class="seg wide" role="group" aria-label="Direction">
        <button type="button" data-dir="1" class="on">Receive</button>
        <button type="button" data-dir="-1">Issue</button>
      </div>
      <label>Quantity <input name="amount" type="number" min="1" step="1" value="1" required /></label>
      <label>Reason <input name="reason" maxlength="200" placeholder="Supplier delivery, issued to…" /></label>
      <label>Your name <input name="author" maxlength="40" value="${ctx.esc(who())}" /></label>
      <p class="preview muted" id="preview"></p>
      <div class="dlg-actions"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn primary">Save</button></div>
    </form>`;
  let dir = 1;
  const form = $("#adj-form");
  const preview = () => {
    const n = Math.max(0, Math.round(Number(form.amount.value) || 0));
    const next = it.quantity + dir * n;
    $("#preview").textContent = next < 0 ? `Only ${it.quantity} on hand.` : `After this: ${next} ${it.unit}`;
    $("#preview").classList.toggle("bad-text", next < 0);
  };
  dlg.querySelectorAll("[data-dir]").forEach((b) => (b.onclick = () => {
    dir = Number(b.dataset.dir);
    dlg.querySelectorAll("[data-dir]").forEach((x) => x.classList.toggle("on", x === b));
    preview();
  }));
  form.amount.oninput = preview;
  dlg.querySelector("[data-close]").onclick = () => dlg.close();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const n = Math.round(Number(form.amount.value));
    if (!(n > 0)) return ctx.toast("Enter a quantity above zero.", "error");
    if (it.quantity + dir * n < 0) return ctx.toast(`Only ${it.quantity} on hand.`, "error");
    if (form.author.value.trim()) localStorage.setItem("barometer:name", form.author.value.trim());
    dlg.close();
    await adjust(it, dir * n, form.reason.value.trim() || (dir > 0 ? "Received" : "Issued"));
  };
  preview();
  dlg.showModal();
  form.amount.select();
}

function openItemDialog(it) {
  const dlg = $("#dlg");
  const v = (k, d = "") => ctx.esc(it ? it[k] : d);
  dlg.innerHTML = `
    <form method="dialog" class="dlg-form" id="item-form">
      <h2>${it ? "Edit item" : "Add item"}</h2>
      <label>Name <input name="name" maxlength="80" required value="${v("name")}" placeholder="Wireless mouse" /></label>
      <div class="two">
        <label>SKU <input name="sku" maxlength="40" required value="${v("sku")}" placeholder="PER-MOUSE-W" /></label>
        <label>Unit <input name="unit" maxlength="12" value="${v("unit", "pcs")}" /></label>
      </div>
      <div class="two">
        <label>Category <input name="category" maxlength="40" value="${v("category")}" list="cats" /></label>
        <label>Location <input name="location" maxlength="40" value="${v("location")}" placeholder="Shelf A1" /></label>
      </div>
      <div class="two">
        ${it ? "" : `<label>Opening quantity <input name="quantity" type="number" min="0" step="1" value="0" /></label>`}
        <label>Reorder point <input name="reorder_point" type="number" min="0" step="1" value="${v("reorder_point", "0")}" /></label>
      </div>
      <datalist id="cats">${[...new Set(items.map((x) => x.category).filter(Boolean))].map((c) => `<option value="${ctx.esc(c)}">`).join("")}</datalist>
      <div class="dlg-actions">
        ${it ? `<button type="button" class="btn ghost danger" data-del>Delete</button>` : ""}
        <span class="spacer"></span>
        <button type="button" class="btn ghost" data-close>Cancel</button>
        <button class="btn primary">${it ? "Save" : "Add item"}</button>
      </div>
    </form>`;
  const form = $("#item-form");
  dlg.querySelector("[data-close]").onclick = () => dlg.close();
  dlg.querySelector("[data-del]")?.addEventListener("click", async () => {
    if (!confirm(`Delete ${it.name} and its history?`)) return;
    try {
      await ctx.api(`workspaces/${ws.id}/stock/${it.id}`, { method: "DELETE" });
      dlg.close();
      ctx.toast(`${it.name} deleted.`);
      await reload();
      paint();
    } catch (err) { ctx.toast(err.message, "error"); }
  });
  form.onsubmit = async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(form));
    body.author = who();
    const btn = form.querySelector(".btn.primary");
    btn.disabled = true;
    try {
      await ctx.api(`workspaces/${ws.id}/stock${it ? `/${it.id}` : ""}`, {
        method: it ? "PATCH" : "POST", body: JSON.stringify(body),
      });
      dlg.close();
      ctx.toast(it ? "Item updated." : `${body.name} added to stock.`);
      await reload();
      paint();
    } catch (err) {
      ctx.toast(err.message, "error");
      btn.disabled = false;
    }
  };
  dlg.showModal();
  form.name.focus();
}
