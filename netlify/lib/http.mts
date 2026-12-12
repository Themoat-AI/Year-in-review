// Small HTTP helpers shared by every route: JSON responses, input cleaning, throttling and AI streaming.

export const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
  });

export const fail = (message: string, status = 400) => json({ error: message }, status);

export const clean = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);

export async function readBody(req: Request): Promise<Record<string, any>> {
  const b = await req.json().catch(() => ({}));
  return b && typeof b === "object" && !Array.isArray(b) ? b : {};
}

export function dayParam(url: URL) {
  const d = url.searchParams.get("day") ?? "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d))) return d;
  return new Date().toISOString().slice(0, 10);
}

export function newId(prefix: string) {
  const alphabet = "abcdefghijkmnpqrstuvwxyz23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return prefix + "-" + Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

export function slugify(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24) || "team";
}

// One AI call per key every few seconds: protects the gateway from double-clicks and loops.
const lastAI = new Map<string, number>();
export function throttled(key: string, ms = 6000) {
  const now = Date.now();
  if (now - (lastAI.get(key) ?? 0) < ms) return true;
  lastAI.set(key, now);
  if (lastAI.size > 5000) lastAI.clear();
  return false;
}

const encoder = new TextEncoder();
const ndjsonHeaders = { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" };

export type AIChunk = string | { notice: string };

/**
 * Streams AI text as NDJSON ({type:"delta"|"notice"|"done"|"error"}). If every model fails before anything useful
 * arrived, streams the offline text instead (clearly labelled), then calls onDone with the final text.
 */
export function aiStream(
  gen: () => AsyncGenerator<AIChunk>,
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
          for await (const chunk of gen()) {
            if (typeof chunk === "string") {
              full += chunk;
              send({ type: "delta", text: chunk });
            } else if (chunk?.notice) send({ type: "notice", text: chunk.notice });
          }
        } catch (err) {
          console.error("AI call failed:", err);
          if (full.trim().length < 40) {
            source = "offline";
            full = offline();
            send({ type: "notice", text: "The AI is busy, so this is the built-in backup (no AI). Try again in a minute." });
            for (const piece of full.match(/[\s\S]{1,24}/g) ?? []) {
              send({ type: "delta", text: piece });
              await new Promise((r) => setTimeout(r, 8));
            }
          } else source = "ai-partial";
        }
        try {
          send({ type: "done", result: await onDone(full, source) });
        } catch (err) {
          console.error(err);
          send({ type: "error", error: err instanceof UserError ? err.message : "The result was written but couldn't be saved." });
        }
        controller.close();
      },
    }),
    { headers: ndjsonHeaders },
  );
}

/** An error whose message is safe and useful to show the user. */
export class UserError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}
