// Copies the ONNX Runtime WebAssembly files into public/ort so the face worker can load them
// from our own site (no third-party CDN). Runs before `next dev` and `next build`.
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const dist = join(process.cwd(), "node_modules", "onnxruntime-web", "dist");
const out = join(process.cwd(), "public", "ort");
mkdirSync(out, { recursive: true });
for (const f of ["ort.wasm.min.mjs", "ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"]) {
  copyFileSync(join(dist, f), join(out, f));
}
console.log("onnxruntime-web files copied to public/ort");
