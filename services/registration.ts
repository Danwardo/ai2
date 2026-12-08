/*
 * Lines Nano Banana's image up with the real photo. The model sometimes zooms out or shifts the frame a
 * little (most often when furniture is cut off by the edge of the photo). Instead of rejecting those, the
 * app measures the zoom and shift over the furniture and undoes them, so the real crop is kept.
 *
 * Compares edge strength (gradient magnitude), not colour, so a relit or recoloured result still matches.
 * No DOM here; the browser code supplies greyscale pixels.
 */

/** Model position = scale * (photo position - centre) + centre + shift. Shifts are fractions of the width. */
export interface Alignment { scale: number; shiftX: number; shiftY: number; score: number }

/** Below this the furniture does not line up even after zoom and shift: the model changed the angle or layout. */
export const ALIGN_THRESHOLD = 0.5;

export const MIN_SCALE = 0.7;
export const MAX_SCALE = 1.35;

/** Edge strength of a greyscale image, after a light 3x3 blur to ignore noise and JPEG artefacts. */
export function edgeStrength(gray: ArrayLike<number>, width: number, height: number) {
  const blurred = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= width) continue;
          sum += gray[yy * width + xx]; n++;
        }
      }
      blurred[y * width + x] = sum / n;
    }
  }
  const out = new Float32Array(width * height);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      out[i] = Math.hypot(blurred[i + 1] - blurred[i - 1], blurred[i + width] - blurred[i - width]);
    }
  }
  return out;
}

export interface Level {
  width: number;
  height: number;
  photo: Float32Array;
  model: Float32Array;
  /** Pixel indices to compare: the furniture and a thin band around it. */
  points: Int32Array;
}

function sample(image: Float32Array, width: number, height: number, x: number, y: number) {
  const x0 = Math.floor(x), y0 = Math.floor(y);
  if (x0 < 0 || y0 < 0 || x0 >= width - 1 || y0 >= height - 1) return 0;
  const fx = x - x0, fy = y - y0, i = y0 * width + x0;
  return image[i] * (1 - fx) * (1 - fy) + image[i + 1] * fx * (1 - fy)
    + image[i + width] * (1 - fx) * fy + image[i + width + 1] * fx * fy;
}

/** Normalised cross-correlation between the photo and the model sampled through the given zoom and shift. */
export function scoreAt(level: Level, scale: number, shiftX: number, shiftY: number) {
  const { width, height, photo, model, points } = level;
  const cx = width / 2, cy = height / 2, tx = shiftX * width, ty = shiftY * width;
  let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
  const n = points.length;
  for (let k = 0; k < n; k++) {
    const i = points[k];
    const x = i % width, y = (i - x) / width;
    const a = photo[i];
    const b = sample(model, width, height, scale * (x - cx) + cx + tx, scale * (y - cy) + cy + ty);
    sa += a; sb += b; saa += a * a; sbb += b * b; sab += a * b;
  }
  if (n < 16) return 0;
  const cov = sab - sa * sb / n, va = saa - sa * sa / n, vb = sbb - sb * sb / n;
  return va > 0 && vb > 0 ? cov / Math.sqrt(va * vb) : 0;
}

/**
 * Coarse-to-fine search over zoom and shift. levels: smallest first (e.g. 64, 128, 256 px wide).
 * Returns the best alignment and its score at the finest level.
 */
export function findAlignment(levels: Level[]): Alignment {
  const [coarse, ...finer] = levels;
  let best = { scale: 1, shiftX: 0, shiftY: 0, score: -1 };
  // Coarse: every zoom from 0.70 to 1.35 and shifts up to a quarter of the width.
  const range = Math.round(coarse.width * 0.25);
  for (let scale = MIN_SCALE; scale <= MAX_SCALE + 1e-9; scale += 0.05) {
    for (let dx = -range; dx <= range; dx++) {
      for (let dy = -range; dy <= range; dy++) {
        const shiftX = dx / coarse.width, shiftY = dy / coarse.width;
        const score = scoreAt(coarse, scale, shiftX, shiftY);
        if (score > best.score) best = { scale, shiftX, shiftY, score };
      }
    }
  }
  // Finer levels: small steps around the best so far.
  let step = 0.0125;
  for (const level of finer) {
    let local = { ...best, score: scoreAt(level, best.scale, best.shiftX, best.shiftY) };
    const centre = { ...local };
    for (let ds = -4; ds <= 4; ds++) {
      const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, centre.scale + ds * step));
      for (let dx = -2; dx <= 2; dx++) {
        for (let dy = -2; dy <= 2; dy++) {
          const shiftX = centre.shiftX + dx / level.width, shiftY = centre.shiftY + dy / level.width;
          const score = scoreAt(level, scale, shiftX, shiftY);
          if (score > local.score) local = { scale, shiftX, shiftY, score };
        }
      }
    }
    best = local;
    step /= 3;
  }
  return best;
}
