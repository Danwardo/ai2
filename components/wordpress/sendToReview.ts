import type { ImageItem } from '../../types';
import { saveResult } from '../../services/wordpress';

/**
 * A JPEG for the media library, as bytes. JPEGs (the cropped results) go as they are; PNGs from the model
 * are converted once, at high quality and full size.
 */
async function forUpload(url: string): Promise<Blob> {
  if (url.startsWith('data:image/jpeg')) return (await fetch(url)).blob();
  const image = new Image();
  image.src = url;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  canvas.getContext('2d')!.drawImage(image, 0, 0);
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('The photo could not be prepared for saving.')), 'image/jpeg', 0.95));
}

/** The result as photographed, and the model's whole wider frame when the photo was sent in one ("no crop"). */
function variants(item: ImageItem) {
  const s = item.stages;
  const main = s?.croppedUrl && s.wide ? s.croppedUrl : item.resultUrl;
  const wide = s?.croppedUrl && s.rawUrl && !s.moved ? s.rawUrl : undefined;
  return { main, wide };
}

/** A finished studio photo that came from a WordPress product, and has changed since it was last sent. */
export const canSend = (item: ImageItem) =>
  !!item.wp && item.status === 'completed' && !!item.resultUrl && item.wp.sentUrl !== item.resultUrl;

/**
 * Saves one finished photo to WordPress, awaiting review on its product. Sending a photo again replaces
 * its earlier unapproved version there. Returns the result URL that was sent.
 */
export async function sendToReview(item: ImageItem, description: string) {
  const link = item.wp;
  if (!link || !item.resultUrl) throw new Error(`${item.file.name} did not come from a product.`);
  const { main, wide } = variants(item);
  const name = item.seoKeywords || `${link.productSlug}-garden-${link.sourceId}`;
  const common = { productId: link.productId, sourceId: link.sourceId, description, model: item.model || '' };
  await saveResult({ ...common, variant: 'main', name }, await forUpload(main!));
  if (wide) await saveResult({ ...common, variant: 'wide', name: `${name}-wider` }, await forUpload(wide));
  return item.resultUrl;
}

/** Errors that will fail every photo until fixed (billing, quota, key), so a batch stops instead of carrying on. */
export const isAccountProblem = (message: string) =>
  /prepayment credits|billing|quota|RESOURCE_EXHAUSTED|API key not valid|PERMISSION_DENIED|Gemini API key/i.test(message);
