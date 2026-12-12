// API routes for accounts and the online office (people, chat, jobs, tasks, reports, linked work, AI teammates).
import { createSession, endSession, joinWorkspace, login, myWorkspaces, sessionCookie, signup, userFromRequest, type User } from "./auth.mts";
import { getForecast } from "./db.mts";
import { parseMeta } from "./forecast.mts";
import { aiStream, clean, dayParam, fail, json, readBody, throttled, UserError } from "./http.mts";
import { PROVIDER_LABEL, streamAI, type Engine } from "./ai.mts";
import {
  agentByName, backfillMembers, createAgent, createJob, createTask, deleteAgent, deleteJob, deleteTask, feed, getAgent, getJob, getTask,
  heartbeat, listAgents, listJobs, listMembers, listMessages, listTasks, onlineNow, postMessage, saveTaskOutput, savePlan, updateAgent,
  updateJob, updateTask, upsertMember, validateAgent, type Agent, type Task,
} from "./office.mts";
import {
  agentChatPrompt, agentSystem, agentTaskPrompt, LINK_SYSTEM, linkPrompt, offlineAgent, offlineLinkSummary, offlineSplit,
  offlineSummary, offlineWeekly, officeContext, parseTasks, SPLIT_SYSTEM, splitPrompt, SUMMARY_SYSTEM, summaryPrompt,
  WEEKLY_SYSTEM, weeklyPrompt,
} from "./office-ai.mts";
import { getWeekly, personWeek, saveSummary, saveWeekly, summariesFor, weekStartOf, weeklyArchive, weekStats } from "./reports.mts";
import { addLink, deleteLink, getLink, linksFor, refreshStale, saveLinkSummary } from "./work.mts";
import { conditionFor } from "./demo.mts";
import { sql } from "./db.mts";

type WS = { id: string; name: string; is_demo: boolean };

const CLAUDE: Engine = { provider: "claude", tier: "balanced" };
const int = (v: unknown) => (/^\d{1,9}$/.test(String(v ?? "")) ? Number(v) : null);
const STATUSES = ["todo", "doing", "review", "done"] as const;

function dateOrNull(v: unknown) {
  const s = String(v ?? "");
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) ? s : null;
}

/* ---------------- Accounts ---------------- */

export async function handleAuth(req: Request, parts: string[]): Promise<Response | null> {
  if (parts[0] !== "auth") return null;
  if (parts[1] === "me" && req.method === "GET") {
    const user = await userFromRequest(req);
    return json({ user, offices: user ? await myWorkspaces(user.id) : [] });
  }
  if ((parts[1] === "signup" || parts[1] === "login") && req.method === "POST") {
    const b = await readBody(req);
    const user = parts[1] === "signup" ? await signup(b.name, b.email, b.password) : await login(b.email, b.password);
    const token = await createSession(user.id);
    if (b.workspace && /^[a-z0-9-]{3,40}$/.test(b.workspace)) {
      const ws = await sql()<{ id: string }>`SELECT id FROM workspaces WHERE id = ${b.workspace}`;
      if (ws[0]) {
        await joinWorkspace(ws[0].id, user.id);
        await upsertMember(ws[0].id, user.name, "", user.id);
      }
    }
    return json({ user, offices: await myWorkspaces(user.id) }, parts[1] === "signup" ? 201 : 200, { "set-cookie": sessionCookie(req, token) });
  }
  if (parts[1] === "logout" && req.method === "POST") {
    await endSession(req);
    return json({ ok: true }, 200, { "set-cookie": sessionCookie(req, null) });
  }
  return fail("Not found", 404);
}

/* ---------------- Office ---------------- */

async function contextFor(ws: WS, day: string) {
  const [forecast, members, jobs, tasks, chat] = await Promise.all([
    getForecast(ws.id, day), listMembers(ws.id, day), listJobs(ws.id), listTasks(ws.id), listMessages(ws.id, "lounge", 0, 12),
  ]);
  return { text: officeContext(ws.name, day, { forecast, members, jobs, tasks, chat }), tasks };
}

function webhookPayload(ws: WS, a: Agent, kind: "chat" | "task", input: string, extra: Record<string, unknown> = {}) {
  return { kind, office: ws.name, agent: { name: a.name, role: a.role }, instructions: a.instructions, input, ...extra };
}

