/*
 * Renders the stages for one photo, in the browser, from what has already been generated. Changing a
 * setting re-runs this without another call to Nano Banana.
 *
 *   1 Cutout          the real furniture, exactly as photographed
 *   2 Background      Nano Banana's version of the photo: new garden, recreated ground, shadows
 *   3 Colour cast     the real furniture on the background, taking on the light of the relight pass
 *   4 Edges/shadows   old-background fringe removed, outline softened, optional extra contact shadows
 *   5 Batch colour    exposure, cast and saturation matched to the reference photo of the batch
 */
import type { PhotoAnalysis } from './lockedComposite';
import { addFurnitureContactShadows } from './furnitureCompositor';
import { transferLight, cleanEdges, gradeStats, gradeParams, applyGrade, type GradeStats, type StageSettings } from './colourLogic';

export interface StageImages {
  cutoutUrl: string;
  colourUrl: string;
  edgesUrl: string;
  finalUrl: string;
  /** Exposure, cast and saturation after stage 4, used when this photo is the batch reference. */
  stats: GradeStats;
  cutoutBox: { left: number; top: number; width: number; height: number };
}

function canvasContext(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, width);
  canvas.height = Math.max(1, height);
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

function drawCover(context: CanvasRenderingContext2D, image: HTMLImageElement, width: number, height: number, offsetX = 0, offsetY = 0) {
  const cover = Math.max(width / image.naturalWidth, height / image.naturalHeight);
  context.drawImage(image,
    (width - image.naturalWidth * cover) / 2 - offsetX, (height - image.naturalHeight * cover) / 2 - offsetY,
    image.naturalWidth * cover, image.naturalHeight * cover);
}

/**
 * Smooths an RGBA layer by scaling it down and back up. Works in every browser (canvas "filter" does not
 * in older Safari). Canvas scales with premultiplied alpha, so colours are averaged over the furniture
 * only and never pick up the transparent surroundings.
 */
function blurred(source: HTMLCanvasElement, radius: number) {
  const smallWidth = Math.max(1, Math.round(source.width / radius));
  const smallHeight = Math.max(1, Math.round(source.height / radius));
  let current: HTMLCanvasElement = source;
  // Halve in steps so every source pixel contributes, then make the final small step.
  while (current.width / 2 > smallWidth && current.height / 2 > smallHeight) {
    const half = canvasContext(Math.round(current.width / 2), Math.round(current.height / 2));
    half.context.drawImage(current, 0, 0, half.canvas.width, half.canvas.height);
    current = half.canvas;
  }
  const small = canvasContext(smallWidth, smallHeight);
  small.context.drawImage(current, 0, 0, smallWidth, smallHeight);
  const { canvas, context } = canvasContext(source.width, source.height);
  context.drawImage(small.canvas, 0, 0, source.width, source.height);
  return context.getImageData(0, 0, canvas.width, canvas.height).data;
}

const cutouts = new WeakMap<object, string>();

