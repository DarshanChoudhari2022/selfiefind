// Photos are never copied: guests see them straight from Google's image servers.
export type GuestPhoto = { id: number; drive_id: string; name: string; score: number; width?: number; height?: number };

export const thumbUrl = (driveId: string) => `https://lh3.googleusercontent.com/d/${driveId}=w480`;
export const webUrl = (driveId: string) => `https://lh3.googleusercontent.com/d/${driveId}=w1600`;
export const thumbFallback = (driveId: string) => `https://drive.google.com/thumbnail?id=${driveId}&sz=w480`;
export const webFallback = (driveId: string) => `https://drive.google.com/thumbnail?id=${driveId}&sz=w1600`;
export const downloadUrl = (driveId: string) => `https://drive.google.com/uc?export=download&id=${driveId}`;
export const proxyUrl = (driveId: string, size = 2048) => `/api/photo/${encodeURIComponent(driveId)}?s=${size}`;

const FOLDER_PATTERNS = [/\/folders\/([A-Za-z0-9_-]{10,})/, /[?&]id=([A-Za-z0-9_-]{10,})/, /^([A-Za-z0-9_-]{20,})$/];

export function parseFolderId(url: string): string | null {
  const u = (url || "").trim();
  for (const p of FOLDER_PATTERNS) {
    const m = u.match(p);
    if (m) return m[1];
  }
  return null;
}
