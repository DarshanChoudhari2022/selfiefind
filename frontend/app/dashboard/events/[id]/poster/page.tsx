"use client";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { useRequireAuth } from "@/components/useAuth";
import { api, API_BASE, EventT } from "@/lib/api";

export default function Poster() {
  const authed = useRequireAuth();
  const { id } = useParams<{ id: string }>();
  const [ev, setEv] = useState<EventT | null>(null);
  const [studio, setStudio] = useState("");
  useEffect(() => {
    if (!authed) return;
    api<EventT>(`/api/events/${id}`).then(setEv);
    setStudio(localStorage.getItem("sf_studio") || "");
  }, [authed, id]);
  if (!ev) return null;
  return (
    <main style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: "#fff" }}>
      <div className="center" style={{ maxWidth: 640, padding: "2rem" }}>
        <p style={{ letterSpacing: ".2em", textTransform: "uppercase", color: "#b4235a", fontWeight: 700 }}>{ev.name}</p>
        <h1 style={{ fontSize: "2.6rem" }}>Find your photos</h1>
        <p style={{ fontSize: "1.3rem", color: "#57534e" }}>Scan the QR code and take a selfie.<br />We will show you every photo you are in.</p>
        <img src={`${API_BASE}/api/public/events/${ev.slug}/qr.svg?scale=20`} alt="QR" style={{ width: "70%", margin: "1.5rem auto", display: "block" }} />
        <p style={{ fontSize: "1.1rem", wordBreak: "break-all" }}>{ev.guest_url}</p>
        {studio && <p style={{ marginTop: "2rem", color: "#78716c" }}>Photos by <b>{studio}</b></p>}
        <button className="btn no-print" style={{ marginTop: "1.5rem" }} onClick={() => window.print()}>Print</button>
      </div>
    </main>
  );
}
