// The demo team's office: desks, AI teammates, two live jobs (plus one shipped), linked work, chat and last week's report.
// It tells the same story as the standup demo: a staging migration is holding up billing work.
import { sql } from "./db.mts";
import { addDays, saveWeekly, weekStartOf } from "./reports.mts";

const ROLES: Record<string, string> = {
  Priya: "Backend engineer", Marcus: "Frontend engineer", Jun: "Product designer",
  Sofia: "Product manager", Dev: "Infrastructure", Ana: "QA lead",
};

const AGENTS = [
  { name: "Atlas", role: "Research analyst", tier: "balanced", instructions: "Answer with evidence from the office data first, then reasoning. Lead with the answer. Flag what you're unsure of." },
  { name: "Quill", role: "Writer & editor", tier: "fast", instructions: "Turn rough notes into clear docs, announcements and runbooks. Plain words, short sentences, active voice. Match the team's tone: friendly, direct." },
  { name: "Ledger", role: "Desk risk analyst", tier: "balanced", instructions: "Watch the team's paper-trading desk for concentration, overlap and theses that need revisiting. Never give buy or sell advice." },
];

const PRICING_SCAN = `### Competitor pricing scan: metered API billing

| | Unit | Free allowance | Overage |
|---|---|---|---|
| **Rival A** | per 1k API calls | 10k / month | $0.80 |
| **Rival B** | per 1k API calls | none | $0.65, volume tiers from 5M |
| **Rival C** | per API call bundle | 25k / month | $1.00 per 1k |

- All three meter by API call; none meter by seat on API plans.
- Two of three include a free monthly allowance, which makes "first call is free" the norm.
- Rival B is cheapest at scale but has no allowance, so small teams pay from call one.

### Notes for review
- Figures are illustrative from the team's notes, not live pricing pages: check before quoting externally.
- Suggest Sofia compares our included tier with Rival C's 25k before locking tiers.`;

