// Team paper-trading desk: real (delayed) prices, simulated money, everything stored in Netlify Database.
import { sql } from "./db.mts";
import { getHistory, getQuote, getQuotes, isKnownSymbol, round, type Point, type Quote, type Range, type Source } from "./market.mts";

export const DEFAULT_STARTING_CASH = 100_000;

let ready: Promise<void> | null = null;
export function ensureTradingSchema(): Promise<void> {
  ready ??= (async () => {
    const s = sql();
    await s`CREATE TABLE IF NOT EXISTS portfolios (
      workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
      starting_cash NUMERIC(16,2) NOT NULL,
      cash NUMERIC(16,2) NOT NULL CHECK (cash >= 0),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`;
    await s`CREATE TABLE IF NOT EXISTS positions (
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      symbol TEXT NOT NULL,
      qty NUMERIC(20,6) NOT NULL CHECK (qty >= 0),
      avg_cost NUMERIC(16,4) NOT NULL,
      realized_pnl NUMERIC(16,2) NOT NULL DEFAULT 0,
      PRIMARY KEY (workspace_id, symbol)
    )`;
    await s`CREATE TABLE IF NOT EXISTS trades (
      id SERIAL PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      symbol TEXT NOT NULL,
      side TEXT NOT NULL CHECK (side IN ('buy','sell')),
      qty NUMERIC(20,6) NOT NULL CHECK (qty > 0),
      price NUMERIC(16,4) NOT NULL,
      amount NUMERIC(16,2) NOT NULL,
      realized_pnl NUMERIC(16,2),
      trader TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'yahoo',
      executed_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`;
    await s`CREATE INDEX IF NOT EXISTS trades_ws_time ON trades (workspace_id, executed_at DESC)`;
    await s`CREATE TABLE IF NOT EXISTS watchlist (
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      symbol TEXT NOT NULL,
      added_by TEXT NOT NULL DEFAULT '',
      added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (workspace_id, symbol)
    )`;
    await s`CREATE TABLE IF NOT EXISTS market_briefings (
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      day DATE NOT NULL,
      pressure SMALLINT NOT NULL,
      condition TEXT NOT NULL,
      headline TEXT NOT NULL,
      body TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'ai',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (workspace_id, day)
    )`;
  })().catch((err) => {
    ready = null;
    throw err;
  });
  return ready;
}

export type Trade = {
  id: number;
  symbol: string;
  side: "buy" | "sell";
  qty: number;
  price: number;
  amount: number;
  realized_pnl: number | null;
  trader: string;
  note: string;
  source: Source;
  executed_at: string;
};

type PositionRow = { symbol: string; qty: number; avg_cost: number; realized_pnl: number };

export class TradeError extends Error {}

/** Creates the team's portfolio on first visit. Returns true when it was created by this call. */
export async function ensurePortfolio(workspaceId: string, createdAt?: string) {
  const rows = await sql()<{ workspace_id: string }>`
    INSERT INTO portfolios (workspace_id, starting_cash, cash, created_at)
    VALUES (${workspaceId}, ${DEFAULT_STARTING_CASH}, ${DEFAULT_STARTING_CASH}, ${createdAt ?? new Date().toISOString()})
    ON CONFLICT (workspace_id) DO NOTHING RETURNING workspace_id`;
  return rows.length > 0;
}

async function portfolioRow(workspaceId: string) {
  const rows = await sql()<{ starting_cash: number; cash: number; created_at: string }>`
    SELECT starting_cash::float8 AS starting_cash, cash::float8 AS cash, created_at FROM portfolios WHERE workspace_id = ${workspaceId}`;
  return rows[0] ?? null;
}

async function positionRows(workspaceId: string) {
  return sql()<PositionRow>`
    SELECT symbol, qty::float8 AS qty, avg_cost::float8 AS avg_cost, realized_pnl::float8 AS realized_pnl
    FROM positions WHERE workspace_id = ${workspaceId} ORDER BY symbol`;
}

async function tradeRows(workspaceId: string, limit = 500) {
  const rows = await sql()<Trade>`
    SELECT id, symbol, side, qty::float8 AS qty, price::float8 AS price, amount::float8 AS amount,
      realized_pnl::float8 AS realized_pnl, trader, note, source, executed_at
    FROM trades WHERE workspace_id = ${workspaceId} ORDER BY executed_at DESC, id DESC LIMIT ${limit}`;
  // The driver hands back Date objects; keep one string shape everywhere.
  return rows.map((t) => ({ ...t, executed_at: new Date(t.executed_at).toISOString() }));
}

