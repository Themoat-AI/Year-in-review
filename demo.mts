// One-click demo workspace: a believable team with two weeks of history and a story to find.
import { createWorkspace, saveForecast, sql } from "./db.mts";

type Persona = { name: string; role: string };

const TEAM: Persona[] = [
  { name: "Priya", role: "backend" },
  { name: "Marcus", role: "frontend" },
  { name: "Jun", role: "design" },
  { name: "Sofia", role: "product" },
  { name: "Dev", role: "infra" },
  { name: "Ana", role: "QA" },
];

// Background work per role, rotated through the history.
const WORK: Record<string, string[]> = {
  backend: ["billing webhooks retry logic", "invoice PDF endpoint", "rate limiter for the public API", "idempotency keys on /charges"],
  frontend: ["checkout form validation", "plan picker redesign", "dark mode tokens", "account settings page"],
  design: ["onboarding illustrations", "pricing page variants", "empty states", "checkout v2 mocks"],
  product: ["Q1 roadmap draft", "customer interviews synthesis", "pricing experiment brief", "launch checklist"],
  infra: ["Postgres 17 upgrade plan", "staging environment refresh", "CI cache tuning", "on-call runbook cleanup"],
  QA: ["e2e suite for checkout", "flaky test triage", "regression pass on billing", "accessibility audit"],
};

// Today: the story the forecast should uncover.
const TODAY: Record<string, { energy: number; yesterday: string; today: string; blockers: string }> = {
  Priya: {
    energy: 2,
    yesterday: "Kept re-running the billing migration locally because staging is still on the old schema.",
    today: "Try again to verify webhook retries end-to-end. Will pair with Ana on test data if staging comes back.",
    blockers: "Staging DB still not migrated (waiting on Dev). Third day I can't verify the billing changes.",
  },
  Marcus: {
    energy: 3,
    yesterday: "Finished checkout form validation, started on plan picker skeleton.",
    today: "Plan picker — but I need final mocks before I can do the layout properly.",
    blockers: "Waiting on Jun's checkout v2 mocks for the plan picker.",
  },
  Jun: {
    energy: 3,
    yesterday: "Explored three directions for checkout v2, shared in Figma.",
    today: "Finalize checkout v2 mocks once pricing copy is locked.",
    blockers: "Can't finalize mocks until Sofia confirms which pricing tiers we're launching with.",
  },
  Sofia: {
    energy: 4,
    yesterday: "Customer interviews — 5 of 6 done, great signal on annual plans.",
    today: "Last interview, then write up the pricing experiment brief.",
    blockers: "",
  },
  Dev: {
    energy: 2,
    yesterday: "Paged twice overnight for the queue backlog. Spent the morning on incident follow-ups.",
    today: "Staging refresh + run the schema migration if on-call is quiet.",
    blockers: "On-call is eating my week. Staging migration keeps slipping.",
  },
};

function shiftDay(day: string, delta: number) {
  const d = new Date(day + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

function rng(seed: number) {
  return () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
}

const CONDITIONS = [
  { max: 25, condition: "sunny" },
  { max: 45, condition: "partly" },
  { max: 60, condition: "cloudy" },
  { max: 78, condition: "rain" },
  { max: 101, condition: "storm" },
];
export function conditionFor(pressure: number) {
  return CONDITIONS.find((c) => pressure < c.max)!.condition;
}

const PAST_HEADLINES: Record<string, string[]> = {
  sunny: ["Clear skies: checkout validation shipped and nobody is blocked", "High pressure ridge — a calm, productive day ahead"],
  partly: ["Mostly sunny with a few dependency clouds over design", "Light breeze of context-switching, otherwise fair"],
  cloudy: ["Overcast: staging drift is starting to slow verification", "Clouds gathering around the billing migration"],
  rain: ["Showers expected — on-call load is spilling into roadmap work", "Steady rain over infra; backend feeling the runoff"],
  storm: ["Storm watch: three people blocked on the same staging environment"],
};

export async function seedDemo(id: string, today: string) {
  await createWorkspace(id, "Acme Payments (demo)", true);
  const rand = rng(42);
  const s = sql();

  // 13 days of history; skip weekends for realism.
  for (let back = 13; back >= 1; back--) {
    const day = shiftDay(today, -back);
    const dow = new Date(day + "T12:00:00Z").getUTCDay();
    if (dow === 0 || dow === 6) continue;

    // Storyline: things are calm, then the staging migration slips and the last ~4 days get heavier.
    const strain = back <= 4 ? (5 - back) / 4 : 0; // 0 → 1 over the last 4 days

    let energySum = 0;
    let blockedCount = 0;
    for (const p of TEAM) {
      const items = WORK[p.role];
      const item = items[(back + p.name.length) % items.length];
      const next = items[(back + p.name.length + 1) % items.length];
      let energy = Math.round(3.6 + rand() * 1.4 - 0.4);
      let blockers = "";
      if (p.name === "Priya" && back <= 3) {
        energy = Math.max(2, 4 - (4 - back));
        blockers = "Staging DB not migrated yet — can't verify billing changes end-to-end.";
      } else if (p.name === "Dev" && back <= 4) {
        energy = 2 + (back > 2 ? 1 : 0);
        blockers = back <= 2 ? "Heavy on-call week, staging migration slipping." : "";
      } else if (p.name === "Marcus" && back === 2) {
        blockers = "Need final checkout mocks from Jun.";
      } else if (rand() < 0.12) {
        blockers = "Waiting on code review.";
      }
      energy = Math.min(5, Math.max(1, Math.round(energy - strain * rand())));
      energySum += energy;
      if (blockers) blockedCount++;
      await s`
        INSERT INTO checkins (workspace_id, day, author, energy, yesterday, today, blockers, created_at)
        VALUES (${id}, ${day}, ${p.name}, ${energy}, ${"Worked on " + item + "."}, ${"Continue " + next + "."},
                ${blockers}, ${day + "T09:" + String(10 + TEAM.indexOf(p) * 7).padStart(2, "0") + ":00Z"})`;
    }

    const avg = energySum / TEAM.length;
    const pressure = Math.round(Math.min(95, Math.max(8, (5 - avg) * 22 + blockedCount * 9)));
    const condition = conditionFor(pressure);
    const options = PAST_HEADLINES[condition];
    const headline = options[back % options.length];
    await saveForecast(id, day, {
      pressure,
      condition,
      headline,
      source: "ai",
      body: `## ${headline}\n\n### Current conditions\nAverage energy ${avg.toFixed(1)}/5 across ${TEAM.length} check-ins, ${blockedCount} blocker${blockedCount === 1 ? "" : "s"} reported.\n\n### Today's flight plan\n- Keep reviews moving before lunch.\n- Re-check blockers at end of day.`,
    });
  }

  // Today: five of six people have checked in. The sixth slot is the judge's.
  for (const [author, c] of Object.entries(TODAY)) {
    await s`
      INSERT INTO checkins (workspace_id, day, author, energy, yesterday, today, blockers)
      VALUES (${id}, ${today}, ${author}, ${c.energy}, ${c.yesterday}, ${c.today}, ${c.blockers})`;
  }
}
