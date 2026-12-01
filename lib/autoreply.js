// Writes a reply draft the moment someone writes back, using simple rules (no API key, no cost).
// It reads what they wrote, answers the usual questions (size, address, name, which item),
// thanks them, and leaves a [FILL IN: ...] for anything it can't answer, so it can't be approved
// until you fill that part in. The daily task can rewrite these drafts later to sound more personal.
// Pure function, so it's easy to test.

// A stable pick from a list, so the same place always gets the same wording but places differ.
function pick(seed, list) {
  let h = 0;
  for (const c of String(seed)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return list[h % list.length];
}

const has = (text, re) => re.test(text);

// What they asked or said. Each flag is one thing the reply should cover.
export function readReply(text) {
  const t = String(text || "").toLowerCase().replace(/\s+/g, " ");
  const no =
    has(t, /\b(unfortunately|regret(tably)?|sorry,? (but )?we|we('re| are) (not able|unable)|we (can('|no)t|cannot|do not|don't) (send|ship|mail|offer|provide|give|fulfill|accommodate)|not able to (send|ship|help|fulfill)|unable to (send|ship|help|fulfill|accommodate)|no longer (send|offer|have)|don't have (any )?(merch|swag|items)|not (something|a request) we|policy (is|does not|doesn't)|only (for|available to) (current|enrolled|admitted))\b/) &&
    !has(t, /\b(but|however),? (we|i) (can|could|would|will|('d| would) be happy)\b/);
  const size = has(t, /\b(what|which|your) (shirt |t-shirt |hoodie |sweater |sweatshirt |clothing )?sizes?\b|\bsizes?\?|\bsize (do|would|are) you\b|\bsizing\b|\b(s|m|l|xl|small|medium|large)\s*(or|\/)\s*(s|m|l|xl|small|medium|large)\b\s*\?/);
  const address = has(t, /\b(mailing|shipping|postal|home|street|delivery|your) address\b|\baddress (to|for|we|i)\b|\bwhere (should|can|do|would) (we|i) (send|ship|mail)\b|\bwhere to (send|ship|mail)\b|\baddress\s*\?|\bsend (it|them|something|items?) to\?/);
  const name = has(t, /\b(your )?full name\b|\bname for (the )?(package|shipping|label)\b/);
  const phone = has(t, /\bphone( number)?\b|\bcontact number\b/);
  const choice = has(t, /\b(which|what) (item|items|one|kind|type|product|merch|color|colour)s?\b|\b(any|a) (preference|favorite|favourite)\b|\bwhat would you (like|prefer|want)\b|\bprefer\b.*\?/);
  const school = has(t, /\b(student id|proof (of|that)|verify|verification|which (school|college|university)|are you (a|an) (current )?student)\b/);
  const sending = has(t, /\b(shipped|on (its|it's|the) way|in the mail|dropped (it|them|a package) off|sent (you|it|them|a|some|out)|will (send|ship|mail|put)|(happy|glad) to (send|ship|help|mail)|sending (you|it|them|a|some|over|out)|would love to send|tracking( number)?|package|we('ll| will) (send|ship|mail|get))\b/);
  const shipped = has(t, /\b(shipped|on (its|it's|the) way|in the mail|dropped (it|them|a package) off|sent (you|it|them|out)|tracking( number)?)\b/);
  const forwarded = has(t, /\b(forward(ed|ing)?|pass(ed|ing)? (this|it|your (email|request|note)) (along|on)|reach out to|contact (our|the)|better (person|contact|team)|cc('d|ed)?|copying)\b/);
  const questions = (String(text || "").match(/\?/g) || []).length;
  const answered = size + address + name + phone + choice + school;
  return { no, size, address, name, phone, choice, school, sending, shipped, forwarded, other_question: questions > answered };
}

function firstName(from_name, from) {
  const raw = String(from_name || "").trim();
  if (!raw || /@|\b(office|admissions|team|support|info|marketing|alumni|department|services|events|bookstore|store|no-?reply)\b/i.test(raw)) return "";
  const cleaned = raw.includes(",") ? raw.split(",")[1].trim() : raw; // "Doe, Jane"
  const first = cleaned.split(/\s+/)[0].replace(/[^A-Za-z'-]/g, "");
  if (first.length < 2 || first === first.toUpperCase()) return first.length >= 2 ? first[0] + first.slice(1).toLowerCase() : "";
  return first;
}

const isHolidaySeason = (now) => {
  const d = new Date(now);
  const m = d.getUTCMonth(); // 10 = Nov, 11 = Dec, 0 = Jan
  return m === 10 || m === 11 || (m === 0 && d.getUTCDate() <= 6);
};

// Software and tech companies get a light, funny pitch for a job (Ashish asked for this).
// Schools and non-software groups (associations, societies, foundations) don't.
export function isTechCompany(t) {
  if (t.kind !== "company") return false;
  return !/\b(association|society|foundation|council|museum|federation|academy|institute)\b/i.test(String(t.name || ""));
}

// A playful nod for the places Ashish has always wanted to work. Falls back to a general one.
const NODS = [
  [/\bamd\b|advanced micro devices/i, [
    "Also, full disclosure, Lisa Su is basically my hero, so working at AMD has been on my bucket list for a long time.",
    "And I'll be honest, I'm a Lisa Su fan through and through. AMD has been my dream spot for years.",
  ]],
  [/nvidia/i, [
    "I've wanted to work at NVIDIA for about as long as I've wanted a GPU I could actually afford.",
    "Working at NVIDIA has been the dream for years. I'd even let Jensen keep the leather jacket.",
  ]],
  [/\bintel\b/i, ["Intel has been inside my laptops for years, so it only feels fair that I try to get inside Intel."]],
  [/google|alphabet/i, ["I've Googled \"how to work at Google\" more times than I'd like to admit."]],
  [/microsoft/i, ["I've been using Microsoft stuff since before I could spell \"Excel\", so this one would mean a lot."]],
  [/github/i, ["My contribution graph would be a lot greener if I worked at GitHub, just saying."]],
  [/apple/i, ["I'd happily trade my whole wardrobe for one Apple badge."]],
];
function nod(t, seed) {
  const hit = NODS.find(([re]) => re.test(`${t.name || ""} ${t.email || ""} ${t.website || ""}`));
  if (hit) return pick(seed, hit[1]);
  const place = t.name || "your team";
  return pick(seed, [
    `${place} has been on my dream list for a while, so I had to ask.`,
    `I'd love to build things at ${place} someday, so I figured I'd shoot my shot.`,
  ]);
}
function businessLine(p) {
  const b = String(p.side_business || "").trim();
  return b ? `${b.replace(/[.\s]+$/, "")}.` : "Outside of class I run my own small software company, so I'm not new to shipping real projects.";
}

// They said no to merch: "alright, shucks", then pitch for a software job.
function techNoPitch(t, p, seed) {
  return [
    pick(seed, [
      "Alright, shucks! Totally understand, and thanks for getting back to me. But maybe I'm not all out of luck yet.",
      "Ah, shucks. No worries at all, I appreciate the honest answer. Then again, maybe I'm not completely out of luck.",
      "Well, shucks. Thanks for letting me know though. I'm not giving up on you that easily.",
    ]),
    `You've already seen my pitch, so you know I'm not shy about reaching out. ${businessLine(p)} ${nod(t, seed)}`,
    pick(seed, [
      "If you have any software roles or internships open, could you point me in the right direction? I'd love the chance to show you what I can do.",
      "So if there are any software spots open, or someone I should talk to, I'd really appreciate a nudge in the right direction. I'd love to show you my skills.",
    ]) + " " + pick(seed + "j", [
      "And if that's a no too, I promise I'll take it better than my laptop takes a new game release.",
      "No pressure, I'll still be repping you either way.",
      "Worst case, I'm still telling everyone your brand is the best one I've emailed.",
    ]),
  ];
}

// They said yes: thank them, then a short ask about openings.
function techYesPitch(t, p, seed) {
  return `${pick(seed, ["One more thing while I have you:", "Also, since I'm graduating soon, I have to ask:"])} ${businessLine(p)} ${nod(t, seed)} If there are any software roles or internships open, I'd love to be pointed in the right direction.`;
}

// Returns { kind: "answer", subject, body, detail, looks_like_no }.
// `reply` is the latest reply ({ text, from, from_name, subject }); `settings` from getSettings().
export function autoAnswer(target, reply, settings, now = Date.now()) {
  const p = settings.sender_profile || {};
  const seed = target.id || target.email || target.name || "";
  const r = readReply(reply.text);
  const first = firstName(reply.from_name, reply.from);
  const greet = first ? `Hi ${first},` : pick(seed, ["Hi,", "Hello,", "Hi there,"]);
  const place = target.name || "you";
  const paras = [];

  const tech = isTechCompany(target);
  if (r.no && tech) {
    paras.push(...techNoPitch(target, p, seed));
  } else if (r.no) {
    paras.push(
      pick(seed, [
        "No worries at all, thanks for taking the time to get back to me.",
        "Totally understand, and thanks for letting me know.",
        "That's completely fine, I appreciate you writing back.",
      ]) + ` I'm still a big fan of ${place}.`,
    );
  } else if (r.shipped) {
    paras.push(
      pick(seed, [
        "Thank you so much, that's really kind of you!",
        "Wow, thank you! That made my day.",
        "Thank you so much for sending something my way, I really appreciate it.",
      ]) + " I'll keep an eye out for it.",
    );
  } else if (r.sending) {
    paras.push(
      pick(seed, [
        "Thank you so much, that's really kind of you!",
        "Thanks so much for getting back to me, I really appreciate it.",
        "That's awesome, thank you!",
      ]),
    );
  } else if (r.forwarded) {
    paras.push(
      pick(seed, [
        "Thanks for passing my note along, I really appreciate it.",
        "Thank you for pointing me in the right direction.",
      ]),
    );
  } else {
    paras.push(pick(seed, ["Thanks so much for getting back to me!", "Thank you for writing back, I appreciate it.", "Thanks for the reply!"]));
  }

  if (!r.no) {
    const answers = [];
    if (r.name) answers.push(`My full name is ${String(p.name || "").trim() || "[FILL IN: your full name]"}.`);
    if (r.size) answers.push(`For size, I wear ${String(p.clothing_size || "").trim() || "[FILL IN: your clothing size]"}.`);
    if (r.choice) {
      answers.push(
        pick(seed, [
          "If I could pick, a hoodie or sweater would be amazing since it's getting cold up here in Vermont, but honestly anything works.",
          "A hoodie or sweater would be my top pick with the cold setting in, but I'd be happy with anything.",
        ]),
      );
    }
    if (r.school) answers.push(`I'm a senior at Champlain College in Burlington, Vermont. [FILL IN: anything else they asked to verify, e.g. your student email or ID]`);
    if (r.phone) answers.push("My phone number is [FILL IN: your phone number].");
    if (r.other_question) answers.push("[FILL IN: answer the rest of what they asked]");
    if (answers.length) paras.push(answers.join(" "));
    if (r.address) {
      const addr = String(p.mailing_address || "").trim() || "[FILL IN: your mailing address (add it in Settings so it fills in automatically)]";
      paras.push(`You can send it to:\n${addr}`);
    }
    if (!answers.length && !r.address && !r.sending && !r.shipped && !r.forwarded) {
      paras.push("[FILL IN: answer what they wrote]");
    }
  }

  if (tech && !r.no) paras.push(techYesPitch(target, p, seed));

  const closers = isHolidaySeason(now)
    ? ["Thanks again, and happy holidays!", "Really appreciate it. Happy holidays!", "Thanks again and have a great holiday season!"]
    : ["Thanks again!", "Really appreciate it, have a great week!", "Thanks again for your help!"];
  paras.push(pick(seed + "c", closers));

  const signature = String(p.signature || p.name || "").trim();
  const body = [greet, ...paras, signature].filter(Boolean).join("\n\n");

  const covered = [
    r.no && !tech && "they said no, so a short thank-you",
    r.no && tech && "they said no, so a funny pitch for a software job",
    !r.no && tech && "a short ask about software openings",
    r.shipped && "they shipped it",
    !r.shipped && r.sending && "they're sending something",
    r.forwarded && "they passed it along",
    r.name && "your name",
    r.size && "your size",
    r.address && "your address",
    r.choice && "which item",
    r.school && "proof you're a student",
    r.phone && "your phone number",
    r.other_question && "a question it couldn't answer",
  ].filter(Boolean);

  return {
    kind: "answer",
    subject: "",
    body,
    detail: `Auto-drafted from their reply. Covers: ${covered.join(", ") || "a thank-you"}.`,
    looks_like_no: r.no,
  };
}
