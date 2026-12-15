// Scene Studio inside WordPress (the Ottena Scene Studio plugin).
//
// The plugin serves this same app on a page of its own and passes this config. Gemini requests are built
// here, exactly as the server builds them, and sent through the plugin, which adds the API key on the
// server: the key never reaches the browser. Product images are read from and saved to WooCommerce.

export interface WordPressConfig {
  /** REST root of the plugin's routes, e.g. https://example.com/wp-json/ottena-scene/v1/ */
  rest: string;
  nonce: string;
  /** Back to WordPress (the products list). */
  adminUrl: string;
  settingsUrl: string;
  siteName: string;
  hasKey: boolean;
  version: string;
  /** How many requests to Google run at once (Settings, Scene Studio). */
  maxRequests?: number;
}

declare global {
  interface Window { SceneStudioWP?: WordPressConfig }
}

export const wordpress: WordPressConfig | undefined =
  typeof window !== 'undefined' ? window.SceneStudioWP : undefined;
export const isWordPress = !!wordpress;

/** A route URL that works with pretty permalinks and with ?rest_route= (plain permalinks). */
export function endpoint(path: string, query: Record<string, string | number | undefined> = {}) {
  if (!wordpress) throw new Error('Not running inside WordPress.');
  const params = Object.entries(query).filter(([, value]) => value !== undefined && value !== '')
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`).join('&');
  const url = wordpress.rest + path;
  return params ? url + (url.includes('?') ? '&' : '?') + params : url;
}

export class WordPressError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function wpFetch<T>(path: string, options: { body?: unknown; query?: Record<string, string | number | undefined> } = {}): Promise<T> {
  if (!wordpress) throw new Error('Not running inside WordPress.');
  let response: Response;
  try {
    response = await fetch(endpoint(path, options.query), {
      method: options.body === undefined ? 'GET' : 'POST',
      credentials: 'same-origin',
      headers: {
        'X-WP-Nonce': wordpress.nonce,
        ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch {
    throw new WordPressError('Your site could not be reached. Check your connection and try again.', 0);
  }
  const payload = await response.json().catch(() => null) as { message?: string; data?: { status?: number } } | null;
  if (!response.ok) throw new WordPressError(failureMessage(response.status, payload), payload?.data?.status ?? response.status);
  return payload as T;
}

function failureMessage(status: number, payload: { message?: string } | null) {
  return payload?.message
    || (status === 413 ? 'The image was too large for your server to accept. Raise post_max_size (see Settings, Scene Studio).'
    : status === 403 && !payload ? 'Your server\'s firewall blocked the request, probably for its size. Ask your host to allow large requests to /wp-json/ottena-scene/ for your site.'
    : status === 504 || status === 503 ? 'Your server timed out or is busy. Try again in a minute; if it keeps happening, lower "Requests to Google at once" in Settings, Scene Studio.'
    : `Your site answered with an error (HTTP ${status}).`);
}

export interface GeminiReply {
  image: { data: string; mimeType: string } | null;
  text: string;
  finishReason?: string | null;
  blockReason?: string | null;
}

/**
 * Requests to Google wait their turn here, so this page never asks for more at once than the plugin
 * allows (the plugin also enforces it across tabs and batches, answering "busy").
 */
const queue: (() => void)[] = [];
let active = 0;
async function inTurn<T>(run: () => Promise<T>): Promise<T> {
  const limit = Math.max(1, wordpress?.maxRequests ?? 2);
  if (active >= limit) await new Promise<void>(resolve => queue.push(resolve));
  active++;
  try {
    return await run();
  } finally {
    active--;
    queue.shift()?.();
  }
}

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Google's answer, as the plugin streams it through untouched: the final image (not a "thought") and text. */
export function readGeminiAnswer(raw: string): GeminiReply {
  let answer: {
    error?: { code?: number; message?: string };
    candidates?: { content?: { parts?: { text?: string; thought?: boolean; inlineData?: { data?: string; mimeType?: string } }[] }; finishReason?: string }[];
    promptFeedback?: { blockReason?: string };
  };
  try {
    answer = JSON.parse(raw);
  } catch {
    throw new WordPressError('The answer from Google was cut off on the way through your server. Try again.', 502);
  }
  if (answer.error) throw new WordPressError(answer.error.message || 'Google returned an error.', answer.error.code ?? 500);
  const parts = answer.candidates?.[0]?.content?.parts ?? [];
  const images = parts.filter(part => part.inlineData?.data);
  const image = images.filter(part => !part.thought).pop() ?? images.pop();
  return {
    image: image?.inlineData?.data ? { data: image.inlineData.data, mimeType: image.inlineData.mimeType || 'image/png' } : null,
    text: parts.filter(part => typeof part.text === 'string' && !part.thought).map(part => part.text).join(''),
    finishReason: answer.candidates?.[0]?.finishReason ?? null,
    blockReason: answer.promptFeedback?.blockReason ?? null,
  };
}

/**
 * One Gemini generateContent call through the plugin. The body is in the Gemini REST format; it is sent as
 * plain text so WordPress passes it on without parsing it. When every slot on the server is taken (another
 * tab or batch), this waits and tries again.
 */
export function gemini(model: string, body: unknown): Promise<GeminiReply> {
  const text = JSON.stringify(body);
  return inTurn(async () => {
    const started = Date.now();
    for (let attempt = 0; ; attempt++) {
      let response: Response;
      try {
        response = await fetch(endpoint('gemini', { model }), {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'X-WP-Nonce': wordpress!.nonce, 'Content-Type': 'text/plain;charset=UTF-8' },
          body: text,
        });
      } catch {
        throw new WordPressError('Your site could not be reached. Check your connection and try again.', 0);
      }
      if (response.ok) return readGeminiAnswer(await response.text());
      const payload = await response.json().catch(() => null) as { code?: string; message?: string; data?: { status?: number } } | null;
      if (payload?.code === 'oss_busy' && Date.now() - started < 30 * 60 * 1000) {
        await wait(8000 + Math.random() * 7000);
        continue;
      }
      throw new WordPressError(failureMessage(response.status, payload), payload?.data?.status ?? response.status);
    }
  });
}

// ---- WooCommerce ---------------------------------------------------------------------------------

export interface WpImage {
  id: number;
  role: 'featured' | 'gallery';
  /** Medium-size preview. */
  thumb: string;
  /** Large preview, for review. */
  large: string;
  /** The original upload, sent to the model. */
  url: string;
  width?: number;
  height?: number;
  filename: string;
}

export interface WpHistoryEntry {
  id: string;
  time: number;
  /** What changed, e.g. "2 replaced, 1 taken off". */
  changes: string;
  restored?: number | null;
}

export interface WpVariant { id: number; thumb: string; large: string; url: string; width?: number; height?: number }

/** One stored photo made from a product image: as photographed, and its wider frame when there is one. */
export interface WpVersion {
  /** The id of its "as photographed" photo. */
  id: number;
  main: WpVariant;
  wide: WpVariant | null;
  description: string;
  model: string;
  created: number;
}

/** The stored photos made from one product image and awaiting review, oldest first. */
export interface WpPendingImage {
  sourceId: number;
  source: { thumb: string; large: string; url: string } | null;
  versions: WpVersion[];
}

export interface WpProduct {
  id: number;
  name: string;
  slug: string;
  sku: string;
  status: string;
  editUrl: string;
  permalink: string;
  categories: string[];
  images: WpImage[];
  pending: WpPendingImage[];
  history: WpHistoryEntry[];
}

export interface WpCategory { id: number; name: string; count: number; parent: number }

export const listProducts = (query: { search?: string; category?: number; page?: number; status?: string; include?: string }) =>
  wpFetch<{ products: WpProduct[]; total: number; pages: number }>('products', { query });

export const listCategories = () => wpFetch<{ categories: WpCategory[] }>('categories');

export const listPending = () => wpFetch<{ products: WpProduct[] }>('pending');

/**
 * Saves one generated image to the media library, hidden until approved. The image goes as raw bytes
 * (no base64, nothing for the server to decode), the details in the address.
 */
export async function saveResult(details: {
  productId: number; sourceId: number; variant: 'main' | 'wide'; name: string; description: string; model: string;
  /** For a wide photo: the id of its "as photographed" photo. */
  mainId?: number;
}, image: Blob) {
  let response: Response;
  try {
    response = await fetch(endpoint('results', details), {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'X-WP-Nonce': wordpress!.nonce, 'Content-Type': image.type || 'image/jpeg' },
      body: image,
    });
  } catch {
    throw new WordPressError('Your site could not be reached. Check your connection and try again.', 0);
  }
  const payload = await response.json().catch(() => null) as { id?: number; message?: string; data?: { status?: number } } | null;
  if (!response.ok) throw new WordPressError(failureMessage(response.status, payload), payload?.data?.status ?? response.status);
  return payload as { id: number };
}

/**
 * Saves the reviewed changes to a product: replacements (a chosen version, as photographed or wider),
 * images taken off it, and the versions that were shown (those not used are kept in the media library).
 * Old images are never deleted.
 */
export const applyChanges = (productId: number, changes: {
  replace: { sourceId: number; versionId: number; variant: 'main' | 'wide' }[]; remove: number[]; seen: number[];
}) => wpFetch<{ product: WpProduct; replaced: number; removed: number; kept: number }>(`products/${productId}/apply`, { body: changes });

/** Deletes stored photos awaiting review (the given versions, or all of the product's). Never anything else. */
export const discardImages = (productId: number, versionIds?: number[]) =>
  wpFetch<{ product: WpProduct; discarded: number }>(`products/${productId}/discard`, { body: { versionIds: versionIds ?? [] } });

/** Puts the product's images back as they were before its latest change. */
export const restoreImages = (productId: number) =>
  wpFetch<{ product: WpProduct; restored: number }>(`products/${productId}/restore`, { body: {} });

/** A batch's plan, kept on the server so a batch stopped by a closed tab or a crash can be resumed. */
export interface BatchPlan {
  id: string;
  started: number;
  /** Updated while a tab is running it, so another tab can tell. */
  heartbeat: number;
  jobs: { productId: number; productName: string; imageIds: number[]; description: string; status: 'waiting' | 'done' | 'failed' }[];
}

export const getBatchPlan = () => wpFetch<{ batch: BatchPlan | null }>('batch').then(result => result.batch);
export const saveBatchPlan = (batch: BatchPlan | null) => wpFetch<{ batch: BatchPlan | null }>('batch', { body: { batch } });

/** The same, as the tab closes (the request is allowed to finish after the page has gone). */
export function saveBatchPlanOnExit(batch: BatchPlan) {
  if (!wordpress) return;
  void fetch(endpoint('batch'), {
    method: 'POST', keepalive: true, credentials: 'same-origin',
    headers: { 'X-WP-Nonce': wordpress.nonce, 'Content-Type': 'application/json' },
    body: JSON.stringify({ batch }),
  }).catch(() => undefined);
}
