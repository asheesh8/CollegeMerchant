// Look through the inbox for replies from places you emailed. Everything else is skipped.
import { handle } from "../../../../lib/http.js";
import { checkAll } from "../../../../lib/inbox.js";

export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function POST() {
  return handle(() => checkAll(40000));
}