/**
 * Applies a fill atomically in ONE statement: cash, position and blotter change together or not at all.
 * Buys need enough cash; sells need enough shares.
 */
async function applyFill(
  workspaceId: string,
  t: { symbol: string; side: "buy" | "sell"; qty: number; price: number; trader: string; note: string; source: Source; at?: string },
) {
  const qty = round(t.qty, 6);
  const amount = round(qty * t.price, 2);
  const at = t.at ?? new Date().toISOString();
  const s = sql();
  if (t.side === "buy") {
    const rows = await s<{ cash: number; trade_id: number }>`
      WITH p AS (
        UPDATE portfolios SET cash = cash - ${amount}::numeric
        WHERE workspace_id = ${workspaceId} AND cash >= ${amount}::numeric
        RETURNING cash
      ), pos AS (
        INSERT INTO positions (workspace_id, symbol, qty, avg_cost)
        SELECT ${workspaceId}, ${t.symbol}, ${qty}::numeric, ${t.price}::numeric FROM p
        ON CONFLICT (workspace_id, symbol) DO UPDATE SET
          avg_cost = (positions.qty * positions.avg_cost + EXCLUDED.qty * EXCLUDED.avg_cost) / (positions.qty + EXCLUDED.qty),
          qty = positions.qty + EXCLUDED.qty
        RETURNING qty
      ), tr AS (
        INSERT INTO trades (workspace_id, symbol, side, qty, price, amount, trader, note, source, executed_at)
        SELECT ${workspaceId}, ${t.symbol}, 'buy', ${qty}::numeric, ${t.price}::numeric, ${amount}::numeric,
          ${t.trader}, ${t.note}, ${t.source}, ${at}::timestamptz FROM p
        RETURNING id
      )
      SELECT (SELECT cash::float8 FROM p) AS cash, (SELECT id FROM tr) AS trade_id`;
    if (rows[0]?.trade_id == null) throw new TradeError("Not enough cash for this order.");
    return rows[0];
  }
  const rows = await s<{ cash: number; trade_id: number }>`
    WITH pos AS (
      UPDATE positions SET
        qty = GREATEST(qty - ${qty}::numeric, 0),
        realized_pnl = realized_pnl + (${t.price}::numeric - avg_cost) * ${qty}::numeric
      WHERE workspace_id = ${workspaceId} AND symbol = ${t.symbol} AND qty >= ${qty}::numeric - 0.000001
      RETURNING avg_cost
    ), p AS (
      UPDATE portfolios SET cash = cash + ${amount}::numeric
      WHERE workspace_id = ${workspaceId} AND EXISTS (SELECT 1 FROM pos)
      RETURNING cash
    ), tr AS (
      INSERT INTO trades (workspace_id, symbol, side, qty, price, amount, realized_pnl, trader, note, source, executed_at)
      SELECT ${workspaceId}, ${t.symbol}, 'sell', ${qty}::numeric, ${t.price}::numeric, ${amount}::numeric,
        ROUND((${t.price}::numeric - pos.avg_cost) * ${qty}::numeric, 2), ${t.trader}, ${t.note}, ${t.source}, ${at}::timestamptz
      FROM pos
      RETURNING id
    )
    SELECT (SELECT cash::float8 FROM p) AS cash, (SELECT id FROM tr) AS trade_id`;
  if (rows[0]?.trade_id == null) throw new TradeError("You don't hold enough shares to sell that many.");
  return rows[0];
}

/** Market order: fills at the server's latest price, never a price sent by the browser. */
export async function placeOrder(
  workspaceId: string,
  o: { symbol: string; side: "buy" | "sell"; qty?: number; dollars?: number; trader: string; note: string },
) {
  const quote = await getQuote(o.symbol);
  if (!(await isKnownSymbol(o.symbol, quote))) throw new TradeError(`Couldn't find ${o.symbol}. Check the ticker.`);
  let qty = o.qty ?? 0;
  if (o.dollars) qty = Math.floor((o.dollars / quote.price) * 10_000) / 10_000;
  if (!(qty > 0)) throw new TradeError(`That's less than one ten-thousandth of a share at $${quote.price}.`);
  if (o.side === "sell") {
    // "Sell all" from the UI may carry float noise: snap to the exact held quantity.
    const held = (await positionRows(workspaceId)).find((p) => p.symbol === o.symbol)?.qty ?? 0;
    if (Math.abs(held - qty) < 1e-5) qty = held;
  }
  const fill = await applyFill(workspaceId, { ...o, qty, price: quote.price, source: quote.source });
  return { ...fill, qty, price: quote.price, quote };
}

