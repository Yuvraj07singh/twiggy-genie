import { z } from "zod";
import { groupAdd, groupView } from "@/commerce/group";
import { body, route } from "@/http/api";
import { clientIp, rateLimit } from "@/http/limits";

type Ctx = { params: Promise<{ token: string }> };
const Add = z.object({ dish_id: z.string().max(20), name: z.string().trim().min(1, "Enter your name").max(30) });

export const GET = route(async (_req, { params }: Ctx) => groupView((await params).token));
export const POST = route(async (req, { params }: Ctx) => {
  await rateLimit(`group:${clientIp(req)}`, 30);
  return groupAdd((await params).token, await body(req, Add));
});
