# ⛅ Barometer: your team's morning weather report

Async standup check-ins go in. A 60-second team weather report streams out: **who's blocked on whom**, **who's been
under pressure for days**, and **what to unblock first**. Every day is saved, so tomorrow's forecast knows today's climate.

Each team also gets a **Trading desk**: a shared paper portfolio on real market prices. It includes a streamed AI
**pre-trade check** on every order, a daily **desk forecast** on the book's risk, and performance against the S&P 500.

Netlify Unwrapped 2026 · Week 2 · **Work Tools** theme.

## Submission copy

- **One-line pitch:** Barometer turns your team's 20-second async check-ins into a streamed morning "weather report"
  that finds the dependency chains, slipping blockers and quiet burnout that no single standup update shows. It then
  applies the same forecaster to the team's shared paper-trading desk.
- **How it uses Netlify primitives:**
  - Netlify Database stores every team, check-in, forecast, trade, position and cached market quote.
  - Trade fills are single atomic SQL statements: cash can't go negative and you can't sell what you don't hold.
  - The equity curve is replayed from the trade log.
  - Netlify AI Gateway streams the standup forecast, the desk briefing and the pre-trade checks from Claude, with no
    API keys of our own.

## Judge path (60 seconds)

1. Open the site and click **Try the demo team**. This creates a private copy of a 6-person team with two weeks of
   history.
2. The forecast starts streaming by itself. It should spot the chain *Marcus → Jun → Sofia* and Priya's three-day
   staging blocker. Each check-in card shows that person's energy trend line.
3. Add yourself as a teammate (try a blocker that names someone), then click **Regenerate**. The forecast adapts.
4. Tap any day in the **14-day climate** strip to read that day's saved forecast.
5. Open the **Trading desk** tab:
   - The desk already holds positions bought at real historical closes, each with the trader's thesis.
   - The desk forecast streams in, flagging concentration and overlap and asking which theses to revisit.
   - Hover the performance chart to compare the desk with the S&P 500.
6. In the **Order ticket**:
   - Search any ticker (try `META`) and press **$5k**.
   - Click **Pre-trade check** to stream a sizing, overlap and exit review of the order.
   - Click **Buy**. The fill lands in the blotter, positions, cash and the leaderboard.

## How the primitives are the engine

| Feature | Netlify Database | Netlify AI Gateway |
|---|---|---|
| Check-ins (one per person per day, upserted) | ✅ `checkins` | |
| Forecast reads the last 7 days of energy and blockers per person | ✅ history query | ✅ prompt context |
| Streamed forecast (NDJSON → progressive render) | | ✅ `messages.stream` |
| Forecast saved, with pressure score and condition | ✅ `forecasts` | ✅ model-emitted meta |
| 14-day climate strip, per-person energy trends, forecast archive | ✅ `generate_series` join | |
| Landing page live pulse (teams/check-ins today, recent forecasts) | ✅ cross-team aggregate | |
| Market quotes and price history, cached with a time-to-live | ✅ `market_quotes`, `market_history` | |
| Orders filled at the server's quote in one atomic statement | ✅ `portfolios`, `positions`, `trades` | |
| Equity curve vs S&P 500, replayed from the trade log | ✅ trade replay over daily closes | |
| Desk forecast: exposure, movers, theses to revisit (saved daily) | ✅ `market_briefings` | ✅ streamed |
| Pre-trade check: size, overlap, thesis, exit | ✅ book context | ✅ streamed |
| Shared watchlist and trader leaderboard (realized P&L) | ✅ `watchlist`, aggregate | |

### Market data

- Prices come from Yahoo Finance's public chart API, with Stooq as a fallback. Neither needs an API key.
- Quotes are cached in the database for 60 seconds.
- If both sources are unreachable, the desk switches to a clearly labelled simulated feed (a banner, plus a tag on
  every price), so the demo never dead-ends.
- Unknown tickers are rejected, so you can't trade a made-up symbol.
- Orders fill at the server's quote, never at a price sent by the browser.
- **This is paper trading on delayed data, for teams to practise and discuss. It is not investment advice. The AI is
  told to give risk awareness and never buy or sell calls.**

### Resilience

- If the configured model isn't available on the gateway, the forecaster falls back from `claude-opus-5-5` to
  `claude-sonnet-5-5` to `claude-haiku-4-5`. Override the model with the `FORECAST_MODEL` environment variable.
- If the gateway is rate-limited or down, a clearly labelled backup (built from the data, no AI) streams instead, for
  the standup forecast, the desk forecast and the pre-trade check.
- AI endpoints are throttled per team, so one judge mashing a button can't drain the gateway.
- The schema is created on first request (`CREATE TABLE IF NOT EXISTS`), so a fresh database needs no migration step.

## Layout

```
public/                    static front end (no build step)
  index.html, style.css    shell and the frosted-glass design
  app.js                   router, landing page, standup
  trading.js               trading desk: tiles, desk forecast, charts, positions, blotter, ticket, watchlist
  charts.js                dependency-free SVG line chart (hover crosshair) and sparklines
netlify/functions/api.mts  single API function at /api/*
netlify/lib/db.mts         standup tables and queries (@netlify/database)
netlify/lib/forecast.mts   standup prompt, AI Gateway streaming with model fallback, offline forecaster
netlify/lib/market.mts     quotes, history and search (Yahoo → Stooq → labelled simulation), database cache
netlify/lib/trading.mts    portfolio tables, atomic fills, portfolio view, equity curve, demo desk seed
netlify/lib/desk-ai.mts    desk forecast and pre-trade check prompts, and their offline versions
netlify/lib/demo.mts       one-click demo team seed
```

### API

Every call takes `?day=YYYY-MM-DD`, which is the browser's local date.

Standup:
- `GET /api/pulse`
- `POST /api/demo`
- `POST /api/workspaces`
- `GET /api/workspaces/:id`
- `POST /api/workspaces/:id/checkins`
- `GET|POST /api/workspaces/:id/forecast`

Market:
- `GET /api/market/search?q=`
- `GET /api/market/quote/:symbol?range=1d|5d|1mo|3mo|6mo|1y`

Trading desk:
- `GET /api/workspaces/:id/trading`
- `GET /api/workspaces/:id/trading/equity?range=`
- `POST /api/workspaces/:id/trading/orders` with `{symbol, side, qty | dollars, trader, note}`
- `POST /api/workspaces/:id/trading/precheck` (streamed)
- `POST /api/workspaces/:id/trading/briefing` (streamed)
- `POST|DELETE /api/workspaces/:id/trading/watchlist`
- `POST /api/workspaces/:id/trading/reset`

## Deploy (no dev tools needed)

1. In Netlify, choose **Add new project → Import an existing project → GitHub**, and pick this repository.
2. Leave the build command empty. `netlify.toml` publishes `public/` and bundles `netlify/functions/`.
3. Click **Deploy**.
   - Netlify Database is provisioned automatically, because the project depends on `@netlify/database`.
   - AI Gateway is on by default for functions.
   - You don't need to set anything.
4. Open the site, click the demo button, and check two things:
   - The standup forecast is **not** labelled "Backup forecast".
   - The Trading desk does **not** show the "simulated prices" banner.

   If either one appears, the function logs (**Logs → Functions**) show why.

Every push to `main` redeploys automatically.

Optional environment variables:
- `FORECAST_MODEL`: pins a model.
- `YAHOO_FINANCE_BASE` and `STOOQ_BASE`: point the market feeds at a mirror.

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
