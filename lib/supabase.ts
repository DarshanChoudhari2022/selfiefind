"use client";
import { createClient, SupabaseClient } from "@supabase/supabase-js";

export const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || "";
const KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "";

let client: SupabaseClient | null = null;

/** Browser Supabase client (photographer login + dashboard). */
export function sb(): SupabaseClient {
  if (!client) {
    if (!SUPABASE_URL || !KEY) {
      throw new Error("Supabase is not configured: set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY");
    }
    client = createClient(SUPABASE_URL, KEY, { auth: { persistSession: true, autoRefreshToken: true } });
  }
  return client;
}

/** Turn Supabase / Postgres errors into short messages a photographer understands. */
export function friendly(e: unknown): string {
  const msg = (e as { message?: string })?.message || String(e);
  if (/Invalid login credentials/i.test(msg)) return "Wrong email or password";
  if (/Email not confirmed/i.test(msg)) return "Please confirm your email first (check your inbox)";
  if (/JWT expired|invalid JWT/i.test(msg)) return "Your login expired. Please log in again.";
  if (/Failed to fetch|NetworkError/i.test(msg)) return "No internet connection. Please try again.";
  return msg;
}

export async function rpc<T = unknown>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await sb().rpc(fn, args);
  if (error) throw new Error(friendly(error));
  return data as T;
}

export async function accessToken(): Promise<string> {
  const { data } = await sb().auth.getSession();
  if (!data.session) throw new Error("Please log in again");
  return data.session.access_token;
}

export type EventRow = {
  id: string; name: string; slug: string; event_date: string | null; drive_url: string | null;
  drive_folder_id: string | null; has_pin: boolean; last_synced_at: string | null; expires_at: string;
  created_at: string; total: number; done: number; failed: number; faces: number; searches: number;
};

export async function myEvents(id?: string): Promise<EventRow[]> {
  const rows = await rpc<EventRow[]>("my_events", id ? { p_event: id } : {});
  // bigint counts arrive as numbers or strings depending on size: normalise
  return rows.map((r) => ({ ...r, total: +r.total, done: +r.done, failed: +r.failed, faces: +r.faces, searches: +r.searches }));
}
