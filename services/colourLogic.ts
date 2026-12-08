/*
 * Pixel maths for the stages. No DOM here, so every function can be unit tested.
 * Arrays are RGBA, 0-255, as returned by canvas getImageData.
 */

export interface StageSettings {
  /** Stage 3: how much of the scene's light and colour the real furniture takes on (0-100). */
  colourCast: number;
  /** Stage 3: manual warmth (-50 cooler to +50 warmer). */
  warmth: number;
  /** Stage 3: manual brightness (-50 to +50). */
  brightness: number;
  /** Stage 4: removes the soft fringe of old background around the cutout (0-100). */
  edgeTighten: number;
  /** Stage 4: softens the furniture's outline, in pixels at 2K (0-4). */
  edgeSoftness: number;
  /** Stage 4: extra contact shadows under the feet, on top of the model's own (0-100). */
  contactShadow: number;
}

export const DEFAULT_STAGE_SETTINGS: StageSettings = {
  colourCast: 85,
  warmth: 0,
  brightness: 0,
  edgeTighten: 35,
  edgeSoftness: 1,
  contactShadow: 0,
};

/**
 * Stage 3. The model's own version of the furniture shows how the scene lights it: the colour cast,
 * shade and highlights. That lighting is carried over to the real furniture as a smooth gain per colour
 * channel (blurred model / blurred real), so the real slats, grain and edges stay untouched.
 * real, blurReal, blurModel: same size. real is changed in place; returns the gains used (for edge clean-up).
 */
export function transferLight(
  real: Uint8ClampedArray, blurReal: Uint8ClampedArray, blurModel: Uint8ClampedArray,
  settings: Pick<StageSettings, 'colourCast' | 'warmth' | 'brightness'>,
) {
  const s = settings.colourCast / 100;
  const warm = settings.warmth * 0.003;
  const bright = 1 + settings.brightness * 0.006;
  const manual = [bright * (1 + warm), bright, bright * (1 - warm)];
  for (let i = 0; i < real.length; i += 4) {
    if (!real[i + 3]) continue;
    for (let c = 0; c < 3; c++) {
      const ratio = Math.min(2.2, Math.max(0.4, (blurModel[i + c] + 6) / (blurReal[i + c] + 6)));
      const gain = (1 + s * (ratio - 1)) * manual[c];
      real[i + c] = real[i + c] * gain;
      blurReal[i + c] = blurReal[i + c] * gain;
    }
  }
}

/**
 * Stage 4. Cutout edges are part furniture, part old background. Tightening chokes the soft edge and
 * replaces the colour of what remains with the nearby furniture colour, so no fringe of the old garden
 * shows against the new one. furnitureColour: the blurred (already colour-cast) furniture.
 */
export function cleanEdges(rgba: Uint8ClampedArray, furnitureColour: Uint8ClampedArray, tighten: number) {
  const t = tighten / 100;
  if (t <= 0) return;
  const cut = t * 170;
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3];
    if (!a || a === 255) continue;
    const choked = Math.max(0, Math.min(255, (a - cut) / (255 - cut) * 255));
    const w = (1 - a / 255) * t;
    for (let c = 0; c < 3; c++) rgba[i + c] = rgba[i + c] * (1 - w) + furnitureColour[i + c] * w;
    rgba[i + 3] = choked;
  }
}

/** Stage 5. Overall exposure, colour cast and saturation of a finished photo, in YCbCr. */
export interface GradeStats { y: number; cb: number; cr: number; chroma: number }

export function gradeStats(rgba: Uint8ClampedArray): GradeStats {
  let n = 0, y = 0, cb = 0, cr = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const [Y, Cb, Cr] = toYCbCr(rgba[i], rgba[i + 1], rgba[i + 2]);
    y += Y; cb += Cb; cr += Cr; n++;
  }
  y /= n; cb /= n; cr /= n;
  let spread = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const [, Cb, Cr] = toYCbCr(rgba[i], rgba[i + 1], rgba[i + 2]);
    spread += (Cb - cb) ** 2 + (Cr - cr) ** 2;
  }
  return { y, cb, cr, chroma: Math.sqrt(spread / n) };
}

export interface GradeParams { gain: number; cbShift: number; crShift: number; saturation: number }

/**
 * How to move one photo towards the reference. Limited so a photo with more lawn or more flowers is not
 * forced to the reference's content, only nudged to the same exposure, cast and saturation.
 */
export function gradeParams(stats: GradeStats, reference: GradeStats, strength: number): GradeParams {
  const s = strength / 100;
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  return {
    gain: 1 + s * (clamp(reference.y / Math.max(stats.y, 1), 0.8, 1.25) - 1),
    cbShift: s * clamp(reference.cb - stats.cb, -12, 12),
    crShift: s * clamp(reference.cr - stats.cr, -12, 12),
    saturation: 1 + s * (clamp(reference.chroma / Math.max(stats.chroma, 1), 0.75, 1.3) - 1),
  };
}

export function applyGrade(rgba: Uint8ClampedArray, stats: GradeStats, p: GradeParams) {
  for (let i = 0; i < rgba.length; i += 4) {
    const [Y, Cb, Cr] = toYCbCr(rgba[i], rgba[i + 1], rgba[i + 2]);
    const [r, g, b] = fromYCbCr(
      Y * p.gain,
      stats.cb + (Cb - stats.cb) * p.saturation + p.cbShift,
      stats.cr + (Cr - stats.cr) * p.saturation + p.crShift,
    );
    rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b;
  }
}

function toYCbCr(r: number, g: number, b: number): [number, number, number] {
  return [
    0.299 * r + 0.587 * g + 0.114 * b,
    -0.168736 * r - 0.331264 * g + 0.5 * b,
    0.5 * r - 0.418688 * g - 0.081312 * b,
  ];
}

function fromYCbCr(y: number, cb: number, cr: number): [number, number, number] {
  return [y + 1.402 * cr, y - 0.344136 * cb - 0.714136 * cr, y + 1.772 * cb];
}
