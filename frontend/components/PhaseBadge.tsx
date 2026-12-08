const LABEL: Record<string, string> = {
  ready: "Ready", indexing: "Indexing faces", scanning: "Reading Drive folder", error: "Error", empty: "No photos yet",
};
export default function PhaseBadge({ phase }: { phase: string }) {
  return <span className={`badge ${phase}`}>{LABEL[phase] || phase}</span>;
}
