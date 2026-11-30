// The daily task hands back a follow-up (an answer to a reply, or a nudge), or says no answer is needed.
// Follow-ups land in Review; nothing is sent.
import { agentHandle } from "../../../../../../lib/agent-route.js";
import { jsonBody } from "../../../../../../lib/http.js";
import { storeFollowup } from "../../../../../../lib/followups.js";

export async function POST(req, { params }) {
  const { id } = await params;
  return agentHandle(req, async () => {
    const t = await storeFollowup(id, await jsonBody(req), "scheduled task");
    return { id: t.id, name: t.name, followup: t.followup ? { kind: t.followup.kind, state: t.followup.state } : null };
  });
}
