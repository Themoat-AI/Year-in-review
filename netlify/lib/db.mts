// Netlify Database: every piece of team state lives here.
import { getDatabase } from "@netlify/database";

type SQL = ReturnType<typeof getDatabase>["sql"];

let sqlClient: SQL | null = null;
let ready: Promise<void> | null = null;

export function sql(): SQL {
  if (!sqlClient) sqlClient = getDatabase().sql;
  return sqlClient;
}

/** Creates the schema on first use (idempotent), once per warm function instance. */
export function ensureSchema(): Promise<void> {
  if (!ready) {
    const s = sql();
    ready = (async () => {
      await s`CREATE TABLE IF NOT EXISTS workspaces (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        is_demo BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`;
      await s`CREATE TABLE IF NOT EXISTS checkins (
        id SERIAL PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        day DATE NOT NULL,
        author TEXT NOT NULL,
        energy SMALLINT NOT NULL CHECK (energy BETWEEN 1 AND 5),
        yesterday TEXT NOT NULL DEFAULT '',
        today TEXT NOT NULL DEFAULT '',
        blockers TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (workspace_id, day, author)
      )`;
      await s`CREATE TABLE IF NOT EXISTS forecasts (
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
      await s`CREATE INDEX IF NOT EXISTS checkins_ws_day ON checkins (workspace_id, day)`;
    })().catch((err) => {
      ready = null; // retry on the next request
      throw err;
    });
  }
  return ready;
}

export type Checkin = {
  id: number;
  day: string;
  author: string;
  energy: number;
  yesterday: string;
  today: string;
  blockers: string;
  created_at: string;
};

export type Forecast = {
  day: string;
  pressure: number;
  condition: string;
  headline: string;
  body: string;
  source: string;
  created_at: string;
};

export async function getWorkspace(id: string) {
  const rows = await sql()<{ id: string; name: string; is_demo: boolean }>`
    SELECT id, name, is_demo FROM workspaces WHERE id = ${id}`;
  return rows[0] ?? null;
}

export async function createWorkspace(id: string, name: string, isDemo = false) {
  await sql()`INSERT INTO workspaces (id, name, is_demo) VALUES (${id}, ${name}, ${isDemo})`;
}

export async function checkinsForDay(workspaceId: string, day: string) {
  return sql()<Checkin>`
    SELECT id, to_char(day, 'YYYY-MM-DD') AS day, author, energy, yesterday, today, blockers, created_at
    FROM checkins WHERE workspace_id = ${workspaceId} AND day = ${day}
    ORDER BY created_at ASC`;
}

/** Energy per person for the N days before `day` — the "climate" the AI reads trends from. */
export async function energyHistory(workspaceId: string, day: string, days = 7) {
  return sql()<{ author: string; day: string; energy: number; blockers: string }>`
    SELECT author, to_char(day, 'YYYY-MM-DD') AS day, energy, blockers
    FROM checkins
    WHERE workspace_id = ${workspaceId} AND day < ${day} AND day >= (${day}::date - ${days}::int)
    ORDER BY day ASC`;
}

export async function upsertCheckin(
  workspaceId: string,
  day: string,
  c: { author: string; energy: number; yesterday: string; today: string; blockers: string },
) {
  const rows = await sql()<Checkin>`
    INSERT INTO checkins (workspace_id, day, author, energy, yesterday, today, blockers)
    VALUES (${workspaceId}, ${day}, ${c.author}, ${c.energy}, ${c.yesterday}, ${c.today}, ${c.blockers})
    ON CONFLICT (workspace_id, day, author) DO UPDATE SET
      energy = EXCLUDED.energy, yesterday = EXCLUDED.yesterday,
      today = EXCLUDED.today, blockers = EXCLUDED.blockers, created_at = now()
    RETURNING id, to_char(day, 'YYYY-MM-DD') AS day, author, energy, yesterday, today, blockers, created_at`;
  return rows[0];
}

export async function saveForecast(workspaceId: string, day: string, f: Omit<Forecast, "day" | "created_at">) {
  await sql()`
    INSERT INTO forecasts (workspace_id, day, pressure, condition, headline, body, source)
    VALUES (${workspaceId}, ${day}, ${f.pressure}, ${f.condition}, ${f.headline}, ${f.body}, ${f.source})
    ON CONFLICT (workspace_id, day) DO UPDATE SET
      pressure = EXCLUDED.pressure, condition = EXCLUDED.condition, headline = EXCLUDED.headline,
      body = EXCLUDED.body, source = EXCLUDED.source, created_at = now()`;
}

/** Daily climate strip: forecast (if any) plus check-in stats for the last N days. */
export async function climate(workspaceId: string, day: string, days = 14) {
  return sql()<{
    day: string;
    avg_energy: number | null;
    checkins: number;
    blocked: number;
    pressure: number | null;
    condition: string | null;
    headline: string | null;
  }>`
    WITH d AS (
      SELECT generate_series(${day}::date - ${days - 1}::int, ${day}::date, '1 day')::date AS day
    )
    SELECT to_char(d.day, 'YYYY-MM-DD') AS day,
      ROUND(AVG(c.energy)::numeric, 2)::float AS avg_energy,
      COUNT(c.id)::int AS checkins,
      COUNT(c.id) FILTER (WHERE length(trim(c.blockers)) > 0)::int AS blocked,
      f.pressure, f.condition, f.headline
    FROM d
    LEFT JOIN checkins c ON c.workspace_id = ${workspaceId} AND c.day = d.day
    LEFT JOIN forecasts f ON f.workspace_id = ${workspaceId} AND f.day = d.day
    GROUP BY d.day, f.pressure, f.condition, f.headline
    ORDER BY d.day ASC`;
}

export async function getForecast(workspaceId: string, day: string) {
  const rows = await sql()<Forecast>`
    SELECT to_char(day, 'YYYY-MM-DD') AS day, pressure, condition, headline, body, source, created_at
    FROM forecasts WHERE workspace_id = ${workspaceId} AND day = ${day}`;
  return rows[0] ?? null;
}

/** Cross-team pulse for the landing page: proof the database is live. */
export async function globalPulse(day: string) {
  const rows = await sql()<{ teams: number; checkins: number; forecasts: number; avg_energy: number | null }>`
    SELECT
      (SELECT COUNT(DISTINCT workspace_id) FROM checkins WHERE day = ${day})::int AS teams,
      (SELECT COUNT(*) FROM checkins WHERE day = ${day})::int AS checkins,
      (SELECT COUNT(*) FROM forecasts)::int AS forecasts,
      (SELECT ROUND(AVG(energy)::numeric, 2)::float FROM checkins WHERE day = ${day}) AS avg_energy`;
  const recent = await sql()<{ name: string; condition: string; headline: string; pressure: number }>`
    SELECT name, condition, headline, pressure FROM (
      SELECT DISTINCT ON (w.id) w.name, f.condition, f.headline, f.pressure, f.created_at
      FROM forecasts f JOIN workspaces w ON w.id = f.workspace_id
      WHERE NOT w.is_demo
      ORDER BY w.id, f.created_at DESC
    ) latest ORDER BY created_at DESC LIMIT 6`;
  return { ...rows[0], recent };
}
