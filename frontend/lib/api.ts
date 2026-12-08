export const API_BASE = (process.env.NEXT_PUBLIC_API_URL || "").replace(/\/$/, "");

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function getToken(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem("sf_token");
}

export function setSession(token: string | null, studio?: string) {
  if (token) {
    localStorage.setItem("sf_token", token);
    if (studio) localStorage.setItem("sf_studio", studio);
  } else {
    localStorage.removeItem("sf_token");
    localStorage.removeItem("sf_studio");
  }
}

export async function api<T = any>(path: string, opts: RequestInit & { json?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = { ...(opts.headers as Record<string, string>) };
  const token = getToken();
  if (token) headers["Authorization"] = `Bearer ${token}`;
  let body = opts.body;
  if (opts.json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(opts.json);
  }
  const res = await fetch(`${API_BASE}${path}`, { ...opts, headers, body });
  if (!res.ok) {
    let msg = `Something went wrong (${res.status})`;
    try {
      const data = await res.json();
      if (typeof data.detail === "string") msg = data.detail;
      else if (Array.isArray(data.detail)) msg = data.detail.map((d: any) => d.msg).join(", ");
    } catch {}
    if (res.status === 401 && token) setSession(null);
    throw new ApiError(res.status, msg);
  }
  return res.json();
}

export type Photo = {
  id: number;
  name: string;
  score?: number;
  thumb: string;
  web: string;
  thumb_fallback: string;
  web_fallback: string;
  download: string;
  width?: number;
  height?: number;
};

export type EventT = {
  id: string;
  name: string;
  slug: string;
  guest_url: string;
  event_date: string | null;
  drive_url: string | null;
  sync_state: string;
  sync_error: string | null;
  last_synced_at: string | null;
  auto_sync: boolean;
  has_pin: boolean;
  expires_at: string;
  phase: "scanning" | "indexing" | "ready" | "empty" | "error";
  stats: { total: number; done: number; queued: number; failed: number; faces: number; with_faces: number; searches: number };
};
