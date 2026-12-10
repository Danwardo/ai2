/*
 * The app controls the photo; Nano Banana only paints what is behind it.
 *
 * 1. Find what to keep from the real photo: the furniture (BiRefNet cutout) and the ground it stands on
 *    (SegFormer scene labels: grass, earth, path, paving...). Both run in the browser.
 * 2. Send the model the real photo with everything else blanked to flat grey, and ask it to fill the grey.
 * 3. Put the real furniture and ground back over the result, so framing, angle, furniture, lawn and
 *    shadows are the camera's, not the model's.
 * 4. Reject a result whose kept area no longer lines up with the photo (the model moved the camera).
 */
import { prepareOriginalFrame, configureRuntime } from './furnitureCompositor';
import { buildKeep, correlation, growMask, groundReach, solidGround, ALIGNMENT_THRESHOLD, GROUND_LABELS, FURNITURE_LABELS } from './maskLogic';
import { edgeStrength, findAlignment, type Level } from './registration';

const WORK_SIZE = 1024;
const SEND_SIZE = 3072;

type Frame = Awaited<ReturnType<typeof prepareOriginalFrame>>;
export interface PhotoAnalysis {
  width: number;
  height: number;
  /** Furniture plus the real ground it stands on (when the ground was looked for), 0 or 255. */
  keep: Uint8Array;
  /** The real ground only (keep without the furniture), 0 or 1. Empty when the ground was not looked for. */
  ground: Uint8Array;
  /** The furniture cutout's alpha at this size, 0-255. */
  furniture: Uint8Array;
  /** Share of the frame that is ground (0-1). */
  groundShare: number;
  /** How far down from the top of the frame the ground reaches (0-1): low for a camera looking down at a lawn. */
  groundReach: number;
  frame: Frame;
  image: HTMLImageElement;
}

function canvasContext(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('Image compositing is unavailable in this browser.');
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  return { canvas, context };
}

async function loadImage(url: string) {
  const image = new Image();
  image.src = url;
  await image.decode();
  return image;
}

/** A canvas whose alpha is the given 0-255 values. */
function maskCanvas(width: number, height: number, values: Uint8Array, invert = false) {
  const { canvas, context } = canvasContext(width, height);
  const pixels = context.createImageData(width, height);
  for (let i = 0; i < values.length; i++) pixels.data[i * 4 + 3] = invert ? 255 - values[i] : values[i];
  context.putImageData(pixels, 0, 0);
  return canvas;
}

let sceneSegmenter: Promise<(input: unknown) => Promise<{ label: string; mask: SegMask }[]>> | undefined;
type SegMask = { width: number; height: number; channels: number; data: ArrayLike<number>; resize(w: number, h: number): Promise<SegMask> };

function getSceneSegmenter() {
  sceneSegmenter ??= (async () => {
    const { pipeline, env } = await import('@huggingface/transformers');
    configureRuntime(env);
    const segmenter = await pipeline('image-segmentation', 'Xenova/segformer-b2-finetuned-ade-512-512',
      { dtype: 'fp32', device: 'wasm' });
    return segmenter as unknown as (input: unknown) => Promise<{ label: string; mask: SegMask }[]>;
  })().catch(error => {
    sceneSegmenter = undefined;
    throw error;
  });
  return sceneSegmenter;
}

const analyses = new WeakMap<File, Map<boolean, Promise<PhotoAnalysis>>>();

export function analysePhoto(file: File, url: string, keepGround: boolean) {
  let byMode = analyses.get(file);
  if (!byMode) analyses.set(file, byMode = new Map());
  let pending = byMode.get(keepGround);
  if (!pending) {
    pending = analyse(file, url, keepGround).catch(error => {
      byMode!.delete(keepGround);
      throw error;
    });
    byMode.set(keepGround, pending);
  }
  return pending;
}

