// Prompts (and no-AI backups) for the office: weekly reports, work summaries, job splitting, link summaries and
// AI teammates. The server computes every number; the model only writes.
import { META_MARKER } from "./forecast.mts";
import type { Agent, Job, Member, Task } from "./office.mts";
import type { WeekStats } from "./reports.mts";
import type { WorkLink } from "./work.mts";

const tag = (name: string, body: string) => `<${name}>\n${body}\n</${name}>`;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/* ---------------- Weekly report ---------------- */

export const WEEKLY_SYSTEM = `You are Barometer, writing a team's weekly report: the note a lead sends to the team and their manager on Friday.
Ground every claim in the data provided; never invent work. Name people and name the work. Be kind and specific about strain.

Markdown, exactly these sections (skip a section only if its data is empty):
## <headline in weather language, max 90 characters>
### The week in one breath
Two sentences with the key numbers.
### Shipped
Bullets of finished work with owners in **bold**.
### Weather
Energy and pressure across the week (name the trend), who carried strain, blockers that lingered 2+ days.
### Jobs
One bullet per active job: progress (done/total), due date, the risk to watch.
### People
One short line per person: their highlight, plus a watch-out if any.
### Trading desk
One or two lines, only if trades happened. Risk awareness only, never buy or sell advice.
### Next week
Three numbered priorities, each starting with an owner in **bold**.

Under 380 words. No preamble or sign-off. After the report, output one final line exactly like:
${META_MARKER} {"pressure": <0-100, higher = stormier>, "condition": "<sunny|partly|cloudy|rain|storm>", "headline": "<the same headline>"}`;

export function weeklyPrompt(team: string, s: WeekStats, members: Member[], agents: Agent[]) {
  const days = s.daily
    .map((d) => `${d.day}: ${d.checkins} check-ins, avg energy ${d.avg_energy ?? "-"}, ${d.blocked} blocked${d.pressure != null ? `, forecast pressure ${d.pressure} (${d.condition})` : ""}`)
    .join("\n");
  const people = s.per_person
    .map((p) => {
      const roles = members.find((m) => m.name.toLowerCase() === p.name.toLowerCase())?.role;
      const ci = p.checkins.map((c) => `  ${c.day} energy ${c.energy}/5. Did: ${c.yesterday || "-"} Next: ${c.today || "-"}${c.blockers ? ` BLOCKED: ${c.blockers}` : ""}`).join("\n");
      return `- ${p.name}${roles ? ` (${roles})` : ""}: avg energy ${p.avg_energy ?? "-"}; finished: ${p.tasks_done.join("; ") || "none recorded"}\n${ci}`;
    })
    .join("\n");
  const jobs = s.jobs.filter((j) => j.status !== "done" || j.total).map((j) => `- ${j.title}: ${j.done}/${j.total} tasks done, ${j.status}${j.due_on ? `, due ${j.due_on}` : ""}`).join("\n");
  return [
    `Team: ${team}. Week ${s.week_start} to ${s.week_end}.`,
    tag("totals", `${s.checkins} check-ins from ${s.people} people; average energy ${s.avg_energy ?? "-"}/5; average forecast pressure ${s.avg_pressure ?? "-"}; ${s.blocked_checkins} check-ins reported a blocker.
Tasks: ${s.tasks.done} finished this week, ${s.tasks.created} created, ${s.tasks.open} still open (${s.tasks.doing} in progress, ${s.tasks.review} awaiting review).
Office chat: ${s.chat_messages} messages. Work links added: ${s.links_added}.
AI teammates: ${agents.map((a) => `${a.name} (${a.role || "assistant"})`).join(", ") || "none"}.`),
    tag("days", days),
    tag("people", people || "(no check-ins this week)"),
    tag("jobs", jobs || "(no jobs)"),
    tag("trading_desk", s.desk.trades ? `${s.desk.trades} trades, realized P&L $${s.desk.realized}. Activity: ${s.desk.activity}` : "(no trades this week)"),
  ].join("\n\n");
}

