// SelfieFind face engine: YuNet face detector (MIT) + SFace face recogniser (Apache 2.0),
// run with ONNX Runtime. Pure JavaScript on RGBA pixels, so the photographer's laptop and the
// guest's phone compute exactly the same 128-number "face fingerprint" (embedding).
//
// This file is shared by the browser worker (face-worker.mjs) and the Node test
// (scripts/test-face.mjs), which checks it against OpenCV's own implementation.

export const EMBED_DIM = 128;

// SFace's reference 5-point landmark positions in a 112x112 aligned face (from OpenCV).
const DST = [
  [38.2946, 51.6963],
  [73.5318, 51.5014],
  [56.0252, 71.7366],
  [41.5493, 92.3655],
  [70.7299, 92.2041],
];
const STRIDES = [8, 16, 32];

/**
 * @param ort       onnxruntime-web module
 * @param models    { yunet, sface }: URL strings or Uint8Array buffers
 */
export async function createFaceEngine(ort, models, sessionOptions = {}) {
  const opts = { executionProviders: ["wasm"], graphOptimizationLevel: "all", ...sessionOptions };
  const [det, rec] = await Promise.all([
    ort.InferenceSession.create(models.yunet, opts),
    ort.InferenceSession.create(models.sface, opts),
  ]);
  const recInput = rec.inputNames.includes("data") ? "data" : rec.inputNames[0];

  /**
   * Find faces and compute their embeddings.
   * @param img {data: RGBA Uint8(Clamped)Array, width, height}
   * @param o   detMaxSide: detector works on an image at most this big (speed vs tiny faces)
   *            scoreThreshold, nmsThreshold, minFacePx (in img pixels), maxFaces
   */
  async function detect(img, o = {}) {
    const detMaxSide = o.detMaxSide ?? 1280;
    const scoreThreshold = o.scoreThreshold ?? 0.75;
    const nmsThreshold = o.nmsThreshold ?? 0.3;
    const minFacePx = o.minFacePx ?? 0;
    const maxFaces = o.maxFaces ?? 300;
    const { width: W, height: H } = img;

    // 1. Detector input: downscale (area average), BGR planes, 0-255, padded to a multiple of 32.
    const s = Math.min(1, detMaxSide / Math.max(W, H));
    const dw = Math.max(1, Math.round(W * s));
    const dh = Math.max(1, Math.round(H * s));
    const small = s < 1 ? resizeArea(img.data, W, H, dw, dh) : img.data;
    const pw = Math.ceil(dw / 32) * 32;
    const ph = Math.ceil(dh / 32) * 32;
    const plane = pw * ph;
    const input = new Float32Array(3 * plane);
    for (let y = 0; y < dh; y++) {
      let si = y * dw * 4;
      let di = y * pw;
      for (let x = 0; x < dw; x++, si += 4, di++) {
        input[di] = small[si + 2]; // B
        input[plane + di] = small[si + 1]; // G
        input[2 * plane + di] = small[si]; // R
      }
    }
    const out = await det.run({ input: new ort.Tensor("float32", input, [1, 3, ph, pw]) });

    // 2. Decode the three stride heads (same maths as OpenCV FaceDetectorYN).
    const cands = [];
    for (const st of STRIDES) {
      const cls = out[`cls_${st}`].data, obj = out[`obj_${st}`].data;
      const box = out[`bbox_${st}`].data, kps = out[`kps_${st}`].data;
      const cols = pw / st, rows = ph / st;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const i = r * cols + c;
          const score = Math.sqrt(clamp01(cls[i]) * clamp01(obj[i]));
          if (score < scoreThreshold) continue;
          const cx = (c + box[i * 4]) * st, cy = (r + box[i * 4 + 1]) * st;
          const w = Math.exp(box[i * 4 + 2]) * st, h = Math.exp(box[i * 4 + 3]) * st;
          const lm = new Array(10);
          for (let k = 0; k < 5; k++) {
            lm[2 * k] = (kps[i * 10 + 2 * k] + c) * st / s;
            lm[2 * k + 1] = (kps[i * 10 + 2 * k + 1] + r) * st / s;
          }
          cands.push({ x: (cx - w / 2) / s, y: (cy - h / 2) / s, w: w / s, h: h / s, score, lm });
        }
      }
    }
    const kept = nms(cands, nmsThreshold).filter((f) => Math.min(f.w, f.h) >= minFacePx).slice(0, maxFaces);

    // 3. Align each face to 112x112 and embed it.
    const faces = [];
    for (const f of kept) {
      const emb = await embedAligned(img, f.lm);
      if (!emb) continue;
      faces.push({
        bbox: [Math.max(0, f.x / W), Math.max(0, f.y / H), f.w / W, f.h / H],
        score: f.score,
        landmarks: f.lm,
        areaPx: f.w * f.h,
        embedding: emb,
      });
    }
    return faces;
  }

  async function embedAligned(img, lm) {
    const src = [];
    for (let k = 0; k < 5; k++) src.push([lm[2 * k], lm[2 * k + 1]]);
    const M = similarityTransform(src, DST); // src -> dst, 2x3
    const inv = invertAffine(M);
    const plane = 112 * 112;
    const t = new Float32Array(3 * plane);
    const { data, width: W, height: H } = img;
    for (let y = 0; y < 112; y++) {
      for (let x = 0; x < 112; x++) {
        const sx = inv[0] * x + inv[1] * y + inv[2];
        const sy = inv[3] * x + inv[4] * y + inv[5];
        const x0 = Math.floor(sx), y0 = Math.floor(sy);
        const ax = sx - x0, ay = sy - y0;
        let r = 0, g = 0, b = 0;
        for (let dy = 0; dy < 2; dy++) {
          const yy = y0 + dy;
          if (yy < 0 || yy >= H) continue;
          const wy = dy ? ay : 1 - ay;
          for (let dx = 0; dx < 2; dx++) {
            const xx = x0 + dx;
            if (xx < 0 || xx >= W) continue;
            const wgt = wy * (dx ? ax : 1 - ax);
            const p = (yy * W + xx) * 4;
            r += data[p] * wgt; g += data[p + 1] * wgt; b += data[p + 2] * wgt;
          }
        }
        const i = y * 112 + x;
        t[i] = r; t[plane + i] = g; t[2 * plane + i] = b; // SFace takes RGB
      }
    }
    const res = await rec.run({ [recInput]: new ort.Tensor("float32", t, [1, 3, 112, 112]) });
    const v = res[rec.outputNames[0]].data;
    let n = 0;
    for (let i = 0; i < v.length; i++) n += v[i] * v[i];
    n = Math.sqrt(n);
    if (!n) return null;
    const e = new Float32Array(EMBED_DIM);
    for (let i = 0; i < EMBED_DIM; i++) e[i] = v[i] / n;
    return e;
  }

  return { detect, release: async () => { await det.release(); await rec.release(); } };
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function nms(c, thr) {
  c.sort((a, b) => b.score - a.score);
  const keep = [];
  for (const f of c) {
    let ok = true;
    for (const k of keep) {
      const ix = Math.max(0, Math.min(f.x + f.w, k.x + k.w) - Math.max(f.x, k.x));
      const iy = Math.max(0, Math.min(f.y + f.h, k.y + k.h) - Math.max(f.y, k.y));
      const inter = ix * iy;
      if (inter / (f.w * f.h + k.w * k.h - inter) > thr) { ok = false; break; }
    }
    if (ok) keep.push(f);
  }
  return keep;
}

