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

/** Points the in-browser model runtime at the bundled WebAssembly files. */
export function configureRuntime(env: { backends: { onnx?: { wasm?: { wasmPaths?: unknown; proxy?: boolean } } } }) {
  // The WordPress build loads the library from its CDN and keeps its defaults (runtime files from the same
  // CDN, on the main thread), so there is nothing bundled to point at.
  if (!runtimeModuleUrl) return;
  const wasm = env.backends.onnx?.wasm;
  if (wasm) {
    wasm.wasmPaths = {
      mjs: new URL(runtimeModuleUrl, window.location.href).href,
      wasm: new URL(runtimeWasmUrl, window.location.href).href,
    };
    wasm.proxy = true;
  }
}

async function loadSegmenter() {
  const { AutoModel, AutoProcessor, RawImage, env } = await import('@huggingface/transformers');
  configureRuntime(env);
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

function matchGardenLight(
  furniture: HTMLCanvasElement,
  scene: CanvasRenderingContext2D,
  x: number, y: number, width: number, height: number,
) {
  const sample = canvasContext(64, 48);
  sample.context.drawImage(scene.canvas, 0, 0, 64, 48);
  const { data } = sample.context.getImageData(0, 0, 64, 48);
  let warmth = 0, weight = 0;
  for (let i = 0; i < data.length; i += 4) {
    const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
    const brightness = (r + g + b) / 3;
    // Favor bright, near-neutral surfaces and highlights over saturated foliage.
    const influence = brightness > 120 && g < Math.max(r, b) * 1.12 ? brightness - 120 : 0;
    warmth += ((r - b) / Math.max(brightness, 1)) * influence;
    weight += influence;
  }
  const temperature = Math.max(-0.06, Math.min(0.10, (warmth / Math.max(weight, 1)) * 0.3));
  const ground = (fraction: number) => {
    const row = Math.min(scene.canvas.height - 1, Math.round(y + height + height * 0.025));
    const column = Math.min(scene.canvas.width - 1, Math.max(0, Math.round(x + width * fraction)));
    const patch = Math.max(1, Math.round(width * 0.025));
    const left = Math.max(0, column - patch);
    const top = Math.max(0, row - patch);
    const pixels = scene.getImageData(left, top,
      Math.min(scene.canvas.width - left, patch * 2),
      Math.min(scene.canvas.height - top, patch * 2)).data;
    let sum = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      sum += 0.21 * pixels[i] + 0.72 * pixels[i + 1] + 0.07 * pixels[i + 2];
    }
    return sum / (pixels.length / 4);
  };
  const leftLight = ground(0.2);
  const rightLight = ground(0.8);
  const exposure = (value: number) => Math.max(0.77, Math.min(1.02, 0.84 + (value - 100) * 0.0013));
  const leftGain = exposure(leftLight);
  const rightGain = exposure(rightLight);
  const layer = canvasContext(furniture.width, furniture.height);
  layer.context.drawImage(furniture, 0, 0);
  const pixels = layer.context.getImageData(0, 0, furniture.width, furniture.height);

  for (let row = 0; row < furniture.height; row++) {
    for (let column = 0; column < furniture.width; column++) {
      const i = (row * furniture.width + column) * 4;
      if (!pixels.data[i + 3]) continue;
      const gain = (leftGain + (rightGain - leftGain) * column / furniture.width) *
        (1 - 0.07 * row / furniture.height);
      pixels.data[i] *= gain * (1 + temperature);
      pixels.data[i + 1] *= gain;
      pixels.data[i + 2] *= gain * (1 - temperature);
    }
  }
  layer.context.putImageData(pixels, 0, 0);
  return { canvas: layer.canvas, pixels };
}

export function addFurnitureContactShadows(
  context: CanvasRenderingContext2D, mask: ImageData, left: number, top: number, scale: number, strength = 1,
) {
  const { width, height, data } = mask;
  const shadow = (x: number, y: number, radiusX: number, radiusY: number, opacity: number) => {
    context.save();
    context.translate(left + x * scale, top + y * scale);
    context.scale(Math.max(1, radiusX * scale), Math.max(1, radiusY * scale));
    const gradient = context.createRadialGradient(0, 0, 0, 0, 0, 1);
    gradient.addColorStop(0, `rgba(25, 22, 17, ${opacity})`);
    gradient.addColorStop(0.45, `rgba(25, 22, 17, ${opacity * 0.55})`);
    gradient.addColorStop(1, 'rgba(25, 22, 17, 0)');
    context.fillStyle = gradient;
    context.fillRect(-1, -1, 2, 2);
    context.restore();
  };

  // Find the lowest opaque support independently on each side of the source silhouette.
  const contacts: { x: number; y: number }[] = [];
  for (const side of [0, 1]) {
    const start = Math.floor(width * side / 2);
    const end = Math.floor(width * (side + 1) / 2);
    for (let y = height - 1; y >= Math.floor(height * 0.68); y--) {
      let run = 0;
      let found = false;
      for (let x = start; x < end; x++) {
        run = data[(y * width + x) * 4 + 3] >= 220 ? run + 1 : 0;
        if (run < Math.max(3, Math.round(width * 0.009))) continue;
        while (x + 1 < end && data[(y * width + x + 1) * 4 + 3] >= 220) {
          x++;
          run++;
        }
        contacts.push({ x: x - (run - 1) / 2, y });
        found = true;
        break;
      }
      if (found) break;
    }
  }
  if (contacts.length === 2 && contacts[1].x - contacts[0].x > width * 0.22) {
    const [a, b] = contacts;
    shadow((a.x + b.x) / 2, (a.y + b.y) / 2 - height * 0.017,
      (b.x - a.x) * 0.62, height * 0.065, 0.25 * strength);
  }
  for (const point of contacts) {
    shadow(point.x, point.y + height * 0.006, width * 0.051, height * 0.026, 0.59 * strength);
  }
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
  const x = foreground.left * scale;
  const y = foreground.top * scale;
  const furnitureWidth = foreground.canvas.width * scale;
  const furnitureHeight = foreground.canvas.height * scale;
  const relit = matchGardenLight(foreground.canvas, context, x, y, furnitureWidth, furnitureHeight);
  addFurnitureContactShadows(context, relit.pixels, x, y, scale);
  context.drawImage(relit.canvas, x, y, furnitureWidth, furnitureHeight);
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
