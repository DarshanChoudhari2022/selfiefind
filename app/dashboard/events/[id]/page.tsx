"use client";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import TopBar from "@/components/TopBar";
import PhaseBadge, { phaseOf } from "@/components/PhaseBadge";
import QrCode, { qrPngDataUrl } from "@/components/QrCode";
import { useRequireAuth } from "@/components/useAuth";
import { syncDriveFolder } from "@/lib/drive";
import { faceAiSupported } from "@/lib/faceClient";
import { defaultWorkers, Scanner, ScanStats } from "@/lib/scanner";
import { EventRow, friendly, myEvents, rpc, sb } from "@/lib/supabase";

type WakeLock = { release: () => Promise<void> };

function EventPageInner() {
  const session = useRequireAuth();
  const { id } = useParams<{ id: string }>();
  const isNew = useSearchParams().get("new") === "1";
  const router = useRouter();
  const [ev, setEv] = useState<EventRow | null>(null);
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const [syncing, setSyncing] = useState<number | null>(null);
  const [scan, setScan] = useState<ScanStats | null>(null);
  const [failed, setFailed] = useState<{ name: string; error: string | null }[]>([]);
  const [origin, setOrigin] = useState("");
  const scanner = useRef<Scanner | null>(null);
  const autoStarted = useRef(false);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    try {
      const rows = await myEvents(id);
      if (!rows.length) { setErr("Event not found"); return null; }
      setEv(rows[0]);
      if (rows[0].failed) {
        const { data } = await sb().from("photos").select("name, error").eq("event_id", id).eq("status", "failed").limit(24);
        setFailed(data || []);
      } else setFailed([]);
      return rows[0];
    } catch (e) {
      setErr(friendly(e));
      return null;
    }
  }, [id]);

  const stopScan = useCallback(() => {
    scanner.current?.stop();
    scanner.current = null;
    if (retryTimer.current) clearTimeout(retryTimer.current);
    setScan(null);
  }, []);

  const startScan = useCallback(async () => {
    if (scanner.current) return;
    if (!faceAiSupported()) { setErr("This browser cannot run the face scanner. Please use the latest Chrome or Edge on a laptop."); return; }
    setErr(""); setMsg("");
    let wake: WakeLock | null = null;
    try { wake = await (navigator as unknown as { wakeLock?: { request: (t: string) => Promise<WakeLock> } }).wakeLock?.request("screen") || null; } catch { /* optional */ }
    const s = new Scanner(id, (st) => setScan(st));
    scanner.current = s;
    setScan({ done: 0, failed: 0, faces: 0, perMinute: 0, loadingModel: 0 });
    let finished = false;
    try {
      finished = await s.run();
    } catch (e) {
      setErr(friendly(e));
    } finally {
      wake?.release().catch(() => {});
    }
    if (scanner.current !== s) return; // stopped by the user
    scanner.current = null;
    const fresh = await load();
    if (finished && fresh && fresh.done + fresh.failed < fresh.total) {
      // Some photos are waiting to be retried a little later: continue automatically.
      retryTimer.current = setTimeout(() => startScan(), 25000);
      setScan({ done: 0, failed: 0, faces: 0, perMinute: 0, loadingModel: null });
      return;
    }
    setScan(null);
    if (finished) setMsg("All photos are scanned. Guests can now find their photos.");
  }, [id, load]);

  const sync = useCallback(async (then?: () => void) => {
    const current = ev || (await load());
    if (!current?.drive_folder_id) return;
    setErr(""); setMsg(""); setSyncing(0);
    try {
      const n = await syncDriveFolder(id, current.drive_folder_id, (found) => setSyncing(found));
      setMsg(`Found ${n.toLocaleString()} photos in the Drive folder.`);
      await load();
      then?.();
    } catch (e) {
      setErr(`Drive: ${friendly(e)}`);
    } finally {
      setSyncing(null);
    }
  }, [ev, id, load]);

  useEffect(() => {
    setOrigin(window.location.origin);
    if (!session) return;
    load().then((first) => {
      if (!first || autoStarted.current) return;
      autoStarted.current = true;
      if (isNew || !first.last_synced_at) sync(() => startScan());
    });
    const t = setInterval(() => { if (!scanner.current) load(); }, 10000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session]);

  useEffect(() => {
    if (scan) {
      const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
      window.addEventListener("beforeunload", warn);
      return () => window.removeEventListener("beforeunload", warn);
    }
  }, [scan]);

  useEffect(() => () => stopScan(), [stopScan]);

  async function del() {
    if (!ev || !confirm(`Delete "${ev.name}" and all its face data? This cannot be undone.`)) return;
    stopScan();
    const { error } = await sb().from("events").delete().eq("id", id);
    if (error) { setErr(friendly(error)); return; }
    router.push("/dashboard");
  }

  if (!session) return null;
  if (!ev) return (<><TopBar /><main className="container">{err ? <div className="alert err">{err}</div> : <div className="spinner" />}</main></>);

  const live = scan ? { done: ev.done + scan.done, failed: ev.failed + scan.failed } : { done: ev.done, failed: ev.failed };
  const remaining = Math.max(0, ev.total - live.done - live.failed);
  const pct = ev.total ? Math.min(100, Math.round((100 * live.done) / ev.total)) : 0;
  const eta = scan?.perMinute ? Math.ceil(remaining / scan.perMinute) : null;
  const guestUrl = `${origin}/e/${ev.slug}`;
  const share = `Find your photos from ${ev.name}: take a selfie here ${guestUrl}`;

  return (
    <>
      <TopBar />
      <main className="container stack">
        <Link href="/dashboard" className="small">← All events</Link>
        <div className="row between">
          <h1 style={{ margin: 0 }}>{ev.name}</h1>
          <PhaseBadge phase={phaseOf(ev)} />
        </div>
        {err && <div className="alert err">{err}</div>}
        {msg && <div className="alert ok">{msg}</div>}

        <div className="grid-cards" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))" }}>
          <div className="card stack">
            <h2>Face scanning</h2>
            <div className="progress"><div style={{ width: `${pct}%` }} /></div>
            <p className="small muted">
              {syncing !== null ? `Reading the Drive folder... ${syncing.toLocaleString()} photos found` :
                `${live.done.toLocaleString()} of ${ev.total.toLocaleString()} photos scanned (${pct}%)`}
            </p>

            {scan && (
              <div className="alert info small">
                {scan.loadingModel !== null ? (
                  <>Loading the face AI{scan.loadingModel ? ` (${scan.loadingModel}%)` : ""}. This happens once.</>
                ) : (
                  <>Scanning on this computer with {defaultWorkers()} workers
                    {scan.perMinute ? ` · ${scan.perMinute} photos/min` : ""}{eta ? ` · about ${eta} min left` : ""}.
                    <br /><b>Keep this tab open and the laptop awake.</b> You can stop any time; it continues where it left off.</>
                )}
              </div>
            )}

            <div className="stats">
              <div className="stat"><b>{ev.total.toLocaleString()}</b><span className="small muted">Photos</span></div>
              <div className="stat"><b>{(ev.faces + (scan?.faces || 0)).toLocaleString()}</b><span className="small muted">Faces found</span></div>
              <div className="stat"><b>{ev.searches.toLocaleString()}</b><span className="small muted">Guest searches</span></div>
              <div className="stat"><b>{live.failed.toLocaleString()}</b><span className="small muted">Failed</span></div>
            </div>
            <div className="row">
              {scan ? (
                <button className="btn secondary" onClick={() => { stopScan(); load(); }}>Stop scanning</button>
              ) : (
                <button className="btn" disabled={syncing !== null || remaining === 0} onClick={startScan}>
                  {remaining === 0 ? "All photos scanned" : live.done ? `Scan remaining ${remaining.toLocaleString()} photos` : "Start scanning"}
                </button>
              )}
              {ev.drive_folder_id && (
                <button className="btn secondary" disabled={syncing !== null || !!scan} onClick={() => sync()}>
                  {syncing !== null ? "Reading Drive..." : "Check Drive for new photos"}
                </button>
              )}
              {live.failed > 0 && !scan && (
                <button className="btn secondary" onClick={async () => { await rpc("retry_failed", { p_event: id }); await load(); setMsg("Failed photos will be tried again. Press Start scanning."); }}>Retry failed</button>
              )}
            </div>
            <p className="small muted">
              Face scanning runs in this browser (free, no server). A laptop scans roughly 40 to 120 photos per minute.
              To go faster, open this page on a second computer and press Start scanning there too.
              {ev.drive_url && <> Source: <a href={ev.drive_url} target="_blank" rel="noreferrer">Drive folder</a>.</>}
              {ev.last_synced_at && <> Last checked {new Date(ev.last_synced_at).toLocaleString()}.</>}
            </p>
          </div>

          <div className="card stack center">
            <h2>Guest QR code</h2>
            {origin && <QrCode url={guestUrl} className="qr" style={{ margin: "0 auto" }} />}
            <input type="text" readOnly value={guestUrl} onFocus={(e) => e.target.select()} />
            <div className="row" style={{ justifyContent: "center" }}>
              <button className="btn secondary" onClick={() => { navigator.clipboard.writeText(guestUrl); setMsg("Link copied"); }}>Copy link</button>
              <button className="btn secondary" onClick={async () => {
                const a = document.createElement("a");
                a.href = await qrPngDataUrl(guestUrl);
                a.download = `selfiefind-${ev.slug}.png`;
                a.click();
              }}>Download QR</button>
              <Link className="btn secondary" href={`/dashboard/events/${id}/poster`}>Print poster</Link>
              <a className="btn" href={`https://wa.me/?text=${encodeURIComponent(share)}`} target="_blank" rel="noreferrer">WhatsApp</a>
            </div>
            <a href={guestUrl} target="_blank" rel="noreferrer" className="small">Open guest page →</a>
          </div>
        </div>

        {failed.length > 0 && (
          <div className="card stack">
            <h2>Photos that failed</h2>
            <ul className="small muted">{failed.map((p, i) => <li key={i}>{p.name}: {p.error}</li>)}</ul>
          </div>
        )}

        <div className="card stack">
          <h2>Settings</h2>
          <p className="small muted">
            {ev.has_pin ? "Guests need a PIN to search." : "Anyone with the link can search."} The event and all its face data are deleted automatically on {new Date(ev.expires_at).toLocaleDateString()}.
          </p>
          <div className="row">
            <button className="btn secondary" onClick={async () => {
              const pin = prompt("New guest PIN (leave empty to remove the PIN):");
              if (pin === null) return;
              try { await rpc("set_event_pin", { p_event: id, p_pin: pin }); await load(); } catch (e) { setErr(friendly(e)); }
            }}>{ev.has_pin ? "Change PIN" : "Add PIN"}</button>
            <button className="btn danger" onClick={del}>Delete event</button>
          </div>
        </div>
      </main>
    </>
  );
}

export default function EventPage() {
  return <Suspense fallback={null}><EventPageInner /></Suspense>;
}
