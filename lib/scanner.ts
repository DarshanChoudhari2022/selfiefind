"use client";
// Scans an event's photos in this browser: claims a few photos at a time from Supabase, finds
// faces in Web Workers, and saves the fingerprints. Safe to stop and resume at any time, and
// several laptops can scan the same event together.
import { FaceWorker } from "./faceClient";
import { rpc } from "./supabase";

export type ScanStats = { done: number; failed: number; faces: number; perMinute: number; loadingModel: number | null };

export function defaultWorkers(): number {
  const cores = typeof navigator !== "undefined" ? navigator.hardwareConcurrency || 4 : 4;
  return Math.max(1, Math.min(4, cores - 1));
}

export class Scanner {
  private workers: FaceWorker[] = [];
  private stopped = false;
  private stats: ScanStats = { done: 0, failed: 0, faces: 0, perMinute: 0, loadingModel: 0 };
  private started = 0;

  constructor(private eventId: string, private onUpdate: (s: ScanStats) => void, private nWorkers = defaultWorkers()) {}

  stop() {
    this.stopped = true;
    this.workers.forEach((w) => w.terminate());
    this.workers = [];
  }

  private emit() { this.onUpdate({ ...this.stats }); }

  /** Runs until the queue is empty or stop() is called. Resolves with true when everything is done. */
  async run(): Promise<boolean> {
    // Load the AI once in the first worker (shows download progress), then start the others.
    const first = new FaceWorker();
    first.onProgress = (l, t) => { this.stats.loadingModel = t ? Math.round((100 * l) / t) : null; this.emit(); };
    this.workers.push(first);
    await first.init();
    for (let i = 1; i < this.nWorkers; i++) this.workers.push(new FaceWorker());
    await Promise.all(this.workers.slice(1).map((w) => w.init()));
    this.stats.loadingModel = null;
    this.started = Date.now();
    this.emit();

    const queue: { id: number; drive_id: string }[] = [];
    let empty = false;
    let claiming: Promise<void> | null = null;
    const refill = async () => {
      const rows = await rpc<{ id: number; drive_id: string }[]>("claim_photos", { p_event: this.eventId, p_n: this.nWorkers * 3 });
      if (!rows.length) empty = true;
      queue.push(...rows);
    };
    const next = async () => {
      while (!queue.length && !empty && !this.stopped) {
        claiming ??= refill().finally(() => { claiming = null; });
        await claiming;
      }
      return queue.shift();
    };

    const loop = async (w: FaceWorker) => {
      while (!this.stopped) {
        const job = await next();
        if (!job) return;
        try {
          const r = await w.scanDrivePhoto(job.drive_id);
          if (this.stopped) return;
          await rpc("save_photo", {
            p_photo: job.id, p_width: r.width, p_height: r.height,
            p_faces: r.faces.map((f) => ({ bbox: f.bbox, score: f.score, emb: f.emb })),
          });
          this.stats.done++;
          this.stats.faces += r.faces.length;
        } catch (e) {
          if (this.stopped) return;
          this.stats.failed++;
          await rpc("fail_photo", { p_photo: job.id, p_error: String((e as Error).message || e) }).catch(() => {});
        }
        const mins = (Date.now() - this.started) / 60000;
        this.stats.perMinute = mins > 0.1 ? Math.round(this.stats.done / mins) : 0;
        this.emit();
      }
    };
    await Promise.all(this.workers.map(loop));
    const finished = !this.stopped;
    this.stop();
    return finished;
  }
}
