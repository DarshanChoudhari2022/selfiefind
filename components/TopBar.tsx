"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { sb } from "@/lib/supabase";
import { useSession } from "./useAuth";

export default function TopBar() {
  const router = useRouter();
  const session = useSession();
  const [studio, setStudio] = useState("");
  useEffect(() => {
    if (!session) return;
    sb().from("studios").select("name").maybeSingle().then(({ data }) => setStudio(data?.name || ""));
  }, [session]);
  return (
    <header className="topbar no-print">
      <Link href={session ? "/dashboard" : "/"} className="logo">Selfie<span>Find</span></Link>
      {session ? (
        <div className="row">
          {studio && <span className="muted small">{studio}</span>}
          <button className="btn secondary" onClick={async () => { await sb().auth.signOut(); router.push("/login"); }}>Log out</button>
        </div>
      ) : session === null ? (
        <div className="row">
          <Link href="/login">Log in</Link>
          <Link className="btn" href="/signup">Start free</Link>
        </div>
      ) : null}
    </header>
  );
}
