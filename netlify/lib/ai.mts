// Every AI call goes through Netlify AI Gateway. Netlify injects each provider's key and base URL into functions
// (ANTHROPIC_*, OPENAI_*, GEMINI_* / GOOGLE_GEMINI_BASE_URL), so no keys live in this code or in the browser.
// Claude is the default engine. GPT, Gemini or a team's own endpoint can power an AI teammate; if one of those
// isn't available, Claude stands in and the user is told.
import Anthropic from "@anthropic-ai/sdk";
import type { AIChunk } from "./http.mts";
import { readText, safeFetch } from "./safe-fetch.mts";

export type Provider = "claude" | "gpt" | "gemini" | "webhook";
export type Tier = "fast" | "balanced" | "deep";
export const PROVIDERS: Provider[] = ["claude", "gpt", "gemini", "webhook"];
export const TIERS: Tier[] = ["fast", "balanced", "deep"];

const DEFAULT_CLAUDE = process.env.FORECAST_MODEL || "claude-opus-5-5";
const CLAUDE_CHAIN: Record<Tier, string[]> = {
  deep: [DEFAULT_CLAUDE, "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-4-5"],
  balanced: ["claude-sonnet-5-5", DEFAULT_CLAUDE, "claude-haiku-4-5"],
  fast: ["claude-haiku-4-5", "claude-sonnet-5-5"],
};

export const PROVIDER_LABEL: Record<Provider, string> = { claude: "Claude", gpt: "GPT", gemini: "Gemini", webhook: "Your endpoint" };

/** Streams text deltas from Claude via the gateway, trying fallback models if one is unavailable. */
export async function* streamClaude(
  system: string,
  prompt: string,
  signal?: AbortSignal,
  maxTokens = 4000,
  chain: string[] = [DEFAULT_CLAUDE, "claude-sonnet-5-5", "claude-haiku-4-5"],
): AsyncGenerator<string> {
  const client = new Anthropic({ maxRetries: 1, timeout: 60_000 });
  const models = [...new Set(chain)];
  let lastErr: unknown;
  for (const model of models) {
    let emitted = false;
    try {
      const stream = client.messages.stream(
        {
          model,
          max_tokens: maxTokens,
          ...(model.startsWith("claude-opus-5") ? { output_config: { effort: "low" as const } } : {}),
          system,
          messages: [{ role: "user", content: prompt }],
        },
        { signal },
      );
      for await (const event of stream) {
        if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
          emitted = true;
          yield event.delta.text;
        }
      }
      const final = await stream.finalMessage();
      if (final.stop_reason === "refusal") throw new Error("refusal");
      return;
    } catch (err) {
      lastErr = err;
      if (emitted) throw err; // never splice a second model's output onto text the user already saw
      const retryable =
        err instanceof Anthropic.NotFoundError ||
        err instanceof Anthropic.BadRequestError ||
        err instanceof Anthropic.PermissionDeniedError ||
        (err instanceof Error && err.message === "refusal");
      if (!retryable) throw err;
    }
  }
  throw lastErr;
}

class Unavailable extends Error {}

/** Parses a server-sent-events body, yielding whatever `pick` extracts from each JSON data line. */
async function* sse(body: ReadableStream<Uint8Array>, pick: (data: any) => string | undefined) {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      try {
        const text = pick(JSON.parse(data));
        if (text) yield text;
      } catch {
        /* skip keep-alives and partial frames */
      }
    }
  }
}

async function* streamGPT(system: string, prompt: string, signal: AbortSignal | undefined, maxTokens: number, tier: Tier) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Unavailable("GPT isn't switched on in this site's AI Gateway");
  const base = (process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/+$/, "");
  const model = process.env.OPENAI_MODEL || { deep: "gpt-5", balanced: "gpt-5-mini", fast: "gpt-5-nano" }[tier];
  const res = await fetch(`${base}/chat/completions`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({
      model,
      stream: true,
      max_completion_tokens: maxTokens * 2,
      ...(/^(gpt-5|o\d)/.test(model) ? { reasoning_effort: "low" } : {}),
      messages: [{ role: "system", content: system }, { role: "user", content: prompt }],
    }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(60_000)]) : AbortSignal.timeout(60_000),
  });
  if (!res.ok || !res.body) throw new Unavailable(`GPT answered ${res.status}`);
  yield* sse(res.body, (d) => d.choices?.[0]?.delta?.content);
}

