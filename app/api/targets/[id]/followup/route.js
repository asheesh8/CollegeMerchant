// Write, edit, approve, move back or discard a follow-up, or mark a reply as handled.
import { handle, jsonBody } from "../../../../../lib/http.js";
import { updateFollowup } from "../../../../../lib/followups.js";
import { publicTarget } from "../../../../../lib/portal.js";

export async function POST(req, { params }) {
  const { id } = await params;
  return handle(async () => ({ target: publicTarget(await updateFollowup(id, await jsonBody(req))) }));
}
