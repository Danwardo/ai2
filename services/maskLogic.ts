/*
 * Decides, pixel by pixel, what the app keeps from the real photo. No DOM here, so it can be unit tested.
 * Labels are ADE20K classes as returned by the SegFormer model.
 */
export const GROUND_LABELS = new Set([
  'grass', 'earth', 'field', 'floor', 'road', 'sidewalk', 'path', 'sand', 'land', 'dirt track', 'rug', 'runway',
]);
export const FURNITURE_LABELS = new Set([
  'chair', 'armchair', 'swivel chair', 'table', 'coffee table', 'seat', 'bench', 'desk', 'sofa', 'cushion',
  'stool', 'ottoman', 'pillow',
]);

/**
 * Keep = furniture, plus the ground it stands on (ground connected to the furniture or the bottom edge),
 * plus small enclosed specks that would otherwise become stray patches of generated garden in the lawn.
 * furniture: cutout alpha 0-255. ground, segFurniture: 0 or 1. Returns 0 or 255 per pixel.
 */
export function buildKeep(
  width: number, height: number,
  furniture: Uint8Array | Uint8ClampedArray, ground: Uint8Array, segFurniture: Uint8Array,
  keepGround = true,
): Uint8Array {
  const n = width * height;
  const keep = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (furniture[i] >= 128 || segFurniture[i]) keep[i] = 255;

  if (keepGround) {
    const queue = new Int32Array(n);
    let head = 0, tail = 0;
    const reached = new Uint8Array(n);
    const seed = (i: number) => {
      if (ground[i] && !reached[i]) { reached[i] = 1; queue[tail++] = i; }
    };
    for (let x = 0; x < width; x++) seed((height - 1) * width + x);
    for (let i = 0; i < n; i++) {
      if (!ground[i] || keep[i]) continue;
      const x = i % width;
      if ((x > 0 && keep[i - 1]) || (x < width - 1 && keep[i + 1]) ||
          (i >= width && keep[i - width]) || (i < n - width && keep[i + width])) seed(i);
    }
    while (head < tail) {
      const i = queue[head++];
      const x = i % width;
      if (x > 0) seed(i - 1);
      if (x < width - 1) seed(i + 1);
      if (i >= width) seed(i - width);
      if (i < n - width) seed(i + width);
    }
    for (let i = 0; i < n; i++) if (reached[i]) keep[i] = 255;
  }

  // Fill small enclosed areas left out of the keep mask.
  const seen = new Uint8Array(n);
  const stack = new Int32Array(n);
  const limit = Math.max(16, n * 0.004);
  for (let start = 0; start < n; start++) {
    if (keep[start] || seen[start]) continue;
    let top = 0, size = 0, touchesBorder = false;
    const members: number[] = [];
    stack[top++] = start;
    seen[start] = 1;
    while (top) {
      const i = stack[--top];
      size++;
      if (members.length <= limit) members.push(i);
      const x = i % width, y = (i - x) / width;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) touchesBorder = true;
      for (const j of [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, y > 0 ? i - width : -1, y < height - 1 ? i + width : -1]) {
        if (j >= 0 && !keep[j] && !seen[j]) { seen[j] = 1; stack[top++] = j; }
      }
    }
    if (!touchesBorder && size <= limit) for (const i of members) keep[i] = 255;
  }
  return keep;
}

/** Pearson correlation of two greyscale images over the pixels where mask is set. */
export function correlation(a: ArrayLike<number>, b: ArrayLike<number>, mask: ArrayLike<number>) {
  let count = 0, sa = 0, sb = 0;
  for (let i = 0; i < a.length; i++) if (mask[i]) { count++; sa += a[i]; sb += b[i]; }
  if (count < 32) return 1;
  const ma = sa / count, mb = sb / count;
  let cov = 0, va = 0, vb = 0;
  for (let i = 0; i < a.length; i++) {
    if (!mask[i]) continue;
    const da = a[i] - ma, db = b[i] - mb;
    cov += da * db; va += da * da; vb += db * db;
  }
  return va && vb ? cov / Math.sqrt(va * vb) : 1;
}

/** The model is told not to touch the kept pixels; below this it has moved or re-framed the photo. */
export const ALIGNMENT_THRESHOLD = 0.6;

/**
 * Grows a 0/1 mask by `radius` pixels in every direction (a square max filter, done as two 1-D passes).
 * A negative radius shrinks it instead.
 */
export function growMask(mask: Uint8Array, width: number, height: number, radius: number) {
  if (radius === 0) return mask.slice();
  const shrink = radius < 0;
  const r = Math.abs(radius);
  const src = shrink ? mask.map(v => (v ? 0 : 1)) : mask;
  const across = new Uint8Array(mask.length);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    // Distance to the most recent set pixel on the left, then fill within r on both sides.
    let last = -Infinity;
    for (let x = 0; x < width; x++) {
      if (src[row + x]) last = x;
      if (x - last <= r) across[row + x] = 1;
    }
    last = Infinity;
    for (let x = width - 1; x >= 0; x--) {
      if (src[row + x]) last = x;
      if (last - x <= r) across[row + x] = 1;
    }
  }
  const out = new Uint8Array(mask.length);
  for (let x = 0; x < width; x++) {
    let last = -Infinity;
    for (let y = 0; y < height; y++) {
      if (across[y * width + x]) last = y;
      if (y - last <= r) out[y * width + x] = 1;
    }
    last = Infinity;
    for (let y = height - 1; y >= 0; y--) {
      if (across[y * width + x]) last = y;
      if (last - y <= r) out[y * width + x] = 1;
    }
  }
  return shrink ? out.map(v => (v ? 0 : 1)) : out;
}
