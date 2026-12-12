# ⛅ Barometer: the online office for async teams

Barometer is a team's office on the web. People take a desk, check in, chat in the Lounge and work through jobs on a
board. Their AI teammates sit at desks too. Every morning a 60-second **weather report** streams in: **who's blocked on
whom**, **who's been under pressure for days**, and **what to unblock first**.

- **Office floor:** live desks with presence and status, rooms, a noticeboard of everything that happened, and a
  Lounge chat where `@Atlas` (or any AI teammate) answers in the thread.
- **Jobs:** describe a project, and AI splits it into owned, estimated tasks on a drag-and-drop board. It balances the
  work across people and AI teammates by workload and today's energy. AI teammates can do their own tasks, and a human
  approves the deliverable.
- **Reports:** an AI weekly report and per-person work summaries, built from check-ins, shipped tasks and linked work.
- **Linked work:** paste a GitHub PR, repo, issue, commit or profile, a doc URL, or a note. The AI reads it, summarises
  it and folds it into that person's weekly summary.
- **AI team ("bring your own AI"):** add teammates powered by Claude, GPT or Gemini through Netlify AI Gateway, or by
  your own AI endpoint. Each one reads the live office and can be DM'd, @mentioned or assigned tasks.
- **Accounts:** optional sign-in, so your offices follow you. Nothing is behind a login. The demo is one click.
- **Trading desk:** a shared paper portfolio on real stock prices, with **TradingView** live charts, a market map,
  headlines and a ticker tape. It has an AI pre-trade check on every order and a daily desk forecast.

Netlify Unwrapped 2026 · Week 2 · **Work Tools** theme.

## Submission copy

- **One-line pitch:** Barometer is an online office where humans and AI teammates work side by side. It turns 20-second
  check-ins into a streamed morning weather report, splits jobs into tasks, summarises the work you link, and writes
  the weekly report.
- **How it uses Netlify primitives:**
  - Netlify Database is the office's memory: accounts, sessions, desks, presence, chat, AI teammates, jobs, tasks,
    linked work, check-ins, forecasts, weekly reports, summaries, trades and cached quotes.
  - The noticeboard and the weekly stats are single SQL queries across all of it.
  - Netlify AI Gateway streams every AI feature, with no API keys of our own:
    - the forecast, job splitting and weekly reports
    - work summaries and link summaries
    - AI teammates' replies and deliverables
    - the desk briefing and the pre-trade checks
  - Teams choose each AI teammate's provider: Claude, GPT or Gemini.

## Judge path (90 seconds)

1. Open the site and click **Walk into the demo office**.
   - This creates a private copy of a 6-person team with two weeks of history, three AI teammates and two live jobs.
   - The morning forecast streams by itself.
2. **Office:**
   - Type a name to take a desk (no account needed).
   - In the Lounge, ask `@Atlas what's the critical path?` and watch Atlas answer from the office's live data.
3. **Jobs:**
   - Open **+ New job**, describe a project, and press **Create & split with AI**. The plan streams, then the tasks
     land on the board with owners and estimates.
   - Drag a card between columns.
   - Open a task owned by Quill and click **Have Quill do this**. Then approve the deliverable.
4. **Reports:**
   - Click **Write this week's report**.
   - Click **Link work** and paste a public GitHub PR URL. The AI reads it and summarises it.
   - Click **Summarise week** on a person.
5. **AI team:**
   - Click **Add your AI**, pick a template and an engine (Claude, GPT, Gemini, or your own endpoint), then chat with it.
6. **Trading:**
   - TradingView's live chart, market map and headlines load, with the desk's own book alongside.
   - Search `META`, press **$5k**, then click **Pre-trade check**, then **Buy**.

## How the primitives are the engine

