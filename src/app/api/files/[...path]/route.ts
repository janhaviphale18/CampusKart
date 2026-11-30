import { readStored, safeRelativePath, validSignature } from "@/lib/storage";
import { errorResponse, forbidden, notFound } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ path: string[] }> }
) {
  const parts = await context.params;
  const relative = safeRelativePath(parts.path.join("/"));
  if (!relative) return errorResponse(notFound("That file does not exist."));

  const url = new URL(request.url);
  const privateFile = relative.startsWith("id-cards/") || relative.startsWith("receipts/");
  if (privateFile) {
    const expires = url.searchParams.get("expires");
    const signature = url.searchParams.get("signature");
    if (!validSignature(relative, expires, signature)) {
      return errorResponse(forbidden("This file link has expired. Open the page again."));
    }
  }

  const buffer = await readStored(relative);
  if (!buffer) return errorResponse(notFound("That file does not exist."));

  const type = relative.endsWith(".pdf")
    ? "application/pdf"
    : relative.endsWith(".png")
      ? "image/png"
      : relative.endsWith(".webp")
        ? "image/webp"
        : "image/jpeg";

  return new Response(new Uint8Array(buffer), {
    headers: {
      "Content-Type": type,
      "Content-Length": String(buffer.length),
      "Cache-Control": privateFile ? "private, no-store" : "public, max-age=86400",
      "Content-Disposition": "inline",
    },
  });
}
