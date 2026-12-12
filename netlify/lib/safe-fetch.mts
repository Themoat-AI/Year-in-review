// Fetching user-supplied URLs (linked work, "bring your own AI" endpoints) without letting them reach private networks.
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { UserError } from "./http.mts";

// Local testing only: lets the dev server talk to mock services on 127.0.0.1.
const allowPrivate = () => process.env.ALLOW_PRIVATE_FETCH === "1";

function privateV4(ip: string) {
  const [a, b] = ip.split(".").map(Number);
  return (
    a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224
  );
}

function privateIP(ip: string) {
  if (isIP(ip) === 4) return privateV4(ip);
  const v6 = ip.toLowerCase();
  // IPv4 embedded in IPv6 (::ffff:a.b.c.d, ::ffff:7f00:1, ::a.b.c.d, 64:ff9b::…): check the IPv4 part.
  const embedded = v6.match(/^(?:::ffff:|::|64:ff9b::)(?:(\d+\.\d+\.\d+\.\d+)|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/);
  if (embedded) {
    if (embedded[1]) return privateV4(embedded[1]);
    const hi = parseInt(embedded[2], 16), lo = parseInt(embedded[3], 16);
    return privateV4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  return v6 === "::" || v6 === "::1" || /^f[cd]/.test(v6) || /^fe[89ab]/.test(v6) || v6.startsWith("ff");
}

export async function assertPublicUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UserError("That isn't a valid link. Paste a full URL starting with https://");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new UserError("Only http and https links are supported.");
  if (allowPrivate()) return url;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (/^(localhost|.*\.local|.*\.internal)$/i.test(host)) throw new UserError("That link points at a private network.");
  const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
  if (!addrs.length) throw new UserError(`Couldn't find ${host}. Check the link.`);
  if (addrs.some((a) => privateIP(a.address))) throw new UserError("That link points at a private network.");
  return url;
}

/** fetch() that only talks to public addresses, re-checks every redirect, and gives up after `timeoutMs`. */
export async function safeFetch(raw: string, init: RequestInit = {}, { timeoutMs = 8000, maxRedirects = 3 } = {}) {
  let url = await assertPublicUrl(raw);
  let opts: RequestInit = { ...init };
  const signals = [AbortSignal.timeout(timeoutMs), init.signal].filter(Boolean) as AbortSignal[];
  for (let hop = 0; hop <= maxRedirects; hop++) {
    let res: Response;
    try {
      res = await fetch(url, { ...opts, redirect: "manual", signal: AbortSignal.any(signals) });
    } catch (err) {
      if ((err as Error)?.name === "TimeoutError") throw new UserError(`${url.hostname} took too long to answer.`);
      throw new UserError(`Couldn't reach ${url.hostname}.`);
    }
    const loc = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && loc) {
      url = await assertPublicUrl(new URL(loc, url).toString());
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && opts.method && opts.method !== "GET")) {
        opts = { ...opts, method: "GET", body: undefined };
      }
      continue;
    }
    return res;
  }
  throw new UserError("That link redirects too many times.");
}

/** Reads at most maxBytes of a response body as text. */
export async function readText(res: Response, maxBytes = 512_000): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
    if (size >= maxBytes) {
      reader.cancel().catch(() => {});
      break;
    }
  }
  return new TextDecoder().decode(Buffer.concat(chunks).subarray(0, maxBytes));
}