export async function renderStages(
  analysis: PhotoAnalysis,
  backgroundUrl: string,
  modelUrl: string,
  settings: StageSettings,
  grade: { reference: GradeStats; strength: number } | null,
  restoreFurniture = true,
): Promise<StageImages> {
  const { image, frame } = analysis;
  const [background, model] = await Promise.all([loadImage(backgroundUrl), loadImage(modelUrl)]);

  // With the real furniture put back, output at the photo's own size: enlarging it only made it soft next
  // to the model's detail. With the model's furniture, output at the generated image's size. Max 4096px.
  const originalLong = Math.max(image.naturalWidth, image.naturalHeight);
  const target = Math.min(4096, restoreFurniture ? originalLong : Math.max(originalLong, background.naturalWidth, background.naturalHeight));
  const k = target / originalLong;
  const width = Math.round(image.naturalWidth * k);
  const height = Math.round(image.naturalHeight * k);

  // Furniture placement in the output, from the full-resolution cutout.
  const fs = width / frame.width;
  const fx = Math.floor(frame.left * fs);
  const fy = Math.floor(frame.top * fs);
  const fw = Math.ceil(frame.canvas.width * fs) + 1;
  const fh = Math.ceil(frame.canvas.height * fs) + 1;
  const offX = frame.left * fs - fx;
  const offY = frame.top * fs - fy;

  // Stage 1: the real furniture.
  let cutoutUrl = cutouts.get(frame);
  if (!cutoutUrl) {
    cutoutUrl = frame.canvas.toDataURL('image/png');
    cutouts.set(frame, cutoutUrl);
  }

  const cutoutBox = {
    left: frame.left / frame.width, top: frame.top / frame.height,
    width: frame.canvas.width / frame.width, height: frame.canvas.height / frame.height,
  };

  // The model's own image, used as it is: no real furniture to put back, so stages 3 and 4 are the
  // background unchanged. It is not resized or re-saved; only the batch colour (stage 5), when it is on,
  // redraws it, at its own full size.
  if (!restoreFurniture) {
    const sample = canvasContext(256, Math.max(1, Math.round(256 * background.naturalHeight / background.naturalWidth)));
    sample.context.drawImage(background, 0, 0, sample.canvas.width, sample.canvas.height);
    const stats = gradeStats(sample.context.getImageData(0, 0, sample.canvas.width, sample.canvas.height).data);
    if (!grade || grade.strength <= 0) {
      return { cutoutUrl, colourUrl: backgroundUrl, edgesUrl: backgroundUrl, finalUrl: backgroundUrl, stats, cutoutBox };
    }
    const full = canvasContext(background.naturalWidth, background.naturalHeight);
    full.context.drawImage(background, 0, 0);
    const graded = gradeStage(full, background.naturalWidth, background.naturalHeight, backgroundUrl, grade);
    return { cutoutUrl, colourUrl: backgroundUrl, edgesUrl: backgroundUrl, finalUrl: graded.finalUrl, stats: graded.stats, cutoutBox };
  }

  // Stage 3: carry the model's light on its furniture over to the real furniture.
  const real = canvasContext(fw, fh);
  real.context.drawImage(frame.canvas, offX, offY, frame.canvas.width * fs, frame.canvas.height * fs);
  const modelLayer = canvasContext(fw, fh);
  drawCover(modelLayer.context, model, width, height, fx, fy);
  modelLayer.context.globalCompositeOperation = 'destination-in';
  modelLayer.context.drawImage(real.canvas, 0, 0);
  const radius = Math.max(3, width * 0.012);
  const blurReal = blurred(real.canvas, radius);
  const blurModel = blurred(modelLayer.canvas, radius);
  const furniture = real.context.getImageData(0, 0, fw, fh);
  transferLight(furniture.data, blurReal, blurModel, settings);

  const base = canvasContext(width, height);
  drawCover(base.context, background, width, height);

  const colourStage = canvasContext(width, height);
  colourStage.context.drawImage(base.canvas, 0, 0);
  const colourLayer = canvasContext(fw, fh);
  colourLayer.context.putImageData(furniture, 0, 0);
  colourStage.context.drawImage(colourLayer.canvas, fx, fy);
  const colourUrl = colourStage.canvas.toDataURL('image/jpeg', 0.95);

  // Stage 4: clean the edge, soften the outline, optional extra contact shadows.
  const edged = new ImageData(new Uint8ClampedArray(furniture.data), fw, fh);
  cleanEdges(edged.data, blurReal, settings.edgeTighten);
  const edgeLayer = canvasContext(fw, fh);
  edgeLayer.context.putImageData(edged, 0, 0);
  if (settings.edgeSoftness > 0) {
    const soft = canvasContext(fw, fh);
    soft.context.filter = `blur(${(settings.edgeSoftness * width / 2560).toFixed(2)}px)`;
    soft.context.drawImage(edgeLayer.canvas, 0, 0);
    edgeLayer.context.globalCompositeOperation = 'destination-in';
    edgeLayer.context.drawImage(soft.canvas, 0, 0);
    edgeLayer.context.globalCompositeOperation = 'source-over';
  }
  const edgesStage = canvasContext(width, height);
  edgesStage.context.drawImage(base.canvas, 0, 0);
  if (settings.contactShadow > 0) {
    const mask = frame.canvas.getContext('2d')?.getImageData(0, 0, frame.canvas.width, frame.canvas.height);
    if (mask) addFurnitureContactShadows(edgesStage.context, mask, frame.left * fs, frame.top * fs, fs, settings.contactShadow / 100);
  }
  edgesStage.context.drawImage(edgeLayer.canvas, fx, fy);
  const edgesUrl = edgesStage.canvas.toDataURL('image/jpeg', 0.95);

  const { finalUrl, stats } = gradeStage(edgesStage, width, height, edgesUrl, grade);
  return { cutoutUrl, colourUrl, edgesUrl, finalUrl, stats, cutoutBox };
}

/** Stage 5: match the batch reference. Measured on a small copy, applied at full size. */
function gradeStage(stage: ReturnType<typeof canvasContext>, width: number, height: number, url: string,
  grade: { reference: GradeStats; strength: number } | null) {
  const sample = canvasContext(256, Math.max(1, Math.round(256 * height / width)));
  sample.context.drawImage(stage.canvas, 0, 0, sample.canvas.width, sample.canvas.height);
  const stats = gradeStats(sample.context.getImageData(0, 0, sample.canvas.width, sample.canvas.height).data);
  let finalUrl = url;
  if (grade && grade.strength > 0) {
    const pixels = stage.context.getImageData(0, 0, width, height);
    applyGrade(pixels.data, stats, gradeParams(stats, grade.reference, grade.strength));
    stage.context.putImageData(pixels, 0, 0);
    finalUrl = stage.canvas.toDataURL('image/jpeg', 0.95);
  }
  return { finalUrl, stats };
}
