import type { GoogleGenAI } from '@google/genai';
import type { FurnitureInsertion } from '../types.ts';
import { originalBrief, maskedParts } from './originalEngine.ts';
import { finalImage } from './modelResponse.ts';
import { sceneDescriptionInstruction } from './originalEngine.ts';

// Nano Banana Pro is the model the February app was built on: GA id first, then the preview id.
export const PRO_IMAGE_MODELS = ['gemini-3-pro-image', 'gemini-3-pro-image-preview'];
export const FAST_IMAGE_MODEL = 'gemini-nano-banana-2.1';

export interface OriginalRequest {
  engine: 'original' | 'hybrid';
  description: string;
  imageSize: string;
  aspectRatio: string;
  reference?: { source: string; viewpoint: string; inspiration?: boolean; instructions?: string };
  furniture?: FurnitureInsertion;
}

export function parseDataUrl(dataUrl: string): { data: string; mimeType: string } {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) return { data: dataUrl, mimeType: 'image/png' };
  const mimeMatch = dataUrl.slice(0, commaIdx).match(/^data:([^;]+)/);
  return { data: dataUrl.slice(commaIdx + 1), mimeType: mimeMatch?.[1] || 'image/png' };
}

/**
 * One request per photo. Image 1 is always the real product photo, image 2 (when present) is the
 * approved scene. Shared by the server and scripts/batch-test.ts so tests run exactly what the app runs.
 */
export async function generateOriginal(client: GoogleGenAI, request: OriginalRequest) {
  const { engine, description, imageSize, aspectRatio, reference, furniture } = request;
  const inputs = [furniture?.source, furniture?.refreshGround ? furniture.sceneImage : undefined, reference?.source]
    .filter((x): x is string => typeof x === 'string');
  // A masked edit sends text and images interleaved, in the order the mask pattern needs.
  const masked = furniture?.mask ? maskedParts(description, furniture) : null;
  const { text, systemInstruction } = masked ? { text: '', systemInstruction: undefined } : originalBrief(description, reference, furniture);
  const parts = masked
    ? masked.map(part => 'image' in part ? { inlineData: parseDataUrl(part.image) } : { text: part.text })
    : [...inputs.map(x => ({ inlineData: parseDataUrl(x) })), { text }];
  const generate = (model: string) => client.models.generateContent({
    model,
    contents: { parts },
    config: { systemInstruction, imageConfig: { aspectRatio, imageSize } },
  });
  // Fall back down the list only when a model is unavailable, never on other errors.
  const models = engine === 'hybrid' ? [FAST_IMAGE_MODEL] : [...PRO_IMAGE_MODELS, FAST_IMAGE_MODEL];
  for (let i = 0; ; i++) {
    const model = models[i];
    try {
      const image = finalImage(await generate(model));
      return { model, image };
    } catch (err) {
      const e = err as { status?: number; message?: string };
      const unavailable = e.status === 404 ||
        (e.status === 400 && /model.*(unavailable|not found|not supported|deprecated|retired)/i.test(e.message || ''));
      if (!unavailable || i === models.length - 1) throw err;
    }
  }
}

export const TEXT_MODEL = 'gemini-4-hydrogen';

/** Written description of the first finished photo's location, shared by the rest of the batch. */
export async function describeScene(client: GoogleGenAI, image: string) {
  const result = await client.models.generateContent({
    model: TEXT_MODEL,
    contents: [{ inlineData: parseDataUrl(image) }, 'Describe this place.'],
    config: { systemInstruction: sceneDescriptionInstruction },
  });
  return (result.text || '').trim();
}
