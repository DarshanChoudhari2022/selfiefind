"use client";
import { useEffect, useRef, useState } from "react";

const MAX_SIDE = 1024;

/** Downscale any image to a ~150 KB JPEG so the upload is fast on venue 4G. */
export async function shrink(source: CanvasImageSource, w: number, h: number, mirror = false): Promise<Blob> {
  const scale = Math.min(1, MAX_SIDE / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext("2d")!;
  if (mirror) { ctx.translate(canvas.width, 0); ctx.scale(-1, 1); }
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error("capture failed"))), "image/jpeg", 0.9));
}

async function fileToBlob(file: File): Promise<Blob> {
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: "from-image" } as ImageBitmapOptions);
    return await shrink(bmp, bmp.width, bmp.height);
  } catch {
    return file;
  }
}

export default function Camera({ onCapture }: { onCapture: (b: Blob) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [live, setLive] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let stream: MediaStream | null = null;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 1280 } }, audio: false,
        });
        if (video.current) {
          video.current.srcObject = stream;
          await video.current.play();
          setLive(true);
        }
      } catch {
        setFailed(true);
      }
    })();
    return () => stream?.getTracks().forEach((t) => t.stop());
  }, []);

  async function snap() {
    const v = video.current;
    if (!v) return;
    onCapture(await shrink(v, v.videoWidth, v.videoHeight, true));
  }

  return (
    <div className="stack">
      {!failed && (
        <div className="camera">
          <video ref={video} playsInline muted />
          <div className="oval" />
        </div>
      )}
      {failed && <div className="alert info">Camera did not open. Use the button below to take or choose a selfie.</div>}
      {live && <button className="btn block big" onClick={snap}>📸 Take selfie</button>}
      <button className={`btn block ${live ? "secondary" : "big"}`} onClick={() => fileRef.current?.click()}>
        {live ? "Upload a photo instead" : "Take / choose a selfie"}
      </button>
      <input ref={fileRef} type="file" accept="image/*" capture="user" hidden
        onChange={async (e) => { const f = e.target.files?.[0]; if (f) onCapture(await fileToBlob(f)); }} />
      <p className="small muted center">Face the camera in good light. Only you in the frame. Remove sunglasses.</p>
    </div>
  );
}
