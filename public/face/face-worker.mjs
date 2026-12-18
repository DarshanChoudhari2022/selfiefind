// Web Worker that runs the face AI off the main thread, so the page stays smooth.
// Messages in:  {id, type: "init"} | {id, type: "drive", driveId} | {id, type: "bitmap", bitmap, opts}
// Messages out: {id, ok: true, result} | {id, ok: false, error} | {type: "progress", loaded, total}
import * as ort from "/ort/ort.wasm.min.mjs";
import { createFaceEngine } from "/face/face-core.mjs";

const MODELS = {
  yunet: "/models/yunet-2023mar-dyn.onnx",
  sface: "/models/sface-2021dec-fp16w.onnx",
};
const INDEX_SIZE = 2048; // px, size of the photo copy fetched from Google for scanning
const MIN_FACE_AT_2048 = 36; // px, smaller faces are too blurry to match reliably

ort.env.wasm.wasmPaths = "/ort/";
ort.env.wasm.numThreads = 1; // we run several workers instead (no special server headers needed)

let enginePromise = null;
let directOk = null; // can this browser read Google's images directly (CORS)? learned on first photo

async function download(url, onProgress) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not load ${url} (${res.status})`);
  const total = Number(res.headers.get("content-length")) || 0;
  if (!res.body || !onProgress) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader();
  const chunks = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    onProgress(loaded, total);
  }
  const out = new Uint8Array(loaded);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

function engine() {
  if (!enginePromise) {
    enginePromise = (async () => {
      const progress = {};
      const report = (name) => (loaded, total) => {
        progress[name] = [loaded, total];
        const vals = Object.values(progress);
        self.postMessage({ type: "progress", loaded: vals.reduce((a, v) => a + v[0], 0), total: vals.reduce((a, v) => a + v[1], 0) });
      };
      const [yunet, sface] = await Promise.all([download(MODELS.yunet, report("y")), download(MODELS.sface, report("s"))]);
      return createFaceEngine(ort, { yunet, sface });
    })();
    enginePromise.catch(() => { enginePromise = null; });
  }
  return enginePromise;
}

function isImage(res) {
  return res.ok && (res.headers.get("content-type") || "").startsWith("image/");
}

async function fetchDriveImage(driveId) {
  const direct = `https://lh3.googleusercontent.com/d/${driveId}=s${INDEX_SIZE}`;
  const proxy = `/api/photo/${encodeURIComponent(driveId)}?s=${INDEX_SIZE}`;
  if (directOk !== false) {
    try {
      const res = await fetch(direct, { mode: "cors", credentials: "omit", referrerPolicy: "no-referrer" });
      if (isImage(res)) { directOk = true; return await res.blob(); }
    } catch {
      // A network/CORS error: Google does not allow direct reads from this browser. Use our proxy.
      if (directOk === null) directOk = false;
    }
  }
  let lastStatus = 0;
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(proxy);
    if (isImage(res)) return await res.blob();
    lastStatus = res.status;
    if (res.status !== 429 && res.status < 500) break;
    await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
  }
  throw new Error(lastStatus === 404 ? "Photo not found or not shared publicly" : `Could not download photo (${lastStatus})`);
}

function pixels(bitmap, maxSide) {
  const s = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * s));
  const h = Math.max(1, Math.round(bitmap.height * s));
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, w, h);
  const img = ctx.getImageData(0, 0, w, h);
  return { data: img.data, width: w, height: h };
}

function pack(faces) {
  // Plain arrays (rounded) keep the messages and the database requests small.
  return faces.map((f) => ({
    bbox: f.bbox.map((v) => Math.round(v * 10000) / 10000),
    score: Math.round(f.score * 1000) / 1000,
    areaPx: Math.round(f.areaPx),
    emb: Array.from(f.embedding, (v) => Math.round(v * 1e5) / 1e5),
  }));
}

async function analyse(bitmap, opts = {}) {
  const eng = await engine();
  const img = pixels(bitmap, opts.maxSide ?? INDEX_SIZE);
  bitmap.close?.();
  const scale = Math.max(img.width, img.height) / 2048;
  const faces = await eng.detect(img, {
    detMaxSide: opts.detMaxSide ?? 1280,
    scoreThreshold: opts.scoreThreshold ?? 0.75,
    minFacePx: opts.minFacePx ?? MIN_FACE_AT_2048 * Math.min(1, scale),
  });
  return { width: img.width, height: img.height, faces: pack(faces) };
}

self.onmessage = async (e) => {
  const { id, type } = e.data;
  try {
    let result = null;
    if (type === "init") {
      await engine();
    } else if (type === "drive") {
      const blob = await fetchDriveImage(e.data.driveId);
      let bitmap;
      try {
        bitmap = await createImageBitmap(blob, { imageOrientation: "from-image" });
      } catch {
        throw new Error("Photo format not supported");
      }
      result = await analyse(bitmap);
    } else if (type === "bitmap") {
      result = await analyse(e.data.bitmap, e.data.opts);
    } else {
      throw new Error(`Unknown job ${type}`);
    }
    self.postMessage({ id, ok: true, result });
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err && err.message ? err.message : err) });
  }
};
