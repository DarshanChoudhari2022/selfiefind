"use client";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import QrCode from "@/components/QrCode";
import { useRequireAuth } from "@/components/useAuth";
import { EventRow, myEvents, sb } from "@/lib/supabase";

export default function Poster() {
  const session = useRequireAuth();
  const { id } = useParams<{ id: string }>();
  const [ev, setEv] = useState<EventRow | null>(null);
  const [studio, setStudio] = useState("");
  const [origin, setOrigin] = useState("");
  useEffect(() => {
    setOrigin(window.location.origin);
    if (!session) return;
    myEvents(id).then((r) => setEv(r[0] || null));
    sb().from("studios").select("name").maybeSingle().then(({ data }) => setStudio(data?.name || ""));
  }, [session, id]);
  if (!ev || !origin) return null;
  const url = `${origin}/e/${ev.slug}`;
  return (
    <main style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: "#fff" }}>
      <div className="center" style={{ maxWidth: 640, padding: "2rem" }}>
        <p style={{ letterSpacing: ".2em", textTransform: "uppercase", color: "#b4235a", fontWeight: 700 }}>{ev.name}</p>
        <h1 style={{ fontSize: "2.6rem" }}>Find your photos</h1>
        <p style={{ fontSize: "1.3rem", color: "#57534e" }}>Scan the QR code and take a selfie.<br />We will show you every photo you are in.</p>
        <QrCode url={url} size={420} style={{ width: "70%", height: "auto", margin: "1.5rem auto", display: "block" }} />
        <p style={{ fontSize: "1.1rem", wordBreak: "break-all" }}>{url}</p>
        {studio && <p style={{ marginTop: "2rem", color: "#78716c" }}>Photos by <b>{studio}</b></p>}
        <button className="btn no-print" style={{ marginTop: "1.5rem" }} onClick={() => window.print()}>Print</button>
      </div>
    </main>
  );
}
