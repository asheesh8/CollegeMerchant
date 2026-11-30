import { test } from "node:test";
import assert from "node:assert/strict";
import { autoAnswer, readReply } from "../lib/autoreply.js";

const settings = {
  sender_profile: {
    name: "Ashish Subedi",
    clothing_size: "Men's small/medium (shirts, hoodies and pants)",
    mailing_address: "123 Main St\nBurlington, VT 05401",
    signature: "Ashish\nChamplain College, Class of 2026",
  },
};
const t = { id: "uvm", name: "UVM", email: "admissions@uvm.edu" };
const nov = Date.parse("2026-11-30T12:00:00Z");
const FILL = /\[FILL IN/;

test("answers size and address questions with saved settings", () => {
  const a = autoAnswer(t, { from_name: "Jane Doe", text: "Happy to send a hoodie! What size do you wear, and what's your mailing address?" }, settings, nov);
  assert.match(a.body, /^Hi Jane,/);
  assert.match(a.body, /Men's small\/medium/);
  assert.match(a.body, /123 Main St\nBurlington, VT 05401/);
  assert.match(a.body, /holiday/i);
  assert.match(a.body, /Champlain College, Class of 2026$/);
  assert.doesNotMatch(a.body, FILL);
  assert.equal(a.kind, "answer");
  assert.equal(a.looks_like_no, false);
});

test("thanks them when they say it shipped, with nothing to fill in", () => {
  const a = autoAnswer(t, { from_name: "Admissions Office", text: "We just put a package in the mail for you. Enjoy!" }, settings, nov);
  assert.match(a.body, /^(Hi|Hello|Hi there),/);
  assert.doesNotMatch(a.body, /Admissions/);
  assert.match(a.body, /keep an eye out/);
  assert.doesNotMatch(a.body, FILL);
});

test("a no gets a short gracious thank-you and is flagged", () => {
  const a = autoAnswer(t, { text: "Unfortunately we are unable to send merchandise to non-students." }, settings, nov);
  assert.equal(a.looks_like_no, true);
  assert.match(a.body, /No worries|Totally understand|completely fine/);
  assert.doesNotMatch(a.body, /send it to/);
});

test("leaves a [FILL IN] for things it can't answer, so it can't be approved blindly", () => {
  assert.match(autoAnswer(t, { text: "Can you tell me more about your project?" }, settings, nov).body, FILL);
  assert.match(autoAnswer(t, { text: "Sure, what's your phone number for the shipping label?" }, settings, nov).body, /phone number is \[FILL IN/);
  const noAddr = { sender_profile: { ...settings.sender_profile, mailing_address: "" } };
  assert.match(autoAnswer(t, { text: "Where should we ship it?" }, noAddr, nov).body, /\[FILL IN: your mailing address/);
});

test("reads common phrasings", () => {
  assert.equal(readReply("What sizes would you like?").size, true);
  assert.equal(readReply("Send me your shipping address and we'll get something out").address, true);
  assert.equal(readReply("Do you have a preference between a mug or a tee?").choice, true);
  assert.equal(readReply("I've forwarded your email to our marketing team.").forwarded, true);
  assert.equal(readReply("Sorry, but we can't send merch. However, we can send stickers!").no, false);
  assert.equal(readReply("Thanks for reaching out!").size, false);
});

test("same place always gets the same wording", () => {
  const r = { text: "Sure! What size?" };
  assert.equal(autoAnswer(t, r, settings, nov).body, autoAnswer(t, r, settings, nov).body);
});
