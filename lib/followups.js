// Follow-up drafts: answers to replies, and one polite nudge for places that never wrote back.
// They go through Review like every other draft; nothing is sent until you approve it.
import { UserError } from "./accounts.js";
import { getTarget, saveTarget, listTargets, getSettings } from "./portal.js";
import { autoAnswer } from "./autoreply.js";
import { latestReply, needsAnswer, needsNudge, conversation, reSubject, lastOutgoingAt } from "./threads.js";
import * as kv from "./kv.js";

export const FILL_IN = /\[FILL IN[^\]]*\]/i;
const KINDS = ["answer", "nudge"];

function clean(d) {
  const subject = String(d.subject || "").trim().slice(0, 200);
  const body = String(d.body || "").trim().slice(0, 5000);
  if (!body) throw new UserError("A follow-up needs a message.");
  return { subject, body };
}

function newFollowup(t, kind, d, source) {
  const { subject, body } = clean(d);
  const reply = latestReply(t);
  const base = kind === "answer" && reply?.subject ? reply.subject : t.draft?.subject;
  return {
    kind,
    subject: subject || reSubject(base),
    body,
    detail: String(d.detail || "").trim().slice(0, 300),
    in_reply_to: kind === "answer" && reply ? reply.message_id : t.followups?.at(-1)?.message_id || t.sent?.message_id || "",
    at: new Date().toISOString(),
    source,
    state: "drafted",
  };
}

// From the daily task: a draft answer, a nudge, or "no answer needed".
export async function storeFollowup(id, d, source = "scheduled task") {
  const t = await getTarget(id);
  if (!t.sent) throw new UserError("This place hasn't been emailed yet.");
  if (t.status === "declined" || (await kv.sismember("optout", String(t.email).toLowerCase()))) {
    throw new UserError("This place said no, so no follow-ups.");
  }
  if (t.followup?.state === "approved") throw new UserError("A follow-up for this place is already approved.");
  const kind = String(d.kind || "");
  if (kind === "no_answer_needed") {
    if (!latestReply(t)) throw new UserError("There's no reply to mark.");
    t.reply_handled_at = new Date().toISOString();
    t.reply_note = String(d.summary || "").trim().slice(0, 300);
    t.reply_looks_like_no = Boolean(d.looks_like_no);
    if (t.followup?.source === AUTO_SOURCE) delete t.followup;
    return saveTarget(t);
  }
  if (!KINDS.includes(kind)) throw new UserError('kind must be "answer", "nudge" or "no_answer_needed".');
  if (kind === "answer" && !latestReply(t)) throw new UserError("They haven't replied, so there's nothing to answer.");
  if (kind === "nudge" && latestReply(t)) throw new UserError("They already replied; write an answer instead.");
  t.followup = newFollowup(t, kind, d, source);
  if (d.summary !== undefined) t.reply_note = String(d.summary || "").trim().slice(0, 300);
  return saveTarget(t);
}

// From the site: write your own, edit, approve, move back, discard, or mark a reply handled.
export async function updateFollowup(id, body) {
  const t = await getTarget(id);
  const action = String(body.action || "");
  if (action === "write") {
    if (t.followup?.state === "approved") throw new UserError("Move the approved follow-up back to review first.");
    const kind = latestReply(t) ? "answer" : "nudge";
    t.followup = newFollowup(t, kind, body, "you");
    return saveTarget(t);
  }
  if (action === "handled" || action === "unhandled") {
    if (action === "handled") t.reply_handled_at = new Date().toISOString();
    else delete t.reply_handled_at;
    return saveTarget(t);
  }
  if (!t.followup) throw new UserError("There's no follow-up draft for this place.");
  if (body.subject !== undefined || body.body !== undefined) {
    if (t.followup.state === "approved") throw new UserError("Move it back to review before editing.");
    const { subject, body: text } = clean({ subject: body.subject ?? t.followup.subject, body: body.body ?? t.followup.body });
    t.followup.subject = subject || t.followup.subject;
    t.followup.body = text;
  }
  if (action === "approve") {
    if (FILL_IN.test(t.followup.body) || FILL_IN.test(t.followup.subject)) {
      throw new UserError("Fill in the [FILL IN] parts first, then approve.");
    }
    if (t.status === "declined") throw new UserError("This place said no.");
    t.followup.state = "approved";
    t.followup.approved_at = new Date().toISOString();
  } else if (action === "unapprove") {
    t.followup.state = "drafted";
    delete t.followup.approved_at;
  } else if (action === "discard") {
    if (t.followup.kind === "answer") t.reply_handled_at = new Date().toISOString();
    else t.nudge_skipped_at = new Date().toISOString();
    delete t.followup;
  } else if (action && action !== "save") {
    throw new UserError("Unknown action.");
  }
  return saveTarget(t);
}

export const AUTO_SOURCE = "auto-draft";

// Right after replies come in: write a rule-based answer draft for every reply that needs one.
// Drafts go to Review > Follow-ups like any other; nothing is sent until you approve it.
export async function autoDraftAnswers() {
  const [all, settings] = await Promise.all([listTargets({ full: true }), getSettings()]);
  const optout = new Set((await kv.smembers("optout").catch(() => [])).map((e) => String(e).toLowerCase()));
  let drafted = 0;
  for (const t of all) {
    if (!t.sent || !needsAnswer(t) || optout.has(String(t.email || "").toLowerCase())) continue;
    const reply = latestReply(t);
    const a = autoAnswer(t, reply, settings);
    t.followup = newFollowup(t, "answer", a, AUTO_SOURCE);
    t.reply_looks_like_no = a.looks_like_no;
    await saveTarget(t);
    drafted++;
  }
  return drafted;
}

// For the daily task's queue.
export function followupQueue(all, settings, limit) {
  const pick = ({ id, name, website, kind, notes, contact_name, email }) => ({ id, name, website, kind, notes, contact_name, email });
  const rules = { followup_after_days: settings.followup_after_days, max_nudges: settings.max_nudges };
  const now = Date.now();
  return {
    followup_rules: rules,
    replies_to_answer: all
      .filter((t) => needsAnswer(t))
      .slice(0, limit)
      .map((t) => ({ ...pick(t), website_excerpt: t.page_text || "", conversation: conversation(t), latest_reply: latestReply(t) })),
    // Answers the site already drafted by rules the moment the reply came in. Rewrite them to sound
    // personal (POST the follow-up again with kind "answer"); keep every fact and every [FILL IN].
    auto_drafted_answers: all
      .filter((t) => t.followup?.source === AUTO_SOURCE && t.followup.state === "drafted" && latestReply(t))
      .slice(0, limit)
      .map((t) => ({
        ...pick(t),
        website_excerpt: t.page_text || "",
        conversation: conversation(t),
        latest_reply: latestReply(t),
        current_subject: t.followup.subject,
        current_body: t.followup.body,
      })),
    need_nudge: all
      .filter((t) => needsNudge(t, rules, now))
      .slice(0, limit)
      .map((t) => ({
        ...pick(t),
        first_email: { subject: t.draft?.subject, body: t.draft?.body, sent_at: t.sent.at },
        days_since_last_email: Math.floor((now - Date.parse(lastOutgoingAt(t))) / 86400000),
        conversation: conversation(t),
      })),
  };
}