async function analyse(file: File, url: string, keepGround: boolean): Promise<PhotoAnalysis> {
  const image = await loadImage(url);
  const scale = Math.min(1, WORK_SIZE / Math.max(image.naturalWidth, image.naturalHeight));
  const width = Math.max(1, Math.round(image.naturalWidth * scale));
  const height = Math.max(1, Math.round(image.naturalHeight * scale));
  const work = canvasContext(width, height);
  work.context.drawImage(image, 0, 0, width, height);

  const frame = await prepareOriginalFrame(file, url);
  const furnitureLayer = canvasContext(width, height);
  const s = width / frame.width;
  furnitureLayer.context.drawImage(frame.canvas, frame.left * s, frame.top * s, frame.canvas.width * s, frame.canvas.height * s);
  const alpha = furnitureLayer.context.getImageData(0, 0, width, height).data;
  const furniture = new Uint8Array(width * height);
  for (let i = 0; i < furniture.length; i++) furniture[i] = alpha[i * 4 + 3];

  const ground = new Uint8Array(width * height);
  const segFurniture = new Uint8Array(width * height);
  if (keepGround) try {
    const segment = await getSceneSegmenter();
    const { RawImage } = await import('@huggingface/transformers');
    for (const { label, mask: raw } of await segment(await RawImage.fromCanvas(work.canvas))) {
      const target = GROUND_LABELS.has(label) ? ground : FURNITURE_LABELS.has(label) ? segFurniture : null;
      if (!target) continue;
      const mask = raw.width === width && raw.height === height ? raw : await raw.resize(width, height);
      for (let i = 0; i < target.length; i++) if (mask.data[i * mask.channels] > 127) target[i] = 1;
    }
  } catch (error) {
    // Without scene labels the furniture is still locked; the model then also paints the ground.
    console.error('Scene segmentation failed; keeping only the furniture.', error);
  }

  const keep = buildKeep(width, height, furniture, ground, segFurniture, keepGround);
  const isFurniture = (i: number) => furniture[i] >= 128 || !!segFurniture[i];
  const labelled = new Uint8Array(width * height);
  for (let i = 0; i < labelled.length; i++) if (keep[i] && !isFurniture(i)) labelled[i] = 1;
  // Everything below where the lawn ends counts as ground (except furniture): a shadow or worn patch the
  // labels missed must not become a patch of new garden in the middle of the lawn.
  const groundOnly = keepGround ? solidGround(labelled, width, height) : new Uint8Array(width * height);
  let groundCount = 0;
  for (let i = 0; i < groundOnly.length; i++) {
    if (groundOnly[i] && isFurniture(i)) groundOnly[i] = 0;
    if (groundOnly[i]) { keep[i] = 255; groundCount++; }
  }
  return { width, height, keep, ground: groundOnly, furniture, groundShare: groundCount / groundOnly.length,
    groundReach: groundReach(groundOnly, width, height), frame, image };
}

/** The real photo with everything the model may change blanked to flat grey. */
export function makeFillSource(analysis: PhotoAnalysis) {
  const { image } = analysis;
  const scale = Math.min(1, SEND_SIZE / Math.max(image.naturalWidth, image.naturalHeight));
  const width = Math.round(image.naturalWidth * scale);
  const height = Math.round(image.naturalHeight * scale);
  const out = canvasContext(width, height);
  out.context.drawImage(image, 0, 0, width, height);
  const grey = canvasContext(width, height);
  grey.context.fillStyle = '#808080';
  grey.context.fillRect(0, 0, width, height);
  grey.context.globalCompositeOperation = 'destination-in';
  grey.context.drawImage(maskCanvas(analysis.width, analysis.height, analysis.keep, true), 0, 0, width, height);
  out.context.drawImage(grey.canvas, 0, 0);
  return out.canvas.toDataURL('image/jpeg', 0.95);
}

/**
 * Black and white mask for Nano Banana's masked edit, `width` pixels wide with the photo's proportions.
 * paint 'background': white everywhere but the furniture. The furniture is pulled in by a pixel or two so
 *   the new ground runs right up to it (the real furniture goes back on top afterwards).
 * paint 'furniture': white on the furniture, grown by a few pixels so its edges are relit too.
 */