/** Streams one AI teammate's reply and posts it to the channel when done. */
function agentReply(req: Request, ws: WS, day: string, agent: Agent, author: string, message: string, channel: string) {
  return (async () => {
    const ctx = await contextFor(ws, day);
    return aiStream(
      () => streamAI(agent, agentSystem(agent, ctx.text), agentChatPrompt(author, message), req.signal, 1200, webhookPayload(ws, agent, "chat", message, { from: author })),
      () => offlineAgent(agent, ctx),
      async (text, source) => {
        const reply = await postMessage(ws.id, { channel, author: agent.name, kind: "ai", body: text.trim().slice(0, 8000) || "…" });
        return { message: reply, source };
      },
    );
  })();
}

export async function handleOffice(req: Request, url: URL, parts: string[], ws: WS, user: User | null): Promise<Response | null> {
  const day = dayParam(url);
  const [, , sub, p3, p4] = parts;
  const m = req.method;

  // GET /office: everything the office floor needs in one round trip
  if (sub === "office" && m === "GET") {
    await backfillMembers(ws.id);
    if (user) {
      await joinWorkspace(ws.id, user.id);
      await upsertMember(ws.id, user.name, "", user.id);
    }
    const [members, online, agents, messages, items, forecast, jobs, tasks] = await Promise.all([
      listMembers(ws.id, day), onlineNow(ws.id), listAgents(ws.id), listMessages(ws.id, "lounge", 0, 60),
      feed(ws.id), getForecast(ws.id, day), listJobs(ws.id), listTasks(ws.id),
    ]);
    return json({ workspace: ws, day, members, online, agents, messages, feed: items, forecast, jobs, tasks, me: user ? { name: user.name } : null });
  }

  // POST /presence {name, room, status}: heartbeat every ~25s while a page is open
  if (sub === "presence" && m === "POST") {
    const b = await readBody(req);
    const name = clean(b.name, 40);
    if (!name) return fail("Who are you?");
    await heartbeat(ws.id, name, clean(b.room, 20), clean(b.status, 80));
    return json({ online: await onlineNow(ws.id) });
  }

  // POST /members {name, role}: take a desk
  if (sub === "members" && m === "POST") {
    const b = await readBody(req);
    const name = clean(b.name, 40);
    if (!name) return fail("Tell the office your name.");
    const mine = user && user.name.toLowerCase() === name.toLowerCase() ? user.id : null;
    await upsertMember(ws.id, name, clean(b.role, 60), mine);
    return json({ ok: true }, 201);
  }

  // GET /messages?channel=lounge&after=ID ; POST /messages {author, body, channel}
  if (sub === "messages") {
    const channel = (m === "GET" ? url.searchParams.get("channel") : null) ?? "lounge";
    if (m === "GET") {
      if (!/^(lounge|agent:\d+)$/.test(channel)) return fail("Unknown channel.");
      const [messages, online] = await Promise.all([listMessages(ws.id, channel, int(url.searchParams.get("after")) ?? 0), onlineNow(ws.id)]);
      return json({ messages, online });
    }
    if (m === "POST") {
      const b = await readBody(req);
      const author = clean(b.author, 40);
      const body = clean(b.body, 2000);
      if (!author) return fail("Tell the office your name first.");
      if (!body) return fail("Write a message first.");
      if (throttled(`msg:${ws.id}:${author.toLowerCase()}`, 600)) return fail("Easy there: one message at a time.", 429);
      const message = await postMessage(ws.id, { channel: "lounge", author, kind: "human", body });
      await upsertMember(ws.id, author);
      const agents = await listAgents(ws.id);
      const mentions = agents.filter((a) => new RegExp(`(^|\\s)@${a.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(body)).map((a) => a.id);
      return json({ message, mentions }, 201);
    }
  }

  /* ---------- Jobs & tasks ---------- */

  if (sub === "jobs" && !p3 && m === "GET") {
    const [jobs, tasks, members, agents] = await Promise.all([listJobs(ws.id), listTasks(ws.id), listMembers(ws.id, day), listAgents(ws.id)]);
    return json({ workspace: ws, jobs, tasks, members, agents });
  }
  if (sub === "jobs" && !p3 && m === "POST") {
    const b = await readBody(req);
    const title = clean(b.title, 120);
    if (!title) return fail("Give the job a title.");
    const job = await createJob(ws.id, { title, brief: clean(b.brief, 2000), due_on: dateOrNull(b.due_on), created_by: clean(b.by, 40) });
    return json({ job }, 201);
  }
  if (sub === "jobs" && p3) {
    const jid = int(p3);
    if (jid == null) return fail("Unknown job.", 404);
    if (!p4 && m === "PATCH") {
      const b = await readBody(req);
      const patch: Parameters<typeof updateJob>[2] = {};
      if (b.title !== undefined) patch.title = clean(b.title, 120) || undefined;
      if (b.brief !== undefined) patch.brief = clean(b.brief, 2000);
      if (b.status !== undefined) patch.status = b.status === "done" ? "done" : "active";
      if (b.due_on !== undefined) patch.due_on = dateOrNull(b.due_on);
      return json({ job: await updateJob(ws.id, jid, patch) });
    }
    if (!p4 && m === "DELETE") {
      await deleteJob(ws.id, jid);
      return json({ ok: true });
    }
    // POST /jobs/:id/split: AI breaks the job into owned, estimated tasks (streamed), then creates them
    if (p4 === "split" && m === "POST") {
      const job = await getJob(ws.id, jid);
      if (!job) return fail("That job doesn't exist.", 404);
      if (throttled(`split:${ws.id}`, 4000)) return fail("A plan is already being written.", 429);
      const [members, agents] = await Promise.all([listMembers(ws.id, day), listAgents(ws.id)]);
      const roster = [...members.map((x) => x.name), ...agents.map((a) => a.name)];
      return aiStream(
        () => streamAI(CLAUDE, SPLIT_SYSTEM, splitPrompt(ws.name, job, members, agents, day), req.signal, 2500),
        () => offlineSplit(job, members, agents),
        async (text, source) => {
          const { body, tasks } = parseTasks(text, roster);
          if (!tasks.length) throw new UserError("The plan came back without tasks. Try again.");
          // Re-planning replaces the planner's earlier tasks that nobody has touched yet.
          await sql()`DELETE FROM tasks WHERE workspace_id = ${ws.id} AND job_id = ${jid} AND created_by = 'Barometer' AND status = 'todo' AND output = ''`;
          await savePlan(ws.id, jid, body, source);
          const created: Task[] = [];
          for (const t of tasks) {
            created.push(await createTask(ws.id, { job_id: jid, title: t.title, detail: t.detail, assignee: t.owner, estimate_h: t.hours, created_by: "Barometer" }));
          }
          return { plan: body, tasks: created, source };
        },
      );
    }
  }

  if (sub === "tasks" && !p3 && m === "POST") {
    const b = await readBody(req);
    const title = clean(b.title, 120);
    if (!title) return fail("Give the task a title.");
    const jobId = b.job_id == null || b.job_id === "" ? null : int(b.job_id);
    if (jobId != null && !(await getJob(ws.id, jobId))) return fail("That job doesn't exist.", 404);
    const status = STATUSES.includes(b.status) ? b.status : "todo";
    const est = Number(b.estimate_h);
    const task = await createTask(ws.id, {
      job_id: jobId, title, detail: clean(b.detail, 2000), assignee: clean(b.assignee, 40), status,
      estimate_h: Number.isFinite(est) && est > 0 ? Math.min(200, est) : null, created_by: clean(b.by, 40),
    });
    return json({ task }, 201);
  }
  if (sub === "tasks" && p3) {
    const tid = int(p3);
    if (tid == null) return fail("Unknown task.", 404);
    if (!p4 && m === "PATCH") {
      const b = await readBody(req);
      const patch: Parameters<typeof updateTask>[2] = {};
      if (b.title !== undefined) patch.title = clean(b.title, 120) || undefined;
      if (b.detail !== undefined) patch.detail = clean(b.detail, 2000);
      if (b.assignee !== undefined) patch.assignee = clean(b.assignee, 40);
      if (b.status !== undefined) {
        if (!STATUSES.includes(b.status)) return fail("Unknown status.");
        patch.status = b.status;
      }
      if (b.estimate_h !== undefined) {
        const e = Number(b.estimate_h);
        patch.estimate_h = Number.isFinite(e) && e > 0 ? Math.min(200, e) : null;
      }
      if (b.job_id !== undefined) patch.job_id = b.job_id == null || b.job_id === "" ? null : int(b.job_id);
      return json({ task: await updateTask(ws.id, tid, patch) });
    }
    if (!p4 && m === "DELETE") {
      await deleteTask(ws.id, tid);
      return json({ ok: true });
    }
    // POST /tasks/:id/work: the assigned AI teammate produces the deliverable (streamed), then it moves to Review
    if (p4 === "work" && m === "POST") {
      const task = await getTask(ws.id, tid);
      if (!task) return fail("That task doesn't exist.", 404);
      const agent = task.assignee ? await agentByName(ws.id, task.assignee) : null;
      if (!agent) return fail("Assign this task to an AI teammate first.");
      if (throttled(`work:${ws.id}:${agent.id}`, 3000)) return fail(`${agent.name} is already working on something.`, 429);
      const [ctx, job] = await Promise.all([contextFor(ws, day), task.job_id ? getJob(ws.id, task.job_id) : null]);
      const prompt = agentTaskPrompt(task, job);
      return aiStream(
        () => streamAI(agent, agentSystem(agent, ctx.text), prompt, req.signal, 2500, webhookPayload(ws, agent, "task", prompt, { task: { title: task.title, detail: task.detail } })),
        () => offlineAgent(agent, ctx),
        async (text, source) => {
          if (source === "offline") return { task, source };
          const updated = await saveTaskOutput(ws.id, tid, text.trim(), agent.name, source);
          await postMessage(ws.id, { channel: "lounge", author: agent.name, kind: "ai", body: `I finished **${task.title}**. It's waiting in **Review** on the job board.` });
          return { task: updated, source };
        },
      );
    }
  }

  /* ---------- Reports ---------- */

  if (sub === "reports") {
    const week = weekStartOf(dateOrNull(url.searchParams.get("week")) ?? day);
    if (!p3 && m === "GET") {
      const [stats, report, archive, summaries, members, links, agents] = await Promise.all([
        weekStats(ws.id, week), getWeekly(ws.id, week), weeklyArchive(ws.id), summariesFor(ws.id, week), listMembers(ws.id, day), linksFor(ws.id), listAgents(ws.id),
      ]);
      return json({ workspace: ws, week_start: week, this_week: weekStartOf(day), stats, report, archive, summaries, members, links, agents: agents.map((a) => a.name) });
    }
    // POST /reports/weekly?week=: streamed weekly report, saved with its stats
    if (p3 === "weekly" && m === "POST") {
      if (throttled(`weekly:${ws.id}`)) return fail("The weekly report is already being written.", 429);
      const [stats, members, agents] = await Promise.all([weekStats(ws.id, week), listMembers(ws.id, day), listAgents(ws.id)]);
      if (!stats.checkins && !stats.tasks.done && !stats.tasks.created) return fail("Nothing happened that week yet: post a check-in or finish a task first.");
      return aiStream(
        () => streamAI({ provider: "claude", tier: "deep" }, WEEKLY_SYSTEM, weeklyPrompt(ws.name, stats, members, agents), req.signal, 3500),
        () => offlineWeekly(ws.name, stats),
        async (text, source) => {
          const { body, meta } = parseMeta(text);
          const pressure = meta?.pressure ?? stats.avg_pressure ?? 40;
          const final = meta ?? { pressure, condition: conditionFor(pressure), headline: (body.match(/^##\s+(.+)$/m)?.[1] ?? "Weekly report").slice(0, 140) };
          await saveWeekly(ws.id, week, { ...final, body, source }, stats);
          return { report: { week_start: week, ...final, body, source, created_at: new Date().toISOString() } };
        },
      );
    }
    // POST /reports/summary {member}: one person's week, including their linked work
    if (p3 === "summary" && m === "POST") {
      const b = await readBody(req);
      const member = clean(b.member, 40);
      if (!member) return fail("Whose week should I summarise?");
      if (throttled(`sum:${ws.id}:${member.toLowerCase()}`, 4000)) return fail(`${member}'s summary is already being written.`, 429);
      const [data, links, members] = await Promise.all([personWeek(ws.id, member, week), linksFor(ws.id, member).then((l) => refreshStale(ws.id, l)), listMembers(ws.id, day)]);
      if (!data.checkins.length && !data.tasks.length && !links.length) return fail(`${member} has no check-ins, tasks or linked work for that week yet.`);
      const role = members.find((x) => x.name.toLowerCase() === member.toLowerCase())?.role ?? "";
      return aiStream(
        () => streamAI(CLAUDE, SUMMARY_SYSTEM, summaryPrompt(member, role, week, data, links), req.signal, 1500),
        () => offlineSummary(member, data, links),
        async (text, source) => {
          const body = text.trim();
          const headline = (body.match(/^##\s+(.+)$/m)?.[1] ?? `${member}'s week`).slice(0, 140);
          await saveSummary(ws.id, member, week, { headline, body, source });
          return { summary: { member, week_start: week, headline, body, source, created_at: new Date().toISOString() } };
        },
      );
    }
  }

  /* ---------- Linked work ---------- */

  if (sub === "links") {
    if (!p3 && m === "GET") return json({ links: await linksFor(ws.id, url.searchParams.get("member") || undefined) });
    if (!p3 && m === "POST") {
      const b = await readBody(req);
      const member = clean(b.member, 40);
      if (!member) return fail("Whose work is this?");
      const link = clean(b.url, 600);
      if (link && throttled(`link:${ws.id}`, 1500)) return fail("One link at a time, please.", 429);
      const created = await addLink(ws.id, member, { url: link || undefined, note: clean(b.note, 4000), title: clean(b.title, 100) });
      await upsertMember(ws.id, member);
      return json({ link: created }, 201);
    }
    const lid = int(p3);
    if (lid == null) return fail("Unknown link.", 404);
    if (!p4 && m === "DELETE") {
      await deleteLink(ws.id, lid);
      return json({ ok: true });
    }
    // POST /links/:id/summarize: the AI reads what was linked and writes 2–4 bullets
    if (p4 === "summarize" && m === "POST") {
      const link = await getLink(ws.id, lid);
      if (!link) return fail("That link doesn't exist.", 404);
      if (throttled(`linksum:${ws.id}`, 2000)) return fail("Already summarising a link.", 429);
      return aiStream(
        () => streamAI({ provider: "claude", tier: "fast" }, LINK_SYSTEM, linkPrompt(link.member, link), req.signal, 600),
        () => offlineLinkSummary(link),
        async (text, source) => {
          const summary = text.trim();
          if (source !== "offline") await saveLinkSummary(ws.id, lid, summary);
          return { link: { ...link, summary }, source };
        },
      );
    }
  }

  /* ---------- AI teammates ---------- */

  if (sub === "agents") {
    if (!p3 && m === "GET") {
      const [agents, tasks] = await Promise.all([listAgents(ws.id), listTasks(ws.id)]);
      return json({
        workspace: ws,
        agents,
        work: tasks.filter((t) => t.output).sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime()).slice(0, 12),
        // Which providers this site's AI Gateway has switched on (Claude is always available).
        engines: { claude: true, gpt: !!process.env.OPENAI_API_KEY, gemini: !!process.env.GEMINI_API_KEY, webhook: true },
        labels: PROVIDER_LABEL,
      });
    }
    if (!p3 && m === "POST") {
      const b = await readBody(req);
      if ((await listAgents(ws.id)).length >= 12) return fail("An office can have up to 12 AI teammates.");
      const agent = await createAgent(ws.id, validateAgent(b), clean(b.by, 40));
      await postMessage(ws.id, { channel: "lounge", author: agent.name, kind: "ai", body: `Hi all, I'm ${agent.name}${agent.role ? `, your new ${agent.role.toLowerCase()}` : ""}. Mention **@${agent.name}** here or hand me a task on the job board.` });
      return json({ agent }, 201);
    }
    const aid = int(p3);
    if (aid == null) return fail("Unknown AI teammate.", 404);
    if (!p4 && m === "PATCH") return json({ agent: await updateAgent(ws.id, aid, validateAgent(await readBody(req), true)) });
    if (!p4 && m === "DELETE") {
      await deleteAgent(ws.id, aid);
      return json({ ok: true });
    }
    if (p4 === "messages" && m === "GET") return json({ messages: await listMessages(ws.id, `agent:${aid}`, int(url.searchParams.get("after")) ?? 0) });
    // POST /agents/:id/chat {author, message, channel: "lounge" | "dm"}: streamed reply, saved to the channel
    if (p4 === "chat" && m === "POST") {
      const agent = await getAgent(ws.id, aid);
      if (!agent) return fail("That AI teammate doesn't exist.", 404);
      const b = await readBody(req);
      const author = clean(b.author, 40) || "Teammate";
      const message = clean(b.message, 2000);
      if (!message) return fail("Ask something first.");
      if (throttled(`agent:${ws.id}:${aid}`, 2000)) return fail(`${agent.name} is still answering.`, 429);
      const channel = b.channel === "dm" ? `agent:${aid}` : "lounge";
      if (channel !== "lounge") await postMessage(ws.id, { channel, author, kind: "human", body: message });
      return agentReply(req, ws, day, agent, author, message, channel);
    }
  }

  return null;
}