| Feature | Netlify Database | Netlify AI Gateway |
|---|---|---|
| Accounts and sessions (scrypt hashes, hashed session tokens, HttpOnly cookie) | ✅ `users`, `sessions`, `memberships` | |
| Desks, presence heartbeats, rooms, status and focus mode | ✅ `members`, `presence` | |
| Lounge chat and DMs, polled by id | ✅ `messages` | ✅ @mention replies, streamed |
| AI teammates: name, role, instructions, provider, tier | ✅ `agents` | ✅ Claude / GPT / Gemini |
| Jobs split into owned, estimated tasks (balanced by workload and energy) | ✅ `jobs`, `tasks` | ✅ streamed plan + JSON task list |
| AI teammate does a task, human approves | ✅ task output, review status | ✅ streamed deliverable |
| Linked work: GitHub PRs/repos/issues/commits/profiles, URLs, notes | ✅ `work_links` | ✅ streamed summary |
| Weekly report from the week's stats (saved, with an archive) | ✅ `weekly_reports`, one stats query | ✅ streamed |
| Per-person work summaries | ✅ `work_summaries` | ✅ streamed |
| Noticeboard: check-ins, shipped tasks, AI work, trades, links, reports | ✅ one `UNION` query | |
| Morning forecast from 7 days of energy and blockers | ✅ `checkins`, `forecasts` | ✅ streamed |
| Paper trading on real prices, atomic fills, equity vs S&P 500 | ✅ `portfolios`, `positions`, `trades` | ✅ desk forecast, pre-trade check |

### Bring your own AI

Each AI teammate picks an engine:

- **Claude:** always available through AI Gateway. There are three tiers: fast, balanced and deep.
- **GPT** or **Gemini:** through AI Gateway, if the provider is enabled for the site. Override the models with
  `OPENAI_MODEL` or `GEMINI_MODEL`.
- **Your own endpoint:** Barometer `POST`s JSON to your HTTPS URL:

  ```json
  {
    "kind": "chat",
    "office": "Acme Payments",
    "agent": { "name": "Lint", "role": "Code reviewer" },
    "instructions": "…",
    "input": "What's the riskiest thing right now?",
    "from": "Priya",
    "system": "…full prompt, including the live office context…"
  }
  ```

  For tasks, `kind` is `"task"`, and the payload includes a `task: {title, detail}` field.

  Reply in any of these forms:
  - JSON `{ "reply": "..." }` (`output`, `text` or OpenAI-style `choices` also work)
  - plain text
  - server-sent events

  The 25-second timeout applies.

If GPT, Gemini or your endpoint can't answer, Claude steps in and a note in the reply says so.

Requests to your endpoint and to linked URLs are checked against private and internal addresses. This includes
redirects and IPv4-mapped IPv6 addresses. There's also a timeout and a size cap.

### Market data and TradingView

- The **live chart, market map, headlines and ticker tape** are TradingView's official embeddable widgets.
  TradingView has no public data API, so the widgets render in the browser.
- **Orders fill at the server's own quote**: Yahoo Finance's public chart API, with Stooq as a fallback, cached in the
  database for 60 seconds. They never fill at a price sent by the browser.
- If TradingView is blocked, for example by an extension, each panel says so and the desk keeps working on its own
  feed.
- If both price sources are unreachable, the desk switches to a clearly labelled simulated feed, so the demo never
  dead-ends.
- **This is paper trading for teams to practise and discuss. It is not investment advice. The AI is told to give risk
  awareness and never buy or sell calls.**

### Resilience

- Claude falls back from `claude-opus-5-5` to `claude-sonnet-5-5` to `claude-haiku-4-5` if a model isn't available.
- If the gateway is down, a clearly labelled backup built from the data streams instead, so the demo never dead-ends.
  Saved backups are labelled as built-in. An AI teammate's deliverable or a link summary is never saved from a backup.
- AI endpoints and chat are throttled per team. Sign-in attempts are throttled per email.
- The schema is created on first request (`CREATE TABLE IF NOT EXISTS`), so a fresh database needs no migration step.

## Layout

```
public/                      static front end (no build step)
  index.html, style.css      shell and the frosted-glass design
  app.js                     router, landing page, office header, standup
  lib.js                     shared helpers: API, streaming, markdown, avatars, presence, dialogs
  auth.js                    optional sign-in / account menu
  office.js                  office floor: desks, rooms, Lounge chat, noticeboard, forecast card
  jobs.js                    jobs, AI split, drag-and-drop board, workload, task dialog
  reports.js                 weekly report, day-by-day, linked work, per-person summaries
  agents.js                  AI team: add your AI, DMs, recent AI work
  trading.js, tv.js          trading desk and TradingView widgets
  charts.js                  dependency-free SVG charts
netlify/functions/api.mts    single API function at /api/*
netlify/lib/
  http.mts                   JSON helpers, throttling, NDJSON AI streaming
  ai.mts                     Claude / GPT / Gemini / webhook streaming with fallback
  safe-fetch.mts             SSRF-safe fetch for linked work and custom endpoints
  auth.mts                   accounts, sessions, memberships
  office.mts                 office schema: desks, presence, chat, agents, jobs, tasks, noticeboard
  work.mts                   linked work: GitHub reader, page reader, notes
  reports.mts                weekly stats, reports and summaries
  office-ai.mts              prompts for split, reports, summaries, links and AI teammates (+ offline versions)
  routes-office.mts          office, jobs, reports, links, agents and auth routes
  demo-office.mts            demo office seed (desks, agents, jobs, chat, last week's report)
  db.mts, forecast.mts       standup tables, forecast prompt
  market.mts, trading.mts    quotes and history, portfolio and fills
  desk-ai.mts, demo.mts      desk prompts, demo team seed
```

