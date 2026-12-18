"use client";
import { useParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import Camera from "@/components/Camera";
import { FaceWorker, faceAiSupported } from "@/lib/faceClient";
import { downloadUrl, GuestPhoto, proxyUrl, thumbFallback, thumbUrl, webFallback, webUrl } from "@/lib/photos";
import { rpc } from "@/lib/supabase";

type Info = { name: string; studio: string; event_date: string | null; needs_pin: boolean; indexed: number; total: number };
type Result = { search_id: string; photos: GuestPhoto[] };
type Step = "intro" | "camera" | "searching" | "results";

const MAX_ZIP = 100;

function Img({ p, big = false }: { p: GuestPhoto; big?: boolean }) {
  const [src, setSrc] = useState(big ? webUrl(p.drive_id) : thumbUrl(p.drive_id));
  return <img src={src} alt={p.name} loading="lazy" decoding="async" referrerPolicy="no-referrer"
    onError={() => setSrc(big ? webFallback(p.drive_id) : thumbFallback(p.drive_id))} />;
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
  const [aiReady, setAiReady] = useState(false);
  const [aiProgress, setAiProgress] = useState(0);
  const [zipping, setZipping] = useState("");
  const worker = useRef<FaceWorker | null>(null);
  const aiInit = useRef<Promise<unknown> | null>(null);

  useEffect(() => {
    rpc<Info[]>("public_event", { p_slug: slug })
      .then((rows) => {
        if (!rows.length) setErr("This event link is not valid or has expired");
        else setInfo({ ...rows[0], indexed: +rows[0].indexed, total: +rows[0].total });
      })
      .catch(() => setErr("Could not load this event. Please check your internet and reload."));

    // Start downloading the face AI right away, while the guest reads the consent note.
    if (faceAiSupported()) {
      const w = new FaceWorker();
      w.onProgress = (l, t) => setAiProgress(t ? Math.round((100 * l) / t) : 0);
      worker.current = w;
      aiInit.current = w.init().then(() => setAiReady(true));
      aiInit.current.catch(() => {});
    }
    return () => worker.current?.terminate();
  }, [slug]);

  async function search(blob: Blob) {
    setErr(""); setStep("searching");
    try {
      if (!worker.current || !aiInit.current) throw new Error("This browser is too old for the face scanner. Please update it or try Chrome.");
      await aiInit.current;
      const bitmap = await createImageBitmap(blob, { imageOrientation: "from-image" });
      const { faces } = await worker.current.scanBitmap(bitmap, { maxSide: 1280, scoreThreshold: 0.7 });
      if (!faces.length) throw Object.assign(new Error("No face found. Face the camera in good light and try again."), { back: "camera" });
      faces.sort((a, b) => b.areaPx - a.areaPx);
      if (faces.length > 1 && faces[1].areaPx > 0.6 * faces[0].areaPx) {
        throw Object.assign(new Error("More than one face found. Please take a selfie with only you in it."), { back: "camera" });
      }
      const res = await fetch("/api/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug, pin: pin || null, emb: faces[0].emb, consent: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(new Error(data.error || "Search failed. Please try again."), { back: res.status === 403 ? "intro" : "camera" });
      setResult(data);
      setStep("results");
    } catch (e) {
      const ex = e as Error & { back?: Step };
      setErr(ex.message);
      setStep(ex.back || "camera");
    }
  }

  async function downloadAll(photos: GuestPhoto[]) {
    const { zip } = await import("fflate");
    const list = photos.slice(0, MAX_ZIP);
    const files: Record<string, Uint8Array> = {};
    let n = 0;
    for (const p of list) {
      setZipping(`Preparing ${++n} / ${list.length}...`);
      let blob: Blob | null = null;
      for (const url of [`https://lh3.googleusercontent.com/d/${p.drive_id}=s2560`, proxyUrl(p.drive_id, 2560)]) {
        try {
          const r = await fetch(url, { mode: "cors", credentials: "omit", referrerPolicy: "no-referrer" });
          if (r.ok && (r.headers.get("content-type") || "").startsWith("image/")) { blob = await r.blob(); break; }
        } catch { /* try the next source */ }
      }
      if (!blob) continue;
      const base = (p.name || `photo-${p.id}`).replace(/\.[^.]+$/, "").replace(/[^\w.-]+/g, "_");
      files[`${base}-${p.id}.jpg`] = new Uint8Array(await blob.arrayBuffer());
    }
    setZipping("Making the ZIP file...");
    const data = await new Promise<Uint8Array>((res, rej) => zip(files, { level: 0 }, (e, d) => (e ? rej(e) : res(d))));
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([data as BlobPart], { type: "application/zip" }));
    a.download = `${(info?.name || "photos").replace(/[^\w.-]+/g, "_")}.zip`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    setZipping("");
  }

  async function sharePhoto(p: GuestPhoto) {
    const text = `My photo from ${info?.name}`;
    const url = webUrl(p.drive_id);
    if (navigator.share) {
      try { await navigator.share({ title: text, url }); } catch { /* cancelled */ }
      return;
    }
    window.open(`https://wa.me/?text=${encodeURIComponent(`${text}: ${url}`)}`, "_blank");
  }

  if (!info) {
    return <main className="narrow" style={{ marginTop: "3rem" }}>{err ? <div className="alert err">{err}</div> : <div className="spinner" />}</main>;
  }

  const photos = result?.photos || [];
  const current = open !== null ? photos[open] : null;
  const ready = info.indexed > 0;

  return (
    <main className={step === "results" ? "container" : "narrow"}>
      <header className="center" style={{ padding: "1.25rem 0 .5rem" }}>
        {info.studio && <p className="small muted" style={{ margin: 0 }}>Photos by <b>{info.studio}</b></p>}
        <h1>{info.name}</h1>
      </header>

      {err && <div className="alert err" style={{ marginBottom: "1rem" }}>{err}</div>}

      {step === "intro" && (
        <div className="card stack">
          {!ready ? (
            <div className="alert info">Photos are still being added. Please come back a little later.</div>
          ) : (
            <>
              <h2>Find your photos with a selfie</h2>
              <p className="small">
                We will take <b>one selfie</b> to find photos of you <b>at this event only</b>. Your selfie is checked
                on your own phone and is <b>never uploaded or saved</b>; only a face code is used for the search.
                Face data for this event is deleted when the event gallery expires. You can close this page at any time.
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
              {!aiReady && worker.current && <p className="small muted center">Getting ready{aiProgress ? ` (${aiProgress}%)` : ""}... one-time download, about 20 MB.</p>}
            </>
          )}
        </div>
      )}

      {step === "camera" && <Camera onCapture={search} />}

      {step === "searching" && (
        <div className="card center stack" style={{ padding: "3rem 1rem" }}>
          <div className="spinner" />
          <p>{aiReady ? `Looking through ${info.indexed.toLocaleString()} photos...` : `Getting ready${aiProgress ? ` (${aiProgress}%)` : ""}...`}</p>
        </div>
      )}

      {step === "results" && result && (
        <div className="stack">
          <div className="row between">
            <h2 style={{ margin: 0 }}>{photos.length ? `We found ${photos.length} photo${photos.length > 1 ? "s" : ""} of you` : "No photos found yet"}</h2>
            <div className="row">
              {photos.length > 0 && (
                <button className="btn" disabled={!!zipping} onClick={() => downloadAll(photos).catch(() => setZipping(""))}>
                  {zipping || (photos.length > MAX_ZIP ? `Download top ${MAX_ZIP}` : "Download all")}
                </button>
              )}
              <button className="btn secondary" onClick={() => { setResult(null); setStep("camera"); }}>Try another selfie</button>
            </div>
          </div>
          {photos.length === 0 && <p className="muted">Try a clearer selfie in good light, facing the camera. If photos are still being added, check again later.</p>}
          <div className="photos">
            {photos.map((p, i) => (
              <button key={p.id} onClick={() => setOpen(i)} aria-label={`Open photo ${i + 1}`}><Img p={p} /></button>
            ))}
          </div>
          <p className="small muted center">Your selfie was not uploaded or saved.</p>
        </div>
      )}

      {current && open !== null && (
        <div className="lightbox" onClick={() => setOpen(null)}>
          <div className="lb-img"><Img key={current.id} p={current} big /></div>
          <div className="lb-bar" onClick={(e) => e.stopPropagation()}>
            <button className="btn secondary" onClick={() => setOpen(open > 0 ? open - 1 : open)}>‹</button>
            <div className="row">
              <a className="btn" href={downloadUrl(current.drive_id)} target="_blank" rel="noreferrer">Download</a>
              <button className="btn secondary" onClick={() => sharePhoto(current)}>Share</button>
              <button className="btn secondary" onClick={() => setOpen(null)}>Close</button>
            </div>
            <button className="btn secondary" onClick={() => setOpen(open < photos.length - 1 ? open + 1 : open)}>›</button>
          </div>
        </div>
      )}
    </main>
  );
}
