import { test } from "node:test";
import assert from "node:assert/strict";
import { buildIndex, matchMessage, isAutoReply, stripQuoted, needsAnswer, needsNudge, replyState, reSubject } from "../lib/threads.js";

const day = 86400000;
const iso = (ms) => new Date(ms).toISOString();
const now = Date.parse("2026-11-30T12:00:00Z");

const targets = [
  { id: "a", email: "admissions@uvm.edu", sent: { at: iso(now - 10 * day), message_id: "<abc@champlain.edu>" }, status: "sent" },
  { id: "b", email: "swag@nvidia.com", sent: { at: iso(now - 3 * day), message_id: "<def@champlain.edu>" }, status: "sent" },
  { id: "c", email: "coach@gmail.com", sent: { at: iso(now - 3 * day), message_id: "<ghi@champlain.edu>" }, status: "sent" },
  { id: "d", email: "alumni@mit.edu", sent: { at: iso(now - 3 * day), message_id: "" }, status: "sent" },
  { id: "e", email: "grad@mit.edu", sent: { at: iso(now - 3 * day), message_id: "" }, status: "sent" },
  { id: "f", email: "nobody@yale.edu", status: "drafted" }, // never sent, never matches
];
const index = buildIndex(targets);

test("matches replies in our thread, from the address, or from the same school", () => {
  assert.deepEqual(matchMessage({ from: "someone@else.org", inReplyTo: "<ABC@champlain.edu>" }, index), { id: "a", how: "thread" });
  assert.deepEqual(matchMessage({ from: "x@y.com", references: "<zzz@q> <def@champlain.edu>" }, index), { id: "b", how: "thread" });
  assert.deepEqual(matchMessage({ from: "swag@nvidia.com" }, index), { id: "b", how: "address" });
  assert.deepEqual(matchMessage({ from: "jane.doe@uvm.edu" }, index), { id: "a", how: "domain" });
});

test("ignores everything else in the inbox", () => {
  assert.equal(matchMessage({ from: "newsletter@shop.com" }, index), null);
  assert.equal(matchMessage({ from: "friend@gmail.com" }, index), null); // same free domain isn't enough
  assert.equal(matchMessage({ from: "someone@mit.edu" }, index), null); // two MIT offices emailed: ambiguous
  assert.equal(matchMessage({ from: "nobody@yale.edu" }, index), null); // never sent
  assert.deepEqual(matchMessage({ from: "alumni@mit.edu" }, index), { id: "d", how: "address" });
});

test("spots out-of-office replies", () => {
  assert.ok(isAutoReply({ subject: "Automatic reply: Merch?", headers: {} }));
  assert.ok(isAutoReply({ subject: "Hi", headers: { "auto-submitted": "auto-replied" } }));
  assert.ok(isAutoReply({ subject: "Out of Office until Jan 5", headers: {} }));
  assert.ok(!isAutoReply({ subject: "Re: Champlain student asking about a hoodie", headers: { "auto-submitted": "no" } }));
});

test("keeps only the new part of a reply", () => {
  const text = "Sure! What size do you wear?\n\nBest,\nJane\n\nOn Mon, Nov 24, 2026 at 9:14 AM Ashish <a@champlain.edu>\nwrote:\n> Hi there,\n> I'm a senior...";
  assert.equal(stripQuoted(text), "Sure! What size do you wear?\n\nBest,\nJane");
  const outlook = "Happy to help.\n\nFrom: Ashish <a@champlain.edu>\nSent: Monday\nTo: swag@nvidia.com";
  assert.equal(stripQuoted(outlook), "Happy to help.");
});

test("a reply needs an answer until we answer or dismiss it", () => {
  const t = { ...targets[0], status: "replied", replies: [{ message_id: "r1", at: iso(now - 2 * day), text: "size?" }] };
  assert.ok(needsAnswer(t));
  assert.equal(replyState(t), "needs_answer");
  assert.ok(!needsAnswer({ ...t, followup: { state: "drafted" } }));
  assert.ok(!needsAnswer({ ...t, reply_handled_at: iso(now - day) }));
  assert.ok(!needsAnswer({ ...t, followups: [{ kind: "answer", at: iso(now - day) }] }));
  assert.equal(replyState({ ...t, followups: [{ kind: "answer", at: iso(now - day) }] }), "answered");
  // A new reply after our answer needs an answer again.
  assert.ok(needsAnswer({ ...t, followups: [{ kind: "answer", at: iso(now - day) }], replies: [...t.replies, { message_id: "r2", at: iso(now - 1000) }] }));
  assert.ok(!needsAnswer({ ...t, replies: [{ message_id: "r1", at: iso(now - day), auto: true }] }));
  assert.ok(!needsAnswer({ ...t, status: "declined" }));
});

test("nudges only quiet places, once, after enough days", () => {
  const rules = { followup_after_days: 7, max_nudges: 1 };
  assert.ok(needsNudge(targets[0], rules, now)); // 10 days, no reply
  assert.ok(!needsNudge(targets[1], rules, now)); // only 3 days
  assert.ok(!needsNudge({ ...targets[0], replies: [{ at: iso(now - day) }] }, rules, now));
  assert.ok(needsNudge({ ...targets[0], replies: [{ at: iso(now - day), auto: true }] }, rules, now)); // out-of-office is fine
  assert.ok(!needsNudge({ ...targets[0], replies: [{ at: iso(now - day), bounce: true }] }, rules, now));
  assert.ok(!needsNudge({ ...targets[0], followups: [{ kind: "nudge", at: iso(now - 9 * day) }] }, rules, now));
  assert.ok(!needsNudge({ ...targets[0], status: "replied" }, rules, now));
  assert.ok(!needsNudge(targets[0], { ...rules, max_nudges: 0 }, now));
  assert.ok(!needsNudge({ ...targets[0], nudge_skipped_at: iso(now) }, rules, now));
});

test("reply subjects", () => {
  assert.equal(reSubject("Hoodie for a Vermont student?"), "Re: Hoodie for a Vermont student?");
  assert.equal(reSubject("RE: hi"), "RE: hi");
});