export function makeEditMask(analysis: PhotoAnalysis, paint: 'background' | 'furniture', width?: number) {
  const { image, frame } = analysis;
  const w = Math.round(width ?? Math.min(image.naturalWidth, SEND_SIZE * image.naturalWidth / Math.max(image.naturalWidth, image.naturalHeight)));
  const h = Math.max(1, Math.round(w * image.naturalHeight / image.naturalWidth));
  const layer = canvasContext(w, h);
  const fs = w / frame.width;
  layer.context.drawImage(frame.canvas, frame.left * fs, frame.top * fs, frame.canvas.width * fs, frame.canvas.height * fs);
  const alpha = layer.context.getImageData(0, 0, w, h).data;
  let furniture = new Uint8Array(w * h);
  for (let i = 0; i < furniture.length; i++) furniture[i] = alpha[i * 4 + 3] > 127 ? 1 : 0;
  const step = Math.max(1, Math.round(w / 1000));
  furniture = growMask(furniture, w, h, paint === 'background' ? -step : 3 * step);
  const out = canvasContext(w, h);
  const pixels = out.context.createImageData(w, h);
  for (let i = 0; i < furniture.length; i++) {
    const white = paint === 'background' ? !furniture[i] : !!furniture[i];
    const v = white ? 255 : 0;
    pixels.data[i * 4] = v; pixels.data[i * 4 + 1] = v; pixels.data[i * 4 + 2] = v; pixels.data[i * 4 + 3] = 255;
  }
  out.context.putImageData(pixels, 0, 0);
  return out.canvas.toDataURL('image/png');
}

/** A work-size 0/1 (or 0/255) mask scaled to w x h and thresholded. */
function scaledMask(analysis: PhotoAnalysis, values: Uint8Array, w: number, h: number) {
  const scaled = canvasContext(w, h);
  const full = values.some(v => v > 1) ? values : values.map(v => (v ? 255 : 0));
  scaled.context.drawImage(maskCanvas(analysis.width, analysis.height, full), 0, 0, w, h);
  const alpha = scaled.context.getImageData(0, 0, w, h).data;
  const out = new Uint8Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = alpha[i * 4 + 3] >= 128 ? 1 : 0;
  return out;
}

function maskPng(white: Uint8Array, w: number, h: number) {
  const out = canvasContext(w, h);
  const pixels = out.context.createImageData(w, h);
  for (let i = 0; i < white.length; i++) {
    const v = white[i] ? 255 : 0;
    pixels.data[i * 4] = v; pixels.data[i * 4 + 1] = v; pixels.data[i * 4 + 2] = v; pixels.data[i * 4 + 3] = 255;
  }
  out.context.putImageData(pixels, 0, 0);
  return out.canvas.toDataURL('image/png');
}

/**
 * Masks that keep the photo's own camera. The real ground fixes where the camera is: how far the lawn runs
 * up the frame, and how it recedes, are this camera's height and tilt. So the ground's outline is never
 * left to the model:
 * 'garden': white beyond the real ground (where the new garden goes), black on the ground and furniture.
 * 'lawn':   white on the real ground (to be refreshed inside its own outline), black everywhere else.
 * Both reach a pixel or two into the furniture's edge, which is replaced by the real furniture afterwards.
 */
export function makeRegionMask(analysis: PhotoAnalysis, region: 'garden' | 'lawn', width?: number) {
  const { image } = analysis;
  const w = Math.round(width ?? Math.min(image.naturalWidth, SEND_SIZE * image.naturalWidth / Math.max(image.naturalWidth, image.naturalHeight)));
  const h = Math.max(1, Math.round(w * image.naturalHeight / image.naturalWidth));
  const step = Math.max(1, Math.round(w / 1000));
  const furniture = furnitureAt(analysis, w, h);
  const inner = growMask(furniture, w, h, -step);
  const furnitureEdge = furniture.map((v, i) => (v && !inner[i] ? 1 : 0));
  let white: Uint8Array;
  if (region === 'garden') {
    const keep = scaledMask(analysis, analysis.keep, w, h);
    white = growMask(keep, w, h, -step).map(v => (v ? 0 : 1));
  } else {
    const ground = scaledMask(analysis, analysis.ground, w, h);
    const nearGround = growMask(ground, w, h, step);
    white = ground.map((v, i) => (v || (furnitureEdge[i] && nearGround[i]) ? 1 : 0));
  }
  return maskPng(white, w, h);
}

