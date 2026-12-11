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
import { adjustItem, createItem, deleteItem, ensureStockSchema, listStock, seedStock, updateItem } from "../lib/stock.mts";
import { buildPrompt, heuristicMeta, offlineForecast, parseMeta, streamForecast } from "../lib/forecast.mts";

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

// Postgres unique_violation; the query library wraps the driver error in `cause`.
const isUniqueViolation = (err: unknown): boolean => {
  for (let e = err as { code?: string; cause?: unknown } | undefined; e && typeof e === "object"; e = e.cause as typeof e) {
    if (e.code === "23505") return true;
  }
  return false;
};

/** Validates the editable fields of a stock item; returns an error message on bad input. */
function readItem(body: Record<string, unknown>) {
  const name = clean(body.name, 80);
  const sku = clean(body.sku, 40).toUpperCase();
  const reorder_point = Math.round(Number(body.reorder_point ?? 0));
  if (!name) return "Give the item a name.";
  if (!sku) return "Give the item a SKU.";
  if (!(reorder_point >= 0 && reorder_point <= 1_000_000)) return "Reorder point must be 0 or more.";
  return {
    name,
    sku,
    reorder_point,
    category: clean(body.category, 40),
    location: clean(body.location, 40),
    unit: clean(body.unit, 12) || "pcs",
  };
}

export default async (req: Request, context: Context) => {
  const url = new URL(req.url);
  const parts = url.pathname.replace(/^\/api\/?/, "").split("/").filter(Boolean);
  try {
    await ensureSchema();
    await ensureStockSchema();

    // GET /api/pulse — live stats across every team on Barometer
    if (parts[0] === "pulse" && req.method === "GET") {
      return json(await globalPulse(dayParam(url)));
    }

    // POST /api/demo — a fresh, private copy of the demo team for every visitor
    if (parts[0] === "demo" && req.method === "POST") {
      const id = newId("demo");
      await seedDemo(id, dayParam(url));
      await seedStock(id);
      return json({ id });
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
        const [checkins, forecast, days] = await Promise.all([
          checkinsForDay(ws.id, day),
          getForecast(ws.id, day),
          climate(ws.id, day),
        ]);
        return json({ workspace: ws, day, checkins, forecast, climate: days });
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

      // Stock management
      if (parts[2] === "stock") {
        const itemId = parts[3] ? Number(parts[3]) : null;
        if (parts[3] && !Number.isInteger(itemId)) return fail("Unknown item.", 404);

        // GET /api/workspaces/:id/stock
        if (!itemId && req.method === "GET") return json(await listStock(ws.id));

        // POST /api/workspaces/:id/stock — add an item
        if (!itemId && req.method === "POST") {
          const body = await req.json().catch(() => ({}));
          const item = readItem(body);
          if (typeof item === "string") return fail(item);
          const quantity = Math.round(Number(body.quantity ?? 0));
          if (!(quantity >= 0 && quantity <= 1_000_000)) return fail("Quantity must be 0 or more.");
          try {
            return json({ item: await createItem(ws.id, { ...item, quantity }, clean(body.author, 40)) }, 201);
          } catch (err) {
            if (isUniqueViolation(err)) return fail(`SKU "${item.sku}" is already in use.`, 409);
            throw err;
          }
        }

        // PATCH /api/workspaces/:id/stock/:itemId — edit details
        if (itemId && req.method === "PATCH") {
          const body = await req.json().catch(() => ({}));
          const item = readItem(body);
          if (typeof item === "string") return fail(item);
          try {
            const updated = await updateItem(ws.id, itemId, item);
            return updated ? json({ item: updated }) : fail("Unknown item.", 404);
          } catch (err) {
            if (isUniqueViolation(err)) return fail(`SKU "${item.sku}" is already in use.`, 409);
            throw err;
          }
        }

        // POST /api/workspaces/:id/stock/:itemId/adjust — receive (+) or issue (−)
        if (itemId && parts[4] === "adjust" && req.method === "POST") {
          const body = await req.json().catch(() => ({}));
          const delta = Math.round(Number(body.delta));
          if (!Number.isFinite(delta) || delta === 0 || Math.abs(delta) > 1_000_000) return fail("Enter a quantity to add or remove.");
          const updated = await adjustItem(ws.id, itemId, delta, clean(body.reason, 200), clean(body.author, 40));
          return updated ? json({ item: updated }) : fail("Not enough stock for that change.", 409);
        }

        // DELETE /api/workspaces/:id/stock/:itemId
        if (itemId && req.method === "DELETE") {
          return (await deleteItem(ws.id, itemId)) ? json({ ok: true }) : fail("Unknown item.", 404);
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