export async function seedDemoOffice(id: string, today: string) {
  const s = sql();
  const at = (daysBack: number, hhmm = "15:20") => `${addDays(today, -daysBack)}T${hhmm}:00Z`;

  await Promise.all(Object.entries(ROLES).map(([name, role]) => s`INSERT INTO members (workspace_id, name, role) VALUES (${id}, ${name}, ${role}) ON CONFLICT DO NOTHING`));
  for (const a of AGENTS) { // in order, so Atlas is listed first everywhere
    await s`INSERT INTO agents (workspace_id, name, role, instructions, provider, tier, created_by)
      VALUES (${id}, ${a.name}, ${a.role}, ${a.instructions}, 'claude', ${a.tier}, 'Sofia')`;
  }

  const job = async (title: string, brief: string, due: number | null, status: string, createdBack: number, plan = "") => {
    const r = await s<{ id: number }>`INSERT INTO jobs (workspace_id, title, brief, status, due_on, created_by, plan, plan_source, created_at)
      VALUES (${id}, ${title}, ${brief}, ${status}, ${due == null ? null : addDays(today, due)}, 'Sofia', ${plan}, ${plan ? "ai" : ""}, ${at(createdBack, "09:40")})
      RETURNING id`;
    return r[0].id;
  };
  const billing = await job(
    "Launch usage-based billing",
    "Move Pro and Team plans to metered billing: charge per API call above an included tier. Needs the schema migration, verified webhook retries, a new plan picker, updated pricing page and an end-to-end suite.",
    9, "active", 6,
    `### Plan\nStaging migration is the critical path: webhook verification, the e2e suite and the plan picker all wait on it. Pricing tiers gate the design work, so lock them first.\n### Tasks\n1. **Migrate staging DB to the billing schema**: Dev · 6h · owns staging\n2. **Lock pricing tiers**: Sofia · 3h · product call\n3. **Competitor pricing scan**: Atlas · 2h · research fits an AI teammate\n4. **Checkout v2 mocks for metered plans**: Jun · 6h · after tiers\n5. **Plan picker for metered plans**: Marcus · 8h · after mocks\n6. **Verify webhook retries end-to-end**: Priya · 4h · after migration\n7. **E2E suite for metered checkout**: Ana · 6h · after migration\n8. **Draft the launch announcement**: Quill · 2h · writing\n### Risks\n- Dev is carrying on-call and the migration at once.\n- Three tasks queue behind one environment.`,
  );
  const soc2 = await job(
    "SOC 2 evidence sprint",
    "Collect Q4 evidence for the auditor: access reviews, CI branch protections, vendor DPAs and an incident-response runbook.",
    20, "active", 4,
  );
  const checkout = await job("Checkout validation", "Inline validation for the checkout form, with a regression pass.", -2, "done", 12);

  const task = (job: number, title: string, assignee: string, status: string, hours: number, doneBack: number | null = null, detail = "", output = "") =>
    s`INSERT INTO tasks (workspace_id, job_id, title, detail, assignee, status, estimate_h, created_by, created_at, updated_at, done_at, output, output_by, output_source, sort)
      VALUES (${id}, ${job}, ${title}, ${detail}, ${assignee}, ${status}, ${hours}, 'Sofia', ${at(6, "10:00")},
        ${doneBack != null ? at(doneBack) : output ? new Date(Date.now() - 50 * 60_000).toISOString() : at(1, "11:00")},
        ${doneBack != null ? at(doneBack) : null}, ${output}, ${output ? assignee : ""}, ${output ? "ai" : ""},
        (SELECT COALESCE(MAX(sort), 0) + 1 FROM tasks WHERE workspace_id = ${id}))`;

  await task(billing, "Idempotency keys on /charges", "Priya", "done", 6, 3, "Retried charge requests never double-bill.");
  await task(billing, "Invoice PDF endpoint", "Priya", "done", 5, 5, "GET /invoices/:id.pdf returns a branded PDF.");
  await task(billing, "Migrate staging DB to the billing schema", "Dev", "doing", 6, null, "Staging runs the new schema with production-like data.");
  await task(billing, "Lock pricing tiers", "Sofia", "doing", 3, null, "Included calls and overage price agreed for Pro and Team.");
  await task(billing, "Checkout v2 mocks for metered plans", "Jun", "doing", 6, null, "Figma frames for metered Pro and Team plans.");
  await task(billing, "Competitor pricing scan (3 rivals)", "Atlas", "review", 2, null, "Table of how three rivals meter API usage.", PRICING_SCAN);
  await task(billing, "Verify webhook retries end-to-end", "Priya", "todo", 4, null, "Retries proven on staging with a forced failure.");
  await task(billing, "Plan picker for metered plans", "Marcus", "todo", 8, null, "New picker with a usage estimate, behind a flag.");
  await task(billing, "E2E suite for metered checkout", "Ana", "todo", 6, null, "Green e2e run covering upgrade, overage and downgrade.");
  await task(billing, "Draft the launch announcement", "Quill", "todo", 2, null, "Customer email and changelog entry, ready for review.");
  await task(soc2, "Export Q4 access reviews", "Dev", "done", 3, 2, "CSV of every access review with approver and date.");
  await task(soc2, "Screenshot CI branch protections", "Ana", "done", 1, 4, "Evidence for every protected branch.");
  await task(soc2, "Vendor list with signed DPAs", "Sofia", "todo", 3, null, "Every vendor with its DPA link and renewal date.");
  await task(soc2, "Incident-response runbook draft", "Quill", "todo", 3, null, "Runbook covering severity levels, roles and comms templates.");
  await task(checkout, "Inline card validation", "Marcus", "done", 6, 8, "Errors appear as you type, not on submit.");
  await task(checkout, "Regression pass on checkout", "Ana", "done", 4, 7, "Full regression with no open P1s.");

  const link = (member: string, title: string, digest: string, back: number) =>
    s`INSERT INTO work_links (workspace_id, member, kind, title, digest, summary, created_at)
      VALUES (${id}, ${member}, 'note', ${title}, ${digest}, '', ${at(back, "16:05")})`;
  await Promise.all([
    link("Priya", "Billing webhooks: retry policy PR",
      "PR #482 (merged): exponential backoff for billing webhooks, 5 attempts over 2 hours, then a dead-letter queue. +412/−88 across 9 files. Follow-up: needs end-to-end verification on staging once the schema migration lands.", 3),
    link("Jun", "Checkout v2 mocks: status",
      "Figma file 'Checkout v2': 14 frames done for flat plans. Metered variants are waiting on final pricing tiers. Exploring a live usage meter inside the plan picker.", 1),
    link("Dev", "On-call log this week",
      "Paged 6 times: 3 noisy disk alerts on the read replica, 2 queue-depth spikes, 1 real incident (expired TLS cert on the webhook relay, fixed in 18 minutes). Staging migration started Thursday, about 60% done.", 1),
  ]);

  const chat: [string, string, string, number][] = [
    ["Sofia", "human", "Morning all ☕ Pricing tiers locked by 11, promise.", 95],
    ["Dev", "human", "Staging migration is at about 60%. The pager was loud again overnight, so I'm slower than I'd like.", 88],
    ["Priya", "human", "@Dev ping me the second it's done. I'll verify webhook retries right after.", 80],
    ["Jun", "human", "Metered checkout mocks are waiting on the tiers. Flat plans are done in Figma.", 61],
    ["Atlas", "ai", "I finished the competitor pricing scan for the billing launch. It's in **Review** on the job board. Short version: all three rivals meter by API call, and two include a free monthly allowance.", 46],
    ["Marcus", "human", "Picking up the plan picker once mocks land. Until then I'm on dark mode tokens.", 31],
  ];
  for (const [author, kind, body, mins] of chat) {
    await s`INSERT INTO messages (workspace_id, channel, author, kind, body, created_at)
      VALUES (${id}, 'lounge', ${author}, ${kind}, ${body}, now() - (${mins} * interval '1 minute'))`;
  }

  const lastWeek = addDays(weekStartOf(today), -7);
  await saveWeekly(id, lastWeek, {
    pressure: 41,
    condition: "partly",
    headline: "Partly cloudy: checkout validation shipped, staging drift on the horizon",
    source: "ai",
    body: `## Partly cloudy: checkout validation shipped, staging drift on the horizon
### The week in one breath
Six people checked in every day and closed out the checkout validation job. Energy held near 3.8/5 until Friday, when staging drift started to show.
### Shipped
- **Marcus**: inline card validation.
- **Ana**: full checkout regression with no open P1s.
### Weather
Mostly fair. **Dev**'s on-call load rose late in the week; worth watching.
### Next week
1. **Dev**: start the staging migration early.
2. **Sofia**: lock pricing tiers so design can move.
3. **Priya**: line up webhook verification for when staging is ready.`,
  }, { seeded: true });
}
