import { latestConversation } from "@/agent/genie";
import { requireUser, route } from "@/http/api";

/** The chat this user had open last, so a page refresh doesn't lose it. */
export const GET = route(async (req) => latestConversation((await requireUser(req)).id));