export async function addToWatchlist(workspaceId: string, symbol: string, by: string) {
  await sql()`INSERT INTO watchlist (workspace_id, symbol, added_by) VALUES (${workspaceId}, ${symbol}, ${by}) ON CONFLICT DO NOTHING`;
}

export async function removeFromWatchlist(workspaceId: string, symbol: string) {
  await sql()`DELETE FROM watchlist WHERE workspace_id = ${workspaceId} AND symbol = ${symbol}`;
}

export async function resetPortfolio(workspaceId: string, startingCash: number) {
  const s = sql();
  await s`DELETE FROM trades WHERE workspace_id = ${workspaceId}`;
  await s`DELETE FROM positions WHERE workspace_id = ${workspaceId}`;
  await s`DELETE FROM market_briefings WHERE workspace_id = ${workspaceId}`;
  await s`
    INSERT INTO portfolios (workspace_id, starting_cash, cash, created_at) VALUES (${workspaceId}, ${startingCash}, ${startingCash}, now())
    ON CONFLICT (workspace_id) DO UPDATE SET starting_cash = EXCLUDED.starting_cash, cash = EXCLUDED.cash, created_at = now()`;
}

/* ---------------- Read model ---------------- */

export type PositionView = PositionRow & {
  name: string;
  exchange: string;
  price: number;
  prev_close: number | null;
  market_value: number;
  cost_basis: number;
  unrealized_pnl: number;
  unrealized_pct: number;
  day_pnl: number | null;
  day_pct: number | null;
  weight: number;
  source: Source;
};

export async function portfolioView(workspaceId: string) {
  const [pf, pos, trades, watch, traders, briefing] = await Promise.all([
    portfolioRow(workspaceId),
    positionRows(workspaceId),
    tradeRows(workspaceId, 60),
    sql()<{ symbol: string; added_by: string }>`SELECT symbol, added_by FROM watchlist WHERE workspace_id = ${workspaceId} ORDER BY added_at`,
    sql()<{ trader: string; trades: number; realized: number; volume: number }>`
      SELECT trader, COUNT(*)::int AS trades, COALESCE(SUM(realized_pnl), 0)::float8 AS realized, SUM(amount)::float8 AS volume
      FROM trades WHERE workspace_id = ${workspaceId} AND trader <> '' GROUP BY trader ORDER BY realized DESC, trades DESC`,
    latestBriefing(workspaceId),
  ]);
  if (!pf) return null;
  const open = pos.filter((p) => p.qty > 1e-9);
  const quotes = await getQuotes([...open.map((p) => p.symbol), ...watch.map((w) => w.symbol), "SPY"]);

  let invested = 0;
  let dayPnl = 0;
  let dayKnown = true;
  const positions: PositionView[] = open.map((p) => {
    const q = quotes[p.symbol];
    const mv = p.qty * q.price;
    const cost = p.qty * p.avg_cost;
    const day = q.prev_close != null ? p.qty * (q.price - q.prev_close) : null;
    invested += mv;
    if (day == null) dayKnown = false;
    else dayPnl += day;
    return {
      ...p,
      name: q.name,
      exchange: q.exchange,
      price: q.price,
      prev_close: q.prev_close,
      market_value: round(mv, 2),
      cost_basis: round(cost, 2),
      unrealized_pnl: round(mv - cost, 2),
      unrealized_pct: cost ? round(((mv - cost) / cost) * 100, 2) : 0,
      day_pnl: day == null ? null : round(day, 2),
      day_pct: q.change_pct,
      weight: 0,
      source: q.source,
    };
  });
  const value = pf.cash + invested;
  for (const p of positions) p.weight = value ? round((p.market_value / value) * 100, 2) : 0;
  positions.sort((a, b) => b.market_value - a.market_value);

  const realized = pos.reduce((a, p) => a + p.realized_pnl, 0);
  const sources = new Set(Object.values(quotes).map((q) => q.source));
  return {
    starting_cash: pf.starting_cash,
    cash: round(pf.cash, 2),
    created_at: pf.created_at,
    value: round(value, 2),
    invested: round(invested, 2),
    total_pnl: round(value - pf.starting_cash, 2),
    total_pct: round(((value - pf.starting_cash) / pf.starting_cash) * 100, 2),
    realized_pnl: round(realized, 2),
    day_pnl: dayKnown ? round(dayPnl, 2) : null,
    day_pct: dayKnown && value - dayPnl ? round((dayPnl / (value - dayPnl)) * 100, 2) : null,
    positions,
    trades,
    traders,
    watchlist: watch.map((w) => ({ ...quotes[w.symbol], added_by: w.added_by })),
    benchmark: quotes.SPY,
    market_open: quotes.SPY?.market_open ?? false,
    data_status: sources.has("simulated") ? "simulated" : sources.has("stooq") ? "partial" : "live",
    briefing,
  };
}

