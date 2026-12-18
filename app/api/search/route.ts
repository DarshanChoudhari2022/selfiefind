// Guest search. The selfie never leaves the guest's phone: the phone sends only the 128-number
// face fingerprint. This route checks the PIN and rate limit and logs consent (inside one
// database function), then returns the matching photos.
import { createHash } from "node:crypto";
import { adminClient, clientIp, json } from "@/lib/server";

export const runtime = "nodejs";

const CONSENT_VERSION = "2026-12-v2";
const RATE_LIMIT = 20; // searches per IP per 10 minutes

export async function POST(req: Request) {
  let body: { slug?: unknown; pin?: unknown; emb?: unknown; consent?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ error: "Bad request" }, 400);
  }
  const { slug, pin, emb, consent } = body;
  if (consent !== true) return json({ error: "Please accept the consent notice first" }, 422);
  if (typeof slug !== "string" || !/^[a-z0-9]{4,40}$/.test(slug)) return json({ error: "This event link is not valid" }, 404);
  if (!Array.isArray(emb) || emb.length !== 128 || !emb.every((v) => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 1.5)) {
    return json({ error: "Could not read your selfie. Please try again." }, 422);
  }
  const secret = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || "";
  const ipHash = createHash("sha256").update(`${secret.slice(-16)}:${clientIp(req)}`).digest("hex").slice(0, 32);

  let data: Record<string, unknown> | null = null;
  try {
    const res = await adminClient().rpc("guest_search", {
      p_slug: slug,
      p_pin: typeof pin === "string" && pin ? pin.slice(0, 20) : null,
      p_emb: `[${(emb as number[]).map((v) => v.toFixed(5)).join(",")}]`,
      p_ip_hash: ipHash,
      p_consent_version: CONSENT_VERSION,
      p_rate_limit: RATE_LIMIT,
    });
    if (res.error) throw res.error;
    data = res.data as Record<string, unknown>;
  } catch (e) {
    console.error("guest_search failed", e);
    return json({ error: "Search is not available right now. Please try again in a minute." }, 503);
  }
  switch (data?.error) {
    case "not_found": return json({ error: "This event link is not valid or has expired" }, 404);
    case "bad_pin": return json({ error: "Wrong event PIN" }, 403);
    case "rate_limited": return json({ error: "Too many searches. Please wait a few minutes and try again." }, 429);
  }
  return json(data);
}
