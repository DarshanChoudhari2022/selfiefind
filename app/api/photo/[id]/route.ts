// Image proxy, used only when the browser cannot read Google's image servers directly
// (for scanning faces and for "Download all"). Only photos of live SelfieFind events are served,
// so this cannot be used as a general Google Drive proxy. Responses are cached by Vercel's CDN.
import { adminClient, DRIVE_ID_RE } from "@/lib/server";

export const runtime = "nodejs";

const allowed = new Map<string, number>(); // drive id -> checked-at (ms), per server instance

async function isPublic(id: string): Promise<boolean> {
  const t = allowed.get(id);
  if (t && Date.now() - t < 10 * 60_000) return true;
  const { data, error } = await adminClient().rpc("photo_is_public", { p_drive_id: id });
  if (error || !data) return false;
  if (allowed.size > 20000) allowed.clear();
  allowed.set(id, Date.now());
  return true;
}

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!DRIVE_ID_RE.test(id)) return new Response("Bad id", { status: 400 });
  if (!(await isPublic(id))) return new Response("Not found", { status: 404 });

  const s = Math.min(2560, Math.max(200, Number(new URL(req.url).searchParams.get("s")) || 2048));
  const sources = [
    `https://lh3.googleusercontent.com/d/${id}=s${s}`,
    `https://drive.google.com/thumbnail?id=${id}&sz=s${s}`,
  ];
  let status = 502;
  for (const src of sources) {
    try {
      const r = await fetch(src, { redirect: "follow", headers: { "User-Agent": "Mozilla/5.0 (SelfieFind)" } });
      const type = r.headers.get("content-type") || "";
      if (r.ok && type.startsWith("image/")) {
        return new Response(r.body, {
          headers: {
            "Content-Type": type,
            "Cache-Control": "public, max-age=86400, s-maxage=604800",
            "Access-Control-Allow-Origin": "*",
          },
        });
      }
      status = r.status === 429 ? 429 : r.status === 404 ? 404 : 502;
    } catch {
      status = 502;
    }
  }
  return new Response("Could not fetch photo from Google", { status });
}