function furnitureAt(analysis: PhotoAnalysis, w: number, h: number) {
  const { frame } = analysis;
  const layer = canvasContext(w, h);
  const fs = w / frame.width;
  layer.context.drawImage(frame.canvas, frame.left * fs, frame.top * fs, frame.canvas.width * fs, frame.canvas.height * fs);
  const alpha = layer.context.getImageData(0, 0, w, h).data;
  const furniture = new Uint8Array(w * h);
  for (let i = 0; i < furniture.length; i++) furniture[i] = alpha[i * 4 + 3] > 127 ? 1 : 0;
  return furniture;
}

/** Border added around a photo whose furniture is cut off, as a share of its size on each side. */
export const PAD = 0.15;

/** True when the furniture touches the edge of the photo (it is cut off by the frame). */
export function furnitureTouchesEdge(analysis: PhotoAnalysis) {
  const { frame } = analysis;
  const m = 2;
  return frame.left <= m || frame.top <= m ||
    frame.left + frame.canvas.width >= frame.width - m || frame.top + frame.canvas.height >= frame.height - m;
}

/**
 * The photo in the middle of a frame PAD larger on every side. The band around it continues the photo:
 * its edges mirrored outward and heavily blurred, blending into the photo with no hard line, so it reads
 * as out-of-focus surroundings rather than a border. (A flat grey border was drawn back by GPT Image as a
 * dark frame round the picture.)
 */
export function padPhoto(analysis: PhotoAnalysis, pad = PAD) {
  const { image } = analysis;
  const k = Math.min(1, SEND_SIZE / (Math.max(image.naturalWidth, image.naturalHeight) * (1 + 2 * pad)));
  const w = Math.round(image.naturalWidth * k);
  const h = Math.round(image.naturalHeight * k);
  const W = Math.round(w * (1 + 2 * pad));
  const H = Math.round(h * (1 + 2 * pad));
  const x0 = Math.round((W - w) / 2);
  const y0 = Math.round((H - h) / 2);

  // The photo with mirrored copies on every side and corner.
  const mirrored = canvasContext(W, H);
  for (const fx of [-1, 0, 1]) {
    for (const fy of [-1, 0, 1]) {
      mirrored.context.save();
      mirrored.context.translate(x0 + fx * w + (fx ? w / 2 : 0), y0 + fy * h + (fy ? h / 2 : 0));
      mirrored.context.scale(fx ? -1 : 1, fy ? -1 : 1);
      mirrored.context.drawImage(image, fx ? -w / 2 : 0, fy ? -h / 2 : 0, w, h);
      mirrored.context.restore();
    }
  }
  // Blur it by shrinking and enlarging (works in every browser).
  const tiny = canvasContext(24, Math.max(1, Math.round(24 * H / W)));
  tiny.context.imageSmoothingQuality = 'high';
  tiny.context.drawImage(mirrored.canvas, 0, 0, tiny.canvas.width, tiny.canvas.height);
  const out = canvasContext(W, H);
  out.context.imageSmoothingQuality = 'high';
  out.context.drawImage(tiny.canvas, 0, 0, W, H);

  // The sharp photo on top, its outer edge faded into the blur.
  const sharp = canvasContext(w, h);
  sharp.context.drawImage(image, 0, 0, w, h);
  const f = Math.max(4, Math.round(w * 0.025));
  sharp.context.globalCompositeOperation = 'destination-in';
  const fades: [number, number, number, number][] = [[0, 0, f, 0], [w, 0, w - f, 0], [0, 0, 0, f], [0, h, 0, h - f]];
  for (const [ax, ay, bx, by] of fades) {
    const g = sharp.context.createLinearGradient(ax, ay, bx, by);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, 'rgba(0,0,0,1)');
    sharp.context.fillStyle = g;
    sharp.context.fillRect(0, 0, w, h);
  }
  out.context.drawImage(sharp.canvas, x0, y0);
  return out.canvas.toDataURL('image/jpeg', 0.95);
}

