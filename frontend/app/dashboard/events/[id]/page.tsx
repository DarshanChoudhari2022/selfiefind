"use client";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import TopBar from "@/components/TopBar";
import PhaseBadge from "@/components/PhaseBadge";
import { useRequireAuth } from "@/components/useAuth";
import { api, API_BASE, EventT, Photo } from "@/lib/api";

export default function EventPage() {
  const authed = useRequireAuth();
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [ev, setEv] = useState<EventT | null>(null);
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const [failed, setFailed] = useState<Photo[]>([]);
  const [uploading, setUploading] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const e = await api<EventT>(`/api/events/${id}`);
      setEv(e);
      if (e.stats.failed) setFailed(await api<Photo[]>(`/api/events/${id}/photos?status=failed&limit=24`));
      else setFailed([]);
    } catch (e: any) {
      setErr(e.message);
    }
  }, [id]);

  useEffect(() => {
    if (!authed) return;
    load();
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [authed, load]);

  async function action(path: string, method = "POST", okMsg = "") {
    setErr(""); setMsg("");
    try {
      await api(path, { method });
      if (okMsg) setMsg(okMsg);
      load();
    } catch (e: any) {
      setErr(e.message);
    }
  }

  async function del() {
    if (!ev || !confirm(`Delete "${ev.name}" and all its face data? This cannot be undone.`)) return;
    await api(`/api/events/${id}`, { method: "DELETE" });
    router.push("/dashboard");
  }

  async function upload(files: FileList | null) {
    if (!files?.length) return;
    setErr("");
    const list = Array.from(files);
    const chunk = 10;
    let done = 0;
    try {
      for (let i = 0; i < list.length; i += chunk) {
        const fd = new FormData();
        list.slice(i, i + chunk).forEach((f) => fd.append("files", f));
        await api(`/api/events/${id}/upload`, { method: "POST", body: fd });
        done += Math.min(chunk, list.length - i);
        setUploading(`Uploaded ${done} / ${list.length}`);
      }
      setMsg(`${list.length} photos uploaded. Indexing has started.`);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setUploading("");
      if (fileRef.current) fileRef.current.value = "";
      load();
    }
  }

  if (!authed) return null;
  if (!ev) return (<><TopBar /><main className="container">{err ? <div className="alert err">{err}</div> : <div className="spinner" />}</main></>);

  const pct = ev.stats.total ? Math.round((100 * ev.stats.done) / ev.stats.total) : 0;
  const qr = `${API_BASE}/api/public/events/${ev.slug}/qr`;
  const share = `Find your photos from ${ev.name}: take a selfie here ${ev.guest_url}`;

  return (
    <>
      <TopBar />
      <main className="container stack">
        <Link href="/dashboard" className="small">← All events</Link>
        <div className="row between">
          <h1 style={{ margin: 0 }}>{ev.name}</h1>
          <PhaseBadge phase={ev.phase} />
        </div>
        {err && <div className="alert err">{err}</div>}
        {msg && <div className="alert ok">{msg}</div>}
        {ev.sync_error && <div className="alert err">Drive: {ev.sync_error}</div>}

        <div className="grid-cards" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))" }}>
          <div className="card stack">
            <h2>Progress</h2>
            <div className="progress"><div style={{ width: `${pct}%` }} /></div>
            <p className="small muted">
              {ev.phase === "scanning" ? "Reading the Drive folder..." :
               `${ev.stats.done.toLocaleString()} of ${ev.stats.total.toLocaleString()} photos indexed (${pct}%)`}
            </p>
            <div className="stats">
              <div className="stat"><b>{ev.stats.total.toLocaleString()}</b><span className="small muted">Photos</span></div>
              <div className="stat"><b>{ev.stats.faces.toLocaleString()}</b><span className="small muted">Faces found</span></div>
              <div className="stat"><b>{ev.stats.searches.toLocaleString()}</b><span className="small muted">Guest searches</span></div>
              <div className="stat"><b>{ev.stats.failed.toLocaleString()}</b><span className="small muted">Failed</span></div>
            </div>
            <div className="row">
              {ev.drive_url && <button className="btn secondary" onClick={() => action(`/api/events/${id}/sync`, "POST", "Checking Drive for new photos.")}>Sync Drive now</button>}
              {ev.stats.failed > 0 && <button className="btn secondary" onClick={() => action(`/api/events/${id}/retry-failed`, "POST", "Retrying failed photos.")}>Retry failed</button>}
              <button className="btn secondary" onClick={() => fileRef.current?.click()} disabled={!!uploading}>{uploading || "Upload photos"}</button>
              <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => upload(e.target.files)} />
            </div>
            {ev.drive_url && <p className="small muted">Source: <a href={ev.drive_url} target="_blank" rel="noreferrer">Drive folder</a>. New photos are picked up automatically every 30 minutes.</p>}
          </div>

          <div className="card stack center">
            <h2>Guest QR code</h2>
            <img className="qr" src={`${qr}.svg`} alt="QR code" style={{ margin: "0 auto" }} />
            <input type="text" readOnly value={ev.guest_url} onFocus={(e) => e.target.select()} />
            <div className="row" style={{ justifyContent: "center" }}>
              <button className="btn secondary" onClick={() => { navigator.clipboard.writeText(ev.guest_url); setMsg("Link copied"); }}>Copy link</button>
              <a className="btn secondary" href={`${qr}.png?scale=30`} download>Download QR</a>
              <Link className="btn secondary" href={`/dashboard/events/${id}/poster`}>Print poster</Link>
              <a className="btn" href={`https://wa.me/?text=${encodeURIComponent(share)}`} target="_blank" rel="noreferrer">WhatsApp</a>
            </div>
            <a href={ev.guest_url} target="_blank" rel="noreferrer" className="small">Open guest page →</a>
          </div>
        </div>

        {failed.length > 0 && (
          <div className="card stack">
            <h2>Photos that failed</h2>
            <ul className="small muted">{failed.map((p) => <li key={p.id}>{p.name || p.id}: {(p as any).error}</li>)}</ul>
          </div>
        )}

        <div className="card stack">
          <h2>Settings</h2>
          <p className="small muted">
            {ev.has_pin ? "Guests need a PIN to search." : "Anyone with the link can search."} Face data and the event are deleted automatically on {new Date(ev.expires_at).toLocaleDateString()}.
          </p>
          <div className="row">
            <button className="btn secondary" onClick={async () => {
              const pin = prompt("New guest PIN (leave empty to remove the PIN):");
              if (pin === null) return;
              await api(`/api/events/${id}`, { method: "PATCH", json: { pin } }); load();
            }}>{ev.has_pin ? "Change PIN" : "Add PIN"}</button>
            <button className="btn danger" onClick={del}>Delete event</button>
          </div>
        </div>
      </main>
    </>
  );
}
