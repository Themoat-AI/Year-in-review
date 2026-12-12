// The online office: people, presence, chat, AI teammates, jobs and tasks. All of it lives in Netlify Database.
import { sql } from "./db.mts";
import { UserError } from "./http.mts";
import { PROVIDERS, TIERS, type Provider, type Tier } from "./ai.mts";

let ready: Promise<void> | null = null;
export function ensureOfficeSchema(): Promise<void> {
  if (!ready) {
    const s = sql();
    ready = (async () => {
      await s`CREATE TABLE IF NOT EXISTS members (
        id SERIAL PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT '',
        user_id TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
      await s`CREATE UNIQUE INDEX IF NOT EXISTS members_ws_name ON members (workspace_id, lower(name))`;
      await s`CREATE TABLE IF NOT EXISTS presence (
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        member TEXT NOT NULL,
        room TEXT NOT NULL DEFAULT 'office',
        status TEXT NOT NULL DEFAULT '',
        last_seen TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (workspace_id, member)
      )`;
      await s`CREATE TABLE IF NOT EXISTS messages (
        id SERIAL PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        channel TEXT NOT NULL DEFAULT 'lounge',
        author TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'human',
        body TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
      await s`CREATE INDEX IF NOT EXISTS messages_ws_ch ON messages (workspace_id, channel, id)`;
      await s`CREATE TABLE IF NOT EXISTS agents (
        id SERIAL PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT '',
        instructions TEXT NOT NULL DEFAULT '',
        provider TEXT NOT NULL DEFAULT 'claude',
        tier TEXT NOT NULL DEFAULT 'balanced',
        webhook_url TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
      await s`CREATE UNIQUE INDEX IF NOT EXISTS agents_ws_name ON agents (workspace_id, lower(name))`;
      await s`CREATE TABLE IF NOT EXISTS jobs (
        id SERIAL PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        brief TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active',
        due_on DATE,
        created_by TEXT NOT NULL DEFAULT '',
        plan TEXT NOT NULL DEFAULT '',
        plan_source TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
      await s`CREATE TABLE IF NOT EXISTS tasks (
        id SERIAL PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        job_id INT REFERENCES jobs(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '',
        assignee TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','doing','review','done')),
        estimate_h REAL,
        sort INT NOT NULL DEFAULT 0,
        created_by TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        done_at TIMESTAMPTZ,
        output TEXT NOT NULL DEFAULT '',
        output_by TEXT NOT NULL DEFAULT '',
        output_source TEXT NOT NULL DEFAULT ''
      )`;
      await s`CREATE INDEX IF NOT EXISTS tasks_ws ON tasks (workspace_id, status)`;
      await s`CREATE TABLE IF NOT EXISTS work_links (
        id SERIAL PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        member TEXT NOT NULL,
        kind TEXT NOT NULL,
        url TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL DEFAULT '',
        digest TEXT NOT NULL DEFAULT '',
        summary TEXT NOT NULL DEFAULT '',
        fetched_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
      await s`CREATE INDEX IF NOT EXISTS work_links_ws ON work_links (workspace_id, lower(member))`;
      await s`CREATE TABLE IF NOT EXISTS weekly_reports (
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        week_start DATE NOT NULL,
        pressure SMALLINT NOT NULL,
        condition TEXT NOT NULL,
        headline TEXT NOT NULL,
        body TEXT NOT NULL,
        stats JSONB NOT NULL DEFAULT '{}',
        source TEXT NOT NULL DEFAULT 'ai',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (workspace_id, week_start)
      )`;
      await s`CREATE TABLE IF NOT EXISTS work_summaries (
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        member TEXT NOT NULL,
        week_start DATE NOT NULL,
        headline TEXT NOT NULL DEFAULT '',
        body TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'ai',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (workspace_id, week_start, member)
      )`;
    })().catch((err) => {
      ready = null;
      throw err;
    });
  }
  return ready;
}

/* ---------------- People ---------------- */

export async function upsertMember(workspaceId: string, name: string, role = "", userId: string | null = null) {
  if (!name) return;
  await sql()`
    INSERT INTO members (workspace_id, name, role, user_id) VALUES (${workspaceId}, ${name}, ${role}, ${userId})
    ON CONFLICT (workspace_id, lower(name)) DO UPDATE SET
      role = CASE WHEN EXCLUDED.role <> '' THEN EXCLUDED.role ELSE members.role END,
      user_id = COALESCE(EXCLUDED.user_id, members.user_id)`;
}

/** Everyone who has checked in recently gets a desk, even on teams created before the office existed. */
export async function backfillMembers(workspaceId: string) {
  await sql()`
    INSERT INTO members (workspace_id, name)
    SELECT DISTINCT ON (lower(author)) ${workspaceId}, author FROM checkins
    WHERE workspace_id = ${workspaceId} AND day > current_date - 30
    ON CONFLICT (workspace_id, lower(name)) DO NOTHING`;
}

export type Member = {
  name: string;
  role: string;
  energy: number | null;
  plan: string;
  blockers: string;
  checked_in_at: string | null;
  room: string | null;
  status: string;
  online: boolean;
  last_seen: string | null;
  open_tasks: number;
  doing: string | null;
  links: number;
  has_account: boolean;
};

export async function listMembers(workspaceId: string, day: string) {
  return sql()<Member>`
    SELECT m.name, m.role, c.energy, COALESCE(c.today, '') AS plan, COALESCE(c.blockers, '') AS blockers,
      c.created_at AS checked_in_at, p.room, COALESCE(p.status, '') AS status, p.last_seen,
      COALESCE(p.last_seen > now() - interval '75 seconds', false) AS online,
      (SELECT COUNT(*) FROM tasks t WHERE t.workspace_id = m.workspace_id AND lower(t.assignee) = lower(m.name) AND t.status <> 'done')::int AS open_tasks,
      (SELECT t.title FROM tasks t WHERE t.workspace_id = m.workspace_id AND lower(t.assignee) = lower(m.name) AND t.status = 'doing'
        ORDER BY t.updated_at DESC LIMIT 1) AS doing,
      (SELECT COUNT(*) FROM work_links l WHERE l.workspace_id = m.workspace_id AND lower(l.member) = lower(m.name))::int AS links,
      (m.user_id IS NOT NULL) AS has_account
    FROM members m
    LEFT JOIN checkins c ON c.workspace_id = m.workspace_id AND c.day = ${day} AND lower(c.author) = lower(m.name)
    LEFT JOIN presence p ON p.workspace_id = m.workspace_id AND lower(p.member) = lower(m.name)
    WHERE m.workspace_id = ${workspaceId}
    ORDER BY online DESC, c.created_at ASC NULLS LAST, m.created_at ASC`;
}

export const ROOMS = ["office", "standup", "jobs", "reports", "trading", "ai", "focus", "lounge"] as const;

export async function heartbeat(workspaceId: string, member: string, room: string, status: string) {
  const r = (ROOMS as readonly string[]).includes(room) ? room : "office";
  await sql()`
    INSERT INTO presence (workspace_id, member, room, status, last_seen) VALUES (${workspaceId}, ${member}, ${r}, ${status}, now())
    ON CONFLICT (workspace_id, member) DO UPDATE SET room = EXCLUDED.room, status = EXCLUDED.status, last_seen = now()`;
}

export async function onlineNow(workspaceId: string) {
  return sql()<{ member: string; room: string; status: string; last_seen: string }>`
    SELECT member, room, status, last_seen FROM presence
    WHERE workspace_id = ${workspaceId} AND last_seen > now() - interval '75 seconds' ORDER BY member`;
}

/* ---------------- Chat ---------------- */

export type Message = { id: number; channel: string; author: string; kind: string; body: string; created_at: string };

export async function postMessage(workspaceId: string, m: { channel: string; author: string; kind: string; body: string }) {
  const rows = await sql()<Message>`
    INSERT INTO messages (workspace_id, channel, author, kind, body) VALUES (${workspaceId}, ${m.channel}, ${m.author}, ${m.kind}, ${m.body})
    RETURNING id, channel, author, kind, body, created_at`;
  return rows[0];
}

export async function listMessages(workspaceId: string, channel: string, after = 0, limit = 60) {
  const rows = await sql()<Message>`
    SELECT id, channel, author, kind, body, created_at FROM messages
    WHERE workspace_id = ${workspaceId} AND channel = ${channel} AND id > ${after}
    ORDER BY id DESC LIMIT ${limit}`;
  return rows.reverse();
}

/* ---------------- AI teammates ---------------- */

export type Agent = {
  id: number;
  name: string;
  role: string;
  instructions: string;
  provider: Provider;
  tier: Tier;
  webhook_url: string;
  created_by: string;
  created_at: string;
  open_tasks?: number;
  done_tasks?: number;
};

export async function listAgents(workspaceId: string) {
  return sql()<Agent>`
    SELECT a.id, a.name, a.role, a.instructions, a.provider, a.tier, a.webhook_url, a.created_by, a.created_at,
      (SELECT COUNT(*) FROM tasks t WHERE t.workspace_id = a.workspace_id AND lower(t.assignee) = lower(a.name) AND t.status <> 'done')::int AS open_tasks,
      (SELECT COUNT(*) FROM tasks t WHERE t.workspace_id = a.workspace_id AND lower(t.assignee) = lower(a.name) AND t.output <> '')::int AS done_tasks
    FROM agents a WHERE a.workspace_id = ${workspaceId} ORDER BY a.created_at, a.id`;
}

export async function getAgent(workspaceId: string, id: number) {
  const rows = await sql()<Agent>`SELECT id, name, role, instructions, provider, tier, webhook_url, created_by, created_at
    FROM agents WHERE workspace_id = ${workspaceId} AND id = ${id}`;
  return rows[0] ?? null;
}

export async function agentByName(workspaceId: string, name: string) {
  const rows = await sql()<Agent>`SELECT id, name, role, instructions, provider, tier, webhook_url, created_by, created_at
    FROM agents WHERE workspace_id = ${workspaceId} AND lower(name) = lower(${name})`;
  return rows[0] ?? null;
}

export function validateAgent(input: Record<string, any>, partial = false) {
  const out: Partial<Agent> = {};
  if (!partial || input.name !== undefined) {
    const name = String(input.name ?? "").trim().slice(0, 24);
    if (!/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,23}$/u.test(name)) throw new UserError("Give your AI a short name (letters and numbers).");
    out.name = name;
  }
  if (!partial || input.role !== undefined) out.role = String(input.role ?? "").trim().slice(0, 60);
  if (!partial || input.instructions !== undefined) out.instructions = String(input.instructions ?? "").trim().slice(0, 2000);
  if (!partial || input.provider !== undefined) {
    out.provider = PROVIDERS.includes(input.provider) ? input.provider : "claude";
  }
  if (!partial || input.tier !== undefined) out.tier = TIERS.includes(input.tier) ? input.tier : "balanced";
  if (!partial || input.webhook_url !== undefined) out.webhook_url = String(input.webhook_url ?? "").trim().slice(0, 500);
  if (out.provider === "webhook" && !/^https?:\/\//i.test(out.webhook_url ?? "")) {
    throw new UserError("Paste your AI's endpoint URL (https://…) to connect it.");
  }
  return out;
}

export async function createAgent(workspaceId: string, a: Partial<Agent>, by: string) {
  const rows = await sql()<Agent>`
    INSERT INTO agents (workspace_id, name, role, instructions, provider, tier, webhook_url, created_by)
    VALUES (${workspaceId}, ${a.name}, ${a.role ?? ""}, ${a.instructions ?? ""}, ${a.provider ?? "claude"}, ${a.tier ?? "balanced"}, ${a.webhook_url ?? ""}, ${by})
    ON CONFLICT (workspace_id, lower(name)) DO NOTHING
    RETURNING id, name, role, instructions, provider, tier, webhook_url, created_by, created_at`;
  if (!rows[0]) throw new UserError(`There's already an AI teammate called ${a.name}.`, 409);
  return rows[0];
}

export async function updateAgent(workspaceId: string, id: number, a: Partial<Agent>) {
  const cur = await getAgent(workspaceId, id);
  if (!cur) throw new UserError("That AI teammate doesn't exist.", 404);
  const next = { ...cur, ...a };
  if (next.provider === "webhook" && !/^https?:\/\//i.test(next.webhook_url)) throw new UserError("Paste your AI's endpoint URL (https://…) to connect it.");
  try {
    await sql()`UPDATE agents SET name = ${next.name}, role = ${next.role}, instructions = ${next.instructions}, provider = ${next.provider},
      tier = ${next.tier}, webhook_url = ${next.webhook_url} WHERE workspace_id = ${workspaceId} AND id = ${id}`;
  } catch {
    throw new UserError(`There's already an AI teammate called ${next.name}.`, 409);
  }
  if (cur.name !== next.name) {
    await sql()`UPDATE tasks SET assignee = ${next.name} WHERE workspace_id = ${workspaceId} AND lower(assignee) = lower(${cur.name})`;
  }
  return next;
}

export async function deleteAgent(workspaceId: string, id: number) {
  const cur = await getAgent(workspaceId, id);
  if (!cur) return;
  await sql()`UPDATE tasks SET assignee = '' WHERE workspace_id = ${workspaceId} AND lower(assignee) = lower(${cur.name}) AND status <> 'done'`;
  await sql()`DELETE FROM agents WHERE workspace_id = ${workspaceId} AND id = ${id}`;
}

/* ---------------- Jobs & tasks ---------------- */

export type Job = {
  id: number;
  title: string;
  brief: string;
  status: string;
  due_on: string | null;
  created_by: string;
  plan: string;
  plan_source: string;
  created_at: string;
  total: number;
  done: number;
  doing: number;
  review: number;
  hours: number;
};

export type Task = {
  id: number;
  job_id: number | null;
  title: string;
  detail: string;
  assignee: string;
  status: "todo" | "doing" | "review" | "done";
  estimate_h: number | null;
  sort: number;
  created_by: string;
  created_at: string;
  updated_at: string;
  done_at: string | null;
  output: string;
  output_by: string;
  output_source: string;
};

export async function listJobs(workspaceId: string) {
  return sql()<Job>`
    SELECT j.id, j.title, j.brief, j.status, to_char(j.due_on, 'YYYY-MM-DD') AS due_on, j.created_by, j.plan, j.plan_source, j.created_at,
      COUNT(t.id)::int AS total,
      COUNT(t.id) FILTER (WHERE t.status = 'done')::int AS done,
      COUNT(t.id) FILTER (WHERE t.status = 'doing')::int AS doing,
      COUNT(t.id) FILTER (WHERE t.status = 'review')::int AS review,
      COALESCE(SUM(t.estimate_h), 0)::float8 AS hours
    FROM jobs j LEFT JOIN tasks t ON t.job_id = j.id
    WHERE j.workspace_id = ${workspaceId}
    GROUP BY j.id ORDER BY (j.status = 'done'), j.due_on ASC NULLS LAST, j.created_at DESC`;
}

export async function getJob(workspaceId: string, id: number) {
  const rows = await sql()<Job>`SELECT id, title, brief, status, to_char(due_on, 'YYYY-MM-DD') AS due_on, created_by, plan, plan_source, created_at
    FROM jobs WHERE workspace_id = ${workspaceId} AND id = ${id}`;
  return rows[0] ?? null;
}

export async function createJob(workspaceId: string, j: { title: string; brief: string; due_on: string | null; created_by: string }) {
  const rows = await sql()<{ id: number }>`
    INSERT INTO jobs (workspace_id, title, brief, due_on, created_by) VALUES (${workspaceId}, ${j.title}, ${j.brief}, ${j.due_on}, ${j.created_by})
    RETURNING id`;
  return getJob(workspaceId, rows[0].id);
}

export async function updateJob(workspaceId: string, id: number, p: { title?: string; brief?: string; status?: string; due_on?: string | null }) {
  const cur = await getJob(workspaceId, id);
  if (!cur) throw new UserError("That job doesn't exist.", 404);
  const n = { ...cur, ...p };
  await sql()`UPDATE jobs SET title = ${n.title}, brief = ${n.brief}, status = ${n.status}, due_on = ${n.due_on}
    WHERE workspace_id = ${workspaceId} AND id = ${id}`;
  return getJob(workspaceId, id);
}

export async function deleteJob(workspaceId: string, id: number) {
  await sql()`DELETE FROM jobs WHERE workspace_id = ${workspaceId} AND id = ${id}`;
}

export async function listTasks(workspaceId: string) {
  return sql()<Task>`
    SELECT id, job_id, title, detail, assignee, status, estimate_h, sort, created_by, created_at, updated_at, done_at, output, output_by, output_source
    FROM tasks WHERE workspace_id = ${workspaceId} ORDER BY sort ASC, id ASC`;
}

export async function getTask(workspaceId: string, id: number) {
  const rows = await sql()<Task>`
    SELECT id, job_id, title, detail, assignee, status, estimate_h, sort, created_by, created_at, updated_at, done_at, output, output_by, output_source
    FROM tasks WHERE workspace_id = ${workspaceId} AND id = ${id}`;
  return rows[0] ?? null;
}

export async function createTask(
  workspaceId: string,
  t: { job_id: number | null; title: string; detail?: string; assignee?: string; status?: string; estimate_h?: number | null; created_by: string },
) {
  const rows = await sql()<{ id: number }>`
    INSERT INTO tasks (workspace_id, job_id, title, detail, assignee, status, estimate_h, created_by, sort, done_at)
    VALUES (${workspaceId}, ${t.job_id}, ${t.title}, ${t.detail ?? ""}, ${t.assignee ?? ""}, ${t.status ?? "todo"}, ${t.estimate_h ?? null}, ${t.created_by},
      (SELECT COALESCE(MAX(sort), 0) + 1 FROM tasks WHERE workspace_id = ${workspaceId}),
      ${t.status === "done" ? new Date().toISOString() : null})
    RETURNING id`;
  return (await getTask(workspaceId, rows[0].id))!;
}

export async function updateTask(
  workspaceId: string,
  id: number,
  p: { title?: string; detail?: string; assignee?: string; status?: Task["status"]; estimate_h?: number | null; job_id?: number | null },
) {
  const cur = await getTask(workspaceId, id);
  if (!cur) throw new UserError("That task doesn't exist.", 404);
  const n = { ...cur, ...p };
  const doneAt = n.status === "done" ? cur.done_at ?? new Date().toISOString() : null;
  await sql()`UPDATE tasks SET title = ${n.title}, detail = ${n.detail}, assignee = ${n.assignee}, status = ${n.status},
    estimate_h = ${n.estimate_h}, job_id = ${n.job_id}, done_at = ${doneAt}, updated_at = now()
    WHERE workspace_id = ${workspaceId} AND id = ${id}`;
  return (await getTask(workspaceId, id))!;
}

export async function deleteTask(workspaceId: string, id: number) {
  await sql()`DELETE FROM tasks WHERE workspace_id = ${workspaceId} AND id = ${id}`;
}

export async function saveTaskOutput(workspaceId: string, id: number, output: string, by: string, source: string) {
  await sql()`UPDATE tasks SET output = ${output}, output_by = ${by}, output_source = ${source},
    status = CASE WHEN status = 'done' THEN status ELSE 'review' END, updated_at = now()
    WHERE workspace_id = ${workspaceId} AND id = ${id}`;
  return getTask(workspaceId, id);
}

export async function savePlan(workspaceId: string, jobId: number, plan: string, source: string) {
  await sql()`UPDATE jobs SET plan = ${plan}, plan_source = ${source} WHERE workspace_id = ${workspaceId} AND id = ${jobId}`;
}

/* ---------------- Noticeboard ---------------- */

export type FeedItem = { kind: string; who: string; title: string; detail: string; at: string };

/** One timeline across the whole office: check-ins, finished tasks, new jobs, trades, links and reports. */
export async function feed(workspaceId: string, limit = 24) {
  return sql()<FeedItem>`
    SELECT * FROM (
      SELECT 'checkin' AS kind, author AS who, today AS title, energy::text AS detail, created_at AS at
        FROM checkins WHERE workspace_id = ${workspaceId} AND day > current_date - 10
      UNION ALL SELECT 'task_done', assignee, title, '', done_at FROM tasks
        WHERE workspace_id = ${workspaceId} AND status = 'done' AND done_at IS NOT NULL
      UNION ALL SELECT 'ai_work', output_by, title, '', updated_at FROM tasks
        WHERE workspace_id = ${workspaceId} AND output <> '' AND status = 'review'
      UNION ALL SELECT 'job', created_by, title, brief, created_at FROM jobs WHERE workspace_id = ${workspaceId}
      UNION ALL SELECT 'trade', trader, side || ' ' || trim(to_char(qty, 'FM999999990.####')) || ' ' || symbol, note, executed_at
        FROM trades WHERE workspace_id = ${workspaceId}
      UNION ALL SELECT 'link', member, title, kind, created_at FROM work_links WHERE workspace_id = ${workspaceId}
      UNION ALL SELECT 'report', 'Barometer', headline, condition, created_at FROM weekly_reports WHERE workspace_id = ${workspaceId}
      UNION ALL SELECT 'forecast', 'Barometer', headline, condition, created_at FROM forecasts
        WHERE workspace_id = ${workspaceId} AND day > current_date - 10
    ) f WHERE at IS NOT NULL ORDER BY at DESC LIMIT ${limit}`;
}
