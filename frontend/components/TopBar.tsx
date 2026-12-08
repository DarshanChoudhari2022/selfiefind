"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { getToken, setSession } from "@/lib/api";

export default function TopBar() {
  const router = useRouter();
  const [studio, setStudio] = useState<string | null>(null);
  const [authed, setAuthed] = useState(false);
  useEffect(() => {
    setAuthed(!!getToken());
    setStudio(localStorage.getItem("sf_studio"));
  }, []);
  return (
    <header className="topbar no-print">
      <Link href={authed ? "/dashboard" : "/"} className="logo">Selfie<span>Find</span></Link>
      {authed ? (
        <div className="row">
          {studio && <span className="muted small">{studio}</span>}
          <button className="btn secondary" onClick={() => { setSession(null); router.push("/login"); }}>Log out</button>
        </div>
      ) : (
        <div className="row">
          <Link href="/login">Log in</Link>
          <Link className="btn" href="/signup">Start free</Link>
        </div>
      )}
    </header>
  );
}
