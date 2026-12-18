"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import TopBar from "@/components/TopBar";
import PhaseBadge, { phaseOf } from "@/components/PhaseBadge";
import { useRequireAuth } from "@/components/useAuth";
import { checkFolder } from "@/lib/drive";
import { parseFolderId } from "@/lib/photos";
import { EventRow, friendly, myEvents, rpc } from "@/lib/supabase";

export default function Dashboard() {
  const session = useRequireAuth();
  const router = useRouter();
  const [events, setEvents] = useState<EventRow[] | null>(null);
  const [form, setForm] = useState({ name: "", drive_url: "", event_date: "", pin: "" });
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!session) return;
    const load = () => myEvents().then(setEvents).catch((e) => setErr(friendly(e)));
    load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [session]);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setErr(""); setBusy(true);
    try {
      let folderId: string | null = null;
      if (form.drive_url.trim()) {
        folderId = parseFolderId(form.drive_url);
        if (!folderId) throw new Error("That does not look like a Google Drive folder link");
        await checkFolder(folderId);
      }
      const ev = await rpc<{ id: string }>("create_event", {
        p_name: form.name, p_event_date: form.event_date || null, p_drive_url: form.drive_url || null,
        p_drive_folder_id: folderId, p_pin: form.pin || null,
      });
      router.push(`/dashboard/events/${ev.id}?new=1`);
    } catch (e) {
      setErr(friendly(e));
      setBusy(false);
    }
  }

  if (!session) return null;
  return (
    <>
      <TopBar />
      <main className="container stack">
        <form className="card stack" onSubmit={create}>
          <h2>New event</h2>
          <div className="grid-cards">
            <div><label>Event name</label>
              <input type="text" required maxLength={200} placeholder="Sharma & Verma Wedding" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
            <div><label>Event date (optional)</label>
              <input type="date" value={form.event_date} onChange={(e) => setForm({ ...form, event_date: e.target.value })} /></div>
          </div>
          <div><label>Google Drive folder link</label>
            <input type="url" required placeholder="https://drive.google.com/drive/folders/..." value={form.drive_url} onChange={(e) => setForm({ ...form, drive_url: e.target.value })} />
            <p className="small muted">In Drive: Share, then General access: &quot;Anyone with the link&quot;, Viewer. Subfolders are included.</p></div>
          <div style={{ maxWidth: 260 }}><label>Guest PIN (optional)</label>
            <input type="text" inputMode="numeric" maxLength={20} placeholder="e.g. 2412" value={form.pin} onChange={(e) => setForm({ ...form, pin: e.target.value })} /></div>
          {err && <div className="alert err">{err}</div>}
          <button className="btn" disabled={busy}>{busy ? "Checking folder..." : "Create event"}</button>
        </form>

        <h2>Your events</h2>
        {events === null ? <div className="spinner" /> : events.length === 0 ? (
          <p className="muted">No events yet. Create your first one above.</p>
        ) : (
          <div className="grid-cards">
            {events.map((ev) => (
              <Link key={ev.id} href={`/dashboard/events/${ev.id}`} className="card" style={{ color: "inherit", textDecoration: "none" }}>
                <div className="row between"><h3 style={{ margin: 0 }}>{ev.name}</h3><PhaseBadge phase={phaseOf(ev)} /></div>
                <p className="muted small">{ev.done.toLocaleString()} / {ev.total.toLocaleString()} photos scanned · {ev.searches} guest searches</p>
                <div className="progress"><div style={{ width: `${ev.total ? (100 * ev.done) / ev.total : 0}%` }} /></div>
              </Link>
            ))}
          </div>
        )}
      </main>
    </>
  );
}