/** The top `fraction` of an image (the garden above the furniture), at most `maxWidth` wide, as a JPEG. */
export async function cropTopStrip(url: string, fraction: number, maxWidth: number) {
  const image = await loadImage(url);
  const sh = Math.max(1, Math.round(image.naturalHeight * fraction));
  const k = Math.min(1, maxWidth / image.naturalWidth);
  const out = canvasContext(Math.round(image.naturalWidth * k), Math.max(1, Math.round(sh * k)));
  out.context.drawImage(image, 0, 0, image.naturalWidth, sh, 0, 0, out.canvas.width, out.canvas.height);
  return out.canvas.toDataURL('image/jpeg', 0.95);
}

/** Crops the border added by padPhoto off the model's result, at full resolution. */
export async function cropPadded(url: string, pad = PAD) {
  const image = await loadImage(url);
  const w = image.naturalWidth / (1 + 2 * pad);
  const h = image.naturalHeight / (1 + 2 * pad);
  // Whole pixels, copied one to one: a crop, never a resample.
  const cw = Math.round(w);
  const ch = Math.round(h);
  const out = canvasContext(cw, ch);
  out.context.drawImage(image, Math.round((image.naturalWidth - cw) / 2), Math.round((image.naturalHeight - ch) / 2), cw, ch, 0, 0, cw, ch);
  return out.canvas.toDataURL('image/jpeg', 0.97);
}

/** The real furniture (stage 1 cutout) on a lined-up background, at the background's size. For the relight pass. */
export async function compositeFurniture(analysis: PhotoAnalysis, backgroundUrl: string) {
  const background = await loadImage(backgroundUrl);
  const { frame } = analysis;
  const width = background.naturalWidth;
  const height = background.naturalHeight;
  const out = canvasContext(width, height);
  out.context.drawImage(background, 0, 0);
  const fs = width / frame.width;
  out.context.drawImage(frame.canvas, frame.left * fs, frame.top * fs, frame.canvas.width * fs, frame.canvas.height * fs);
  return { dataUrl: out.canvas.toDataURL('image/jpeg', 0.95), width };
}

function greyscale(source: CanvasImageSource, sw: number, sh: number, width: number, height: number) {
  const { context } = canvasContext(width, height);
  const cover = Math.max(width / sw, height / sh);
  context.drawImage(source, (width - sw * cover) / 2, (height - sh * cover) / 2, sw * cover, sh * cover);
  const data = context.getImageData(0, 0, width, height).data;
  const out = new Float32Array(width * height);
  for (let i = 0; i < out.length; i++) out[i] = 0.3 * data[i * 4] + 0.59 * data[i * 4 + 1] + 0.11 * data[i * 4 + 2];
  return out;
}

/**
 * How well the model's result lines up with the real photo over the kept area (furniture, plus ground
 * when kept). Below ALIGNMENT_THRESHOLD the model has moved, re-framed or re-angled the photo.
 */
export async function alignmentScore(analysis: PhotoAnalysis, generatedUrl: string) {
  const generated = await loadImage(generatedUrl);
  return scoreAgainst(analysis, generated);
}

