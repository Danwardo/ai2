/// <reference types="vite/client" />
import runtimeModuleUrl from '../node_modules/@huggingface/transformers/dist/ort-wasm-simd-threaded.jsep.mjs?url';
import runtimeWasmUrl from '../node_modules/@huggingface/transformers/dist/ort-wasm-simd-threaded.jsep.wasm?url';
import type { InsertionSettings } from '../types';

async function loadImage(url: string) {
  const image = new Image();
  image.src = url;
  await image.decode();
  return image;
}

function canvasContext(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('Image compositing is unavailable in this browser.');
  return { canvas, context };
}

async function loadSegmenter() {
  const { AutoModel, AutoProcessor, RawImage, env } = await import('@huggingface/transformers');
  const wasm = env.backends.onnx?.wasm;
  if (wasm) {
    wasm.wasmPaths = {
      mjs: new URL(runtimeModuleUrl, window.location.href).href,
      wasm: new URL(runtimeWasmUrl, window.location.href).href,
    };
    wasm.proxy = true;
  }
  const id = 'studioludens/birefnet-lite-512';
  const options = { dtype: 'fp32' as const, device: 'wasm' as const };
  const [model, processor] = await Promise.all([
    AutoModel.from_pretrained(id, options),
    AutoProcessor.from_pretrained(id),
  ]);
  return { model, processor, RawImage };
}

let segmenter: ReturnType<typeof loadSegmenter> | undefined;
const cutouts = new WeakMap<File, ReturnType<typeof extractFurniture>>();

async function extractFurniture(source: string, requireTransparency: boolean) {
  const image = await loadImage(source);
  // Preserve enough detail for 4K compositing without keeping oversized camera originals in memory.
  const ratio = Math.min(1, 4096 / Math.max(image.naturalWidth, image.naturalHeight));
  const width = Math.max(1, Math.round(image.naturalWidth * ratio));
  const height = Math.max(1, Math.round(image.naturalHeight * ratio));
  const { canvas, context } = canvasContext(width, height);
  context.drawImage(image, 0, 0, width, height);
  const pixels = context.getImageData(0, 0, width, height);
  const rgba = pixels.data;
  const hasTransparency = rgba.some((value, index) => index % 4 === 3 && value === 0);

  if (!hasTransparency) {
    if (requireTransparency) throw new Error('Upload a cutout PNG with a transparent background.');
    try {
      segmenter ??= loadSegmenter().catch(error => {
        segmenter = undefined;
        throw error;
      });
      const { model, processor, RawImage } = await segmenter;
      const input = await RawImage.fromCanvas(canvas);
      const { pixel_values } = await processor(input);
      const { output_image } = await model({ input_image: pixel_values });
      const mask = await RawImage.fromTensor(output_image[0].sigmoid().mul(255).to('uint8'))
        .resize(width, height);
      for (let index = 0; index < width * height; index++) {
        const alpha = mask.data[index * mask.channels];
        rgba[index * 4 + 3] = alpha < 20 ? 0 : alpha > 235 ? 255 : alpha;
      }
      context.putImageData(pixels, 0, 0);
    } catch (error) {
      console.error('Furniture cutout failed:', error);
      throw new Error('Automatic cutout failed. Retry or upload a transparent PNG cutout.');
    }
  }

  let left = width, right = -1, top = height, bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (rgba[(y * width + x) * 4 + 3] === 0) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  if (right < left) throw new Error('No furniture was detected. Upload a transparent PNG cutout.');

  const crop = canvasContext(right - left + 1, bottom - top + 1);
  crop.context.drawImage(canvas, left, top, crop.canvas.width, crop.canvas.height,
    0, 0, crop.canvas.width, crop.canvas.height);
  return { canvas: crop.canvas, left, top, width, height };
}

function getCutoutFrame(file: File, source: string, requireTransparency = false) {
  const existing = cutouts.get(file);
  if (existing) return existing;
  const pending = extractFurniture(source, requireTransparency).catch(error => {
    cutouts.delete(file);
    throw error;
  });
  cutouts.set(file, pending);
  return pending;
}

export async function getFurnitureCutout(file: File, source: string, requireTransparency = false) {
  return (await getCutoutFrame(file, source, requireTransparency)).canvas;
}

