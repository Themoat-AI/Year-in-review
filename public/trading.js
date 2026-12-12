// Trading desk: a team's shared paper-trading book on real (delayed) market prices.
import { lineChart, sparkline } from "./charts.js";
import { advancedChart, headlines, heatmap, tickerTape, tvSymbol } from "./tv.js";

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

let ctx, ws, pf;
let timer = null;
let busy = false;
let eqRange = "3mo";
const ticket = { symbol: "", quote: null, range: "1d", side: "buy", mode: "dollars" };

const COND_ICON = { sunny: "☀️", partly: "⛅", cloudy: "☁️", rain: "🌧️", storm: "⛈️" };
const who = () => localStorage.getItem("barometer:name") || "";

/* ---------------- Formatting ---------------- */
const money = (n, dp = 2) =>
  n == null ? "—" : `${n < 0 ? "−" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp })}`;
const signed = (n, dp = 2) => (n == null ? "—" : `${n > 0 ? "+" : n < 0 ? "−" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp })}`);
const pct = (n) => (n == null ? "—" : `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n).toFixed(2)}%`);
const qtyFmt = (n) => Number(n).toLocaleString("en-US", { maximumFractionDigits: 4 });
const tone = (n) => (n == null || n === 0 ? "" : n > 0 ? "up" : "down");
function ago(iso) {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
const fmtTime = (ms, long) =>
  ticket.range === "1d" || ticket.range === "5d"
    ? new Date(ms).toLocaleString(undefined, long ? { weekday: "short", hour: "numeric", minute: "2-digit" } : { hour: "numeric", minute: "2-digit" })
    : new Date(ms).toLocaleDateString(undefined, long ? { month: "short", day: "numeric", year: "numeric" } : { month: "short", day: "numeric" });

/* ---------------- Streaming helper (NDJSON from the API) ---------------- */
async function stream(path, body, onText) {
  const res = await fetch(`/api/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}) });
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "", text = "", notice = "", result = null;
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
      else if (msg.type === "done") result = msg.result;
      else if (msg.type === "error") throw new Error(msg.error);
    }
    onText(text, notice);
  }
  if (!result) throw new Error("The stream ended early. Please try again.");
  return { result, notice };
}

/* ---------------- Page ---------------- */

export async function renderTrading(id, context) {
  ctx = context;
  ctx.stopPolling();
  clearInterval(timer);
  ctx.setSky("partly");
  const app = $("#app");
  app.innerHTML = `<div class="loading"><span class="spin"></span> Opening the trading desk…</div>`;
  let board;
  try {
    [board, pf] = await Promise.all([ctx.api(`workspaces/${id}`), ctx.api(`workspaces/${id}/trading`)]);
  } catch (err) {
    app.innerHTML = `<div class="empty-state"><h2>We couldn't open that desk.</h2><p>${ctx.esc(err.message)}</p>
      <a class="btn primary" href="/" data-link>Back to start</a></div>`;
    return;
  }
  ws = board.workspace;
  document.title = `Trading desk · ${ws.name} — Barometer`;
  ctx.setupShare(ws);

  app.innerHTML = `
    ${ctx.wsHeader(ws, "trading", `<div class="desk-meta">
        <span class="pill" id="mkt"></span>
        <span class="pill muted-pill">Paper trading · real prices · not investment advice</span>
      </div>`)}
    <div id="data-banner"></div>
    <div class="tv-tape" id="tv-tape" aria-label="Live ticker tape from TradingView"></div>

    <section class="tiles desk-tiles">
      <div class="tile glass"><span class="tile-k">Book value</span><b id="t-value">—</b><span class="tile-sub" id="t-total"></span></div>
      <div class="tile glass"><span class="tile-k">Today</span><b id="t-day">—</b><span class="tile-sub" id="t-daypct"></span></div>
      <div class="tile glass"><span class="tile-k">Cash · buying power</span><b id="t-cash">—</b><span class="tile-sub" id="t-cashpct"></span></div>
      <div class="tile glass"><span class="tile-k">vs S&amp;P 500</span><b id="t-alpha">—</b><span class="tile-sub" id="t-alpha-sub">since the desk opened</span></div>
    </section>

    <div class="desk-grid">
      <div class="desk-main">
        <section class="panel briefing-panel" id="briefing"></section>

        <section class="panel">
          <div class="panel-head">
            <h2>Performance</h2>
            <div class="seg" id="eq-range" role="group" aria-label="Chart range">
              ${["1mo", "3mo", "6mo", "1y"].map((r) => `<button data-r="${r}" class="${r === eqRange ? "on" : ""}">${r.replace("mo", "M").replace("y", "Y")}</button>`).join("")}
            </div>
          </div>
          <div class="legend"><span><i class="sw"></i>Desk</span><span><i class="sw bench"></i>S&amp;P 500 (SPY), same start</span></div>
          <div id="eq-chart" class="eq-chart"><div class="chart-empty"><span class="spin"></span></div></div>
        </section>

        <section class="panel tv-panel">
          <div class="panel-head"><h2>Live chart · <span id="tv-sym">—</span></h2><span class="muted">TradingView · real-time where the exchange allows</span></div>
          <div class="tv-box tv-chart" id="tv-chart"></div>
        </section>

        <div class="tv-pair">
          <section class="panel tv-panel">
            <div class="panel-head"><h2>Market map</h2><span class="muted">S&amp;P 500 today, by sector</span></div>
            <div class="tv-box tv-map" id="tv-map"></div>
          </section>
          <section class="panel tv-panel">
            <div class="panel-head"><h2>Headlines</h2><span class="muted" id="tv-news-sym"></span></div>
            <div class="tv-box tv-news" id="tv-news"></div>
          </section>
        </div>

        <section class="panel">
          <div class="panel-head"><h2>Positions</h2><span class="muted" id="pos-count"></span></div>
          <div class="table-wrap"><table class="positions" id="positions"></table></div>
        </section>

        <section class="panel">
          <div class="panel-head"><h2>Trade blotter</h2><span class="muted">Every fill, with the thesis behind it</span></div>
          <ol class="blotter" id="blotter"></ol>
        </section>
      </div>

      <aside class="desk-side">
        <section class="panel ticket" id="ticket">
          <div class="panel-head"><h2>Order ticket</h2><span class="muted">Market order</span></div>
          <div class="search">
            <input id="sym" placeholder="Search ticker or company (e.g. AAPL, Nvidia)" autocomplete="off" aria-label="Ticker" />
            <ul id="sym-results" class="results" role="listbox" hidden></ul>
          </div>
          <div id="quote" class="quote"></div>
          <form id="order" class="order" autocomplete="off" hidden>
            <div class="seg wide side" role="group" aria-label="Side">
              <button type="button" data-side="buy" class="on">Buy</button>
              <button type="button" data-side="sell">Sell</button>
            </div>
            <div class="amount-row">
              <input name="amount" type="number" min="0" step="any" inputmode="decimal" placeholder="5,000" aria-label="Order size" />
              <div class="seg" role="group" aria-label="Order size unit">
                <button type="button" data-mode="dollars" class="on">USD</button>
                <button type="button" data-mode="shares">Shares</button>
              </div>
            </div>
            <div class="quick" id="quick"></div>
            <p class="estimate" id="estimate"></p>
            <input name="trader" maxlength="40" placeholder="Your name" />
            <textarea name="note" rows="2" maxlength="400" placeholder="Thesis: why, and what would prove you wrong?"></textarea>
            <div class="order-actions">
              <button type="button" class="btn ghost" id="precheck">Pre-trade check</button>
              <button class="btn primary" id="place">Place order</button>
            </div>
            <div id="precheck-out" class="precheck" hidden></div>
          </form>
        </section>

        <section class="panel">
          <div class="panel-head"><h2>Watchlist</h2><span class="muted">Tap to trade</span></div>
          <ul class="watch" id="watch"></ul>
        </section>

        <section class="panel">
          <div class="panel-head"><h2>Desk leaderboard</h2><span class="muted">Realized P&amp;L</span></div>
          <ol class="leaders" id="leaders"></ol>
          <button class="link-btn" id="reset">Reset desk…</button>
        </section>
      </aside>
    </div>
    <dialog id="dlg" class="dlg glass"></dialog>`;

  // Wire up
  $$("#eq-range button").forEach((b) => (b.onclick = () => { eqRange = b.dataset.r; $$("#eq-range button").forEach((x) => x.classList.toggle("on", x === b)); loadEquity(); }));
  setupTicket();
  $("#reset").onclick = openReset;
  $("#order").trader.value = who();

  paint();
  loadEquity();
  mountMarketWidgets();
  const first = pf.positions[0]?.symbol || pf.watchlist[0]?.symbol || "SPY";
  selectSymbol(first, { quiet: true });

  // Fresh demo desk: write the first briefing so the whole loop shows in one click.
  const today = new Date().toLocaleDateString("en-CA");
  if (ws.is_demo && (!pf.briefing || pf.briefing.day !== today) && !sessionStorage.getItem(`desk-brief:${ws.id}`)) {
    sessionStorage.setItem(`desk-brief:${ws.id}`, "1");
    setTimeout(writeBriefing, 600);
  }

  timer = setInterval(() => {
    if (!location.pathname.startsWith(`/w/${ws.id}/trading`)) return clearInterval(timer);
    if (!busy && !document.hidden) refresh();
  }, 30000);
}

async function refresh() {
  try {
    pf = await ctx.api(`workspaces/${ws.id}/trading`);
    paint();
    if (ticket.symbol) selectSymbol(ticket.symbol, { quiet: true, keepRange: true });
  } catch { /* keep the current view */ }
}

function paint() {
  paintStatus();
  paintTiles();
  paintBriefing();
  paintPositions();
  paintBlotter();
  paintWatch();
  paintLeaders();
}

function paintStatus() {
  $("#mkt").innerHTML = pf.market_open ? `<span class="dot live"></span> US market open` : `<span class="dot"></span> Market closed · last close`;
  const banner = $("#data-banner");
  banner.innerHTML =
    pf.data_status === "simulated"
      ? `<div class="banner warn">Live market data can't be reached right now, so some prices are <b>simulated</b> and labelled as such. Real prices resume automatically.</div>`
      : pf.data_status === "partial"
        ? `<div class="banner">Prices are coming from the backup feed: day change is unavailable for some symbols.</div>`
        : "";
}

function countUp(el, to, fmt) {
  const from = Number(el.dataset.v ?? to);
  el.dataset.v = to;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches || from === to) return (el.textContent = fmt(to));
  const t0 = performance.now();
  const step = (t) => {
    const k = Math.min(1, (t - t0) / 700);
    el.textContent = fmt(from + (to - from) * (1 - Math.pow(1 - k, 3)));
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function paintTiles() {
  countUp($("#t-value"), pf.value, (v) => money(v, 0));
  $("#t-total").innerHTML = `<span class="${tone(pf.total_pnl)}">${signed(pf.total_pnl, 0)} · ${pct(pf.total_pct)}</span> since start`;
  const day = $("#t-day");
  day.className = tone(pf.day_pnl);
  countUp(day, pf.day_pnl ?? 0, (v) => (pf.day_pnl == null ? "—" : signed(v, 0)));
  $("#t-daypct").innerHTML = pf.day_pnl == null ? "Day change unavailable" : `<span class="${tone(pf.day_pct)}">${pct(pf.day_pct)}</span> · SPY <span class="${tone(pf.benchmark?.change_pct)}">${pct(pf.benchmark?.change_pct)}</span>`;
  countUp($("#t-cash"), pf.cash, (v) => money(v, 0));
  $("#t-cashpct").textContent = `${pf.value ? ((pf.cash / pf.value) * 100).toFixed(1) : 0}% of book · ${money(pf.invested, 0)} invested`;
}

/* ---------------- Equity curve ---------------- */

async function loadEquity() {
  const el = $("#eq-chart");
  try {
    const eq = await ctx.api(`workspaces/${ws.id}/trading/equity?range=${eqRange}`);
    const pts = eq.points.map((p) => ({ x: Date.parse(p.d + "T16:00:00"), y: p.v }));
    const bench = eq.points.map((p) => ({ x: Date.parse(p.d + "T16:00:00"), y: p.b }));
    lineChart(el, [{ name: "Desk", points: pts, cls: "main" }, { name: "S&P 500", points: bench, cls: "bench" }], {
      height: 230,
      baseline: pf.starting_cash,
      label: "Desk value compared with the S&P 500",
      formatX: (x, long) => new Date(x).toLocaleDateString(undefined, long ? { weekday: "short", month: "short", day: "numeric" } : { month: "short", day: "numeric" }),
      formatY: (y) => money(y, 0),
    });
    const last = eq.points.at(-1);
    const first = eq.points.find((p) => p.b != null);
    if (last?.b != null && first) {
      const desk = (last.v / first.v - 1) * 100;
      const spx = (last.b / first.b - 1) * 100;
      const alpha = desk - spx;
      const a = $("#t-alpha");
      a.textContent = `${alpha > 0 ? "+" : alpha < 0 ? "−" : ""}${Math.abs(alpha).toFixed(2)} pts`;
      a.className = tone(alpha);
      $("#t-alpha-sub").textContent = `Desk ${pct(desk)} vs SPY ${pct(spx)} over this range`;
    }
  } catch (err) {
    el.innerHTML = `<div class="chart-empty">${ctx.esc(err.message)}</div>`;
  }
}

/* ---------------- Positions & blotter ---------------- */

function paintPositions() {
  const t = $("#positions");
  $("#pos-count").textContent = `${pf.positions.length} open · ${money(pf.invested, 0)}`;
  if (!pf.positions.length) {
    t.innerHTML = `<tr><td class="empty-row">No positions yet. Search a ticker in the order ticket to place the desk's first trade.</td></tr>`;
    return;
  }
  t.innerHTML = `
    <thead><tr><th>Symbol</th><th class="num">Shares</th><th class="num">Avg cost</th><th class="num">Last</th><th class="num">Today</th><th class="num">Value</th><th class="num">Unrealized</th><th>Weight</th></tr></thead>
    <tbody>${pf.positions.map((p) => `
      <tr data-sym="${ctx.esc(p.symbol)}" tabindex="0" title="Open ${ctx.esc(p.symbol)} in the order ticket">
        <td><b>${ctx.esc(p.symbol)}</b><small>${ctx.esc(p.name)}${p.source === "simulated" ? ` · <em class="sim">simulated</em>` : ""}</small></td>
        <td class="num">${qtyFmt(p.qty)}</td>
        <td class="num">${money(p.avg_cost)}</td>
        <td class="num">${money(p.price)}</td>
        <td class="num ${tone(p.day_pct)}">${pct(p.day_pct)}</td>
        <td class="num">${money(p.market_value, 0)}</td>
        <td class="num ${tone(p.unrealized_pnl)}">${signed(p.unrealized_pnl, 0)}<small>${pct(p.unrealized_pct)}</small></td>
        <td><div class="wbar ${p.weight > 15 && !["SPY", "VOO", "IVV", "VTI", "QQQ", "IWM", "DIA"].includes(p.symbol) ? "hot" : ""}"><span style="width:${Math.min(100, p.weight * 2.5)}%"></span></div><small>${p.weight.toFixed(1)}%</small></td>
      </tr>`).join("")}</tbody>`;
  $$("tr[data-sym]", t).forEach((row) => {
    const open = () => { selectSymbol(row.dataset.sym); scrollTicket(); };
    row.onclick = open;
    row.onkeydown = (e) => e.key === "Enter" && open();
  });
}

function paintBlotter() {
  const el = $("#blotter");
  if (!pf.trades.length) {
    el.innerHTML = `<li class="muted">No trades yet.</li>`;
    return;
  }
  el.innerHTML = pf.trades.slice(0, 25).map((t) => `
    <li>
      <span class="side-tag ${t.side}">${t.side === "buy" ? "Buy" : "Sell"}</span>
      <div class="bl-main">
        <div><b>${qtyFmt(t.qty)} ${ctx.esc(t.symbol)}</b> @ ${money(t.price)} <span class="muted">= ${money(t.amount, 0)}</span>
          ${t.realized_pnl != null ? `<span class="${tone(t.realized_pnl)} rp">${signed(t.realized_pnl, 0)} realized</span>` : ""}
          ${t.source === "simulated" ? `<em class="sim">simulated price</em>` : ""}</div>
        ${t.note ? `<p class="thesis">“${ctx.esc(t.note)}”</p>` : ""}
        <p class="muted small">${t.trader ? ctx.esc(t.trader) + " · " : ""}${ago(t.executed_at)}</p>
      </div>
    </li>`).join("");
}

function paintWatch() {
  const el = $("#watch");
  const rows = pf.watchlist.map((q) => `
    <li data-sym="${ctx.esc(q.symbol)}">
      <button class="w-main" data-open>
        <b>${ctx.esc(q.symbol)}</b><small>${ctx.esc(q.name)}</small>
      </button>
      <span class="w-price">${money(q.price)}<small class="${tone(q.change_pct)}">${pct(q.change_pct)}</small></span>
      <button class="x" data-rm aria-label="Remove ${ctx.esc(q.symbol)} from watchlist">×</button>
    </li>`).join("");
  el.innerHTML = rows || `<li class="muted">Add tickers you're watching from the order ticket (☆).</li>`;
  $$("li[data-sym]", el).forEach((li) => {
    $("[data-open]", li).onclick = () => { selectSymbol(li.dataset.sym); scrollTicket(); };
    $("[data-rm]", li).onclick = async () => {
      li.style.opacity = 0.4;
      try {
        await fetch(`/api/workspaces/${ws.id}/trading/watchlist/${encodeURIComponent(li.dataset.sym)}`, { method: "DELETE" });
        pf.watchlist = pf.watchlist.filter((w) => w.symbol !== li.dataset.sym);
        paintWatch();
        paintQuote();
      } catch { li.style.opacity = 1; }
    };
  });
}

function paintLeaders() {
  const el = $("#leaders");
  if (!pf.traders.length) {
    el.innerHTML = `<li class="muted">Put your name on a trade to join the board.</li>`;
    return;
  }
  el.innerHTML = pf.traders.map((t, i) => `
    <li><span class="rank">${i + 1}</span><b>${ctx.esc(t.trader)}</b>
      <span class="muted small">${t.trades} trade${t.trades === 1 ? "" : "s"} · ${money(t.volume, 0)} traded</span>
      <span class="lp ${tone(t.realized)}">${signed(t.realized, 0)}</span></li>`).join("");
}

/* ---------------- Order ticket ---------------- */

function scrollTicket() {
  if (matchMedia("(max-width: 1100px)").matches) $("#ticket").scrollIntoView({ behavior: "smooth", block: "start" });
}

function setupTicket() {
  const input = $("#sym");
  const list = $("#sym-results");
  let debounce, active = -1, hits = [];
  const close = () => { list.hidden = true; active = -1; };
  const render = () => {
    list.innerHTML = hits.map((h, i) => `<li role="option" data-i="${i}" class="${i === active ? "on" : ""}"><b>${ctx.esc(h.symbol)}</b><span>${ctx.esc(h.name)}</span><small>${ctx.esc(h.exchange || h.type)}</small></li>`).join("")
      || `<li class="muted">No matches. Try the exact ticker.</li>`;
    list.hidden = false;
    $$("li[data-i]", list).forEach((li) => (li.onmousedown = (e) => { e.preventDefault(); pick(hits[li.dataset.i].symbol); }));
  };
  const pick = (sym) => { close(); input.value = ""; input.blur(); selectSymbol(sym); };
  input.oninput = () => {
    clearTimeout(debounce);
    const q = input.value.trim();
    if (!q) return close();
    debounce = setTimeout(async () => {
      try { hits = (await ctx.api(`market/search?q=${encodeURIComponent(q)}`)).results; active = hits.length ? 0 : -1; render(); }
      catch { /* ignore */ }
    }, 180);
  };
  input.onkeydown = (e) => {
    if (e.key === "ArrowDown") { active = Math.min(hits.length - 1, active + 1); render(); e.preventDefault(); }
    else if (e.key === "ArrowUp") { active = Math.max(0, active - 1); render(); e.preventDefault(); }
    else if (e.key === "Enter") { e.preventDefault(); const sym = hits[active]?.symbol || input.value.trim().toUpperCase(); if (sym) pick(sym); }
    else if (e.key === "Escape") close();
  };
  input.onblur = () => setTimeout(close, 120);

  const form = $("#order");
  $$("[data-side]", form).forEach((b) => (b.onclick = () => { ticket.side = b.dataset.side; $$("[data-side]", form).forEach((x) => x.classList.toggle("on", x === b)); form.classList.toggle("selling", ticket.side === "sell"); updateEstimate(); }));
  $$("[data-mode]", form).forEach((b) => (b.onclick = () => { ticket.mode = b.dataset.mode; $$("[data-mode]", form).forEach((x) => x.classList.toggle("on", x === b)); form.amount.placeholder = ticket.mode === "dollars" ? "5,000" : "10"; updateEstimate(); }));
  form.amount.oninput = updateEstimate;
  form.onsubmit = (e) => { e.preventDefault(); placeOrder(); };
  $("#precheck").onclick = runPrecheck;
}

/* ---------------- TradingView: live market view ---------------- */

const tvFallback = (what) => (el) => {
  el.innerHTML = `<div class="chart-empty">${what} couldn't load from TradingView (a browser extension or network may block it). Prices in the ticket come from our own feed.</div>`;
};
let tvShown = "";

function mountMarketWidgets() {
  tvShown = "";
  const exch = Object.fromEntries([...pf.positions, ...pf.watchlist].map((p) => [p.symbol, p.exchange || ""]));
  const syms = [...new Set([...pf.positions.map((p) => p.symbol), ...pf.watchlist.map((w) => w.symbol)])].slice(0, 14);
  tickerTape($("#tv-tape"), syms.map((s) => ({ symbol: s, tv: tvSymbol(s, exch[s]) })), { fallback: (el) => (el.hidden = true) });
  heatmap($("#tv-map"), { fallback: tvFallback("The market map") });
}

function showLiveChart(q) {
  const tv = tvSymbol(q.symbol, q.exchange);
  if (tvShown === tv) return;
  tvShown = tv;
  $("#tv-sym").textContent = q.symbol;
  $("#tv-news-sym").textContent = `${q.symbol} · TradingView news`;
  advancedChart($("#tv-chart"), tv, { fallback: tvFallback("The live chart") });
  headlines($("#tv-news"), tv, { fallback: tvFallback("Headlines") });
}

async function selectSymbol(symbol, { quiet = false, keepRange = false } = {}) {
  if (!keepRange && ticket.symbol !== symbol) ticket.range = "1d";
  const changed = ticket.symbol !== symbol;
  ticket.symbol = symbol;
  if (changed) {
    $("#precheck-out").hidden = true;
    if (!quiet) $("#quote").innerHTML = `<div class="q-loading"><span class="spin"></span> Loading ${ctx.esc(symbol)}…</div>`;
  }
  try {
    const data = await ctx.api(`market/quote/${encodeURIComponent(symbol)}?range=${ticket.range}`);
    if (ticket.symbol !== symbol) return;
    ticket.quote = data.quote;
    ticket.history = data.history;
    paintQuote();
    showLiveChart(data.quote);
    $("#order").hidden = false;
    updateEstimate();
  } catch (err) {
    if (!quiet) {
      $("#quote").innerHTML = `<div class="q-loading bad-text">${ctx.esc(err.message)}</div>`;
      $("#order").hidden = true;
    }
  }
}

function paintQuote() {
  const q = ticket.quote;
  if (!q) return;
  const h = ticket.history;
  const watching = pf.watchlist.some((w) => w.symbol === q.symbol);
  const held = pf.positions.find((p) => p.symbol === q.symbol);
  const first = h.points[0]?.c;
  const rangeChange = first ? ((h.points.at(-1).c / first) - 1) * 100 : null;
  const refChange = ticket.range === "1d" ? q.change_pct : rangeChange;
  $("#quote").innerHTML = `
    <div class="q-head">
      <div><div class="q-sym">${ctx.esc(q.symbol)} <button class="star ${watching ? "on" : ""}" id="star" aria-label="${watching ? "Remove from" : "Add to"} watchlist" title="${watching ? "On your watchlist" : "Add to watchlist"}">${watching ? "★" : "☆"}</button></div>
        <div class="q-name">${ctx.esc(q.name)}${q.exchange ? ` · ${ctx.esc(q.exchange)}` : ""}</div></div>
      <div class="q-px"><b id="q-price">${money(q.price)}</b>
        <span class="${tone(refChange)}">${ticket.range === "1d" && q.change != null ? signed(q.change) + " " : ""}${pct(refChange)}</span></div>
    </div>
    <div class="seg q-range" role="group" aria-label="Chart range">
      ${["1d", "5d", "1mo", "6mo", "1y"].map((r) => `<button data-r="${r}" class="${r === ticket.range ? "on" : ""}">${r.toUpperCase().replace("MO", "M")}</button>`).join("")}
    </div>
    <div id="q-chart" class="q-chart"></div>
    <p class="q-foot muted small">${held ? `Desk holds <b>${qtyFmt(held.qty)}</b> sh · avg ${money(held.avg_cost)} · <span class="${tone(held.unrealized_pnl)}">${signed(held.unrealized_pnl, 0)}</span> · ` : ""}${q.source === "simulated" ? `<em class="sim">Simulated price: live feed unavailable</em>` : `Delayed quote · ${q.source === "yahoo" ? "Yahoo Finance" : "Stooq"}${q.market_time ? " · " + new Date(q.market_time).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : ""}`}</p>`;
  $$(".q-range button").forEach((b) => (b.onclick = () => { ticket.range = b.dataset.r; selectSymbol(ticket.symbol, { quiet: true, keepRange: true }); }));
  $("#star").onclick = toggleWatch;
  const pts = h.points.map((p) => ({ x: p.t * 1000, y: p.c }));
  const base = ticket.range === "1d" ? q.prev_close : first;
  const up = pts.length ? pts.at(-1).y >= (base ?? pts[0].y) : true;
  lineChart($("#q-chart"), [{ name: "", points: pts, cls: up ? "up" : "down" }], {
    height: 150,
    baseline: base ?? undefined,
    label: `${q.symbol} price chart`,
    formatX: fmtTime,
    formatY: (y) => money(y),
    onHover: (p) => ($("#q-price").textContent = money(p ? p.y : q.price)),
  });
  // Quick-size chips
  const quick = $("#quick");
  quick.innerHTML = ticket.side === "sell" && held
    ? [0.25, 0.5, 1].map((f) => `<button type="button" data-f="${f}">${f === 1 ? "All" : f * 100 + "%"}</button>`).join("")
    : [1000, 5000, 10000].map((d) => `<button type="button" data-d="${d}">$${d / 1000}k</button>`).join("");
  $$("button", quick).forEach((b) => (b.onclick = () => {
    const form = $("#order");
    if (b.dataset.f) { ticket.mode = "shares"; form.amount.value = +(held.qty * Number(b.dataset.f)).toFixed(4); }
    else { ticket.mode = "dollars"; form.amount.value = b.dataset.d; }
    $$("[data-mode]", form).forEach((x) => x.classList.toggle("on", x.dataset.mode === ticket.mode));
    updateEstimate();
  }));
}

async function toggleWatch() {
  const sym = ticket.symbol;
  const on = pf.watchlist.some((w) => w.symbol === sym);
  try {
    if (on) {
      await fetch(`/api/workspaces/${ws.id}/trading/watchlist/${encodeURIComponent(sym)}`, { method: "DELETE" });
      pf.watchlist = pf.watchlist.filter((w) => w.symbol !== sym);
    } else {
      const r = await ctx.api(`workspaces/${ws.id}/trading/watchlist`, { method: "POST", body: JSON.stringify({ symbol: sym, by: who() }) });
      pf.watchlist.push({ ...r.quote, added_by: who() });
      ctx.toast(`${sym} added to the desk's watchlist.`);
    }
    paintWatch();
    paintQuote();
  } catch (err) { ctx.toast(err.message, "error"); }
}

function orderSize() {
  const q = ticket.quote;
  const v = Number($("#order").amount.value);
  if (!q || !(v > 0)) return null;
  const qty = ticket.mode === "dollars" ? Math.floor((v / q.price) * 10_000) / 10_000 : v;
  return { qty, amount: qty * q.price };
}

function updateEstimate() {
  const q = ticket.quote;
  const est = $("#estimate");
  const btn = $("#place");
  const form = $("#order");
  if (!q) return;
  btn.textContent = `${ticket.side === "buy" ? "Buy" : "Sell"} ${q.symbol}`;
  btn.classList.toggle("sell", ticket.side === "sell");
  const held = pf.positions.find((p) => p.symbol === q.symbol)?.qty ?? 0;
  const s = orderSize();
  let msg = "", bad = false;
  if (!s) msg = ticket.side === "sell" ? (held ? `You hold ${qtyFmt(held)} sh.` : `The desk holds no ${q.symbol}.`) : `Buying power ${money(pf.cash, 0)}.`;
  else if (ticket.side === "buy") {
    bad = s.amount > pf.cash + 0.005;
    msg = bad ? `Needs ${money(s.amount)}, only ${money(pf.cash)} cash.` : `≈ ${qtyFmt(s.qty)} sh for ${money(s.amount)} · leaves ${money(pf.cash - s.amount, 0)} cash · ${((((held + s.qty) * q.price) / pf.value) * 100).toFixed(1)}% of book`;
  } else {
    bad = s.qty > held + 1e-6;
    msg = bad ? `You hold only ${qtyFmt(held)} sh.` : `≈ ${money(s.amount)} proceeds · ${qtyFmt(held - s.qty)} sh left`;
  }
  est.textContent = msg;
  est.classList.toggle("bad-text", bad);
  btn.disabled = !s || bad || busy;
  form.classList.toggle("selling", ticket.side === "sell");
  // Refresh quick chips when side changes
  const quick = $("#quick");
  const wantSell = ticket.side === "sell" && held > 0;
  if (quick && (wantSell !== !!quick.querySelector("[data-f]"))) paintQuote();
}

async function placeOrder() {
  const q = ticket.quote;
  const s = orderSize();
  const form = $("#order");
  if (!q || !s) return;
  busy = true;
  const btn = $("#place");
  btn.disabled = true;
  btn.innerHTML = `<span class="spin"></span> Filling…`;
  const trader = form.trader.value.trim();
  if (trader) localStorage.setItem("barometer:name", trader);
  try {
    const body = { symbol: q.symbol, side: ticket.side, trader, note: form.note.value.trim() };
    if (ticket.mode === "dollars" && ticket.side === "buy") body.dollars = Number(form.amount.value);
    else body.qty = s.qty;
    const { fill } = await ctx.api(`workspaces/${ws.id}/trading/orders`, { method: "POST", body: JSON.stringify(body) });
    ctx.toast(`Filled: ${ticket.side === "buy" ? "bought" : "sold"} ${qtyFmt(fill.qty)} ${q.symbol} @ ${money(fill.price)}${fill.quote.source === "simulated" ? " (simulated price)" : ""}`);
    form.amount.value = "";
    form.note.value = "";
    $("#precheck-out").hidden = true;
    busy = false;
    await refresh();
    loadEquity();
    $("#blotter li")?.classList.add("flash");
  } catch (err) {
    ctx.toast(err.message, "error");
  } finally {
    busy = false;
    updateEstimate();
  }
}

async function runPrecheck() {
  const q = ticket.quote;
  const s = orderSize();
  const out = $("#precheck-out");
  if (!q || !s) return ctx.toast("Enter an order size first.", "error");
  const form = $("#order");
  const btn = $("#precheck");
  btn.disabled = true;
  out.hidden = false;
  out.innerHTML = `<div class="thinking"><span class="spin"></span> Checking against the desk's book…</div>`;
  try {
    const { notice } = await stream(`workspaces/${ws.id}/trading/precheck`, { symbol: q.symbol, side: ticket.side, qty: s.qty, note: form.note.value.trim(), trader: form.trader.value.trim() }, (text, notice) => {
      out.innerHTML = (notice ? `<p class="notice">${ctx.esc(notice)}</p>` : "") + ctx.md(text) + `<span class="caret"></span>`;
    });
    out.querySelector(".caret")?.remove();
    out.insertAdjacentHTML("beforeend", `<p class="muted small">${notice ? "Built-in check" : "AI risk check"} · not a recommendation</p>`);
  } catch (err) {
    out.innerHTML = `<p class="bad-text">${ctx.esc(err.message)}</p>`;
  } finally { btn.disabled = false; }
}

/* ---------------- AI desk briefing ---------------- */

function paintBriefing(streamingText = null, notice = "") {
  const el = $("#briefing");
  const b = pf.briefing;
  const today = new Date().toLocaleDateString("en-CA");
  const stale = b && b.day !== today;
  if (streamingText == null) ctx.setSky(b && !stale ? b.condition : "partly");
  el.innerHTML = `
    <div class="panel-head">
      <h2><span class="b-icon">${b ? COND_ICON[b.condition] || "⛅" : "⛅"}</span> Desk forecast</h2>
      <div class="b-actions">
        ${b ? `<span class="pressure" title="Desk pressure: higher means riskier conditions">Pressure <b>${b.pressure}</b></span>` : ""}
        <button class="btn small ${b && !stale ? "ghost" : "primary"}" id="brief-btn" ${streamingText != null ? "disabled" : ""}>${streamingText != null ? `<span class="spin"></span> Writing…` : b && !stale ? "Refresh" : "Write today's briefing"}</button>
      </div>
    </div>
    <div class="fc-body b-body">${
      streamingText != null
        ? (notice ? `<p class="notice">${ctx.esc(notice)}</p>` : "") + (streamingText ? ctx.md(ctx.visible(streamingText)) + `<span class="caret"></span>` : `<div class="thinking"><span class="spin"></span> Reading ${pf.positions.length} positions, today's moves and the desk's theses…</div>`)
        : b
          ? `${stale ? `<p class="muted small">From ${new Date(b.day + "T12:00:00").toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" })}. Write a fresh one for today.</p>` : ""}${ctx.md(b.body)}<p class="muted small b-foot">${b.source === "offline" ? "Built-in briefing (AI was busy)" : "AI briefing"} · ${ago(b.created_at)} · risk awareness, not investment advice</p>`
          : `<p class="muted">An AI risk briefing for the whole book: concentration, movers, and which written theses today's prices challenge.</p>`
    }</div>`;
  $("#brief-btn").onclick = writeBriefing;
}

async function writeBriefing() {
  if (busy) return;
  busy = true;
  paintBriefing("");
  try {
    const { result } = await stream(`workspaces/${ws.id}/trading/briefing?day=${new Date().toLocaleDateString("en-CA")}`, {}, (text, notice) => paintBriefing(text, notice));
    pf.briefing = result;
    busy = false;
    paintBriefing();
    ctx.toast(`${COND_ICON[result.condition] || "⛅"} Desk briefing saved.`);
  } catch (err) {
    busy = false;
    paintBriefing();
    ctx.toast(err.message, "error");
  }
}

/* ---------------- Reset ---------------- */

function openReset() {
  const dlg = $("#dlg");
  dlg.innerHTML = `
    <form method="dialog" class="dlg-form" id="reset-form">
      <h2>Reset the desk</h2>
      <p class="muted">Closes every position, clears the blotter and briefings, and starts again with fresh cash. This can't be undone.</p>
      <label>Starting cash (USD) <input name="cash" type="number" min="1000" step="1000" value="${pf.starting_cash}" required /></label>
      <div class="dlg-actions"><span class="spacer"></span><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn primary danger-fill">Reset desk</button></div>
    </form>`;
  dlg.querySelector("[data-close]").onclick = () => dlg.close();
  $("#reset-form").onsubmit = async (e) => {
    e.preventDefault();
    try {
      pf = await ctx.api(`workspaces/${ws.id}/trading/reset`, { method: "POST", body: JSON.stringify({ starting_cash: Number(e.target.cash.value) }) });
      dlg.close();
      paint();
      loadEquity();
      ctx.toast("Desk reset.");
    } catch (err) { ctx.toast(err.message, "error"); }
  };
  dlg.showModal();
}

export { sparkline };