/** Area-average downscale of RGBA pixels (like OpenCV INTER_AREA). */
export function resizeArea(src, W, H, w, h) {
  const fx = W / w, fy = H / h;
  // horizontal pass -> Float32 (h=H, w=w), 3 channels
  const tmp = new Float32Array(w * H * 3);
  for (let x = 0; x < w; x++) {
    const x0 = x * fx, x1 = x0 + fx;
    for (let y = 0; y < H; y++) {
      let r = 0, g = 0, b = 0;
      for (let sx = Math.floor(x0); sx < x1 && sx < W; sx++) {
        const wgt = Math.min(sx + 1, x1) - Math.max(sx, x0);
        const p = (y * W + sx) * 4;
        r += src[p] * wgt; g += src[p + 1] * wgt; b += src[p + 2] * wgt;
      }
      const q = (y * w + x) * 3;
      tmp[q] = r / fx; tmp[q + 1] = g / fx; tmp[q + 2] = b / fx;
    }
  }
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const y0 = y * fy, y1 = y0 + fy;
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0;
      for (let sy = Math.floor(y0); sy < y1 && sy < H; sy++) {
        const wgt = Math.min(sy + 1, y1) - Math.max(sy, y0);
        const q = (sy * w + x) * 3;
        r += tmp[q] * wgt; g += tmp[q + 1] * wgt; b += tmp[q + 2] * wgt;
      }
      const p = (y * w + x) * 4;
      out[p] = r / fy; out[p + 1] = g / fy; out[p + 2] = b / fy; out[p + 3] = 255;
    }
  }
  return out;
}

/** Least-squares similarity transform (Umeyama, no reflection) mapping src points to dst. */
export function similarityTransform(src, dst) {
  const n = src.length;
  let mx = 0, my = 0, ux = 0, uy = 0;
  for (let i = 0; i < n; i++) { mx += src[i][0]; my += src[i][1]; ux += dst[i][0]; uy += dst[i][1]; }
  mx /= n; my /= n; ux /= n; uy /= n;
  // covariance A = dst_demean^T * src_demean / n  (2x2), and src variance
  let a00 = 0, a01 = 0, a10 = 0, a11 = 0, varS = 0;
  for (let i = 0; i < n; i++) {
    const sx = src[i][0] - mx, sy = src[i][1] - my;
    const dx = dst[i][0] - ux, dy = dst[i][1] - uy;
    a00 += dx * sx; a01 += dx * sy; a10 += dy * sx; a11 += dy * sy;
    varS += sx * sx + sy * sy;
  }
  a00 /= n; a01 /= n; a10 /= n; a11 /= n; varS /= n;
  // For 2D, the optimal rotation+scale has the closed form below (equivalent to Umeyama's SVD
  // solution when det(A) >= 0, which always holds for face landmarks).
  const p = a00 + a11, q = a10 - a01;
  const norm = Math.hypot(p, q);
  const cos = p / norm, sin = q / norm;
  const scale = norm / varS;
  const m00 = scale * cos, m01 = -scale * sin, m10 = scale * sin, m11 = scale * cos;
  return [m00, m01, ux - (m00 * mx + m01 * my), m10, m11, uy - (m10 * mx + m11 * my)];
}

function invertAffine(m) {
  const [a, b, c, d, e, f] = m;
  const det = a * e - b * d;
  const ia = e / det, ib = -b / det, id = -d / det, ie = a / det;
  return [ia, ib, -(ia * c + ib * f), id, ie, -(id * c + ie * f)];
}
