import { AiError, checkLeadReply, leadReply, type LeadReplyInput } from "@koryo/ai";
import { leadReplyMode } from "@/lib/school-settings";
import { searchPublicKb } from "../kb";
import { aiForJob } from "./ai";
import type { Job, JobStats } from "./types";

/** After this many automatic replies to one conversation in a day, a person takes over. */
const MAX_AUTO_PER_DAY = 6;
const OFFERED = 8;

interface TrialSession { id: string; name: string; starts_at: string; age_min: number | null; age_max: number | null; spots_left: number | null }

/**
 * Every minute: answer texts from people who haven't joined yet. The reply is drafted from the school's documents and
 * its open classes, checked in code (see checkLeadReply), then waits in Approvals, or is sent if the school chose that.
 */
export const leadReplies: Job = async ({ db, now, tenantId, log }) => {
  const nowIso = now.toISOString();
  const entitled = (module: string) => {
    const q = db.from("tenant_entitlements").select("tenant_id, tenants(name, slug, timezone, settings)").eq("module_key", module).lte("starts_at", nowIso).or(`ends_at.is.null,ends_at.gt.${nowIso}`);
    return tenantId ? q.eq("tenant_id", tenantId) : q;
  };
  const [{ data: grow, error }, { data: intel }] = await Promise.all([entitled("grow"), entitled("intelligence")]);
  if (error) throw new Error(`entitlements: ${error.message}`);
  const withAi = new Set((intel ?? []).map((x) => x.tenant_id));
  const ai = aiForJob(db);
  const stats: JobStats = { drafted: 0, sent: 0, handed_off: 0, unavailable: 0, failed: 0 };
  const bump = (k: string) => { stats[k] = Number(stats[k] ?? 0) + 1; };

  for (const e of grow ?? []) {
    const t = e.tenants;
    const mode = leadReplyMode(t?.settings);
    if (!t || !withAi.has(e.tenant_id) || mode === "off") continue;
    const { data: waiting, error: wErr } = await db.rpc("leads_awaiting_reply", { p_tenant: e.tenant_id });
    if (wErr) throw new Error(`leads awaiting reply: ${wErr.message}`);
    if (!waiting?.length) continue;
    const { data: info } = await db.rpc("public_trial_info", { p_slug: t.slug });
    const sessions = ((info as { sessions?: TrialSession[] } | null)?.sessions ?? []);
    const when = new Intl.DateTimeFormat("en-US", { timeZone: t.timezone, weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" });
    for (const w of waiting) {
      const age = w.student_age;
      const fits = sessions.filter((s) => (s.spots_left === null || s.spots_left > 0) && (age === null || ((s.age_min === null || age >= s.age_min) && (s.age_max === null || age <= s.age_max)))).slice(0, OFFERED);
      const conversation = (w.conversation ?? []) as LeadReplyInput["conversation"];
      const last = conversation.filter((m) => m.from === "them").at(-1)?.text ?? "";
      const task = { tenantId: e.tenant_id, userId: null };
      try {
        const kb = await searchPublicKb(db, ai, last, e.tenant_id);
        const input: LeadReplyInput = {
          school: t.name, today: when.format(now), contactName: w.contact_name, studentName: w.student_name, studentAge: age, interestedIn: w.interested_in, firstMessage: w.first_message,
          trialBooked: w.trial_booked, attendedTrial: w.attended_trial, conversation,
          classes: fits.map((s, i) => ({ ref: String.fromCharCode(65 + i), name: s.name, when: when.format(new Date(s.starts_at)) })), documents: kb.map((h) => ({ title: h.title, text: h.content.slice(0, 900) })),
        };
        const r = await ai.runTask(leadReply, input, task);
        const checked = checkLeadReply(input, r.output);
        const session = checked.sessionRef ? fits[input.classes.findIndex((c) => c.ref === checked.sessionRef)] : undefined;
        const auto = mode === "auto" && !r.fixture && w.agent_replies_24h < MAX_AUTO_PER_DAY;
        // Say it's automated the first time, so nobody thinks they're texting a person.
        const body = auto && w.agent_replies_24h === 0 ? `${checked.body} (This is an automated reply. Ask for a person any time.)` : checked.body;
        const { data: item, error: iErr } = await db.from("approval_items").insert({
          tenant_id: e.tenant_id, kind: "lead_reply", title: `Reply to ${w.contact_name}`, entity_type: "message_thread", entity_id: w.thread_id, person_id: w.contact_id, ai_run_id: r.runId, ai_transport: r.fixture ? "fixture" : "live",
          ...(checked.handoff || session ? { preview: checked.handoff ? `Needs you: ${checked.handoff}` : session ? `Books ${session.name}, ${when.format(new Date(session.starts_at))}` : "" } : {}),
          payload: { lead_id: w.lead_id, message_id: w.message_id, their_message: last.slice(0, 1000), body, session_id: session?.id ?? null, class_label: session ? `${session.name}, ${when.format(new Date(session.starts_at))}` : null, handoff: checked.handoff },
          ...(auto ? { status: "approved", decided_at: nowIso } : { expires_at: new Date(now.getTime() + 3 * 86_400_000).toISOString() }),
        }).select("id").single();
        if (iErr?.code === "23505") continue; // another run got there first
        if (iErr || !item) throw new Error(`lead reply: ${iErr?.message ?? "not saved"}`);
        if (checked.handoff) {
          bump("handed_off");
          await db.from("tasks").insert({ tenant_id: e.tenant_id, person_id: w.contact_id, lead_id: w.lead_id, title: `Answer ${w.contact_name}: ${checked.handoff}`.slice(0, 160), body: last.slice(0, 1000), due_at: nowIso, source: "automation", related_type: "message_thread", related_id: w.thread_id });
        }
        if (!auto) { bump("drafted"); continue; }
        const { error: sErr } = await db.rpc("send_lead_reply", { p_id: item.id });
        if (sErr) {
          // e.g. the class just filled up: leave it for a person rather than guessing again.
          await db.from("approval_items").update({ status: "pending", decided_at: null, preview: `Couldn't send: ${sErr.message}` }).eq("id", item.id);
          bump("failed");
        } else bump("sent");
      } catch (err) {
        if (!(err instanceof AiError)) throw err;
        bump("unavailable");
      }
    }
  }
  log.info(stats, "lead replies");
  return stats;
};
