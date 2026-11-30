"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api, when } from "../ui.js";

// Same rules as lib/threads.js, kept small here so the page doesn't import server code.
const real = (t) => (t.replies || []).filter((r) => !r.auto && !r.bounce);
const latest = (t) => real(t).reduce((a, b) => (!a || b.at > a.at ? b : a), null);
const lastOut = (t) => [t.sent?.at, ...(t.followups || []).map((f) => f.at)].filter(Boolean).sort().pop() || "";

function state(t) {
  if (t.status === "declined") return ["Said no", "gray"];
  if (t.followup) return t.followup.state === "approved" ? ["Answer approved, sends next", "green"] : ["Answer drafted, in Review", "blue"];
  const r = latest(t);
  if (r && lastOut(t) > r.at) return ["Answered", "green"];
  if (r && t.reply_handled_at >= r.at) return ["No answer needed", "gray"];
  return ["Needs an answer", "warn"];
}

export default function Replies() {
  const [targets, setTargets] = useState(null);
  const [checkedAt, setCheckedAt] = useState(null);
  const [checking, setChecking] = useState(false);
  const [note, setNote] = useState(null);
  const [error, setError] = useState("");
  const [show, setShow] = useState("open");

  async function refresh() {
    try {
      const [t, s] = await Promise.all([api("/api/targets"), api("/api/stats")]);
      const sent = t.targets.filter((x) => x.sent);
      setTargets(sent);
      setCheckedAt(s.inbox_checked_at);
      return { at: s.inbox_checked_at, any: sent.length > 0 };
    } catch (e) {
      setError(e.message);
      return null;
    }
  }
  // Opening the page checks for new replies (and drafts answers) if it's been a while.
  useEffect(() => {
    refresh().then((r) => {
      if (r?.any && (!r.at || Date.now() - Date.parse(r.at) > 30 * 60000)) check();
    });
  }, []);

  async function check() {
    setChecking(true);
    setNote(null);
    let found = 0, bounced = 0, looked = 0, drafted = 0;
    try {
      for (let i = 0; i < 10; i++) {
        const r = await api("/api/inbox/check", "POST", {}, { timeoutMs: 70000 });
        found += r.new_replies;
        bounced += r.bounces;
        looked += r.checked;
        drafted += r.auto_drafted || 0;
        if (!r.more) break;
        setNote({ ok: true, message: `Looked through ${looked} emails so far…` });
      }
      const base = found || bounced
        ? `Found ${found} new ${found === 1 ? "reply" : "replies"}${bounced ? ` and ${bounced} bounced ${bounced === 1 ? "email" : "emails"}` : ""}.`
        : looked ? `Looked through ${looked} new emails. No new replies from places you emailed.` : "No new emails since the last check.";
      const extra = drafted ? ` Drafted ${drafted} ${drafted === 1 ? "answer" : "answers"} for you to check in Review > Follow-ups.` : "";
      setNote({ ok: true, message: base + extra });
    } catch (e) {
      setNote({ ok: false, message: e.message });
    }
    setChecking(false);
    refresh();
  }

  const replace = (t) => setTargets((all) => all.map((x) => (x.id === t.id ? { ...x, ...t } : x)));
  const list = targets || [];
  const withReplies = list.filter((t) => real(t).length).sort((a, b) => (latest(a).at < latest(b).at ? 1 : -1));
  const open = withReplies.filter((t) => state(t)[0] === "Needs an answer" || t.followup);
  const shown = show === "open" ? open : withReplies;
  const autos = list.filter((t) => (t.replies || []).some((r) => r.auto) && !real(t).length);
  const bounced = list.filter((t) => t.bounced_at);
  const waiting = list.filter((t) => t.status === "sent" && !(t.replies || []).some((r) => !r.auto));
  const nudged = waiting.filter((t) => (t.followups || []).some((f) => f.kind === "nudge"));

  return (
    <main className="wrap wide">
      <div className="top">
        <h1>Replies</h1>
        <div className="actions">
          <button className="primary" disabled={checking} onClick={check}>{checking ? "Checking…" : "Check for replies"}</button>
        </div>
      </div>
      <p className="muted small" style={{ marginTop: -12 }}>
        Only replies from places you emailed through here. The rest of your inbox is skipped and never saved.
        {checkedAt && <> Last checked {when(checkedAt)}.</>}
      </p>
      {error && <div className="note bad" style={{ marginBottom: 20 }}>{error}</div>}
      {note && <div className={`note ${note.ok ? "info" : "bad"}`} style={{ marginBottom: 20 }}>{note.message}</div>}

      {targets === null ? (
        <p className="muted">Loading…</p>
      ) : (
        <>
          <div className="stats">
            <div className="stat"><div className="num">{open.length}</div><div className="lbl">Need an answer</div></div>
            <div className="stat"><div className="num">{withReplies.length}</div><div className="lbl">Wrote back</div></div>
            <div className="stat"><div className="num">{waiting.length}</div><div className="lbl">No reply yet · {nudged.length} nudged</div></div>
            <div className="stat"><div className="num">{bounced.length}</div><div className="lbl">Bounced</div></div>
          </div>

          <section className="panel">
            <div className="toolbar">
              <h2 style={{ margin: 0 }}>Conversations</h2>
              <span className="spacer" />
              <button className={show === "open" ? "primary" : ""} onClick={() => setShow("open")}>Need an answer ({open.length})</button>
              <button className={show === "all" ? "primary" : ""} onClick={() => setShow("all")}>All ({withReplies.length})</button>
            </div>
            {shown.length === 0 ? (
              <p className="muted small" style={{ margin: 0 }}>
                {withReplies.length ? "You're all caught up." : "No replies yet. Click Check for replies, or wait for the daily task to check."}
              </p>
            ) : (
              <ul className="list">{shown.map((t) => <Conversation key={t.id} t={t} replace={replace} />)}</ul>
            )}
          </section>

          {(autos.length > 0 || bounced.length > 0) && (
            <section className="panel">
              <h2>Auto-replies and bounces</h2>
              <ul className="list">
                {[...bounced, ...autos].map((t) => {
                  const r = (t.replies || []).filter((x) => x.bounce || x.auto).at(-1);
                  return (
                    <li key={t.id} className="row">
                      <div className="who">
                        <div className="email">{t.name} <span className="tag">{t.bounced_at ? "bounced" : "auto-reply"}</span></div>
                        <div className="muted small">{r?.from} · {when(r?.at)} · {r?.subject}</div>
                        {t.bounced_at && <div className="small">The email to {t.email} didn't arrive. Fix the address in Places if you want to try again.</div>}
                      </div>
                    </li>
                  );
                })}
              </ul>
              <p className="muted small" style={{ marginBottom: 0 }}>Out-of-office replies don't count as a reply, so these places can still get one nudge later.</p>
            </section>
          )}
        </>
      )}
    </main>
  );
}

function Conversation({ t, replace }) {
  const [expanded, setExpanded] = useState(false);
  const [writing, setWriting] = useState(false);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const r = latest(t);
  const [label, tone] = state(t);

  async function act(payload, kind) {
    setBusy(kind);
    setErr("");
    try {
      const res = payload.status
        ? await api(`/api/targets/${t.id}`, "PATCH", payload)
        : await api(`/api/targets/${t.id}/followup`, "POST", payload);
      replace(res.target);
      setWriting(false);
    } catch (e) {
      setErr(e.message);
    }
    setBusy("");
  }

  const items = [
    t.sent && { who: "You", at: t.sent.at, subject: t.draft?.subject, text: t.draft?.body },
    ...(t.followups || []).map((f) => ({ who: f.kind === "nudge" ? "You (follow-up)" : "You", at: f.at, subject: f.subject, text: f.body || "(you answered from your own mail app)" })),
    ...(t.replies || []).filter((x) => !x.bounce).map((x) => ({ who: x.auto ? "Auto-reply" : x.from_name || x.from, at: x.at, subject: x.subject, text: x.text })),
  ].filter(Boolean).sort((a, b) => (a.at < b.at ? -1 : 1));

  return (
    <li className="row" style={{ display: "block" }}>
      <div className="toolbar" style={{ marginBottom: 6 }}>
        <span className="email">{t.name}</span>
        <span className={`pill ${tone}`}>{label}</span>
        {t.reply_looks_like_no && t.status !== "declined" && <span className="pill warn">Sounds like a no</span>}
        <span className="spacer" />
        <span className="muted small">{when(r.at)}</span>
      </div>
      <div className="muted small">From {r.from_name ? `${r.from_name} <${r.from}>` : r.from} · {r.subject}</div>
      {t.reply_note && <div className="small" style={{ marginTop: 4 }}><strong>Claude's note:</strong> {t.reply_note}</div>}
      <div className="email-preview" style={{ marginTop: 8 }}>{r.text || "(no text)"}</div>

      {expanded && (
        <div style={{ marginTop: 10 }}>
          {items.map((m, i) => (
            <div key={i} style={{ marginBottom: 10 }}>
              <div className="muted small"><strong>{m.who}</strong> · {when(m.at)} · {m.subject}</div>
              <div className="email-preview">{m.text}</div>
            </div>
          ))}
        </div>
      )}

      {writing && (
        <div className="field" style={{ marginTop: 10 }}>
          <label htmlFor={`w-${t.id}`}>Your answer</label>
          <textarea id={`w-${t.id}`} rows={7} value={body} onChange={(e) => setBody(e.target.value)} />
          <div className="hint">Goes to Review like any draft, then sends in the same email thread.</div>
        </div>
      )}

      <div className="buttons" style={{ marginTop: 10 }}>
        <button onClick={() => setExpanded(!expanded)}>{expanded ? "Hide thread" : `Whole thread (${items.length})`}</button>
        {t.followup ? (
          <Link href={`/review?followup=${t.id}`} style={{ alignSelf: "center" }}>Open the draft in Review</Link>
        ) : t.status !== "declined" && (
          <>
            {writing ? (
              <button className="primary" disabled={!body.trim() || Boolean(busy)} onClick={() => act({ action: "write", body }, "write")}>{busy === "write" ? "Saving…" : "Save to Review"}</button>
            ) : (
              <button onClick={() => setWriting(true)}>Write an answer</button>
            )}
            {label === "Needs an answer" ? (
              <button disabled={Boolean(busy)} onClick={() => act({ action: "handled" }, "handled")}>No answer needed</button>
            ) : label === "No answer needed" && (
              <button className="link small" disabled={Boolean(busy)} onClick={() => act({ action: "unhandled" }, "unhandled")}>Needs an answer after all</button>
            )}
          </>
        )}
        {t.status !== "declined" ? (
          <button disabled={Boolean(busy)} onClick={() => act({ status: "declined" }, "no")}>Said no</button>
        ) : (
          <button className="link small" disabled={Boolean(busy)} onClick={() => act({ status: "replied" }, "undo")}>Undo said no</button>
        )}
      </div>
      {err && <div className="note bad">{err}</div>}
    </li>
  );
}