export async function composeInOriginalFrame(
  foreground: Awaited<ReturnType<typeof getCutoutFrame>>,
  backgroundSource: string,
) {
  const background = await loadImage(backgroundSource);
  const scale = Math.max(background.naturalWidth, background.naturalHeight) /
    Math.max(foreground.width, foreground.height);
  const width = Math.max(1, Math.round(foreground.width * scale));
  const height = Math.max(1, Math.round(foreground.height * scale));
  const { canvas, context } = canvasContext(width, height);
  context.imageSmoothingQuality = 'high';

  const cover = Math.max(width / background.naturalWidth, height / background.naturalHeight);
  const backgroundWidth = background.naturalWidth * cover;
  const backgroundHeight = background.naturalHeight * cover;
  context.drawImage(background, (width - backgroundWidth) / 2, (height - backgroundHeight) / 2,
    backgroundWidth, backgroundHeight);
  context.drawImage(foreground.canvas, foreground.left * scale, foreground.top * scale,
    foreground.canvas.width * scale, foreground.canvas.height * scale);
  return canvas.toDataURL('image/png');
}

export async function prepareOriginalFrame(file: File, originalUrl: string, override?: File) {
  if (!override) return getCutoutFrame(file, originalUrl);
  const [original, mask] = await Promise.all([loadImage(originalUrl), createImageBitmap(override)]);
  try {
    if (mask.width !== original.naturalWidth || mask.height !== original.naturalHeight) {
      throw new Error('The cutout PNG must use the same full image dimensions as the original photo.');
    }
  } finally {
    mask.close();
  }
  const url = URL.createObjectURL(override);
  try {
    const cutout = await getCutoutFrame(override, url, true);
    const { canvas, context } = canvasContext(cutout.canvas.width, cutout.canvas.height);
    const scale = Math.min(cutout.width / original.naturalWidth, cutout.height / original.naturalHeight);
    context.drawImage(original, -cutout.left, -cutout.top,
      original.naturalWidth * scale, original.naturalHeight * scale);
    context.globalCompositeOperation = 'destination-in';
    context.drawImage(cutout.canvas, 0, 0);
    return { ...cutout, canvas };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function composeFurniture(
  furniture: HTMLCanvasElement,
  sceneSource: string,
  settings: InsertionSettings
) {
  const scene = await loadImage(sceneSource);
  const width = scene.naturalWidth;
  const height = scene.naturalHeight;
  const { canvas, context } = canvasContext(width, height);
  context.drawImage(scene, 0, 0);

  const depth = { hero: 1.24, natural: 1, accent: 0.67 }[settings.scaleDepth];
  const position = { left: 0.3, center: 0.5, right: 0.7 };
  const anchor = settings.anchor === 'custom'
    ? settings.customPoint ?? { x: 50, y: 78 }
    : { x: position[settings.anchor] * 100, y: 78 + (depth - 1) * 18 };
  const scale = Math.min(width * 0.61 * depth / furniture.width,
    height * 0.55 * depth / furniture.height);
  const drawWidth = Math.round(furniture.width * scale);
  const drawHeight = Math.round(furniture.height * scale);
  const x = Math.round(Math.max(0, Math.min(width - drawWidth, width * anchor.x / 100 - drawWidth / 2)));
  const y = Math.round(Math.max(0, Math.min(height - drawHeight, height * anchor.y / 100 - drawHeight)));

  if (settings.lockGroundShadows && drawWidth > 1 && drawHeight > 1) {
    context.save();
    context.translate(x + drawWidth / 2, y + drawHeight - drawHeight * 0.015);
    context.scale(drawWidth * 0.5, drawHeight * 0.085);
    const shadow = context.createRadialGradient(0, 0, 0, 0, 0, 1);
    shadow.addColorStop(0, 'rgba(0, 0, 0, 0.32)');
    shadow.addColorStop(1, 'rgba(0, 0, 0, 0)');
    context.fillStyle = shadow;
    context.fillRect(-1, -1, 2, 2);
    context.restore();
  }
  context.imageSmoothingQuality = 'high';
  context.drawImage(furniture, x, y, Math.max(1, drawWidth), Math.max(1, drawHeight));
  return canvas.toDataURL('image/png');
}
