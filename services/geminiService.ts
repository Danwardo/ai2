import { Engine, FurnitureInsertion, PerformanceSpeed, SupportedAspectRatio } from '../types';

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

export async function describeScene(image: string): Promise<string> {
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