function scoreAgainst(analysis: PhotoAnalysis, generated: HTMLImageElement) {
  const { image } = analysis;
  const checkWidth = 160;
  const checkHeight = Math.max(1, Math.round(checkWidth * image.naturalHeight / image.naturalWidth));
  const keepSmall = canvasContext(checkWidth, checkHeight);
  keepSmall.context.drawImage(maskCanvas(analysis.width, analysis.height, analysis.keep), 0, 0, checkWidth, checkHeight);
  const keepData = keepSmall.context.getImageData(0, 0, checkWidth, checkHeight).data;
  const inKeep = new Uint8Array(checkWidth * checkHeight);
  for (let i = 0; i < inKeep.length; i++) inKeep[i] = keepData[i * 4 + 3] > 230 ? 1 : 0;
  return correlation(
    greyscale(image, image.naturalWidth, image.naturalHeight, checkWidth, checkHeight),
    greyscale(generated, generated.naturalWidth, generated.naturalHeight, checkWidth, checkHeight),
    inKeep,
  );
}

/** Puts the real ground and furniture back over the model's result ("keep the real ground" mode). */
export async function compositeLocked(analysis: PhotoAnalysis, generatedUrl: string, keepGround: boolean, withFurniture = true) {
  const generated = await loadImage(generatedUrl);
  const { image, frame } = analysis;
  const originalLong = Math.max(image.naturalWidth, image.naturalHeight);
  const target = Math.min(4096, Math.max(originalLong, Math.max(generated.naturalWidth, generated.naturalHeight)));
  const k = target / originalLong;
  const width = Math.round(image.naturalWidth * k);
  const height = Math.round(image.naturalHeight * k);
  const score = scoreAgainst(analysis, generated);

  const out = canvasContext(width, height);
  const cover = Math.max(width / generated.naturalWidth, height / generated.naturalHeight);
  out.context.drawImage(generated, (width - generated.naturalWidth * cover) / 2, (height - generated.naturalHeight * cover) / 2,
    generated.naturalWidth * cover, generated.naturalHeight * cover);

  // Real ground (when kept), with a slightly softened edge where it meets the new background.
  if (keepGround) {
    const soft = canvasContext(width, height);
    soft.context.filter = `blur(${Math.max(1.5, width * 0.0018).toFixed(1)}px)`;
    soft.context.drawImage(maskCanvas(analysis.width, analysis.height, analysis.keep), 0, 0, width, height);
    soft.context.filter = 'none';
    const layer = canvasContext(width, height);
    layer.context.drawImage(image, 0, 0, width, height);
    layer.context.globalCompositeOperation = 'destination-in';
    layer.context.drawImage(soft.canvas, 0, 0);
    out.context.drawImage(layer.canvas, 0, 0);
  }

  // Furniture last, from the full-resolution cutout, for crisp edges. The staged pipeline adds it itself.
  if (withFurniture) {
    const fs = width / frame.width;
    out.context.drawImage(frame.canvas, frame.left * fs, frame.top * fs, frame.canvas.width * fs, frame.canvas.height * fs);
  }

  return { dataUrl: out.canvas.toDataURL('image/jpeg', 0.95), score, aligned: score >= ALIGNMENT_THRESHOLD };
}

/**
 * Finds how Nano Banana zoomed or shifted its image relative to the photo (over the furniture), and
 * returns its image redrawn so it lines up with the photo exactly, at output size. The photo's crop is
 * kept: anything the model added beyond the original frame falls outside again.
 */
export async function measureModel(analysis: PhotoAnalysis, generatedUrl: string) {
  return (await alignModel(analysis, generatedUrl, true)).alignment;
}

/**
 * Lines the model's image up with the photo. With measureOnly, it only measures (the image is used as it is,
 * so nothing is resampled or re-saved); otherwise it also redraws the image through the inverse transform.
 */
