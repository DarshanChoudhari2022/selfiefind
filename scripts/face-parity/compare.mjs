// Compares public/face/face-core.mjs with OpenCV: node scripts/face-parity/compare.mjs [yunet.onnx] [sface.onnx]
// Run make_reference.py first. Prints cosine similarity per face (1.0 = identical).
import * as ort from "onnxruntime-web";
import fs from "fs";
import { createFaceEngine } from "../../public/face/face-core.mjs";
ort.env.wasm.numThreads = 1;
const ref = JSON.parse(fs.readFileSync("/tmp/m/ref.json"));
const eng = await createFaceEngine(ort, { yunet: fs.readFileSync(process.argv[2] || "public/models/yunet-2023mar-dyn.onnx"), sface: fs.readFileSync(process.argv[3] || "public/models/sface-2021dec-fp16w.onnx") });
const dims = { "basketball1.png":[640,480],"basketball2.png":[640,480],"left06.jpg":[640,480],"lena.jpg":[512,512],"messi5.jpg":[548,342],"squirrel_cls.jpg":[535,426] };
let worst = 1;
for (const [p, faces] of Object.entries(ref)) {
  const base = p.split("/").pop();
  const [w,h] = dims[base] || [720,528];
  const data = new Uint8ClampedArray(fs.readFileSync("/tmp/m/" + p.replaceAll("/","_") + ".rgba"));
  const t0 = Date.now();
  const got = await eng.detect({ data, width: w, height: h }, { detMaxSide: 4000 });
  const ms = Date.now()-t0;
  const sims = faces.map((rf) => {
    let best = -1, bd = 1e9;
    for (const g of got) { const d = Math.abs(g.bbox[0]*w - rf.row[0]) + Math.abs(g.bbox[1]*h - rf.row[1]); if (d < bd) { bd = d; best = g; } }
    const s = best === -1 ? -1 : rf.emb.reduce((a, v, i) => a + v * best.embedding[i], 0);
    return [s.toFixed(4), bd.toFixed(2), best.score?.toFixed(3), rf.row[14].toFixed(3)];
  });
  sims.forEach(s=> worst=Math.min(worst, +s[0]));
  console.log(base, "ref", faces.length, "got", got.length, ms+"ms", JSON.stringify(sims));
}
console.log("worst cos vs OpenCV:", worst);
