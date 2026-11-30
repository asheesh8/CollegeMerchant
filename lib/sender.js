// Sends ONE approved email per call. The dashboard calls this, waits a few
// random minutes, and calls it again, so emails go out slowly like a person.
import nodemailer from "nodemailer";
import { load } from "./store.js";
import { decrypt } from "./crypto.js";
import * as kv from "./kv.js";
import { getSettings, listTargets, saveTarget, getTarget, sentToday, todayKey } from "./portal.js";
import { latestReply, outgoingIds, normId } from "./threads.js";

export async function senderAccount() {
  const data = await load();
  const a = data.accounts.find((x) => x.id === data.default_id) || data.accounts[0];
  return a || null;
}

const randomGap = (s) => (s.gap_min_sec + Math.random() * (s.gap_max_sec - s.gap_min_sec)) * 1000;

// Result shapes:
//  { sent: {...}, next_in_ms, sent_today, cap }   one email went out
//  { wait_ms }                                     too soon after the last one
//  { done: "cap" | "empty" | "no_account" | "busy", message }
//  { error, message }                              sending failed; the dashboard stops
export async function sendNext() {
  const settings = await getSettings();
  const cap = settings.daily_cap;
  const count = await sentToday(settings);
  if (count >= cap) {
    return { done: "cap", message: `Sent ${count} of ${cap} today. It'll pick up again tomorrow.`, sent_today: count, cap };
  }
  const last = Number((await kv.get("last_send")) || 0);
  const minGap = settings.gap_min_sec * 1000;
  if (Date.now() - last < minGap) return { wait_ms: minGap - (Date.now() - last) };

  // One sender at a time, even with two tabs open.
  if (!(await kv.set("send_lock", "1", { nx: true, ex: 90 }))) {
    return { done: "busy", message: "Another tab is already sending." };
  }
  try {
    const account = await senderAccount();
    if (!account) return { done: "no_account", message: "Add an email account first (Accounts tab)." };

    const optout = new Set(await kv.smembers("optout"));
    const all = await listTargets();
    // Answers to people who wrote back go first, then everything else in the order you approved it.
    const queue = [
      ...all.filter((t) => t.followup?.state === "approved").map((t) => ({ id: t.id, followup: true, at: t.followup.approved_at || "", answer: t.followup.kind === "answer" })),
      ...all.filter((t) => t.status === "approved").map((t) => ({ id: t.id, followup: false, at: t.approved_at || "", answer: false })),
    ].sort((a, b) => (a.answer !== b.answer ? (a.answer ? -1 : 1) : a.at < b.at ? -1 : 1));
    let target = null;
    let isFollowup = false;
    for (const q of queue) {
      const t = await getTarget(q.id);
      const email = t.email.toLowerCase();
      if (q.followup) {
        if (!t.followup || t.followup.state !== "approved") continue;
        if (optout.has(email) || t.status === "declined") {
          delete t.followup;
          t.error = "Said no, so the follow-up was dropped";
          await saveTarget(t);
          continue;
        }
        if (t.followup.kind === "nudge" && latestReply(t)) {
          // They wrote back after the nudge was approved: don't send a "just checking in".
          delete t.followup;
          t.error = "They replied, so the nudge was dropped. See Replies.";
          await saveTarget(t);
          continue;
        }
        target = t;
        isFollowup = true;
        break;
      }
      if (optout.has(email) || (await kv.sismember("sent_emails", email))) {
        t.status = "skipped";
        t.error = optout.has(email) ? "On your opt-out list" : "Already emailed this address before";
        await saveTarget(t);
        continue;
      }
      target = t;
      break;
    }
    if (!target) return { done: "empty", message: "Nothing approved is waiting to go out." };

    const transport = nodemailer.createTransport({
      host: account.host,
      port: account.port,
      secure: account.secure,
      requireTLS: !account.secure,
      auth: { user: account.username, pass: decrypt(account.password_enc) },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 20000,
    });
    const name = account.display_name || settings.sender_profile.name;
    const msg = isFollowup ? target.followup : target.draft;
    // Answers are part of a conversation they started, so they skip the opt-out footer.
    const footer = settings.footer && !(isFollowup && msg.kind === "answer") ? "\n\n" + settings.footer : "";
    const mail = {
      from: name ? { name, address: account.email } : account.email,
      to: target.email,
      subject: msg.subject,
      text: msg.body + footer,
    };
    if (isFollowup) {
      // Same thread as before, so it shows up under the earlier emails for both of you.
      const refs = [...outgoingIds(target), ...(target.replies || []).filter((r) => !r.bounce).map((r) => normId(r.message_id))]
        .filter((id) => id && !id.startsWith("uid-"));
      const parent = normId(msg.in_reply_to);
      if (parent && !parent.startsWith("uid-")) mail.inReplyTo = `<${parent}>`;
      if (refs.length) mail.references = [...new Set(refs)].map((id) => `<${id}>`);
      // A reply from someone else at the same place goes back to them.
      if (msg.kind === "answer") {
        const r = latestReply(target);
        if (r?.from) mail.to = r.from;
      }
    }
    let info;
    try {
      info = await transport.sendMail(mail);
    } catch (err) {
      if (isFollowup) {
        target.followup.state = "drafted";
        target.error = `Follow-up failed: ${String(err.message || err).slice(0, 200)}`;
      } else {
        target.status = "error";
        target.error = `Send failed: ${String(err.message || err).slice(0, 200)}`;
      }
      await saveTarget(target);
      return { error: true, message: `Couldn't send to ${mail.to}: ${err.message}. Stopped so your account doesn't get flagged.` };
    } finally {
      transport.close();
    }

    const now = Date.now();
    const at = new Date(now).toISOString();
    target.error = "";
    if (isFollowup) {
      const f = target.followup;
      target.followups = [...(target.followups || []), { kind: f.kind, to: mail.to, subject: f.subject, body: f.body, at, from: account.email, message_id: info.messageId || "" }];
      if (f.kind === "answer") target.reply_handled_at = at;
      delete target.followup;
    } else {
      target.status = "sent";
      target.sent = { at, from: account.email, message_id: info.messageId || "" };
      await kv.sadd("sent_emails", target.email.toLowerCase());
    }
    await saveTarget(target);
    const n = await kv.incr(`count:${todayKey(settings.timezone)}`, 60 * 60 * 48);
    await kv.set("last_send", String(now));
    return {
      sent: { id: target.id, name: target.name, email: mail.to, subject: mail.subject, at, followup: isFollowup ? target.followups.at(-1).kind : null },
      next_in_ms: Math.round(randomGap(settings)),
      sent_today: n,
      cap,
    };
  } finally {
    await kv.del("send_lock");
  }
}
