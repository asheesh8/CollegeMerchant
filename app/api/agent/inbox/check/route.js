// The daily task checks for new replies before it writes follow-ups.
import { agentHandle } from "../../../../../lib/agent-route.js";
import { checkAll } from "../../../../../lib/inbox.js";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function POST(req) {
  return agentHandle(req, () => checkAll(40000));
}