export async function alignModel(analysis: PhotoAnalysis, generatedUrl: string, measureOnly = false) {
  const generated = await loadImage(generatedUrl);
  const { image } = analysis;
  const aspect = image.naturalHeight / image.naturalWidth;

  const greyAt = (source: CanvasImageSource, sw: number, sh: number, width: number, cover: boolean) => {
    const height = Math.max(1, Math.round(width * aspect));
    const { context } = canvasContext(width, height);
    if (cover) {
      const k = Math.max(width / sw, height / sh);
      context.drawImage(source, (width - sw * k) / 2, (height - sh * k) / 2, sw * k, sh * k);
    } else {
      context.drawImage(source, 0, 0, width, height);
    }
    const data = context.getImageData(0, 0, width, height).data;
    const grey = new Float32Array(width * height);
    for (let i = 0; i < grey.length; i++) grey[i] = 0.3 * data[i * 4] + 0.59 * data[i * 4 + 1] + 0.11 * data[i * 4 + 2];
    return { grey, height };
  };

  const levels: Level[] = [64, 128, 256].map(width => {
    const photo = greyAt(image, image.naturalWidth, image.naturalHeight, width, false);
    const model = greyAt(generated, generated.naturalWidth, generated.naturalHeight, width, true);
    const height = photo.height;
    // Furniture mask at this size, pulled in by a pixel at the finer levels. The background is replaced, so
    // pixels on the outline (whose edge strength depends on what is behind) say little about the furniture.
    const mask = canvasContext(width, height);
    mask.context.drawImage(maskCanvas(analysis.width, analysis.height, analysis.furniture), 0, 0, width, height);
    const alpha = mask.context.getImageData(0, 0, width, height).data;
    let inside = new Uint8Array(width * height);
    for (let i = 0; i < inside.length; i++) inside[i] = alpha[i * 4 + 3] >= 100 ? 1 : 0;
    if (width >= 128) {
      const inner = growMask(inside, width, height, -1);
      // Thin furniture: keep the full mask rather than too few points to compare.
      if (inner.reduce((a, b) => a + b, 0) >= 0.35 * inside.reduce((a, b) => a + b, 0)) inside = inner;
    }
    const points: number[] = [];
    for (let i = 0; i < inside.length; i++) if (inside[i]) points.push(i);
    return {
      width, height,
      photo: edgeStrength(photo.grey, width, height),
      model: edgeStrength(model.grey, width, height),
      points: Int32Array.from(points),
    };
  });
  const alignment = findAlignment(levels);
  if (measureOnly) return { url: generatedUrl, alignment, adjusted: false, width: generated.naturalWidth };

  // Redraw the model's image through the inverse of the measured zoom and shift, at output size.
  const originalLong = Math.max(image.naturalWidth, image.naturalHeight);
  const target = Math.min(4096, Math.max(originalLong, generated.naturalWidth, generated.naturalHeight));
  const width = Math.round(image.naturalWidth * target / originalLong);
  const height = Math.round(image.naturalHeight * target / originalLong);
  const frame = canvasContext(width, height);
  const k = Math.max(width / generated.naturalWidth, height / generated.naturalHeight);
  frame.context.drawImage(generated, (width - generated.naturalWidth * k) / 2, (height - generated.naturalHeight * k) / 2,
    generated.naturalWidth * k, generated.naturalHeight * k);
  const identity = Math.abs(alignment.scale - 1) < 0.004 && Math.abs(alignment.shiftX) < 0.002 && Math.abs(alignment.shiftY) < 0.002;
  if (identity) return { url: frame.canvas.toDataURL('image/jpeg', 0.95), alignment, adjusted: false, width };

  const out = canvasContext(width, height);
  // Underlay for any strip the shift leaves uncovered at the edges.
  out.context.filter = 'blur(12px)';
  out.context.drawImage(frame.canvas, 0, 0);
  out.context.filter = 'none';
  const cx = width / 2, cy = height / 2;
  const tx = alignment.shiftX * width, ty = alignment.shiftY * width;
  out.context.drawImage(frame.canvas,
    (-cx - tx) / alignment.scale + cx, (-cy - ty) / alignment.scale + cy,
    width / alignment.scale, height / alignment.scale);
  return { url: out.canvas.toDataURL('image/jpeg', 0.95), alignment, adjusted: true, width };
}
