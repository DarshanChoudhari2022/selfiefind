"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import TopBar from "@/components/TopBar";
import PhaseBadge from "@/components/PhaseBadge";
import { useRequireAuth } from "@/components/useAuth";
import { api, EventT } from "@/lib/api";

export default function Dashboard() {
  const authed = useRequireAuth();
  const router = useRouter();
  const [events, setEvents] = useState<EventT[] | null>(null);
  const [form, setForm] = useState({ name: "", drive_url: "", event_date: "", pin: "" });
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!authed) return;
    const load = () => api<EventT[]>("/api/events").then(setEvents).catch((e) => setErr(e.message));
    load();
    const t = setInterval(load, 10000);
    return () => clearInterval(t);
  }, [authed]);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setErr(""); setBusy(true);
    try {
      const ev = await api<EventT>("/api/events", {
        method: "POST",
        json: { name: form.name, drive_url: form.drive_url || null, event_date: form.event_date || null, pin: form.pin || null },
      });
      router.push(`/dashboard/events/${ev.id}`);
    } catch (e: any) {
      setErr(e.message);
      setBusy(false);
    }
  }

  if (!authed) return null;
  return (
    <>
      <TopBar />
      <main className="container stack">
        <form className="card stack" onSubmit={create}>
          <h2>New event</h2>
          <div className="grid-cards">
            <div><label>Event name</label>
              <input type="text" required placeholder="Sharma & Verma Wedding" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
            <div><label>Event date (optional)</label>
              <input type="date" value={form.event_date} onChange={(e) => setForm({ ...form, event_date: e.target.value })} /></div>
          </div>
          <div><label>Google Drive folder link</label>
            <input type="url" placeholder="https://drive.google.com/drive/folders/..." value={form.drive_url} onChange={(e) => setForm({ ...form, drive_url: e.target.value })} />
            <p className="small muted">In Drive: Share, then General access: "Anyone with the link", Viewer. Subfolders are included.</p></div>
          <div style={{ maxWidth: 260 }}><label>Guest PIN (optional)</label>
            <input type="text" inputMode="numeric" placeholder="e.g. 2412" value={form.pin} onChange={(e) => setForm({ ...form, pin: e.target.value })} /></div>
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
                <div className="row between"><h3 style={{ margin: 0 }}>{ev.name}</h3><PhaseBadge phase={ev.phase} /></div>
                <p className="muted small">{ev.stats.done.toLocaleString()} / {ev.stats.total.toLocaleString()} photos indexed · {ev.stats.searches} guest searches</p>
                <div className="progress"><div style={{ width: `${ev.stats.total ? (100 * ev.stats.done) / ev.stats.total : 0}%` }} /></div>
              </Link>
            ))}
          </div>
        )}
      </main>
    </>
  );
}
