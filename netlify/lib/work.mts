// "Link your work": GitHub repos, pull requests, issues and profiles, any public page, or a plain note.
// We read the linked item once, keep a compact digest in Netlify Database, and the AI summarises from that digest.
import { sql } from "./db.mts";
import { UserError } from "./http.mts";
import { readText, safeFetch } from "./safe-fetch.mts";

export type WorkLink = {
  id: number;
  member: string;
  kind: "github" | "url" | "note";
  url: string;
  title: string;
  digest: string;
  summary: string;
  fetched_at: string | null;
  created_at: string;
};

const GH = () => (process.env.GITHUB_API_BASE || "https://api.github.com").replace(/\/+$/, "");

async function gh(path: string) {
  const headers: Record<string, string> = { accept: "application/vnd.github+json", "user-agent": "barometer-office" };
  if (process.env.GITHUB_TOKEN) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const res = await safeFetch(GH() + path, { headers }, { timeoutMs: 7000 });
  if (res.status === 403 || res.status === 429) throw new UserError("GitHub is rate-limiting this server right now. Try again later, or add a note instead.", 503);
  if (res.status === 404) throw new UserError("That GitHub page is private or doesn't exist.", 404);
  if (!res.ok) throw new UserError(`GitHub answered ${res.status}.`, 502);
  return JSON.parse(await readText(res, 2_000_000));
}

const day = (iso: string) => (iso || "").slice(0, 10);
const cut = (s: unknown, n: number) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

async function readGitHub(url: URL): Promise<{ title: string; digest: string }> {
  const [owner, repo, kind, num] = url.pathname.split("/").filter(Boolean);
  if (!owner) throw new UserError("Link a GitHub repo, pull request, issue or profile.");
  const since = new Date(Date.now() - 14 * 86400_000).toISOString();

  if (!repo) {
    const events: any[] = await gh(`/users/${encodeURIComponent(owner)}/events/public?per_page=60`);
    const lines: string[] = [];
    for (const e of events) {
      if (e.created_at < since) continue;
      const r = e.repo?.name ?? "";
      if (e.type === "PushEvent") for (const c of e.payload?.commits ?? []) lines.push(`${day(e.created_at)} commit to ${r}: ${cut(c.message, 120)}`);
      else if (e.type === "PullRequestEvent") lines.push(`${day(e.created_at)} ${e.payload?.action} PR in ${r}: ${cut(e.payload?.pull_request?.title, 120)}`);
      else if (e.type === "IssuesEvent") lines.push(`${day(e.created_at)} ${e.payload?.action} issue in ${r}: ${cut(e.payload?.issue?.title, 120)}`);
      else if (e.type === "PullRequestReviewEvent") lines.push(`${day(e.created_at)} reviewed a PR in ${r}: ${cut(e.payload?.pull_request?.title, 120)}`);
    }
    return { title: `GitHub · ${owner}`, digest: `Public GitHub activity for ${owner}, last 14 days:\n${lines.slice(0, 40).join("\n") || "(no public activity)"}` };
  }

  const base = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  if ((kind === "pull" || kind === "pulls") && /^\d+$/.test(num ?? "")) {
    const pr = await gh(`${base}/pulls/${num}`);
    return {
      title: `PR #${pr.number}: ${cut(pr.title, 100)}`,
      digest: `Pull request ${owner}/${repo}#${pr.number} "${cut(pr.title, 200)}" by ${pr.user?.login}. State: ${pr.merged_at ? `merged ${day(pr.merged_at)}` : pr.state}. ` +
        `${pr.commits} commits, +${pr.additions}/−${pr.deletions} across ${pr.changed_files} files.\nDescription:\n${cut(pr.body, 2500) || "(none)"}`,
    };
  }
  if (kind === "issues" && /^\d+$/.test(num ?? "")) {
    const is = await gh(`${base}/issues/${num}`);
    return {
      title: `Issue #${is.number}: ${cut(is.title, 100)}`,
      digest: `Issue ${owner}/${repo}#${is.number} "${cut(is.title, 200)}" opened by ${is.user?.login}, ${is.state}, ${is.comments} comments.\n${cut(is.body, 2500) || "(no description)"}`,
    };
  }
  if (kind === "commit" && num) {
    const c = await gh(`${base}/commits/${encodeURIComponent(num)}`);
    return {
      title: `Commit ${String(c.sha).slice(0, 7)}: ${cut(c.commit?.message, 80)}`,
      digest: `Commit in ${owner}/${repo} by ${c.commit?.author?.name} on ${day(c.commit?.author?.date)}: ${cut(c.commit?.message, 600)}. ` +
        `+${c.stats?.additions}/−${c.stats?.deletions}. Files: ${(c.files ?? []).slice(0, 15).map((f: any) => f.filename).join(", ")}`,
    };
  }
  const [info, commits, pulls] = await Promise.all([
    gh(base),
    gh(`${base}/commits?since=${since}&per_page=30`).catch(() => []),
    gh(`${base}/pulls?state=all&sort=updated&direction=desc&per_page=15`).catch(() => []),
  ]);
  const cl = (commits as any[]).map((c) => `${day(c.commit?.author?.date)} ${c.author?.login || c.commit?.author?.name}: ${cut(c.commit?.message, 110)}`);
  const pl = (pulls as any[]).filter((p) => p.updated_at >= since)
    .map((p) => `#${p.number} ${p.merged_at ? "merged" : p.state} (${p.user?.login}): ${cut(p.title, 110)}`);
  return {
    title: `${info.full_name}`,
    digest: `Repository ${info.full_name}: ${cut(info.description, 200) || "no description"}. ${info.stargazers_count} stars, main language ${info.language || "n/a"}.\n` +
      `Commits in the last 14 days (${cl.length}):\n${cl.join("\n") || "(none)"}\nPull requests updated in the last 14 days:\n${pl.join("\n") || "(none)"}`,
  };
}

