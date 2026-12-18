"use client";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { sb } from "@/lib/supabase";

/** Current Supabase session (null = logged out, undefined = still checking). */
export function useSession(): Session | null | undefined {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  useEffect(() => {
    let client;
    try { client = sb(); } catch { setSession(null); return; }
    client.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = client.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);
  return session;
}

export function useRequireAuth(): Session | null {
  const router = useRouter();
  const session = useSession();
  useEffect(() => {
    if (session === null) router.replace("/login");
  }, [session, router]);
  return session || null;
}
