// Lists one page of a public ("Anyone with the link") Google Drive folder for the logged-in
// photographer. The Google API key stays on the server. The browser walks subfolders itself.
import { DRIVE_ID_RE, json, requireUser } from "@/lib/server";

export const runtime = "nodejs";

const API = "https://www.googleapis.com/drive/v3/files";
const FOLDER_MIME = "application/vnd.google-apps.folder";
const IMAGE_MIMES = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp", "image/heic", "image/heif"]);

async function drive(url: string): Promise<Response> {
  let delay = 800;
  for (let i = 0; i < 5; i++) {
    const r = await fetch(url, { cache: "no-store" });
    if (r.ok) return r;
    const text = await r.clone().text();
    const retry = r.status === 429 || r.status >= 500 || (r.status === 403 && /rateLimit/i.test(text));
    if (!retry) return r;
    await new Promise((res) => setTimeout(res, delay + Math.random() * delay));
    delay *= 2;
  }
  return fetch(url, { cache: "no-store" });
}

async function explain(r: Response): Promise<string> {
  let reason = "";
  try { reason = (await r.json()).error.message; } catch { /* ignore */ }
  if (r.status === 404) return "Folder not found. In Drive, share it as 'Anyone with the link: Viewer' and check the link.";
  if (r.status === 403 && /API key|has not been used|disabled/i.test(reason)) {
    return "The Google API key is invalid or the Google Drive API is not enabled for it.";
  }
  if (r.status === 400 && /API key/i.test(reason)) return "The Google API key is not valid.";
  return `Google Drive error ${r.status}${reason ? `: ${reason}` : ""}`;
}

export async function GET(req: Request) {
  if (!(await requireUser(req))) return json({ error: "Please log in again" }, 401);
  const key = process.env.GOOGLE_API_KEY;
  if (!key) return json({ error: "GOOGLE_API_KEY is not set on the server (Vercel environment variables)" }, 500);

  const u = new URL(req.url);
  const folder = u.searchParams.get("folder") || "";
  if (!DRIVE_ID_RE.test(folder)) return json({ error: "That does not look like a Google Drive folder link" }, 400);

  if (u.searchParams.get("info")) {
    const r = await drive(`${API}/${folder}?key=${key}&fields=id,name,mimeType&supportsAllDrives=true`);
    if (!r.ok) return json({ error: await explain(r) }, 400);
    const d = await r.json();
    if (d.mimeType !== FOLDER_MIME) return json({ error: "That link is a file, not a Google Drive folder" }, 400);
    return json({ name: d.name || "" });
  }

  const params = new URLSearchParams({
    key,
    q: `'${folder}' in parents and trashed = false`,
    fields: "nextPageToken,files(id,name,mimeType,md5Checksum,imageMediaMetadata(time))",
    pageSize: "1000",
    supportsAllDrives: "true",
    includeItemsFromAllDrives: "true",
  });
  const token = u.searchParams.get("pageToken");
  if (token) params.set("pageToken", token);
  const r = await drive(`${API}?${params}`);
  if (!r.ok) return json({ error: await explain(r) }, 400);
  const d = await r.json();
  const files: { id: string; name: string; md5?: string; taken_at?: string }[] = [];
  const folders: string[] = [];
  for (const f of d.files || []) {
    if (f.mimeType === FOLDER_MIME) folders.push(f.id);
    else if (IMAGE_MIMES.has(f.mimeType)) {
      files.push({ id: f.id, name: f.name || "", md5: f.md5Checksum, taken_at: f.imageMediaMetadata?.time });
    }
  }
  return json({ files, folders, nextPageToken: d.nextPageToken || null });
}