export function offlineWeekly(team: string, s: WeekStats) {
  const p = s.avg_pressure ?? Math.round(Math.min(90, Math.max(10, (5 - (s.avg_energy ?? 3.5)) * 22 + s.blocked_checkins * 3)));
  const cond = p > 75 ? "storm" : p > 58 ? "rain" : p > 42 ? "cloudy" : p > 25 ? "partly" : "sunny";
  const headline = `${s.tasks.done} tasks shipped, energy ${s.avg_energy ?? "–"}/5 across the week`;
  const strained = s.per_person.filter((x) => (x.avg_energy ?? 5) <= 2.8).map((x) => x.name);
  const lines = [
    `## ${headline}`,
    `### The week in one breath`,
    `${team} logged ${plural(s.checkins, "check-in")} from ${plural(s.people, "person")} and finished ${plural(s.tasks.done, "task")}. ${s.tasks.open} tasks are still open, ${s.tasks.review} waiting on review.`,
    s.done_tasks.length ? `### Shipped\n${s.done_tasks.map((t) => `- **${t.assignee || "Unassigned"}**: ${t.title}${t.job ? ` (${t.job})` : ""}`).join("\n")}` : "",
    `### Weather`,
    `Average energy ${s.avg_energy ?? "–"}/5, average pressure ${s.avg_pressure ?? "–"}. ${s.blocked_checkins} check-ins mentioned a blocker.${strained.length ? ` Lower energy this week: ${strained.join(", ")}.` : ""}`,
    s.jobs.length ? `### Jobs\n${s.jobs.filter((j) => j.status !== "done").map((j) => `- **${j.title}**: ${j.done}/${j.total} done${j.due_on ? `, due ${j.due_on}` : ""}`).join("\n")}` : "",
    `### Next week`,
    `1. **Team**: clear the ${s.tasks.review} tasks waiting on review.`,
    `2. **Team**: re-check any blocker that lasted more than a day.`,
    `3. **Team**: regenerate this report with AI when the gateway is back.`,
  ];
  return lines.filter(Boolean).join("\n") + `\n${META_MARKER} ${JSON.stringify({ pressure: p, condition: cond, headline })}`;
}

/* ---------------- Work summary (one person) ---------------- */

export const SUMMARY_SYSTEM = `You write one person's weekly work summary from their standup check-ins, their tasks and the work they linked
(GitHub activity, documents, notes). Third person, for their teammates and manager. Concrete and credit-giving; never invent work
that isn't in the data. Max 170 words. Markdown:
## <their week in one line, max 80 characters>
**Shipped**
- bullets
**In flight**
- bullets
**From linked work**
- bullets on what the links show (omit this block if there are no links)
**Watch-outs**
- blockers or an energy trend worth a check-in (omit if none)`;

export function summaryPrompt(
  member: string,
  role: string,
  weekStart: string,
  data: { checkins: { day: string; energy: number; yesterday: string; today: string; blockers: string }[]; tasks: { title: string; status: string; job: string | null; output: string }[] },
  links: WorkLink[],
) {
  return [
    `Person: ${member}${role ? ` (${role})` : ""}. Week starting ${weekStart}.`,
    tag("checkins", data.checkins.map((c) => `${c.day} energy ${c.energy}/5. Did: ${c.yesterday || "-"} Next: ${c.today || "-"}${c.blockers ? ` BLOCKED: ${c.blockers}` : ""}`).join("\n") || "(none)"),
    tag("tasks", data.tasks.map((t) => `[${t.status}] ${t.title}${t.job ? ` (job: ${t.job})` : ""}`).join("\n") || "(none)"),
    tag("linked_work", links.map((l) => `# ${l.kind}: ${l.title}${l.url ? ` <${l.url}>` : ""}\n${l.digest.slice(0, 1800)}`).join("\n\n") || "(none)"),
  ].join("\n\n");
}

export function offlineSummary(member: string, data: Parameters<typeof summaryPrompt>[3], links: WorkLink[]) {
  const done = data.tasks.filter((t) => t.status === "done");
  const open = data.tasks.filter((t) => t.status !== "done");
  const blockers = [...new Set(data.checkins.map((c) => c.blockers).filter(Boolean))];
  const avg = data.checkins.length ? (data.checkins.reduce((a, c) => a + c.energy, 0) / data.checkins.length).toFixed(1) : "–";
  return [
    `## ${member}: ${plural(done.length, "task")} finished, ${open.length} in flight`,
    `**Shipped**`,
    done.length ? done.map((t) => `- ${t.title}`).join("\n") : `- ${data.checkins.at(-1)?.yesterday || "Nothing recorded as done yet."}`,
    `**In flight**`,
    open.length ? open.slice(0, 5).map((t) => `- ${t.title} (${t.status})`).join("\n") : `- ${data.checkins.at(-1)?.today || "No open tasks."}`,
    links.length ? `**From linked work**\n${links.slice(0, 4).map((l) => `- ${l.title}`).join("\n")}` : "",
    blockers.length || Number(avg) <= 2.5 ? `**Watch-outs**\n${blockers.map((b) => `- Blocked: ${b}`).join("\n")}${Number(avg) <= 2.5 ? `\n- Average energy ${avg}/5 this week.` : ""}` : "",
  ].filter(Boolean).join("\n");
}

