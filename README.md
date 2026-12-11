# ⛅ Barometer: your team's morning weather report

Async standup check-ins go in. A 60-second team weather report streams out: **who's blocked on whom**, **who's been
under pressure for days**, and **what to unblock first**. Every day is saved, so tomorrow's forecast knows today's climate.

Each team also gets a **Stock** page: a shared inventory with receive and issue actions, low-stock alerts and a full
movement log.

Netlify Unwrapped 2026 · Week 2 · **Work Tools** theme.

## Submission copy

- **One-line pitch:** Barometer turns your team's 20-second async check-ins into a streamed morning "weather report" that
  finds the dependency chains, slipping blockers and quiet burnout that no single standup update shows.
- **How it uses Netlify primitives:** Netlify Database stores every team, check-in and daily forecast. Those stored
  history trends feed each forecast, the 14-day climate strip and the live cross-team pulse. Netlify AI Gateway streams
  the forecast from Claude with no API keys of our own.

## Judge path (30 seconds)

1. Open the site and click **▶ Try the demo team**. It creates a private copy of a 6-person team with two weeks of history.
2. The forecast starts streaming by itself. It should spot the chain *Marcus → Jun → Sofia* and Priya's three-day staging blocker.
3. Add yourself as a teammate (try a blocker that names someone), then click **Regenerate**. The forecast adapts.
4. Tap any day in the **14-day climate** strip to read that day's saved forecast.
5. Open the **Stock** tab. Use − / + for quick changes, or **Adjust** to receive or issue an amount with a reason. Watch the
   tiles, the low-stock badges and the activity log update.

## How the primitives are the engine

| Feature | Netlify Database | Netlify AI Gateway |
|---|---|---|
| Check-ins (one per person per day, upserted) | ✅ `checkins` | |
| Forecast reads the last 7 days of energy and blockers per person | ✅ history query | ✅ prompt context |
| Streamed forecast (NDJSON → progressive render) | | ✅ `messages.stream` |
| Forecast saved, with pressure score and condition | ✅ `forecasts` | ✅ model-emitted meta |
| 14-day climate strip, archive of past forecasts | ✅ `generate_series` join | |
| Landing page live pulse (teams/check-ins today, recent forecasts) | ✅ cross-team aggregate | |
| Stock items, atomic adjustments that can't go below zero, movement log | ✅ `stock_items`, `stock_moves` | |

Resilience:
- If the configured model isn't available on the gateway, the forecaster falls back from `claude-opus-5-5` to
  `claude-sonnet-5-5` to `claude-haiku-4-5`. Override the model with the `FORECAST_MODEL` environment variable.
- If the gateway is rate-limited or down, a clearly labelled backup forecast (built from the data, no AI) streams instead,
  so the user never hits a dead end.
- The schema is created on first request (`CREATE TABLE IF NOT EXISTS`), so a fresh database needs no migration step.

## Layout

```
public/                    static front end (no build step): index.html, app.js, stock.js, style.css
netlify/functions/api.mts  single API function at /api/*
netlify/lib/db.mts         Netlify Database queries (@netlify/database)
netlify/lib/stock.mts      stock tables, queries and demo inventory
netlify/lib/forecast.mts   prompt, AI Gateway streaming, meta parsing, offline forecaster
netlify/lib/demo.mts       one-click demo team seed
```

API: `GET /api/pulse`, `POST /api/demo`, `POST /api/workspaces`, `GET /api/workspaces/:id`,
`POST /api/workspaces/:id/checkins`, `GET|POST /api/workspaces/:id/forecast`,
`GET|POST /api/workspaces/:id/stock`, `PATCH|DELETE /api/workspaces/:id/stock/:item`,
`POST /api/workspaces/:id/stock/:item/adjust`. Every call takes `?day=YYYY-MM-DD`,
which is the browser's local date.

## Deploy

Connect this repository in Netlify (**Add new project → Import an existing project**). No build command is needed:
`netlify.toml` publishes `public/` and bundles `netlify/functions/`. Or use the CLI:

```bash
npm install
```

```bash
npx netlify login
```

```bash
npx netlify init
```

```bash
npx netlify db init
```

```bash
npx netlify deploy --prod
```

`netlify db init` provisions Netlify Database, and Netlify sets `NETLIFY_DB_URL` for you. AI Gateway is on by default
for functions: Netlify injects `ANTHROPIC_API_KEY` and `ANTHROPIC_BASE_URL`, so nothing needs configuring. After
deploying, open the site, click the demo button, and confirm the forecast is **not** labelled "Backup forecast". If it
is, check the function logs for the gateway error.

Local dev: `npx netlify dev` (needs a linked site for the database and gateway credentials).

**Code freeze:** finish every deploy before **Mon Dec 14, 2026, 11:59 PM PT**, and push nothing after that.
