// Reads the sending account's mailbox over IMAP and keeps ONLY replies from places we emailed.
// Everything else in the inbox is looked at by its envelope (sender, subject, thread ids) and skipped:
// it's never downloaded or stored. Uses the same saved login as sending (Gmail app passwords work for IMAP too).
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { decrypt } from "./crypto.js";
import * as kv from "./kv.js";
import { UserError } from "./accounts.js";
import { senderAccount } from "./sender.js";
import { listTargets, getTarget, saveTarget } from "./portal.js";
import { autoDraftAnswers } from "./followups.js";
import { buildIndex, matchMessage, isAutoReply, isBounceSender, stripQuoted, normId, outgoingIds } from "./threads.js";

const BATCH = 300; // envelopes per check, so one call stays well under the server's time limit

// IMAP server for an account: saved value, else worked out from the SMTP server.
export function imapHost(account) {
  if (account.imap_host) return account.imap_host;
  const known = {
    "smtp.gmail.com": "imap.gmail.com",
    "smtp.office365.com": "outlook.office365.com",
    "smtp-mail.outlook.com": "outlook.office365.com",
    "smtp.mail.yahoo.com": "imap.mail.yahoo.com",
    "smtp.mail.me.com": "imap.mail.me.com",
    "smtp.zoho.com": "imap.zoho.com",
  };
  return known[account.host] || account.host.replace(/^smtp\./, "imap.");
}

function parseHeaders(buf) {
  const out = {};
  const text = String(buf || "").replace(/\r?\n[ \t]+/g, " ");
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^([\w-]+):\s*(.*)$/);
    if (m) out[m[1].toLowerCase()] = m[2].trim();
  }
  return out;
}

function friendly(err) {
  const msg = String(err?.responseText || err?.message || err);
  if (err?.authenticationFailed || /auth|credentials|login/i.test(msg)) {
    return "Couldn't sign in to read your inbox. For Gmail or a school Google account, the same app password works, but IMAP has to be allowed (Gmail settings > Forwarding and POP/IMAP; a school admin can turn it off).";
  }
  if (/ENOTFOUND|EAI_AGAIN/.test(msg)) return "Couldn't find the IMAP server. Set it on the Accounts page.";
  if (/timeout|ETIMEDOUT/i.test(msg)) return "The mail server didn't answer in time. Try again in a minute.";
  return `Couldn't read the inbox: ${msg.slice(0, 200)}`;
}

// Gmail puts replies in All Mail even when a filter skips the inbox, so read that if it exists.
async function pickMailbox(client) {
  try {
    const all = (await client.list()).find((b) => b.specialUse === "\\All");
    if (all) return all.path;
  } catch {}
  return "INBOX";
}

