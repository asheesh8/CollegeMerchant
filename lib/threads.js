// Pure helpers for replies and follow-ups (no database, no network), so they're easy to test.

// Free email providers: a reply from someone@gmail.com only counts if that exact address was emailed.
const FREEMAIL = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "ymail.com", "outlook.com", "hotmail.com", "live.com", "msn.com",
  "icloud.com", "me.com", "mac.com", "aol.com", "proton.me", "protonmail.com", "zoho.com", "gmx.com", "mail.com",
]);

export const normId = (id) => String(id || "").trim().replace(/^<|>$/g, "").toLowerCase();
const domainOf = (email) => String(email || "").split("@")[1]?.toLowerCase() || "";

// Every Message-ID we sent to this place (first email and follow-ups).
export function outgoingIds(t) {
  return [t.sent?.message_id, ...(t.followups || []).map((f) => f.message_id)].map(normId).filter(Boolean);
}

// Lookup tables from the places we've emailed. Only these can ever match.
export function buildIndex(targets) {
  const byMessageId = new Map();
  const byEmail = new Map();
  const byDomain = new Map();
  for (const t of targets) {
    if (!t.sent) continue;
    for (const id of outgoingIds(t)) byMessageId.set(id, t.id);
    const email = String(t.email || "").toLowerCase();
    if (email) byEmail.set(email, t.id);
    const d = domainOf(email);
    if (d && !FREEMAIL.has(d)) byDomain.set(d, [...(byDomain.get(d) || []), t.id]);
  }
  return { byMessageId, byEmail, byDomain };
}

// Which emailed place (if any) a message belongs to.
//  1. It's a reply in one of our threads (In-Reply-To / References has our Message-ID).
//  2. It's from the exact address we emailed.
//  3. It's from the same school/company domain, and only one place we emailed uses that domain.
// Anything else (newsletters, classes, friends) is ignored and never stored.
export function matchMessage(msg, index) {
  const refs = [msg.inReplyTo, ...String(msg.references || "").split(/\s+/)].map(normId).filter(Boolean);
  for (const r of refs) if (index.byMessageId.has(r)) return { id: index.byMessageId.get(r), how: "thread" };
  const from = String(msg.from || "").toLowerCase();
  if (index.byEmail.has(from)) return { id: index.byEmail.get(from), how: "address" };
  const same = index.byDomain.get(domainOf(from)) || [];
  if (same.length === 1) return { id: same[0], how: "domain" };
  return null;
}

export function isBounceSender(from) {
  return /^(mailer-daemon|postmaster)@/i.test(String(from || ""));
}

export function isAutoReply({ subject, headers = {} }) {
  const auto = String(headers["auto-submitted"] || "").toLowerCase();
  if (auto && auto !== "no") return true;
  if (headers["x-autoreply"] || headers["x-autorespond"]) return true;
  if (/^(auto_reply|bulk|junk)$/i.test(String(headers["precedence"] || "").trim()) && /auto|out of/i.test(subject || "")) return true;
  return /\b(out of (the )?office|automatic reply|auto[- ]?reply|autoreply|away from (my|the) (desk|office)|on vacation)\b/i.test(subject || "");
}

// Keep just what they wrote, not the quoted email underneath.
export function stripQuoted(text) {
  const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const two = line + " " + (lines[i + 1] || "");
    if (/^\s*On\b.+\bwrote:\s*$/i.test(line) || (/^\s*On\b/i.test(line) && /\bwrote:\s*$/i.test(two) && line.length < 200)) break;
    if (/^\s*-{2,}\s*Original Message\s*-{2,}/i.test(line)) break;
    if (/^\s*_{10,}\s*$/.test(line)) break;
    if (/^\s*From:\s.+/i.test(line) && /^\s*(Sent|Date|To):\s/i.test(lines[i + 1] || "")) break;
    if (/^\s*>/.test(line)) continue;
    out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, 4000);
}

const realReplies = (t) => (t.replies || []).filter((r) => !r.auto && !r.bounce);

export function latestReply(t) {
  const list = realReplies(t);
  return list.length ? list.reduce((a, b) => (a.at > b.at ? a : b)) : null;
}

// When we last emailed them (first email or a follow-up).
export function lastOutgoingAt(t) {
  return [t.sent?.at, ...(t.followups || []).map((f) => f.at)].filter(Boolean).sort().pop() || null;
}

// They wrote back and nothing has answered it yet (no reply from us after it, not dismissed, no draft pending).
export function needsAnswer(t) {
  const r = latestReply(t);
  if (!r || t.status === "declined" || t.followup) return false;
  const out = lastOutgoingAt(t);
  if (out && out > r.at) return false;
  if (t.reply_handled_at && t.reply_handled_at >= r.at) return false;
  return true;
}

// Never replied, enough days have passed, and we haven't nudged too many times.
export function needsNudge(t, { followup_after_days = 7, max_nudges = 1 } = {}, now = Date.now()) {
  if (!t.sent || t.status !== "sent" || t.followup || t.nudge_skipped_at || !max_nudges) return false;
  if ((t.replies || []).some((r) => !r.auto)) return false; // a real reply or a bounce
  const nudges = (t.followups || []).filter((f) => f.kind === "nudge").length;
  if (nudges >= max_nudges) return false;
  const last = Date.parse(lastOutgoingAt(t));
  return now - last >= followup_after_days * 86400000;
}

// One line on where a conversation stands, for the Replies page.
export function replyState(t) {
  if (t.status === "declined") return "declined";
  if (t.followup) return t.followup.state === "approved" ? "answer_approved" : "answer_drafted";
  if (needsAnswer(t)) return "needs_answer";
  const r = latestReply(t);
  const out = lastOutgoingAt(t);
  if (r && out && out > r.at) return "answered";
  return "no_answer_needed";
}

// The whole back-and-forth, oldest first.
export function conversation(t) {
  const items = [];
  if (t.sent) items.push({ from: "you", at: t.sent.at, subject: t.draft?.subject || "", text: t.draft?.body || "" });
  for (const f of t.followups || []) items.push({ from: "you", at: f.at, subject: f.subject, text: f.body || "(you answered from your own mail app)", kind: f.kind });
  for (const r of t.replies || []) {
    if (!r.bounce) items.push({ from: r.auto ? "auto-reply" : "them", at: r.at, sender: r.from, subject: r.subject, text: r.text });
  }
  return items.sort((a, b) => (a.at < b.at ? -1 : 1));
}

export const reSubject = (s) => (/^re:/i.test(String(s || "").trim()) ? String(s).trim() : `Re: ${String(s || "").trim()}`);
