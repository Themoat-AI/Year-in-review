// Market data for the trading desk: real (delayed) prices, cached in Netlify Database.
// Sources, in order: Yahoo Finance chart API → Stooq → a clearly labelled simulation (never silent).
import { sql } from "./db.mts";

const YAHOO = process.env.YAHOO_FINANCE_BASE || "https://query1.finance.yahoo.com";
const STOOQ = process.env.STOOQ_BASE || "https://stooq.com";
const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

export type Source = "yahoo" | "stooq" | "simulated";

export type Quote = {
  symbol: string;
  name: string;
  price: number;
  prev_close: number | null;
  change: number | null;
  change_pct: number | null;
  currency: string;
  exchange: string;
  market_time: string | null;
  market_open: boolean;
  source: Source;
};

export type Point = { t: number; c: number }; // epoch seconds, close
export type History = { symbol: string; range: Range; points: Point[]; prev_close: number | null; source: Source };

export const RANGES = ["1d", "5d", "1mo", "3mo", "6mo", "1y"] as const;
export type Range = (typeof RANGES)[number];
const INTERVAL: Record<Range, string> = { "1d": "5m", "5d": "30m", "1mo": "1d", "3mo": "1d", "6mo": "1d", "1y": "1d" };
const HISTORY_TTL: Record<Range, number> = { "1d": 120, "5d": 600, "1mo": 3600 * 3, "3mo": 3600 * 6, "6mo": 3600 * 6, "1y": 3600 * 12 };
const QUOTE_TTL = 60;

export function normalizeSymbol(input: unknown): string | null {
  const s = String(input ?? "").trim().toUpperCase();
  return /^[A-Z0-9][A-Z0-9.\-^=]{0,11}$/.test(s) ? s : null;
}

let ready: Promise<void> | null = null;
export function ensureMarketSchema(): Promise<void> {
  ready ??= (async () => {
    const s = sql();
    await s`CREATE TABLE IF NOT EXISTS market_quotes (
      symbol TEXT PRIMARY KEY,
      data JSONB NOT NULL,
      fetched_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`;
    await s`CREATE TABLE IF NOT EXISTS market_history (
      symbol TEXT NOT NULL,
      range TEXT NOT NULL,
      data JSONB NOT NULL,
      fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (symbol, range)
    )`;
  })().catch((err) => {
    ready = null;
    throw err;
  });
  return ready;
}

/* ---------------- Market clock ---------------- */

/** US regular session, Mon–Fri 9:30–16:00 New York time (exchange holidays not modelled). */
export function usMarketOpen(now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  if (parts.weekday === "Sat" || parts.weekday === "Sun") return false;
  const mins = (Number(parts.hour) % 24) * 60 + Number(parts.minute);
  return mins >= 570 && mins < 960;
}

/* ---------------- Fetch helpers ---------------- */

