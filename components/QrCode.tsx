"use client";
import QRCode from "qrcode";
import { useEffect, useState } from "react";

/** QR code for a URL, drawn in the browser (no server needed). */
export default function QrCode({ url, size = 240, className, style }: { url: string; size?: number; className?: string; style?: React.CSSProperties }) {
  const [svg, setSvg] = useState("");
  useEffect(() => {
    QRCode.toString(url, { type: "svg", errorCorrectionLevel: "H", margin: 2, color: { dark: "#111111", light: "#ffffff" } })
      .then(setSvg).catch(() => setSvg(""));
  }, [url]);
  if (!svg) return <div style={{ width: size, height: size }} />;
  return <img className={className} src={`data:image/svg+xml;utf8,${encodeURIComponent(svg)}`} width={size} height={size} alt="QR code" style={style} />;
}

export async function qrPngDataUrl(url: string): Promise<string> {
  return QRCode.toDataURL(url, { errorCorrectionLevel: "H", margin: 2, width: 1200 });
}
