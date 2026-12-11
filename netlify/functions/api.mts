import type { Config, Context } from "@netlify/functions";
import {
  checkinsForDay,
  climate,
  createWorkspace,
  energyHistory,
  ensureSchema,
  getForecast,
  getWorkspace,
  globalPulse,
  saveForecast,
  upsertCheckin,
} from "../lib/db.mts";
import { seedDemo } from "../lib/demo.mts";
import { buildPrompt, heuristicMeta, offlineForecast, parseMeta, streamClaude, streamForecast } from "../lib/forecast.mts";
import { ensureMarketSchema, getHistory, getQuote, isKnownSymbol, normalizeSymbol, RANGES, searchSymbols, type Range } from "../lib/market.mts";
import {
  addToWatchlist,
  ensurePortfolio,
  ensureTradingSchema,
  equityCurve,
  placeOrder,
  portfolioView,
  removeFromWatchlist,
  resetPortfolio,
  saveBriefing,
  seedDemoDesk,
  TradeError,
} from "../lib/trading.mts";
import { BRIEFING_SYSTEM, briefingPrompt, offlineBriefing, offlinePrecheck, PRECHECK_SYSTEM, precheckPrompt } from "../lib/desk-ai.mts";

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

const fail = (message: string, status = 400) => json({ error: message }, status);

function dayParam(url: URL) {
  const d = url.searchParams.get("day") ?? "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d))) return d;
  return new Date().toISOString().slice(0, 10);
}

function newId(prefix: string) {
  const alphabet = "abcdefghijkmnpqrstuvwxyz23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return prefix + "-" + Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

function slugify(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24) || "team";
}

const clean = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);

// One AI call per team per kind every few seconds: protects the gateway from double-clicks and loops.
const lastAI = new Map<string, number>();
function throttled(key: string, ms = 6000) {
  const now = Date.now();
  if (now - (lastAI.get(key) ?? 0) < ms) return true;
  lastAI.set(key, now);
  return false;
}

