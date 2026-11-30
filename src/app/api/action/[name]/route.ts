import { actions } from "@/server/actions";
import { readInput } from "@/server/request";
import { errorResponse, forbidden } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try {
    return new URL(origin).host === request.headers.get("host");
  } catch {
    return false;
  }
}

export async function POST(request: Request, context: { params: Promise<{ name: string }> }) {
  const { name } = await context.params;

  if (!sameOrigin(request)) {
    return errorResponse(forbidden("That request came from another site."));
  }

  const handler = actions[name];
  if (!handler) {
    return Response.json({ error: "Unknown call." }, { status: 404 });
  }

  try {
    const input = await readInput(request);
    const result = await handler(input, { request });
    return Response.json(result ?? { ok: true });
  } catch (error) {
    return errorResponse(error);
  }
}