// One pass. Returns { checked, new_replies, bounces, more, checked_at }.
export async function checkReplies() {
  const account = await senderAccount();
  if (!account) throw new UserError("Add an email account first (Accounts tab).");
  const targets = (await listTargets()).filter((t) => t.sent);
  const checked_at = new Date().toISOString();
  if (!targets.length) {
    await kv.set("inbox_checked_at", checked_at);
    return { checked: 0, new_replies: 0, bounces: 0, more: false, checked_at };
  }
  if (!(await kv.set("inbox_lock", "1", { nx: true, ex: 120 }))) {
    return { busy: true, checked: 0, new_replies: 0, bounces: 0, more: true, checked_at };
  }

  const client = new ImapFlow({
    host: imapHost(account),
    port: Number(account.imap_port) || 993,
    secure: true,
    auth: { user: account.username, pass: decrypt(account.password_enc) },
    logger: false,
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 40000,
  });

  const index = buildIndex(targets);
  const ourIds = new Map(targets.flatMap((t) => outgoingIds(t).map((id) => [id, t.id])));
  const self = account.email.toLowerCase();
  const earliest = new Date(Date.parse(targets.map((t) => t.sent.at).sort()[0]) - 86400000);
  let checked = 0, newReplies = 0, bounces = 0, more = false;

  try {
    try {
      await client.connect();
    } catch (err) {
      throw new UserError(friendly(err));
    }
    const path = await pickMailbox(client);
    const lock = await client.getMailboxLock(path);
    try {
      const box = client.mailbox;
      const cursorKey = `inbox_cursor:${account.email}`;
      const saved = JSON.parse((await kv.get(cursorKey)) || "{}");
      const sameBox = saved.path === path && String(saved.validity) === String(box.uidValidity);
      const after = sameBox ? Number(saved.uid) || 0 : 0;

      const uids = ((await client.search({ since: earliest }, { uid: true })) || []).filter((u) => u > after).sort((a, b) => a - b);
      const batch = uids.slice(0, BATCH);
      more = uids.length > batch.length;
      const hits = [];
      const manual = [];
      if (batch.length) {
        for await (const m of client.fetch(batch.join(","), { uid: true, envelope: true, headers: ["references", "auto-submitted", "x-autoreply", "x-autorespond", "precedence"] }, { uid: true })) {
          checked++;
          const from = m.envelope?.from?.[0]?.address?.toLowerCase() || "";
          if (!from) continue;
          const headers = parseHeaders(m.headers);
          if (from === self) {
            // You answered someone yourself from your mail app: count it, so it isn't flagged as unanswered.
            const mid = normId(m.envelope?.messageId);
            if (!mid || ourIds.has(mid)) continue;
            const to = m.envelope?.to?.[0]?.address?.toLowerCase() || "";
            const match = matchMessage({ from: to, inReplyTo: m.envelope?.inReplyTo, references: headers.references }, index);
            if (match) manual.push({ id: match.id, message_id: mid, to, subject: m.envelope?.subject, at: m.envelope?.date });
            continue;
          }
          const msg = { from, inReplyTo: m.envelope?.inReplyTo, references: headers.references };
          if (isBounceSender(from)) hits.push({ uid: m.uid, m, headers, bounce: true });
          else {
            const match = matchMessage(msg, index);
            if (match) hits.push({ uid: m.uid, m, headers, match });
          }
        }
      }

      for (const h of hits) {
        const { m } = h;
        const messageId = normId(m.envelope?.messageId) || `uid-${box.uidValidity}-${h.uid}`;
        const dl = await client.download(String(h.uid), undefined, { uid: true });
        const parsed = await simpleParser(dl.content);
        let targetId = h.match?.id;
        if (h.bounce) {
          // A bounce only counts if it names one of our Message-IDs.
          const raw = `${parsed.text || ""}\n${parsed.headers?.get("x-failed-recipients") || ""}\n${(parsed.attachments || []).map((a) => a.content?.toString("utf8") || "").join("\n")}`.toLowerCase();
          targetId = [...ourIds].find(([id]) => raw.includes(id))?.[1];
          if (!targetId) continue;
        }
        const t = await getTarget(targetId).catch(() => null);
        if (!t) continue;
        t.replies = t.replies || [];
        if (t.replies.some((r) => r.message_id === messageId)) continue;
        const auto = !h.bounce && isAutoReply({ subject: m.envelope?.subject, headers: h.headers });
        t.replies.push({
          message_id: messageId,
          from: m.envelope?.from?.[0]?.address || "",
          from_name: m.envelope?.from?.[0]?.name || "",
          subject: String(m.envelope?.subject || "").slice(0, 300),
          text: h.bounce ? String(parsed.text || "").trim().slice(0, 1500) : stripQuoted(parsed.text || ""),
          at: (m.envelope?.date ? new Date(m.envelope.date) : new Date()).toISOString(),
          matched_by: h.bounce ? "bounce" : h.match.how,
          auto,
          bounce: Boolean(h.bounce),
        });
        t.replies.sort((a, b) => (a.at < b.at ? -1 : 1));
        if (h.bounce) {
          t.bounced_at = t.bounced_at || new Date().toISOString();
          bounces++;
        } else if (!auto) {
          if (t.status === "sent") t.status = "replied";
          newReplies++;
        }
        await saveTarget(t);
      }

      for (const x of manual) {
        const t = await getTarget(x.id).catch(() => null);
        if (!t || (t.followups || []).some((f) => normId(f.message_id) === x.message_id)) continue;
        const at = (x.at ? new Date(x.at) : new Date()).toISOString();
        if (t.sent && at <= t.sent.at) continue;
        t.followups = [...(t.followups || []), { kind: "manual", to: x.to, subject: String(x.subject || "").slice(0, 300), body: "", at, from: account.email, message_id: x.message_id }];
        t.followups.sort((a, b) => (a.at < b.at ? -1 : 1));
        await saveTarget(t);
      }

      const lastUid = batch.length ? batch[batch.length - 1] : after;
      await kv.set(cursorKey, JSON.stringify({ path, validity: String(box.uidValidity), uid: lastUid }));
    } finally {
      lock.release();
    }
  } catch (err) {
    if (err instanceof UserError) throw err;
    throw new UserError(friendly(err));
  } finally {
    await client.logout().catch(() => client.close());
    await kv.del("inbox_lock");
  }
  await kv.set("inbox_checked_at", checked_at);
  return { checked, new_replies: newReplies, bounces, more, checked_at };
}

// Keep checking in batches until caught up or out of time.
export async function checkAll(budgetMs = 45000) {
  const start = Date.now();
  const total = { checked: 0, new_replies: 0, bounces: 0, more: false, checked_at: null };
  do {
    const r = await checkReplies();
    total.checked += r.checked;
    total.new_replies += r.new_replies;
    total.bounces += r.bounces;
    total.more = r.more;
    total.checked_at = r.checked_at;
    if (r.busy) break;
  } while (total.more && Date.now() - start < budgetMs);
  // Every reply that needs an answer gets a draft right away (rule-based, free). You still approve each one.
  total.auto_drafted = await autoDraftAnswers().catch(() => 0);
  return total;
}