const encoder = new TextEncoder();
const ndjsonHeaders = { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" };

/**
 * Streams AI text as NDJSON ({type:"delta"|"notice"|"done"|"error"}). If the gateway fails before
 * anything useful arrived, streams the offline text instead, then calls onDone with the final text.
 */
function aiStream(
  gen: () => AsyncGenerator<string>,
  offline: () => string,
  onDone: (text: string, source: string) => Promise<unknown>,
) {
  return new Response(
    new ReadableStream({
      async start(controller) {
        const send = (obj: unknown) => controller.enqueue(encoder.encode(JSON.stringify(obj) + "\n"));
        let full = "";
        let source = "ai";
        try {
          for await (const text of gen()) {
            full += text;
            send({ type: "delta", text });
          }
        } catch (err) {
          console.error("AI Gateway call failed:", err);
          if (full.trim().length < 40) {
            source = "offline";
            full = offline();
            send({ type: "notice", text: "The AI analyst is busy, so this is the built-in backup. Try again in a minute." });
            for (const chunk of full.match(/[\s\S]{1,24}/g) ?? []) {
              send({ type: "delta", text: chunk });
              await new Promise((r) => setTimeout(r, 10));
            }
          } else source = "ai-partial";
        }
        try {
          send({ type: "done", result: await onDone(full, source) });
        } catch (err) {
          console.error(err);
          send({ type: "error", error: "The result was written but couldn't be saved." });
        }
        controller.close();
      },
    }),
    { headers: ndjsonHeaders },
  );
}

export default async (req: Request, context: Context) => {
  const url = new URL(req.url);
  const parts = url.pathname.replace(/^\/api\/?/, "").split("/").filter(Boolean);
  try {
    await ensureSchema();
    await Promise.all([ensureMarketSchema(), ensureTradingSchema()]);

    // GET /api/pulse — live stats across every team on Barometer
    if (parts[0] === "pulse" && req.method === "GET") {
      return json(await globalPulse(dayParam(url)));
    }

    // POST /api/demo — a fresh, private copy of the demo team for every visitor
    if (parts[0] === "demo" && req.method === "POST") {
      const id = newId("demo");
      await seedDemo(id, dayParam(url));
      return json({ id });
    }

    // GET /api/market/search?q= — symbol lookup
    if (parts[0] === "market" && parts[1] === "search" && req.method === "GET") {
      return json({ results: await searchSymbols(url.searchParams.get("q") ?? "") });
    }

    // GET /api/market/quote/:symbol?range=1mo — quote + chart
    if (parts[0] === "market" && parts[1] === "quote" && parts[2] && req.method === "GET") {
      const symbol = normalizeSymbol(decodeURIComponent(parts[2]));
      if (!symbol) return fail("That doesn't look like a ticker symbol.");
      const range = (RANGES as readonly string[]).includes(url.searchParams.get("range") ?? "") ? (url.searchParams.get("range") as Range) : "1mo";
      const [quote, history] = await Promise.all([getQuote(symbol), getHistory(symbol, range)]);
      if (!(await isKnownSymbol(symbol, quote))) return fail(`Couldn't find ${symbol}. Check the ticker.`, 404);
      return json({ quote, history });
    }

    // POST /api/workspaces — create a team
    if (parts[0] === "workspaces" && parts.length === 1 && req.method === "POST") {
      const body = await req.json().catch(() => ({}));
      const name = clean(body.name, 60);
      if (!name) return fail("Give your team a name.");
      const id = newId(slugify(name));
      await createWorkspace(id, name);
      return json({ id });
    }

    if (parts[0] === "workspaces" && parts[1]) {
      const ws = await getWorkspace(parts[1]);
      if (!ws) return fail("That team doesn't exist (yet).", 404);
      const day = dayParam(url);

      // GET /api/workspaces/:id — everything the board needs
      if (parts.length === 2 && req.method === "GET") {
        const [checkins, forecast, days, history] = await Promise.all([
          checkinsForDay(ws.id, day),
          getForecast(ws.id, day),
          climate(ws.id, day),
          energyHistory(ws.id, day, 10),
        ]);
        // Each person's energy over their last few check-ins, for the trend sparklines.
        const trends: Record<string, number[]> = {};
        for (const h of history) (trends[h.author] ??= []).push(h.energy);
        for (const k of Object.keys(trends)) trends[k] = trends[k].slice(-6);
        return json({ workspace: ws, day, checkins, forecast, climate: days, trends });
      }

      // GET /api/workspaces/:id/forecast?day=… — a past day's report
      if (parts[2] === "forecast" && req.method === "GET") {
        return json({ forecast: await getForecast(ws.id, day), checkins: await checkinsForDay(ws.id, day) });
      }

      // POST /api/workspaces/:id/checkins
      if (parts[2] === "checkins" && req.method === "POST") {
        const body = await req.json().catch(() => ({}));
        const author = clean(body.author, 40);
        const energy = Math.round(Number(body.energy));
        if (!author) return fail("Who's checking in?");
        if (!(energy >= 1 && energy <= 5)) return fail("Energy must be 1–5.");
        const checkin = await upsertCheckin(ws.id, day, {
          author,
          energy,
          yesterday: clean(body.yesterday, 600),
          today: clean(body.today, 600),
          blockers: clean(body.blockers, 600),
        });
        return json({ checkin }, 201);
      }

      // ---------- Trading desk ----------
      if (parts[2] === "trading") {
        // First visit opens the account; demo teams get a desk built from real historical prices.
        if (await ensurePortfolio(ws.id)) {
          if (ws.is_demo) await seedDemoDesk(ws.id);
        }

        // GET /api/workspaces/:id/trading — portfolio, positions, blotter, watchlist, latest briefing
        if (!parts[3] && req.method === "GET") return json(await portfolioView(ws.id));

        // GET /api/workspaces/:id/trading/equity?range=3mo — equity curve vs S&P 500
        if (parts[3] === "equity" && req.method === "GET") {
          const r = url.searchParams.get("range");
          const range: Range = r === "1mo" || r === "6mo" || r === "1y" ? r : "3mo";
          return json(await equityCurve(ws.id, range));
        }

        // POST /api/workspaces/:id/trading/orders — market order at the server's latest price
        if (parts[3] === "orders" && req.method === "POST") {
          const body = await req.json().catch(() => ({}));
          const symbol = normalizeSymbol(body.symbol);
          const side = body.side === "sell" ? "sell" : body.side === "buy" ? "buy" : null;
          const qty = body.qty != null && body.qty !== "" ? Number(body.qty) : undefined;
          const dollars = body.dollars != null && body.dollars !== "" ? Number(body.dollars) : undefined;
          if (!symbol) return fail("Pick a ticker first.");
          if (!side) return fail("Choose buy or sell.");
          if (qty != null && !(qty > 0 && qty <= 1e7)) return fail("Enter a share quantity above zero.");
          if (dollars != null && !(dollars > 0 && dollars <= 1e9)) return fail("Enter a dollar amount above zero.");
          if (qty == null && dollars == null) return fail("Enter shares or a dollar amount.");
          try {
            const fill = await placeOrder(ws.id, {
              symbol, side, qty, dollars,
              trader: clean(body.trader, 40),
              note: clean(body.note, 400),
            });
            return json({ fill }, 201);
          } catch (err) {
            if (err instanceof TradeError) return fail(err.message, 409);
            throw err;
          }
        }

        // POST /api/workspaces/:id/trading/precheck — streamed AI risk check before an order
        if (parts[3] === "precheck" && req.method === "POST") {
          const body = await req.json().catch(() => ({}));
          const symbol = normalizeSymbol(body.symbol);
          const side = body.side === "sell" ? "sell" : "buy";
          if (!symbol) return fail("Pick a ticker first.");
          if (throttled(`pre:${ws.id}`, 3000)) return fail("One check at a time, please.", 429);
          const [view, quote] = await Promise.all([portfolioView(ws.id), getQuote(symbol)]);
          if (!(await isKnownSymbol(symbol, quote))) return fail(`Couldn't find ${symbol}. Check the ticker.`, 404);
          let qty = Number(body.qty) || 0;
          if (!qty && Number(body.dollars) > 0) qty = Math.floor((Number(body.dollars) / quote.price) * 10_000) / 10_000;
          if (!(qty > 0)) return fail("Enter an order size first.");
          const order = { symbol, name: quote.name, side, qty, price: quote.price, note: clean(body.note, 400), trader: clean(body.trader, 40) };
          return aiStream(
            () => streamClaude(PRECHECK_SYSTEM, precheckPrompt(view!, order), req.signal, 1500),
            () => offlinePrecheck(view!, order),
            async (text, source) => ({ text, source }),
          );
        }

        // POST /api/workspaces/:id/trading/briefing — streamed AI desk briefing, saved per day
        if (parts[3] === "briefing" && req.method === "POST") {
          if (throttled(`brief:${ws.id}`)) return fail("A briefing is already being written.", 429);
          const view = await portfolioView(ws.id);
          if (!view) return fail("No portfolio yet.", 404);
          const day = dayParam(url);
          return aiStream(
            () => streamClaude(BRIEFING_SYSTEM, briefingPrompt(ws.name, view), req.signal, 3000),
            () => offlineBriefing(view),
            async (text, source) => {
              const { body, meta } = parseMeta(text);
              const fallbackPressure = Math.round(Math.min(95, Math.max(5, 45 - (view.day_pct ?? 0) * 12 + Math.max(0, ...view.positions.map((p) => p.weight - 15)) * 2)));
              const m = meta ?? { pressure: fallbackPressure, condition: fallbackPressure > 75 ? "storm" : fallbackPressure > 58 ? "rain" : fallbackPressure > 42 ? "cloudy" : fallbackPressure > 25 ? "partly" : "sunny", headline: (body.match(/^##\s+(.+)$/m)?.[1] ?? "Desk briefing").slice(0, 140) };
              const briefing = { ...m, body, source };
              await saveBriefing(ws.id, day, briefing);
              return { ...briefing, day, created_at: new Date().toISOString() };
            },
          );
        }

        // POST /api/workspaces/:id/trading/watchlist {symbol}; DELETE …/watchlist/:symbol
        if (parts[3] === "watchlist") {
          if (req.method === "POST") {
            const body = await req.json().catch(() => ({}));
            const symbol = normalizeSymbol(body.symbol);
            if (!symbol) return fail("That doesn't look like a ticker symbol.");
            const q = await getQuote(symbol);
            if (!(await isKnownSymbol(symbol, q))) return fail(`Couldn't find ${symbol}. Check the ticker.`, 404);
            await addToWatchlist(ws.id, symbol, clean(body.by, 40));
            return json({ ok: true, quote: q }, 201);
          }
          if (req.method === "DELETE" && parts[4]) {
            const symbol = normalizeSymbol(decodeURIComponent(parts[4]));
            if (symbol) await removeFromWatchlist(ws.id, symbol);
            return json({ ok: true });
          }
        }

        // POST /api/workspaces/:id/trading/reset {starting_cash}
        if (parts[3] === "reset" && req.method === "POST") {
          const body = await req.json().catch(() => ({}));
          const cash = Math.round(Number(body.starting_cash ?? 100_000));
          if (!(cash >= 1000 && cash <= 100_000_000)) return fail("Starting cash must be between $1,000 and $100,000,000.");
          await resetPortfolio(ws.id, cash);
          return json(await portfolioView(ws.id));
        }
      }

      // POST /api/workspaces/:id/forecast — streamed NDJSON: {type:"delta"|"done"|"error"}
      if (parts[2] === "forecast" && req.method === "POST") {
        const today = await checkinsForDay(ws.id, day);
        if (today.length === 0) return fail("No check-ins yet today — the forecaster needs at least one.");
        const history = await energyHistory(ws.id, day);
        const roster = [...new Set([...history.map((h) => h.author), ...today.map((c) => c.author)])];
        const prompt = buildPrompt(ws.name, day, today, history);
        const encoder = new TextEncoder();

        const stream = new ReadableStream({
          async start(controller) {
            const send = (obj: unknown) => controller.enqueue(encoder.encode(JSON.stringify(obj) + "\n"));
            let full = "";
            let source = "ai";
            try {
              for await (const text of streamForecast(prompt, req.signal)) {
                full += text;
                send({ type: "delta", text });
              }
            } catch (err) {
              console.error("AI Gateway forecast failed:", err);
              if (full.trim().length < 40) {
                // Nothing useful streamed: fall back to the offline forecaster, streamed in small pieces.
                source = "offline";
                full = offlineForecast(today, roster);
                send({ type: "notice", text: "The AI forecaster is busy, so this is the backup forecast. Try again in a minute." });
                for (const chunk of full.match(/[\s\S]{1,24}/g) ?? []) {
                  send({ type: "delta", text: chunk });
                  await new Promise((r) => setTimeout(r, 12));
                }
              } else {
                source = "ai-partial";
              }
            }
            const { body, meta } = parseMeta(full);
            const finalMeta = meta ?? heuristicMeta(today, body);
            try {
              await saveForecast(ws.id, day, { ...finalMeta, body, source });
              send({ type: "done", forecast: { day, ...finalMeta, body, source } });
            } catch (err) {
              console.error("saving forecast failed:", err);
              send({ type: "error", error: "The forecast was written but couldn't be saved." });
            }
            controller.close();
          },
        });
        return new Response(stream, {
          headers: {
            "content-type": "application/x-ndjson; charset=utf-8",
            "cache-control": "no-store",
            "x-accel-buffering": "no",
          },
        });
      }
    }

    return fail("Not found", 404);
  } catch (err) {
    console.error(err);
    return fail("Something went wrong on our side. Please retry.", 500);
  }
};

export const config: Config = {
  path: "/api/*",
};