### API

Every call takes `?day=YYYY-MM-DD`, which is the browser's local date. Streamed endpoints return NDJSON
(`delta`, `notice`, `done`, `error`).

- Auth:
  - `GET /api/auth/me`
  - `POST /api/auth/signup|login` (optional `workspace` to join)
  - `POST /api/auth/logout`
- Office:
  - `GET /api/workspaces/:id/office`
  - `POST …/presence`
  - `POST …/members`
  - `GET|POST …/messages?channel=lounge&after=`
- Jobs:
  - `GET|POST …/jobs`
  - `PATCH|DELETE …/jobs/:id`
  - `POST …/jobs/:id/split` (streamed)
  - `POST …/tasks`
  - `PATCH|DELETE …/tasks/:id`
  - `POST …/tasks/:id/work` (streamed)
- Reports:
  - `GET …/reports?week=`
  - `POST …/reports/weekly` (streamed)
  - `POST …/reports/summary` with `{member}` (streamed)
- Linked work:
  - `GET|POST …/links`
  - `DELETE …/links/:id`
  - `POST …/links/:id/summarize` (streamed)
- AI team:
  - `GET|POST …/agents`
  - `PATCH|DELETE …/agents/:id`
  - `GET …/agents/:id/messages`
  - `POST …/agents/:id/chat` (streamed)
- Standup:
  - `GET /api/pulse`
  - `POST /api/demo`
  - `POST /api/workspaces`
  - `GET /api/workspaces/:id`
  - `POST …/checkins`
  - `GET|POST …/forecast`
- Trading:
  - `GET /api/market/search?q=`
  - `GET /api/market/quote/:symbol`
  - `GET …/trading`
  - `GET …/trading/equity`
  - `POST …/trading/orders|precheck|briefing|reset`
  - `POST|DELETE …/trading/watchlist`

## Deploy (no dev tools needed)

1. In Netlify, choose **Add new project → Import an existing project → GitHub**, and pick this repository.
2. Leave the build command empty. `netlify.toml` publishes `public/` and bundles `netlify/functions/`.
3. Click **Deploy**.
   - Netlify Database is provisioned automatically, because the project depends on `@netlify/database`.
   - AI Gateway is on by default for functions.
   - You don't need to set anything.
4. Open the site, click the demo button, and check three things:
   - The forecast is **not** labelled "Backup forecast".
   - The Trading tab's TradingView panels load.
   - The Trading tab does **not** show the "simulated prices" banner.

   If something's off, the function logs (**Logs → Functions**) show why.

Every push to `main` redeploys automatically.

Optional environment variables:

| Variable | What it does |
|---|---|
| `GITHUB_TOKEN` | A read-only GitHub token. It raises GitHub's rate limit for linked work from 60 to 5,000 requests an hour. |
| `FORECAST_MODEL` | Pins the Claude model for deep-tier work. |
| `OPENAI_MODEL`, `GEMINI_MODEL` | Pin the GPT or Gemini model for AI teammates. |
| `YAHOO_FINANCE_BASE`, `STOOQ_BASE`, `GITHUB_API_BASE` | Point the feeds at a mirror. |

`ALLOW_PRIVATE_FETCH=1` turns off the private-address check. Use it for local testing only.

With the CLI instead:

```bash
npm install -g netlify-cli
```

```bash
netlify login
```

```bash
netlify init
```

```bash
netlify deploy --prod
```

**Code freeze:** finish every deploy before **Mon Dec 14, 2026, 11:59 PM PT**, and push nothing after that.