async function getJSON(url: string, timeoutMs = 6000) {
  const res = await fetch(url, { headers: { "user-agent": UA, accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`${new URL(url).host} ${res.status}`);
  return res.json();
}

async function getText(url: string, timeoutMs = 6000) {
  const res = await fetch(url, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`${new URL(url).host} ${res.status}`);
  return res.text();
}

type YahooChart = {
  meta: Record<string, any>;
  timestamp?: number[];
  indicators?: { quote?: { close?: (number | null)[] }[] };
};

async function yahooChart(symbol: string, range: Range): Promise<YahooChart> {
  const url = `${YAHOO}/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=${INTERVAL[range]}&includePrePost=false`;
  const data = await getJSON(url);
  const result = data?.chart?.result?.[0];
  if (!result?.meta?.regularMarketPrice) throw new Error(data?.chart?.error?.description || "no data");
  return result;
}

function chartPoints(c: YahooChart): Point[] {
  const ts = c.timestamp ?? [];
  const closes = c.indicators?.quote?.[0]?.close ?? [];
  const out: Point[] = [];
  ts.forEach((t, i) => {
    const v = closes[i];
    if (typeof v === "number" && Number.isFinite(v)) out.push({ t, c: round(v) });
  });
  return out;
}

function quoteFromYahoo(symbol: string, c: YahooChart): Quote {
  const m = c.meta;
  const price = Number(m.regularMarketPrice);
  const prev = Number(m.previousClose ?? m.chartPreviousClose);
  const hasPrev = Number.isFinite(prev) && prev > 0;
  const reg = m.currentTradingPeriod?.regular;
  const nowS = Date.now() / 1000;
  return {
    symbol,
    name: String(m.longName || m.shortName || symbol),
    price: round(price),
    prev_close: hasPrev ? round(prev) : null,
    change: hasPrev ? round(price - prev) : null,
    change_pct: hasPrev ? round(((price - prev) / prev) * 100, 2) : null,
    currency: String(m.currency || "USD"),
    exchange: String(m.fullExchangeName || m.exchangeName || ""),
    market_time: m.regularMarketTime ? new Date(m.regularMarketTime * 1000).toISOString() : null,
    market_open: reg ? nowS >= reg.start && nowS < reg.end : usMarketOpen(),
    source: "yahoo",
  };
}

function parseCSV(text: string) {
  const [head, ...rows] = text.trim().split(/\r?\n/);
  const cols = head.split(",").map((h) => h.trim().toLowerCase());
  return rows.map((r) => Object.fromEntries(r.split(",").map((v, i) => [cols[i], v.trim()])));
}

const stooqSymbol = (s: string) => (s.includes(".") ? s.toLowerCase() : `${s.toLowerCase()}.us`);

async function stooqQuote(symbol: string): Promise<Quote> {
  const rows = parseCSV(await getText(`${STOOQ}/q/l/?s=${stooqSymbol(symbol)}&f=sd2t2ohlcvn&h&e=csv`));
  const r = rows[0];
  const price = Number(r?.close);
  if (!r || !Number.isFinite(price) || price <= 0) throw new Error("stooq: no data");
  return {
    symbol,
    name: r.name && r.name !== "N/D" ? r.name : symbol,
    price: round(price),
    prev_close: null,
    change: null,
    change_pct: null,
    currency: "USD",
    exchange: "",
    market_time: r.date && r.date !== "N/D" ? new Date(`${r.date}T${r.time || "16:00:00"}Z`).toISOString() : null,
    market_open: usMarketOpen(),
    source: "stooq",
  };
}

async function stooqDaily(symbol: string, range: Range): Promise<Point[]> {
  const days = { "1d": 5, "5d": 10, "1mo": 35, "3mo": 95, "6mo": 185, "1y": 370 }[range];
  const fmt = (d: Date) => d.toISOString().slice(0, 10).replace(/-/g, "");
  const from = new Date(Date.now() - days * 86400_000);
  const rows = parseCSV(await getText(`${STOOQ}/q/d/l/?s=${stooqSymbol(symbol)}&i=d&d1=${fmt(from)}&d2=${fmt(new Date())}`));
  const pts = rows
    .map((r) => ({ t: Math.floor(Date.parse(`${r.date}T21:00:00Z`) / 1000), c: round(Number(r.close)) }))
    .filter((p) => Number.isFinite(p.t) && p.c > 0);
  if (pts.length < 2) throw new Error("stooq: no history");
  return pts;
}

/* ---------------- Simulation (last resort, always labelled) ---------------- */

function hash(s: string) {
  let h = 2166136261;
  for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}

function simulatedSeries(symbol: string, range: Range): Point[] {
  const base = 20 + (hash(symbol) % 480);
  const daily = range === "1d" || range === "5d" ? false : true;
  const n = { "1d": 78, "5d": 65, "1mo": 22, "3mo": 64, "6mo": 126, "1y": 252 }[range];
  const step = daily ? 86400 : range === "1d" ? 300 : 1800;
  const end = Math.floor(Date.now() / 1000 / step) * step;
  let seed = hash(symbol + "walk");
  const rand = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32);
  // Walk backwards from a stable "today" so ranges agree with each other.
  const pts: Point[] = [];
  let p = base;
  for (let i = 0; i < n; i++) {
    pts.push({ t: end - i * step, c: round(p) });
    p = p / (1 + (rand() - 0.5) * (daily ? 0.035 : 0.006));
  }
  return pts.reverse();
}

function simulatedQuote(symbol: string): Quote {
  const pts = simulatedSeries(symbol, "1mo");
  const price = pts[pts.length - 1].c;
  const prev = pts[pts.length - 2].c;
  return {
    symbol,
    name: symbol,
    price,
    prev_close: prev,
    change: round(price - prev),
    change_pct: round(((price - prev) / prev) * 100, 2),
    currency: "USD",
    exchange: "Simulated",
    market_time: new Date().toISOString(),
    market_open: usMarketOpen(),
    source: "simulated",
  };
}

/* ---------------- Public API (cached) ---------------- */

export async function getQuote(symbol: string, { fresh = false } = {}): Promise<Quote> {
  await ensureMarketSchema();
  const s = sql();
  if (!fresh) {
    const cached = await s<{ data: Quote }>`
      SELECT data FROM market_quotes WHERE symbol = ${symbol} AND fetched_at > now() - make_interval(secs => ${QUOTE_TTL})`;
    if (cached[0]) return cached[0].data;
  }
  let quote: Quote;
  try {
    const chart = await yahooChart(symbol, "1d");
    quote = quoteFromYahoo(symbol, chart);
    // The 1D chart came for free: cache it too.
    await saveHistory({ symbol, range: "1d", points: chartPoints(chart), prev_close: quote.prev_close, source: "yahoo" });
  } catch (yErr) {
    try {
      quote = await stooqQuote(symbol);
    } catch (sErr) {
      console.warn(`market data unavailable for ${symbol}:`, String(yErr), "|", String(sErr));
      // A stale real quote beats a simulated one.
      const stale = await s<{ data: Quote }>`SELECT data FROM market_quotes WHERE symbol = ${symbol}`;
      if (stale[0] && stale[0].data.source !== "simulated") return stale[0].data;
      quote = simulatedQuote(symbol);
    }
  }
  await s`
    INSERT INTO market_quotes (symbol, data, fetched_at) VALUES (${symbol}, ${JSON.stringify(quote)}::jsonb, now())
    ON CONFLICT (symbol) DO UPDATE SET data = EXCLUDED.data, fetched_at = now()`;
  return quote;
}

export async function getQuotes(symbols: string[]): Promise<Record<string, Quote>> {
  const unique = [...new Set(symbols)];
  const out: Record<string, Quote> = {};
  // Small concurrency limit keeps us polite to the data source.
  for (let i = 0; i < unique.length; i += 6) {
    const batch = unique.slice(i, i + 6);
    const quotes = await Promise.all(batch.map((sym) => getQuote(sym)));
    batch.forEach((sym, k) => (out[sym] = quotes[k]));
  }
  return out;
}

async function saveHistory(h: History) {
  if (!h.points.length) return;
  await sql()`
    INSERT INTO market_history (symbol, range, data, fetched_at) VALUES (${h.symbol}, ${h.range}, ${JSON.stringify(h)}::jsonb, now())
    ON CONFLICT (symbol, range) DO UPDATE SET data = EXCLUDED.data, fetched_at = now()`;
}

export async function getHistory(symbol: string, range: Range): Promise<History> {
  await ensureMarketSchema();
  const s = sql();
  const cached = await s<{ data: History }>`
    SELECT data FROM market_history WHERE symbol = ${symbol} AND range = ${range}
      AND fetched_at > now() - make_interval(secs => ${HISTORY_TTL[range]})`;
  if (cached[0]) return cached[0].data;
  let h: History;
  try {
    const chart = await yahooChart(symbol, range);
    const points = chartPoints(chart);
    if (points.length < 2) throw new Error("too few points");
    h = { symbol, range, points, prev_close: Number(chart.meta.chartPreviousClose) || null, source: "yahoo" };
  } catch (yErr) {
    try {
      if (range === "1d") throw new Error("stooq has no intraday");
      const points = await stooqDaily(symbol, range);
      h = { symbol, range, points, prev_close: points[0].c, source: "stooq" };
    } catch {
      const stale = await s<{ data: History }>`SELECT data FROM market_history WHERE symbol = ${symbol} AND range = ${range}`;
      if (stale[0] && stale[0].data.source !== "simulated") return stale[0].data;
      console.warn(`history unavailable for ${symbol} ${range}:`, String(yErr));
      const points = simulatedSeries(symbol, range);
      h = { symbol, range, points, prev_close: points[0].c, source: "simulated" };
    }
  }
  await saveHistory(h);
  return h;
}

export type SearchHit = { symbol: string; name: string; exchange: string; type: string };

// Offline fallback so search always answers, even if the search API is down.
const POPULAR: [string, string][] = [
  ["AAPL", "Apple Inc."], ["MSFT", "Microsoft Corporation"], ["NVDA", "NVIDIA Corporation"], ["AMZN", "Amazon.com, Inc."],
  ["GOOGL", "Alphabet Inc. (Class A)"], ["META", "Meta Platforms, Inc."], ["TSLA", "Tesla, Inc."], ["BRK-B", "Berkshire Hathaway Inc. (Class B)"],
  ["AVGO", "Broadcom Inc."], ["JPM", "JPMorgan Chase & Co."], ["V", "Visa Inc."], ["MA", "Mastercard Incorporated"],
  ["UNH", "UnitedHealth Group Incorporated"], ["XOM", "Exxon Mobil Corporation"], ["JNJ", "Johnson & Johnson"], ["WMT", "Walmart Inc."],
  ["PG", "The Procter & Gamble Company"], ["HD", "The Home Depot, Inc."], ["COST", "Costco Wholesale Corporation"], ["NFLX", "Netflix, Inc."],
  ["AMD", "Advanced Micro Devices, Inc."], ["CRM", "Salesforce, Inc."], ["ORCL", "Oracle Corporation"], ["ADBE", "Adobe Inc."],
  ["INTC", "Intel Corporation"], ["KO", "The Coca-Cola Company"], ["PEP", "PepsiCo, Inc."], ["DIS", "The Walt Disney Company"],
  ["NKE", "NIKE, Inc."], ["BA", "The Boeing Company"], ["UBER", "Uber Technologies, Inc."], ["SHOP", "Shopify Inc."],
  ["PLTR", "Palantir Technologies Inc."], ["COIN", "Coinbase Global, Inc."], ["SPY", "SPDR S&P 500 ETF Trust"], ["QQQ", "Invesco QQQ Trust"],
  ["VTI", "Vanguard Total Stock Market ETF"], ["IWM", "iShares Russell 2000 ETF"], ["DIA", "SPDR Dow Jones Industrial Average ETF"],
  ["GLD", "SPDR Gold Shares"], ["TLT", "iShares 20+ Year Treasury Bond ETF"], ["ARKK", "ARK Innovation ETF"],
];

export async function searchSymbols(q: string): Promise<SearchHit[]> {
  const query = q.trim().slice(0, 40);
  if (!query) return [];
  try {
    const data = await getJSON(`${YAHOO}/v1/finance/search?q=${encodeURIComponent(query)}&quotesCount=8&newsCount=0&listsCount=0`, 4000);
    const hits: SearchHit[] = (data?.quotes ?? [])
      .filter((x: any) => x.symbol && ["EQUITY", "ETF", "INDEX", "MUTUALFUND"].includes(x.quoteType))
      .map((x: any) => ({ symbol: String(x.symbol), name: String(x.longname || x.shortname || x.symbol), exchange: String(x.exchDisp || x.exchange || ""), type: String(x.typeDisp || x.quoteType || "") }));
    if (hits.length) return hits.slice(0, 8);
  } catch { /* fall through */ }
  const needle = query.toLowerCase();
  return POPULAR.filter(([s, n]) => s.toLowerCase().startsWith(needle) || n.toLowerCase().includes(needle))
    .slice(0, 8)
    .map(([symbol, name]) => ({ symbol, name, exchange: "", type: symbol.length <= 4 && /ETF|Trust|Shares/.test(name) ? "ETF" : "Equity" }));
}

/** True for real tickers. A simulated quote only counts if the symbol shows up in search. */
export async function isKnownSymbol(symbol: string, quote: Quote) {
  if (quote.source !== "simulated") return true;
  return (await searchSymbols(symbol)).some((h) => h.symbol === symbol);
}

/** Broad index funds diversify by design, so single-name limits don't apply to them. */
export const BROAD_ETFS = new Set(["SPY", "VOO", "IVV", "VTI", "QQQ", "QQQM", "IWM", "DIA", "VT", "VXUS", "VEA", "VWO", "SCHB", "ITOT", "RSP"]);

export function round(n: number, dp = 4) {
  const f = 10 ** dp;
  return Math.round(n * f) / f;
}