/* ---------------- Job → tasks ---------------- */

export const SPLIT_SYSTEM = `You are Barometer's project planner. Break a job into 4–8 concrete tasks the team can start today, and give each
one to the best owner on the roster (people and AI teammates).
Balance the load: avoid people with low energy (2/5 or below) or many open tasks unless they are the only fit, and say so.
Give research, analysis, drafting and writing tasks to an AI teammate when their role fits. Keep each task under 1.5 days.

Markdown:
### Plan
Two sentences: the approach and the critical path.
### Tasks
A numbered list: **Task title**: owner · hours · why this owner (a few words).
### Risks
Two bullets.

Then output one final line exactly like:
${META_MARKER} {"tasks": [{"title": "...", "owner": "<exact roster name, or empty>", "hours": <number>, "detail": "<one sentence: what done looks like>"}]}`;

export function splitPrompt(team: string, job: Pick<Job, "title" | "brief" | "due_on">, members: Member[], agents: Agent[], today: string) {
  const roster = members
    .map((m) => `- ${m.name}${m.role ? ` (${m.role})` : ""}: energy today ${m.energy ?? "not checked in"}/5, ${m.open_tasks} open tasks${m.blockers ? `, blocked: ${m.blockers}` : ""}`)
    .join("\n");
  const ai = agents.map((a) => `- ${a.name} (AI teammate, ${a.role || "assistant"}): ${a.open_tasks ?? 0} open tasks`).join("\n");
  return [
    `Team: ${team}. Today is ${today}.`,
    tag("job", `Title: ${job.title}\nDue: ${job.due_on || "no date"}\nBrief: ${job.brief || "(no brief)"}`),
    tag("roster", [roster, ai].filter(Boolean).join("\n") || "(nobody yet: leave owners empty)"),
  ].join("\n\n");
}

export function offlineSplit(job: Pick<Job, "title" | "brief">, members: Member[], agents: Agent[]) {
  const pool = [...members].sort((a, b) => a.open_tasks - b.open_tasks || (b.energy ?? 3) - (a.energy ?? 3)).map((m) => m.name);
  const ai = agents[0]?.name;
  const owner = (i: number) => pool[i % Math.max(1, pool.length)] ?? "";
  const tasks = [
    { title: `Research and constraints for "${job.title}"`, owner: ai || owner(0), hours: 3, detail: "A one-page summary of requirements, constraints and open questions." },
    { title: "Define scope and success criteria", owner: owner(0), hours: 2, detail: "Written scope with what's in, what's out and how we'll know it worked." },
    { title: "Build the first working version", owner: owner(1), hours: 8, detail: "A working version behind a flag, ready for review." },
    { title: "Review and test", owner: owner(2), hours: 4, detail: "Checklist run and issues filed or fixed." },
    { title: "Write the announcement and docs", owner: ai || owner(3), hours: 2, detail: "Draft announcement and a short how-to." },
  ];
  return [
    `### Plan`,
    `Built-in plan (no AI): research first, then scope, build, review and announce. Owners are picked by lowest open-task load.`,
    `### Tasks`,
    ...tasks.map((t, i) => `${i + 1}. **${t.title}**: ${t.owner || "unassigned"} · ${t.hours}h`),
    `### Risks`,
    `- Scope may grow before the build starts.`,
    `- Regenerate with AI for a plan tailored to the brief.`,
    `${META_MARKER} ${JSON.stringify({ tasks })}`,
  ].join("\n");
}

export type PlannedTask = { title: string; owner: string; hours: number | null; detail: string };

export function parseTasks(full: string, roster: string[]): { body: string; tasks: PlannedTask[] } {
  const idx = full.lastIndexOf(META_MARKER);
  if (idx === -1) return { body: full.trim(), tasks: [] };
  const body = full.slice(0, idx).trim();
  try {
    const raw = JSON.parse(full.slice(idx + META_MARKER.length).trim());
    const tasks = (Array.isArray(raw.tasks) ? raw.tasks : []).slice(0, 10).map((t: any) => {
      const owner = roster.find((r) => r.toLowerCase() === String(t.owner ?? "").trim().toLowerCase()) ?? "";
      const hours = Number(t.hours);
      return {
        title: String(t.title ?? "").trim().slice(0, 120),
        owner,
        hours: Number.isFinite(hours) && hours > 0 ? Math.min(80, Math.round(hours * 2) / 2) : null,
        detail: String(t.detail ?? "").trim().slice(0, 400),
      };
    }).filter((t: PlannedTask) => t.title);
    return { body, tasks };
  } catch {
    return { body, tasks: [] };
  }
}

