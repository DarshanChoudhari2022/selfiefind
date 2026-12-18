const LABEL: Record<string, string> = {
  ready: "Ready", partial: "Ready (scan pending)", pending: "Needs scanning", empty: "No photos yet", error: "Error",
};

export function phaseOf(ev: { total: number; done: number; failed: number }): string {
  if (!ev.total) return "empty";
  if (ev.done + ev.failed >= ev.total) return "ready";
  return ev.done > 0 ? "partial" : "pending";
}

export default function PhaseBadge({ phase }: { phase: string }) {
  return <span className={`badge ${phase}`}>{LABEL[phase] || phase}</span>;
}
