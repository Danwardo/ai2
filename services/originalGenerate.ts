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

export const IMAGE_SIZES: Record<string, string> = { turbo: '1K', studio: '2K', ultra: '4K' };
export const ASPECT_RATIOS = ['1:1', '3:2', '2:3', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9'];

/** True when the error says the model itself is unavailable (try the next one), not that the request failed. */
export function isModelUnavailable(err: unknown) {
  const e = err as { status?: number; message?: string };
  return e?.status === 404 ||
    (e?.status === 400 && /model.*(unavailable|not found|not supported|deprecated|retired)/i.test(e.message || ''));
}

/**
 * The request for one photo, without sending it: the models to try in order, the parts, the system
 * instruction and the image settings. The server (with the SDK) and the WordPress plugin (through its
 * proxy) both send exactly this, so the two can never drift apart.
 */
export function originalRequest(request: OriginalRequest) {
  const { engine, description, imageSize, aspectRatio, reference, furniture } = request;
  const inputs = [furniture?.source, furniture?.refreshGround ? furniture.sceneImage : undefined, reference?.source]
    .filter((x): x is string => typeof x === 'string');
  // A masked edit sends text and images interleaved, in the order the mask pattern needs.
  const masked = furniture?.mask ? maskedParts(description, furniture) : null;
  const { text, systemInstruction } = masked ? { text: '', systemInstruction: undefined } : originalBrief(description, reference, furniture);
  const parts: ({ inlineData: { data: string; mimeType: string } } | { text: string })[] = masked
    ? masked.map(part => 'image' in part ? { inlineData: parseDataUrl(part.image) } : { text: part.text })
    : [...inputs.map(x => ({ inlineData: parseDataUrl(x) })), { text }];
  // Fall back down the list only when a model is unavailable, never on other errors.
  const models = engine === 'hybrid' ? [FAST_IMAGE_MODEL] : [...PRO_IMAGE_MODELS, FAST_IMAGE_MODEL];
  return { models, parts, systemInstruction, imageConfig: { aspectRatio, imageSize } };
}

/** The same request in the Gemini REST format (used by the WordPress plugin's proxy). */
export function restBody(parts: unknown[], systemInstruction?: string, generationConfig?: Record<string, unknown>) {
  return {
    contents: [{ role: 'user', parts }],
    ...(systemInstruction ? { systemInstruction: { parts: [{ text: systemInstruction }] } } : {}),
    ...(generationConfig ? { generationConfig } : {}),
  };
}

/**
 * One request per photo. Image 1 is always the real product photo, image 2 (when present) is the
 * approved scene. Shared by the server and scripts/batch-test.ts so tests run exactly what the app runs.
 */
export async function generateOriginal(client: GoogleGenAI, request: OriginalRequest) {
  const { models, parts, systemInstruction, imageConfig } = originalRequest(request);
  for (let i = 0; ; i++) {
    const model = models[i];
    try {
      const image = finalImage(await client.models.generateContent({
        model, contents: { parts }, config: { systemInstruction, imageConfig },
      }));
      return { model, image };
    } catch (err) {
      if (!isModelUnavailable(err) || i === models.length - 1) throw err;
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

/** describeScene's request in the Gemini REST format. */
export function describeSceneBody(image: string) {
  return restBody([{ inlineData: parseDataUrl(image) }, { text: 'Describe this place.' }], sceneDescriptionInstruction);
}
