"use client";
// Main-thread side of the face AI: starts Web Workers (public/face/face-worker.mjs) and sends
// them jobs. Everything heavy happens inside the workers.

export type FoundFace = { bbox: number[]; score: number; areaPx: number; emb: number[] };
export type FaceResult = { width: number; height: number; faces: FoundFace[] };
type Pending = { resolve: (v: FaceResult) => void; reject: (e: Error) => void };

export class FaceWorker {
  private w: Worker;
  private seq = 0;
  private pending = new Map<number, Pending>();
  onProgress?: (loaded: number, total: number) => void;

  constructor() {
    this.w = new Worker("/face/face-worker.mjs", { type: "module" });
    this.w.onmessage = (e) => {
      const m = e.data;
      if (m.type === "progress") { this.onProgress?.(m.loaded, m.total); return; }
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.ok) p.resolve(m.result); else p.reject(new Error(m.error));
    };
    this.w.onerror = (e) => {
      const err = new Error(e.message || "Face scanner crashed");
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
    };
  }

  private send(msg: Record<string, unknown>, transfer: Transferable[] = []): Promise<FaceResult> {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.w.postMessage({ ...msg, id }, transfer);
    });
  }

  init() { return this.send({ type: "init" }); }
  scanDrivePhoto(driveId: string) { return this.send({ type: "drive", driveId }); }
  scanBitmap(bitmap: ImageBitmap, opts: Record<string, number> = {}) { return this.send({ type: "bitmap", bitmap, opts }, [bitmap]); }
  terminate() { this.w.terminate(); for (const p of this.pending.values()) p.reject(new Error("stopped")); this.pending.clear(); }
}

export function faceAiSupported(): boolean {
  return typeof Worker !== "undefined" && typeof OffscreenCanvas !== "undefined" && typeof WebAssembly !== "undefined";
}
