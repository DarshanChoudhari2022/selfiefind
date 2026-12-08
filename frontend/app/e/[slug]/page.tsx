"use client";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import Camera from "@/components/Camera";
import { api, API_BASE, Photo } from "@/lib/api";

type Info = { name: string; studio: string; event_date: string | null; needs_pin: boolean; indexed: number; total: number; ready: boolean };
type Result = { search_id: string; count: number; photos: Photo[]; took_ms: number };
type Step = "intro" | "camera" | "searching" | "results";

function Img({ p, big = false }: { p: Photo; big?: boolean }) {
  const [src, setSrc] = useState(big ? p.web : p.thumb);
  return <img src={src} alt={p.name} loading="lazy" decoding="async" referrerPolicy="no-referrer"
    onError={() => setSrc(big ? p.web_fallback : p.thumb_fallback)} />;
}

export default function GuestPage() {
  const { slug } = useParams<{ slug: string }>();
  const [info, setInfo] = useState<Info | null>(null);
  const [err, setErr] = useState("");
  const [step, setStep] = useState<Step>("intro");
  const [consent, setConsent] = useState(false);
  const [pin, setPin] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [open, setOpen] = useState<number | null>(null);

  useEffect(() => {
    api<Info>(`/api/public/events/${slug}`).then(setInfo).catch((e) => setErr(e.message));
  }, [slug]);

  async function search(blob: Blob) {
    setErr(""); setStep("searching");
    const fd = new FormData();
    fd.append("selfie", blob, "selfie.jpg");
    fd.append("consent", "true");
    if (pin) fd.append("pin", pin);
    try {
      const r = await api<Result>(`/api/public/events/${slug}/search`, { method: "POST", body: fd });
      setResult(r);
      setStep("results");
    } catch (e: any) {
      setErr(e.message);
      setStep(e.status === 403 ? "intro" : "camera");
    }
  }

  async function sharePhoto(p: Photo) {
    const text = `My photo from ${info?.name}`;
    if (navigator.share) {
      try { await navigator.share({ title: text, url: p.web }); return; } catch { return; }
    }
    window.open(`https://wa.me/?text=${encodeURIComponent(`${text}: ${p.web}`)}`, "_blank");
  }

  if (!info) {
    return <main className="narrow" style={{ marginTop: "3rem" }}>{err ? <div className="alert err">{err}</div> : <div className="spinner" />}</main>;
  }

  const photos = result?.photos || [];
  const current = open !== null ? photos[open] : null;

  return (
    <main className={step === "results" ? "container" : "narrow"}>
      <header className="center" style={{ padding: "1.25rem 0 .5rem" }}>
        <p className="small muted" style={{ margin: 0 }}>Photos by <b>{info.studio}</b></p>
        <h1>{info.name}</h1>
      </header>

      {err && <div className="alert err" style={{ marginBottom: "1rem" }}>{err}</div>}

      {step === "intro" && (
        <div className="card stack">
          {!info.ready ? (
            <div className="alert info">Photos are still being uploaded. Please come back a little later.</div>
          ) : (
            <>
              <h2>Find your photos with a selfie</h2>
              <p className="small">
                We will take <b>one selfie</b> to find photos of you <b>at this event only</b>. Your selfie is used for matching
                and then deleted; it is never saved. Face data for this event is deleted when the event gallery expires.
                {" "}You can close this page at any time.
              </p>
              <label className="row" style={{ fontWeight: 400, alignItems: "flex-start", gap: ".6rem" }}>
                <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} style={{ width: 22, height: 22, marginTop: 2 }} />
                <span>I agree to use my selfie to find my photos from this event. I am 18 or older, or a parent is helping me.</span>
              </label>
              {info.needs_pin && (
                <div><label>Event PIN</label>
                  <input type="text" inputMode="numeric" value={pin} onChange={(e) => setPin(e.target.value)} placeholder="Ask the photographer" /></div>
              )}
              <button className="btn block big" disabled={!consent || (info.needs_pin && !pin)} onClick={() => { setErr(""); setStep("camera"); }}>
                Take selfie
              </button>
            </>
          )}
        </div>
      )}

      {step === "camera" && <Camera onCapture={search} />}

      {step === "searching" && (
        <div className="card center stack" style={{ padding: "3rem 1rem" }}>
          <div className="spinner" />
          <p>Looking through {info.indexed.toLocaleString()} photos...</p>
        </div>
      )}

      {step === "results" && result && (
        <div className="stack">
          <div className="row between">
            <h2 style={{ margin: 0 }}>{result.count ? `We found ${result.count} photo${result.count > 1 ? "s" : ""} of you` : "No photos found yet"}</h2>
            <div className="row">
              {result.count > 0 && <a className="btn" href={`${API_BASE}/api/public/searches/${result.search_id}/zip`}>Download all</a>}
              <button className="btn secondary" onClick={() => { setResult(null); setStep("camera"); }}>Try another selfie</button>
            </div>
          </div>
          {result.count === 0 && <p className="muted">Try a clearer selfie in good light, facing the camera. If photos are still being added, check again later.</p>}
          <div className="photos">
            {photos.map((p, i) => (
              <button key={p.id} onClick={() => setOpen(i)} aria-label={`Open photo ${i + 1}`}><Img p={p} /></button>
            ))}
          </div>
          <p className="small muted center">Your selfie was not saved.</p>
        </div>
      )}

      {current && (
        <div className="lightbox" onClick={() => setOpen(null)}>
          <div className="lb-img"><Img key={current.id} p={current} big /></div>
          <div className="lb-bar" onClick={(e) => e.stopPropagation()}>
            <button className="btn secondary" onClick={() => setOpen(open! > 0 ? open! - 1 : open)}>‹</button>
            <div className="row">
              <a className="btn" href={current.download} target="_blank" rel="noreferrer">Download</a>
              <button className="btn secondary" onClick={() => sharePhoto(current)}>Share</button>
              <button className="btn secondary" onClick={() => setOpen(null)}>Close</button>
            </div>
            <button className="btn secondary" onClick={() => setOpen(open! < photos.length - 1 ? open! + 1 : open)}>›</button>
          </div>
        </div>
      )}
    </main>
  );
}