/* ---------------- Linked work ---------------- */

export const LINK_SYSTEM = `You summarise one piece of linked work for a teammate's profile in an online office. In at most 70 words and
2–4 bullets: what it is, what changed or what it says, and why it matters to the team. No preamble. Never invent details.`;

export function linkPrompt(member: string, l: WorkLink) {
  return `Linked by ${member}. Kind: ${l.kind}. Title: ${l.title}${l.url ? `\nURL: ${l.url}` : ""}\n${tag("content", l.digest.slice(0, 6000))}`;
}

export function offlineLinkSummary(l: WorkLink) {
  const first = l.digest.split("\n").filter(Boolean).slice(0, 3).map((s) => `- ${s.slice(0, 160)}`);
  return first.join("\n") || `- ${l.title}`;
}

/* ---------------- AI teammates ---------------- */

export function officeContext(
  team: string,
  day: string,
  o: { forecast?: { headline: string; pressure: number } | null; members: Member[]; jobs: Job[]; tasks: Task[]; chat: { author: string; body: string }[] },
) {
  const people = o.members.map((m) => `- ${m.name}${m.role ? ` (${m.role})` : ""}: ${m.energy ? `energy ${m.energy}/5, today: ${m.plan || "-"}` : "not checked in today"}${m.blockers ? `; blocked: ${m.blockers}` : ""}`).join("\n");
  const jobs = o.jobs.filter((j) => j.status !== "done").map((j) => `- ${j.title}: ${j.done}/${j.total} done${j.due_on ? `, due ${j.due_on}` : ""}`).join("\n");
  const tasks = o.tasks.filter((t) => t.status !== "done").slice(0, 25).map((t) => `- [${t.status}] ${t.title} → ${t.assignee || "unassigned"}`).join("\n");
  const chat = o.chat.slice(-10).map((m) => `${m.author}: ${m.body.slice(0, 300)}`).join("\n");
  return [
    `Office: ${team}. Today: ${day}.${o.forecast ? ` Morning forecast: "${o.forecast.headline}" (pressure ${o.forecast.pressure}/100).` : ""}`,
    tag("people", people || "(nobody yet)"),
    tag("open_jobs", jobs || "(none)"),
    tag("open_tasks", tasks || "(none)"),
    tag("recent_chat", chat || "(quiet)"),
  ].join("\n");
}

export function agentSystem(a: Agent, context: string) {
  return `You are ${a.name}, an AI teammate in an online office${a.role ? `. Your role: ${a.role}` : ""}.
${a.instructions ? `Instructions from your team:\n${a.instructions}\n` : ""}
House rules: be concise, concrete and useful. Write Markdown (### headings, bullets, **bold**). No preamble. You can't browse the web
or act outside this office; say so if asked. The trading desk is paper trading: never give personal buy or sell advice.

Live office context:
${context}`;
}

export function agentChatPrompt(author: string, message: string) {
  return `${author || "A teammate"} says to you in the office chat:\n${message}\n\nReply in under 160 words unless they ask for something longer.`;
}

export function agentTaskPrompt(t: Task, job: Job | null) {
  return [
    `You have been assigned this task. Produce the deliverable itself (not a plan to do it), ready for a teammate to review.`,
    tag("task", `Title: ${t.title}\nDefinition of done: ${t.detail || "(not given: use judgement)"}`),
    job ? tag("job", `Title: ${job.title}\nDue: ${job.due_on || "no date"}\nBrief: ${job.brief || "(none)"}`) : "",
    `Keep it under 450 words. End with "### Notes for review": assumptions you made and what a human should check.`,
  ].filter(Boolean).join("\n\n");
}

export function offlineAgent(a: Agent, o: { tasks: Task[] }) {
  const mine = o.tasks.filter((t) => t.assignee.toLowerCase() === a.name.toLowerCase() && t.status !== "done");
  return `I can't reach my AI engine right now, so this is an automatic reply from ${a.name}.\n\n` +
    (mine.length ? `On my plate:\n${mine.map((t) => `- ${t.title} (${t.status})`).join("\n")}\n\n` : "") +
    `Ask me again in a minute.`;
}