/* ---------------- Equity curve vs S&P 500 ---------------- */

const nyDate = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(d);

export async function equityCurve(workspaceId: string, range: Range = "3mo") {
  const pf = await portfolioRow(workspaceId);
  if (!pf) return null;
  const trades = (await tradeRows(workspaceId)).reverse();
  const symbols = [...new Set(trades.map((t) => t.symbol))];
  const daily: Range = range === "1y" || range === "6mo" ? range : "3mo";
  const histories = await Promise.all([...symbols, "SPY"].map((s) => getHistory(s, daily)));
  const closeBy: Record<string, Map<string, number>> = {};
  histories.forEach((h) => (closeBy[h.symbol] = new Map(h.points.map((p) => [nyDate(new Date(p.t * 1000)), p.c]))));

  const start = nyDate(new Date(pf.created_at));
  const windowStart = nyDate(new Date(Date.now() - { "1d": 1, "5d": 5, "1mo": 31, "3mo": 92, "6mo": 183, "1y": 366 }[range] * 86400_000));
  const days = [...closeBy.SPY.keys()].filter((d) => d >= start && d >= windowStart).sort();

  const last: Record<string, number> = {};
  const holdings: Record<string, number> = {};
  let cash = pf.starting_cash;
  let ti = 0;
  const points: { d: string; v: number; b: number | null }[] = [];
  let spy0: number | null = null;
  let v0: number | null = null;
  // Walk every trading day since the portfolio opened, replaying trades in order.
  const allDays = [...closeBy.SPY.keys()].sort();
  for (const d of allDays) {
    for (const s of symbols) {
      const c = closeBy[s].get(d);
      if (c != null) last[s] = c;
    }
    while (ti < trades.length && nyDate(new Date(trades[ti].executed_at)) <= d) {
      const t = trades[ti++];
      const sign = t.side === "buy" ? 1 : -1;
      holdings[t.symbol] = (holdings[t.symbol] ?? 0) + sign * t.qty;
      cash -= sign * t.amount;
      last[t.symbol] ??= t.price;
    }
    if (!days.includes(d)) continue;
    const v = cash + Object.entries(holdings).reduce((a, [s, q]) => a + q * (last[s] ?? 0), 0);
    const spy = closeBy.SPY.get(d) ?? null;
    if (spy0 == null && spy != null) { spy0 = spy; v0 = v; }
    points.push({ d, v: round(v, 2), b: spy != null && spy0 && v0 ? round((v0 * spy) / spy0, 2) : null });
  }
  // Today's live value as the final point.
  const view = await portfolioView(workspaceId);
  const today = nyDate(new Date());
  if (view) {
    const spyNow = view.benchmark?.price ?? null;
    const point = { d: today, v: view.value, b: spyNow && spy0 && v0 ? round((v0 * spyNow) / spy0, 2) : null };
    if (points.at(-1)?.d === today) points[points.length - 1] = point;
    else points.push(point);
  }
  return { range, points, sources: [...new Set(histories.map((h) => h.source))] };
}

/* ---------------- Briefings ---------------- */

export async function latestBriefing(workspaceId: string) {
  const rows = await sql()<{ day: string; pressure: number; condition: string; headline: string; body: string; source: string; created_at: string }>`
    SELECT to_char(day, 'YYYY-MM-DD') AS day, pressure, condition, headline, body, source, created_at
    FROM market_briefings WHERE workspace_id = ${workspaceId} ORDER BY day DESC LIMIT 1`;
  return rows[0] ?? null;
}