function decodeEntities(s: string) {
  return s.replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n) % 0x110000));
}

async function readPage(url: URL): Promise<{ title: string; digest: string }> {
  const res = await safeFetch(url.toString(), {
    headers: { "user-agent": "Mozilla/5.0 (compatible; BarometerOffice/1.0)", accept: "text/html,text/plain;q=0.9,*/*;q=0.5" },
  });
  if (!res.ok) throw new UserError(`That page answered ${res.status}. If it's private, add a note instead.`);
  const type = res.headers.get("content-type") || "";
  if (!/text|json|xml/.test(type)) return { title: url.hostname + url.pathname, digest: `A ${type || "binary"} file at ${url}` };
  const raw = await readText(res, 800_000);
  if (!/html/.test(type)) return { title: url.pathname.split("/").pop() || url.hostname, digest: cut(raw, 4000) };
  const meta = (name: string) =>
    raw.match(new RegExp(`<meta[^>]+(?:name|property)=["']${name}["'][^>]+content=["']([^"']*)`, "i"))?.[1] ??
    raw.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:name|property)=["']${name}["']`, "i"))?.[1] ?? "";
  const title = decodeEntities(cut(meta("og:title") || raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || url.hostname, 140));
  const desc = decodeEntities(cut(meta("description") || meta("og:description"), 400));
  const body = raw.match(/<main[\s\S]*?<\/main>/i)?.[0] ?? raw.match(/<article[\s\S]*?<\/article>/i)?.[0] ?? raw;
  const text = decodeEntities(
    body.replace(/<(script|style|noscript|svg|nav|footer|header)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " "),
  ).replace(/\s+/g, " ").trim();
  return { title, digest: `Page "${title}" (${url.hostname}). ${desc}\n${text.slice(0, 3500)}` };
}


export async function addLink(workspaceId: string, member: string, input: { url?: string; note?: string; title?: string }) {
  let kind: WorkLink["kind"], url = "", title: string, digest: string;
  if (input.url) {
    const u = new URL(input.url.match(/^https?:\/\//i) ? input.url : `https://${input.url}`);
    url = u.toString();
    const read = /^(www\.)?github\.com$/i.test(u.hostname) ? await readGitHub(u) : await readPage(u);
    kind = /github\.com$/i.test(u.hostname) ? "github" : "url";
    ({ title, digest } = read);
  } else {
    const note = String(input.note ?? "").trim();
    if (!note) throw new UserError("Paste a link or write a note about your work.");
    kind = "note";
    title = String(input.title ?? "").trim().slice(0, 100) || note.split("\n")[0].slice(0, 80);
    digest = note.slice(0, 4000);
  }
  const rows = await sql()<WorkLink>`
    INSERT INTO work_links (workspace_id, member, kind, url, title, digest, fetched_at)
    VALUES (${workspaceId}, ${member}, ${kind}, ${url}, ${title}, ${digest}, ${kind === "note" ? null : new Date().toISOString()})
    RETURNING id, member, kind, url, title, digest, summary, fetched_at, created_at`;
  return rows[0];
}

/** GitHub links are re-read when older than 30 minutes, so a weekly summary sees this week's commits. */
export async function refreshStale(workspaceId: string, links: WorkLink[]) {
  return Promise.all(
    links.map(async (l) => {
      if (l.kind !== "github" || !l.fetched_at || Date.now() - new Date(l.fetched_at).getTime() < 30 * 60_000) return l;
      try {
        const { title, digest } = await readGitHub(new URL(l.url));
        await sql()`UPDATE work_links SET title = ${title}, digest = ${digest}, fetched_at = now() WHERE workspace_id = ${workspaceId} AND id = ${l.id}`;
        return { ...l, title, digest };
      } catch {
        return l; // keep the last good digest
      }
    }),
  );
}

export async function linksFor(workspaceId: string, member?: string) {
  return member
    ? sql()<WorkLink>`SELECT id, member, kind, url, title, digest, summary, fetched_at, created_at FROM work_links
        WHERE workspace_id = ${workspaceId} AND lower(member) = lower(${member}) ORDER BY created_at DESC LIMIT 20`
    : sql()<WorkLink>`SELECT id, member, kind, url, title, digest, summary, fetched_at, created_at FROM work_links
        WHERE workspace_id = ${workspaceId} ORDER BY created_at DESC LIMIT 100`;
}

export async function getLink(workspaceId: string, id: number) {
  const rows = await sql()<WorkLink>`SELECT id, member, kind, url, title, digest, summary, fetched_at, created_at FROM work_links
    WHERE workspace_id = ${workspaceId} AND id = ${id}`;
  return rows[0] ?? null;
}

export async function saveLinkSummary(workspaceId: string, id: number, summary: string) {
  await sql()`UPDATE work_links SET summary = ${summary} WHERE workspace_id = ${workspaceId} AND id = ${id}`;
}

export async function deleteLink(workspaceId: string, id: number) {
  await sql()`DELETE FROM work_links WHERE workspace_id = ${workspaceId} AND id = ${id}`;
}
