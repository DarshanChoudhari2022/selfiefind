"use client";
import { accessToken, rpc } from "./supabase";

type DriveFile = { id: string; name: string; md5?: string; taken_at?: string };

async function call(params: Record<string, string>) {
  const token = await accessToken();
  const res = await fetch(`/api/drive/list?${new URLSearchParams(params)}`, { headers: { Authorization: `Bearer ${token}` } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Drive error ${res.status}`);
  return data;
}

export async function checkFolder(folderId: string): Promise<string> {
  return (await call({ folder: folderId, info: "1" })).name as string;
}

/** Reads the whole Drive folder (with subfolders) and saves the photo list to the event. */
export async function syncDriveFolder(eventId: string, folderId: string, onProgress: (found: number) => void): Promise<number> {
  const queue = [folderId];
  const seenFolders = new Set(queue);
  const all = new Set<string>();
  let batch: DriveFile[] = [];
  const flush = async () => {
    if (!batch.length) return;
    const b = batch;
    batch = [];
    await rpc("add_photos", { p_event: eventId, p_files: b });
  };
  while (queue.length) {
    const folder = queue.shift()!;
    let pageToken: string | null = null;
    do {
      const params: Record<string, string> = { folder };
      if (pageToken) params.pageToken = pageToken;
      const d = await call(params);
      for (const f of d.folders as string[]) if (!seenFolders.has(f)) { seenFolders.add(f); queue.push(f); }
      for (const f of d.files as DriveFile[]) {
        if (all.has(f.id)) continue;
        all.add(f.id);
        batch.push(f);
      }
      if (batch.length >= 500) await flush();
      onProgress(all.size);
      pageToken = d.nextPageToken;
    } while (pageToken);
  }
  await flush();
  await rpc("finish_sync", { p_event: eventId, p_drive_ids: Array.from(all) });
  return all.size;
}