export async function saveBriefing(
  workspaceId: string,
  day: string,
  b: { pressure: number; condition: string; headline: string; body: string; source: string },
) {
  await sql()`
    INSERT INTO market_briefings (workspace_id, day, pressure, condition, headline, body, source)
    VALUES (${workspaceId}, ${day}, ${b.pressure}, ${b.condition}, ${b.headline}, ${b.body}, ${b.source})
    ON CONFLICT (workspace_id, day) DO UPDATE SET pressure = EXCLUDED.pressure, condition = EXCLUDED.condition,
      headline = EXCLUDED.headline, body = EXCLUDED.body, source = EXCLUDED.source, created_at = now()`;
}

/* ---------------- Demo desk: real historical prices, real fills ---------------- */

const DEMO_TRADES: { back: number; symbol: string; side: "buy" | "sell"; dollars?: number; fraction?: number; trader: string; note: string }[] = [
  { back: 58, symbol: "SPY", side: "buy", dollars: 25_000, trader: "Sofia", note: "Core index exposure so the desk tracks the market while we build conviction positions." },
  { back: 55, symbol: "NVDA", side: "buy", dollars: 12_000, trader: "Priya", note: "Data-center capex cycle still accelerating. Exit if data-center revenue growth drops below 40% y/y." },
  { back: 52, symbol: "AAPL", side: "buy", dollars: 12_000, trader: "Marcus", note: "Services margin keeps expanding; installed base is the moat. Revisit after next earnings." },
  { back: 44, symbol: "MSFT", side: "buy", dollars: 11_000, trader: "Dev", note: "Azure AI consumption is the growth driver. Invalidated if Azure growth decelerates two quarters in a row." },
  { back: 33, symbol: "AMZN", side: "buy", dollars: 9_000, trader: "Jun", note: "AWS re-acceleration plus retail margin gains." },
  { back: 21, symbol: "NVDA", side: "sell", fraction: 0.35, trader: "Priya", note: "Trim after the run-up: position drifted above our 15% single-name limit." },
  { back: 12, symbol: "GOOGL", side: "buy", dollars: 7_000, trader: "Ana", note: "Cheapest megacap on earnings; search share fears look overdone." },
  { back: 4, symbol: "TSLA", side: "buy", dollars: 4_000, trader: "Marcus", note: "Speculative, small size on purpose: autonomy catalyst. Hard stop at −15%." },
];

export async function seedDemoDesk(workspaceId: string) {
  const s = sql();
  const symbols = [...new Set(DEMO_TRADES.map((t) => t.symbol))];
  const hist = Object.fromEntries((await Promise.all(symbols.map((sym) => getHistory(sym, "3mo")))).map((h) => [h.symbol, h]));
  const spine = hist.SPY.points;
  const firstIdx = Math.max(0, spine.length - 1 - Math.max(...DEMO_TRADES.map((t) => t.back)));
  // Open the account the trading day before the first trade.
  await s`UPDATE portfolios SET created_at = ${new Date((spine[Math.max(0, firstIdx - 1)].t) * 1000).toISOString()}
    WHERE workspace_id = ${workspaceId}`;

  const closeOn = (pts: Point[], t: number) => {
    let best = pts[0];
    for (const p of pts) if (p.t <= t + 43200) best = p;
    return best.c;
  };
  const held: Record<string, number> = {};
  for (const tr of DEMO_TRADES) {
    const day = spine[Math.max(0, spine.length - 1 - tr.back)];
    const h = hist[tr.symbol];
    const price = closeOn(h.points, day.t);
    let qty = tr.dollars ? Math.floor(tr.dollars / price) : Math.floor((held[tr.symbol] ?? 0) * (tr.fraction ?? 0));
    if (tr.side === "buy" && qty < 1) qty = round(tr.dollars! / price, 4);
    if (!(qty > 0)) continue;
    // Fill at that day's real close, stamped mid-session New York time.
    const at = new Date(day.t * 1000);
    at.setUTCHours(15, 30 + (tr.back % 20), 0, 0);
    await applyFill(workspaceId, { symbol: tr.symbol, side: tr.side, qty, price, trader: tr.trader, note: tr.note, source: h.source, at: at.toISOString() });
    held[tr.symbol] = (held[tr.symbol] ?? 0) + (tr.side === "buy" ? qty : -qty);
  }
  for (const [sym, by] of [["META", "Jun"], ["AMD", "Priya"], ["QQQ", "Sofia"], ["NFLX", "Marcus"]]) {
    await addToWatchlist(workspaceId, sym, by);
  }
}

export type { Quote };
