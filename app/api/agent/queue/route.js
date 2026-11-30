// What the scheduled drafting task should work on next.
import { agentHandle } from "../../../../lib/agent-route.js";
import { getSettings, listTargets, recentOpeners, sentToday } from "../../../../lib/portal.js";
import { followupQueue } from "../../../../lib/followups.js";
import * as kv from "../../../../lib/kv.js";

export const dynamic = "force-dynamic";

export async function GET(req) {
  return agentHandle(req, async () => {
    const limit = Math.min(50, Math.max(1, Number(new URL(req.url).searchParams.get("limit")) || 20));
    const [all, settings] = await Promise.all([listTargets({ full: true }), getSettings()]);
    // Follow-ups share the daily sending limit, so they count as waiting drafts too.
    const waiting = all.filter((t) => ["drafted", "approved"].includes(t.status)).length + all.filter((t) => t.followup).length;
    const pick = ({ id, name, website, kind, notes, contact_name, email, status }) => ({ id, name, website, kind, notes, contact_name, email, status });
    return {
      sender_profile: settings.sender_profile,
      footer_added_automatically: settings.footer,
      daily_cap: settings.daily_cap,
      sent_today: await sentToday(settings),
      drafts_waiting: waiting,
      recent_openers: recentOpeners(all),
      need_email: all.filter((t) => t.status === "new" && t.website).slice(0, limit).map(pick),
      // Drafts not yet approved, so the task can rewrite them when the writing rules change.
      to_review: all
        .filter((t) => t.status === "drafted" && t.draft)
        .slice(0, limit)
        .map((t) => ({ ...pick(t), website_excerpt: t.page_text || "", current_subject: t.draft.subject, current_body: t.draft.body, drafted_at: t.draft.at })),
      need_draft: all
        .filter((t) => t.status === "found" && t.email)
        .slice(0, limit)
        .map((t) => ({ ...pick(t), website_excerpt: t.page_text || "" })),
      // Replies and follow-ups. Run POST /api/agent/inbox/check first so these are current.
      inbox_checked_at: (await kv.get("inbox_checked_at")) || null,
      ...followupQueue(all, settings, limit),
    };
  });
}
