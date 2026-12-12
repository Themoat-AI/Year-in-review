// Weekly reports and per-person work summaries: the week's numbers come from SQL, the words from the AI.
import { sql } from "./db.mts";
import { listJobs } from "./office.mts";

export function weekStartOf(day: string) {
  const d = new Date(day + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

export function addDays(day: string, n: number) {
  const d = new Date(day + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export type PersonWeek = {
  name: string;
  checkins: { day: string; energy: number; yesterday: string; today: string; blockers: string }[];
  avg_energy: number | null;
  tasks_done: string[];
  tasks_open: { title: string; status: string }[];
};

export async function weekStats(workspaceId: string, weekStart: string) {
  const s = sql();
  const end = addDays(weekStart, 7);
  const [daily, checkins, done, counts, jobs, desk, chat, links] = await Promise.all([
    s<{ day: string; avg_energy: number | null; checkins: number; blocked: number; pressure: number | null; condition: string | null }>`
      WITH d AS (SELECT generate_series(${weekStart}::date, ${weekStart}::date + 6, '1 day')::date AS day)
      SELECT to_char(d.day, 'YYYY-MM-DD') AS day, ROUND(AVG(c.energy)::numeric, 2)::float8 AS avg_energy, COUNT(c.id)::int AS checkins,
        COUNT(c.id) FILTER (WHERE length(trim(c.blockers)) > 0)::int AS blocked, f.pressure, f.condition
      FROM d
      LEFT JOIN checkins c ON c.workspace_id = ${workspaceId} AND c.day = d.day
      LEFT JOIN forecasts f ON f.workspace_id = ${workspaceId} AND f.day = d.day
      GROUP BY d.day, f.pressure, f.condition ORDER BY d.day`,
    s<{ author: string; day: string; energy: number; yesterday: string; today: string; blockers: string }>`
      SELECT author, to_char(day, 'YYYY-MM-DD') AS day, energy, yesterday, today, blockers FROM checkins
      WHERE workspace_id = ${workspaceId} AND day >= ${weekStart} AND day < ${end} ORDER BY author, day`,
    s<{ title: string; assignee: string; job: string | null; done_at: string }>`
      SELECT t.title, t.assignee, j.title AS job, t.done_at FROM tasks t LEFT JOIN jobs j ON j.id = t.job_id
      WHERE t.workspace_id = ${workspaceId} AND t.status = 'done' AND t.done_at >= ${weekStart}::date AND t.done_at < ${end}::date
      ORDER BY t.done_at`,
    s<{ created: number; open: number; review: number; doing: number }>`
      SELECT
        COUNT(*) FILTER (WHERE created_at >= ${weekStart}::date AND created_at < ${end}::date)::int AS created,
        COUNT(*) FILTER (WHERE status <> 'done')::int AS open,
        COUNT(*) FILTER (WHERE status = 'review')::int AS review,
        COUNT(*) FILTER (WHERE status = 'doing')::int AS doing
      FROM tasks WHERE workspace_id = ${workspaceId}`,
    listJobs(workspaceId),
    s<{ trades: number; realized: number; names: string | null }>`
      SELECT COUNT(*)::int AS trades, COALESCE(SUM(realized_pnl), 0)::float8 AS realized,
        string_agg(DISTINCT trader || ' ' || side || ' ' || symbol, '; ') AS names
      FROM trades WHERE workspace_id = ${workspaceId} AND executed_at >= ${weekStart}::date AND executed_at < ${end}::date`,
    s<{ n: number }>`SELECT COUNT(*)::int AS n FROM messages WHERE workspace_id = ${workspaceId} AND created_at >= ${weekStart}::date AND created_at < ${end}::date`,
    s<{ n: number }>`SELECT COUNT(*)::int AS n FROM work_links WHERE workspace_id = ${workspaceId} AND created_at >= ${weekStart}::date AND created_at < ${end}::date`,
  ]);

  const people = new Map<string, PersonWeek>();
  for (const c of checkins) {
    const p = people.get(c.author) ?? { name: c.author, checkins: [], avg_energy: null, tasks_done: [], tasks_open: [] };
    p.checkins.push({ day: c.day, energy: c.energy, yesterday: c.yesterday, today: c.today, blockers: c.blockers });
    people.set(c.author, p);
  }
  for (const p of people.values()) p.avg_energy = Math.round((p.checkins.reduce((a, c) => a + c.energy, 0) / p.checkins.length) * 10) / 10;
  for (const t of done) {
    const key = [...people.keys()].find((k) => k.toLowerCase() === t.assignee.toLowerCase()) ?? t.assignee;
    if (!key) continue;
    const p = people.get(key) ?? { name: key, checkins: [], avg_energy: null, tasks_done: [], tasks_open: [] };
    p.tasks_done.push(t.job ? `${t.title} (${t.job})` : t.title);
    people.set(key, p);
  }

  const energies = checkins.map((c) => c.energy);
  const pressures = daily.filter((d) => d.pressure != null).map((d) => d.pressure!);
  return {
    week_start: weekStart,
    week_end: addDays(weekStart, 6),
    checkins: checkins.length,
    people: people.size,
    avg_energy: energies.length ? Math.round((energies.reduce((a, b) => a + b, 0) / energies.length) * 10) / 10 : null,
    avg_pressure: pressures.length ? Math.round(pressures.reduce((a, b) => a + b, 0) / pressures.length) : null,
    blocked_checkins: checkins.filter((c) => c.blockers.trim()).length,
    daily,
    tasks: { done: done.length, ...counts[0] },
    done_tasks: done.map((t) => ({ title: t.title, assignee: t.assignee, job: t.job })),
    jobs: jobs.map((j) => ({ id: j.id, title: j.title, status: j.status, due_on: j.due_on, total: j.total, done: j.done })),
    desk: { trades: desk[0].trades, realized: Math.round(desk[0].realized * 100) / 100, activity: desk[0].names ?? "" },
    chat_messages: chat[0].n,
    links_added: links[0].n,
    per_person: [...people.values()],
  };
}

export type WeekStats = Awaited<ReturnType<typeof weekStats>>;

export type WeeklyReport = { week_start: string; pressure: number; condition: string; headline: string; body: string; source: string; created_at: string };

export async function getWeekly(workspaceId: string, weekStart: string) {
  const rows = await sql()<WeeklyReport>`
    SELECT to_char(week_start, 'YYYY-MM-DD') AS week_start, pressure, condition, headline, body, source, created_at
    FROM weekly_reports WHERE workspace_id = ${workspaceId} AND week_start = ${weekStart}`;
  return rows[0] ?? null;
}

export async function weeklyArchive(workspaceId: string) {
  return sql()<{ week_start: string; headline: string; condition: string; pressure: number }>`
    SELECT to_char(week_start, 'YYYY-MM-DD') AS week_start, headline, condition, pressure
    FROM weekly_reports WHERE workspace_id = ${workspaceId} ORDER BY week_start DESC LIMIT 12`;
}

export async function saveWeekly(workspaceId: string, weekStart: string, r: Omit<WeeklyReport, "week_start" | "created_at">, stats: unknown) {
  await sql()`
    INSERT INTO weekly_reports (workspace_id, week_start, pressure, condition, headline, body, stats, source)
    VALUES (${workspaceId}, ${weekStart}, ${r.pressure}, ${r.condition}, ${r.headline}, ${r.body}, ${JSON.stringify(stats)}::jsonb, ${r.source})
    ON CONFLICT (workspace_id, week_start) DO UPDATE SET pressure = EXCLUDED.pressure, condition = EXCLUDED.condition,
      headline = EXCLUDED.headline, body = EXCLUDED.body, stats = EXCLUDED.stats, source = EXCLUDED.source, created_at = now()`;
}

export type WorkSummary = { member: string; week_start: string; headline: string; body: string; source: string; created_at: string };

export async function summariesFor(workspaceId: string, weekStart: string) {
  return sql()<WorkSummary>`
    SELECT member, to_char(week_start, 'YYYY-MM-DD') AS week_start, headline, body, source, created_at
    FROM work_summaries WHERE workspace_id = ${workspaceId} AND week_start = ${weekStart}`;
}

export async function saveSummary(workspaceId: string, member: string, weekStart: string, s: { headline: string; body: string; source: string }) {
  await sql()`
    INSERT INTO work_summaries (workspace_id, member, week_start, headline, body, source)
    VALUES (${workspaceId}, ${member}, ${weekStart}, ${s.headline}, ${s.body}, ${s.source})
    ON CONFLICT (workspace_id, week_start, member) DO UPDATE SET headline = EXCLUDED.headline, body = EXCLUDED.body,
      source = EXCLUDED.source, created_at = now()`;
}

/** Everything one person did in a week: check-ins, tasks and the tasks still on their plate. */
export async function personWeek(workspaceId: string, member: string, weekStart: string) {
  const end = addDays(weekStart, 7);
  const [checkins, tasks] = await Promise.all([
    sql()<{ day: string; energy: number; yesterday: string; today: string; blockers: string }>`
      SELECT to_char(day, 'YYYY-MM-DD') AS day, energy, yesterday, today, blockers FROM checkins
      WHERE workspace_id = ${workspaceId} AND lower(author) = lower(${member}) AND day >= ${weekStart} AND day < ${end} ORDER BY day`,
    sql()<{ title: string; status: string; job: string | null; done_at: string | null; output: string }>`
      SELECT t.title, t.status, j.title AS job, t.done_at, t.output FROM tasks t LEFT JOIN jobs j ON j.id = t.job_id
      WHERE t.workspace_id = ${workspaceId} AND lower(t.assignee) = lower(${member})
        AND (t.status <> 'done' OR (t.done_at >= ${weekStart}::date AND t.done_at < ${end}::date))
      ORDER BY t.status, t.updated_at DESC LIMIT 30`,
  ]);
  return { checkins, tasks };
}
