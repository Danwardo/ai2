import { Engine, FurnitureInsertion, PerformanceSpeed, SupportedAspectRatio } from '../types';
import { isWordPress, gemini } from './wordpress';
import {
  originalRequest, restBody, describeSceneBody, isModelUnavailable, parseDataUrl, IMAGE_SIZES, ASPECT_RATIOS, TEXT_MODEL,
} from './originalGenerate';
import { SEO_NAMING_INSTRUCTION, seoNamingPrompt, cleanKeywords } from './seoNaming';

export type { SupportedAspectRatio };

/** GPT Image choices, set from the app's settings and sent with every GPT request. */
export interface OpenAIOptions { model: string; quality: string }
let openAIOptions: OpenAIOptions | undefined;
export function setOpenAIOptions(options: OpenAIOptions) {
  openAIOptions = options;
}

export async function generateEmptyScene(
  description: string,
  speed: PerformanceSpeed,
  reference?: { source: string; viewpoint: string; inspiration?: boolean; instructions?: string },
  furniture?: FurnitureInsertion,
  engine: Engine = "current",
  onModel?: (model: string) => void,
  aspectRatio?: string
): Promise<string> {
  if (isWordPress) return generateInWordPress(description, speed, reference, furniture, engine, onModel, aspectRatio);
  const response = await fetch('/api/scene/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ engine, description, speed, reference, furniture, aspectRatio,
      openai: engine === 'gpt' ? openAIOptions : undefined }),
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.dataUrl) {
    throw new Error(payload.error || 'No background was returned. Try generating the scene again.');
  }

  if (payload.model) onModel?.(payload.model);
  return payload.dataUrl;
}

const dataUrlPattern = /^data:image\/(jpeg|png|webp);base64,/i;

/**
 * Inside WordPress: the same request the server sends (originalRequest), sent through the plugin, which
 * adds the API key. Nano Banana Pro and 2.1 only.
 */
async function generateInWordPress(
  description: string, speed: PerformanceSpeed,
  reference: { source: string; viewpoint: string; inspiration?: boolean; instructions?: string } | undefined,
  furniture: FurnitureInsertion | undefined, engine: Engine, onModel?: (model: string) => void, requestedRatio?: string,
) {
  if (engine === 'gpt') throw new Error('GPT Image is not set up in the WordPress version. Choose Nano Banana Pro under Method.');
  if (engine === 'current' || !furniture || furniture.backgroundOnly) {
    throw new Error('This method is not available in the WordPress version. Choose Nano Banana Pro under Method.');
  }
  const inputs = [furniture.source, reference?.source, furniture.mask, furniture.sceneImage].filter((x): x is string => x !== undefined);
  if (inputs.some(x => typeof x !== 'string' || !dataUrlPattern.test(x))) throw new Error('Please supply valid product and scene photographs.');
  const ratio = furniture.aspectRatio || requestedRatio;
  const { models, parts, systemInstruction, imageConfig } = originalRequest({
    engine: engine === 'hybrid' ? 'hybrid' : 'original',
    description: description || '', imageSize: IMAGE_SIZES[speed] || '1K',
    aspectRatio: ratio && ASPECT_RATIOS.includes(ratio) ? ratio : '4:3', reference, furniture,
  });
  const body = restBody(parts, systemInstruction, { imageConfig });
  for (let i = 0; ; i++) {
    const model = models[i];
    try {
      const reply = await gemini(model, body);
      if (!reply.image?.data) {
        const why = reply.blockReason ? ` Google blocked it (${reply.blockReason}).`
          : reply.finishReason && reply.finishReason !== 'STOP' ? ` Google stopped with ${reply.finishReason}.` : '';
        throw new Error('No photograph returned. Try again.' + why);
      }
      onModel?.(model);
      return `data:${reply.image.mimeType || 'image/png'};base64,${reply.image.data}`;
    } catch (err) {
      if (!isModelUnavailable(err) || i === models.length - 1) throw err;
    }
  }
}

export async function describeScene(image: string): Promise<string> {
  if (isWordPress) {
    const description = (await gemini(TEXT_MODEL, describeSceneBody(image))).text.trim();
    if (!description) throw new Error('The scene could not be described. Please try again.');
    return description;
  }
  const response = await fetch('/api/scene/describe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.description) throw new Error(payload.error || 'The scene could not be described.');
  return payload.description;
}

export async function generateSeoKeywords(imageContent: string, prompt: string): Promise<string> {
  try {
    if (isWordPress) {
      const reply = await gemini(TEXT_MODEL, restBody(
        [{ inlineData: parseDataUrl(imageContent) }, { text: seoNamingPrompt(prompt) }], SEO_NAMING_INSTRUCTION));
      return cleanKeywords(reply.text);
    }
    const response = await fetch('/api/seo/keywords', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageContent, prompt }),
    });

    if (!response.ok) {
      return '';
    }

    const payload = await response.json().catch(() => ({}));
    return typeof payload.keywords === 'string' ? payload.keywords : '';
  } catch (error) {
    console.error('SEO keyword generation failed:', error);
    return '';
  }
}

export async function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = (error) => reject(error);
  });
}

export function getClosestAspectRatio(width: number, height: number): SupportedAspectRatio {
  const ratio = width / height;
  const supported = {
    '1:1': 1,
    '3:2': 3 / 2,
    '2:3': 2 / 3,
    '3:4': 3 / 4,
    '4:3': 4 / 3,
    '4:5': 4 / 5,
    '5:4': 5 / 4,
    '9:16': 9 / 16,
    '16:9': 16 / 9,
  };

  let closest: SupportedAspectRatio = '1:1';
  let minDiff = Infinity;

  for (const [key, value] of Object.entries(supported)) {
    const diff = Math.abs(ratio - value);
    if (diff < minDiff) {
      minDiff = diff;
      closest = key as SupportedAspectRatio;
    }
  }

  return closest;
}