async function* streamGemini(system: string, prompt: string, signal: AbortSignal | undefined, maxTokens: number, tier: Tier) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Unavailable("Gemini isn't switched on in this site's AI Gateway");
  const base = (process.env.GOOGLE_GEMINI_BASE_URL || "https://generativelanguage.googleapis.com").replace(/\/+$/, "");
  const model = process.env.GEMINI_MODEL || { deep: "gemini-2.5-pro", balanced: "gemini-2.5-flash", fast: "gemini-2.5-flash-lite" }[tier];
  const res = await fetch(`${base}/v1beta/models/${model}:streamGenerateContent?alt=sse`, {
    method: "POST",
    headers: { "x-goog-api-key": key, "content-type": "application/json" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { maxOutputTokens: Math.max(2048, maxTokens * 2) },
    }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(60_000)]) : AbortSignal.timeout(60_000),
  });
  if (!res.ok || !res.body) throw new Unavailable(`Gemini answered ${res.status}`);
  yield* sse(res.body, (d) => (d.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? "").join(""));
}

/**
 * A team's own AI: we POST {agent, instructions, input, context} as JSON. The endpoint may answer with JSON
 * ({reply} / {output} / {text} / OpenAI-style choices), plain text, or server-sent events.
 */
async function* streamWebhook(url: string, payload: unknown, signal: AbortSignal | undefined) {
  const res = await safeFetch(
    url,
    { method: "POST", headers: { "content-type": "application/json", "user-agent": "Barometer-Office/1.0" }, body: JSON.stringify(payload), signal },
    { timeoutMs: 25_000 },
  ).catch((err) => {
    throw new Unavailable(err.message);
  });
  if (!res.ok || !res.body) throw new Unavailable(`your endpoint answered ${res.status}`);
  const type = res.headers.get("content-type") || "";
  if (type.includes("text/event-stream")) {
    yield* sse(res.body, (d) => (typeof d === "string" ? d : d.text ?? d.delta ?? d.choices?.[0]?.delta?.content));
    return;
  }
  const text = await readText(res, 200_000);
  if (type.includes("json")) {
    let data: any;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Unavailable("your endpoint sent invalid JSON");
    }
    const reply = data.reply ?? data.output ?? data.text ?? data.message ?? data.content ?? data.choices?.[0]?.message?.content;
    if (typeof reply !== "string" || !reply.trim()) throw new Unavailable("your endpoint's JSON had no reply field");
    yield reply.slice(0, 20_000);
    return;
  }
  if (!text.trim()) throw new Unavailable("your endpoint sent an empty reply");
  yield text.slice(0, 20_000);
}

export type Engine = { provider: Provider; tier: Tier; webhook_url?: string };

/**
 * Streams from the chosen engine. If GPT, Gemini or the webhook can't answer, Claude stands in and a notice says so.
 */
export async function* streamAI(
  engine: Engine,
  system: string,
  prompt: string,
  signal?: AbortSignal,
  maxTokens = 2500,
  webhookPayload?: unknown,
): AsyncGenerator<AIChunk> {
  const tier: Tier = TIERS.includes(engine.tier) ? engine.tier : "balanced";
  if (engine.provider !== "claude") {
    let emitted = false;
    try {
      const gen =
        engine.provider === "gpt" ? streamGPT(system, prompt, signal, maxTokens, tier)
        : engine.provider === "gemini" ? streamGemini(system, prompt, signal, maxTokens, tier)
        : streamWebhook(engine.webhook_url || "", { ...((webhookPayload as object) ?? { input: prompt }), system }, signal);
      for await (const t of gen) {
        emitted = true;
        yield t;
      }
      return;
    } catch (err) {
      if (emitted) throw err;
      console.warn(`${engine.provider} unavailable:`, err);
      const why = err instanceof Error && err.message ? err.message : "it didn't answer";
      yield { notice: `${PROVIDER_LABEL[engine.provider]} couldn't answer (${why}), so Claude stepped in.` };
    }
  }
  yield* streamClaude(system, prompt, signal, maxTokens, CLAUDE_CHAIN[tier]);
}
