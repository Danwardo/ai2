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
  if (!response.ok) {
    const status = payload?.data?.status ?? response.status;
    const message = payload?.message
      || (response.status === 413 ? 'The image was too large for your server to accept. Raise post_max_size (see Settings, Scene Studio).'
      : response.status === 403 && !payload ? 'Your server\'s firewall blocked the request, probably for its size. Ask your host to allow large requests to /wp-json/ottena-scene/ for your site.'
      : response.status === 504 || response.status === 503 ? 'Your server timed out waiting for Google. Raise max_execution_time (see Settings, Scene Studio) and try again.'
      : `Your site answered with an error (HTTP ${response.status}).`);
    throw new WordPressError(message, status);
  }
  return payload as T;
}

export interface GeminiReply {
  image: { data: string; mimeType: string } | null;
  text: string;
  finishReason?: string | null;
  blockReason?: string | null;
}

/** One Gemini generateContent call through the plugin. The body is in the Gemini REST format. */
export function gemini(model: string, body: unknown) {
  return wpFetch<GeminiReply>('gemini', { body: { model, body } });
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
  changes: number;
  restored?: number | null;
}

export interface WpVariant { id: number; thumb: string; large: string; url: string; width?: number; height?: number }

export interface WpPendingImage {
  sourceId: number;
  source: { thumb: string; large: string; url: string } | null;
  main: WpVariant | null;
  wide: WpVariant | null;
  description: string;
  model: string;
  created: number;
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

export const listProducts = (query: { search?: string; category?: number; page?: number; status?: string }) =>
  wpFetch<{ products: WpProduct[]; total: number; pages: number }>('products', { query });

export const listCategories = () => wpFetch<{ categories: WpCategory[] }>('categories');

export const listPending = () => wpFetch<{ products: WpProduct[] }>('pending');

/** Saves one generated image to the media library, hidden and unattached to the product until approved. */
export const saveResult = (body: {
  productId: number; sourceId: number; variant: 'main' | 'wide'; image: string; name: string;
  description: string; model: string;
}) => wpFetch<{ id: number }>('results', { body });

/** Puts the approved images on the product in place of the old ones. The old ones stay in the media library. */
export const replaceImages = (productId: number, items: { sourceId: number; variant: 'main' | 'wide' }[]) =>
  wpFetch<{ product: WpProduct; replaced: number }>(`products/${productId}/replace`, { body: { items } });

/** Deletes generated images that were not approved (never the product's own images). */
export const discardImages = (productId: number, sourceIds?: number[]) =>
  wpFetch<{ product: WpProduct; discarded: number }>(`products/${productId}/discard`, { body: { sourceIds: sourceIds ?? [] } });

/** Puts the previous images back on the product (the latest replacement first). */
export const restoreImages = (productId: number) =>
  wpFetch<{ product: WpProduct; restored: number }>(`products/${productId}/restore`, { body: {} });
