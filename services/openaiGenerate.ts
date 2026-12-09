/*
 * GPT Image 2.5 Sunburst (OpenAI), for the whole-photo edit. Called from the server only: the key comes
 * from the OPENAI_API_KEY secret and never reaches the browser. Uses fetch, so no extra package.
 *
 * The prompt is the same brief Nano Banana gets (originalBrief), so the two can be compared fairly.
 * Masked edits are not offered here: GPT Image's masks are guidance only and need a different format.
 */
import type { FurnitureInsertion } from '../types.ts';
import { originalBrief } from './originalEngine.ts';

export const OPENAI_IMAGE_MODEL = 'gpt-image-2.5-sunburst';
/** Models and detail levels the app offers; anything else sent from the browser is ignored. */
export const OPENAI_MODELS = ['gpt-image-2.5-sunburst', 'gpt-image-2.6-sunburst'];
export const OPENAI_QUALITIES = ['high', 'xhigh', 'max'];

// GPT Image follows the brief closely but drifts towards a clean, retouched look unless realism is
// asked for in so many words (OpenAI's prompting guide: ask for a real photograph, no heavy retouching).
const REALISM = 'The result must look like an unretouched photograph from a real camera: real grass with natural, slightly uneven blades and the odd imperfection, real plants, flowers, stone and brick with fine natural detail and texture, and true-to-life colour. No illustration, painterly, CGI or HDR look, no glow, no heavy retouching. Change only the surroundings, the ground and the light; do not change anything else.';
const ENDPOINT = 'https://api.openai.com/v1/images/edits';

type ImageSize = '1K' | '2K' | '4K';

// OpenAI calls sizes above 2560x1440 experimental. At 3520x2336 (2.6's Master size) the results came back
// soft and over-sharpened, like an enlargement, so GPT stays within the standard box: Studio and Master
// both give its largest standard size.
const BOX: Record<ImageSize, [number, number]> = { '1K': [1536, 1024], '2K': [2560, 1440], '4K': [2560, 1440] };
const QUALITY: Record<ImageSize, string> = { '1K': 'medium', '2K': 'high', '4K': 'xhigh' };

/** WIDTHxHEIGHT for an aspect ratio such as '3:2': both sides divisible by 16, inside the standard box. */
export function openAiSize(aspectRatio: string, imageSize: ImageSize) {
  const [a, b] = aspectRatio.split(':').map(Number);
  const ratio = Math.min(3, Math.max(1 / 3, a > 0 && b > 0 ? a / b : 1));
  const [long, short] = BOX[imageSize];
  const [boxW, boxH] = ratio >= 1 ? [long, short] : [short, long];
  const width = Math.floor(Math.min(boxW, boxH * ratio) / 16) * 16;
  const height = Math.floor(Math.min(boxH, width / ratio) / 16) * 16;
  return `${width}x${height}`;
}

export class OpenAIImageError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export interface OpenAIRequest {
  description: string;
  imageSize: ImageSize;
  aspectRatio: string;
  furniture?: FurnitureInsertion;
  reference?: { source: string; viewpoint: string; inspiration?: boolean; instructions?: string };
  /** From the app's GPT settings; checked against OPENAI_MODELS and OPENAI_QUALITIES. */
  options?: { model?: string; quality?: string };
}

/** The JSON body for the edit request: the photo first, then the scene photo or reference, if any. */
export function openAiBody({ description, imageSize, aspectRatio, furniture, reference, options }: OpenAIRequest) {
  if (furniture?.mask) {
    throw new OpenAIImageError('GPT Image works on the whole photo here. Under Ground and camera, choose "Edit the whole photo in one go".', 400);
  }
  const { text, systemInstruction } = originalBrief(description, reference, furniture);
  const images = [furniture?.source, furniture?.refreshGround ? furniture.sceneImage : undefined, reference?.source]
    .filter((x): x is string => typeof x === 'string');
  if (!images.length) throw new OpenAIImageError('A photograph is required.', 400);
  const model = options?.model && OPENAI_MODELS.includes(options.model) ? options.model : OPENAI_IMAGE_MODEL;
  const quality = options?.quality && OPENAI_QUALITIES.includes(options.quality) ? options.quality : QUALITY[imageSize];
  return {
    model,
    prompt: [systemInstruction, text, REALISM].filter(Boolean).join('\n\n'),
    images: images.map(image_url => ({ image_url })),
    size: openAiSize(aspectRatio, imageSize),
    quality,
    output_format: 'jpeg',
    output_compression: 95,
    n: 1,
  };
}

export async function generateOpenAI(apiKey: string, request: OpenAIRequest, fetcher: typeof fetch = fetch) {
  const body = openAiBody(request);
  const response = await fetcher(ENDPOINT, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => null) as
    { data?: { b64_json?: string }[]; model?: string; usage?: unknown; error?: { message?: string } } | null;
  if (!response.ok) {
    const reason = payload?.error?.message || `OpenAI returned ${response.status}.`;
    throw new OpenAIImageError(`GPT Image: ${reason}`, response.status === 401 || response.status === 403 ? response.status : 502);
  }
  const b64 = payload?.data?.[0]?.b64_json;
  if (!b64) throw new OpenAIImageError('GPT Image returned no photograph. Try again.', 502);
  return { model: payload?.model || OPENAI_IMAGE_MODEL, dataUrl: `data:image/jpeg;base64,${b64}`, usage: payload?.usage, size: body.size };
}
