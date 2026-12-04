
export async function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = (error) => reject(error);
  });
}

export async function resizeImage(dataUrl: string, targetWidth: number, targetHeight: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error("Could not get canvas context"));
        return;
      }

      // Calculate new dimensions while maintaining aspect ratio
      let width = img.width;
      let height = img.height;
      const ratio = width / height;
      const targetRatio = targetWidth / targetHeight;

      if (ratio > targetRatio) {
        // Source is wider than target
        width = targetWidth;
        height = targetWidth / ratio;
      } else {
        // Source is taller than target
        height = targetHeight;
        width = targetHeight * ratio;
      }

      canvas.width = Math.round(width);
      canvas.height = Math.round(height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      
      resolve(canvas.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = reject;
    img.src = dataUrl;
  });
}

export async function resizeImageToMax(
  dataUrl: string, 
  maxDimension: number = 1536,
  quality: number = 0.88
): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      let width = img.width;
      let height = img.height;
      
      if (width > maxDimension || height > maxDimension) {
        if (width > height) {
          height = (height * maxDimension) / width;
          width = maxDimension;
        } else {
          width = (width * maxDimension) / height;
          height = maxDimension;
        }
      }
      
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) {
        reject(new Error("Could not get canvas context"));
        return;
      }
      
      canvas.width = Math.round(width);
      canvas.height = Math.round(height);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      
      // Compress to high-quality JPEG to drastically reduce upload size and accelerate processing
      resolve(canvas.toDataURL('image/jpeg', quality));
    };
    img.onerror = reject;
    img.src = dataUrl;
  });
}

export async function urlToBase64(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error("Canvas context unavailable"));
        return;
      }
      canvas.width = img.naturalWidth || img.width;
      canvas.height = img.naturalHeight || img.height;
      ctx.drawImage(img, 0, 0);
      resolve(canvas.toDataURL('image/jpeg', 0.88));
    };
    img.onerror = (err) => reject(err);
    img.src = url;
  });
}


export function slugify(text: string): string {
  return text
    .toString()
    .toLowerCase()
    .trim()
    .replace(/\s+/g, '-')     // Replace spaces with -
    .replace(/[^\w-]+/g, '')   // Remove all non-word chars
    .replace(/--+/g, '-')      // Replace multiple - with single -
    .replace(/^-+/, '')        // Trim - from start
    .replace(/-+$/, '');       // Trim - from end
}

export function generateSeoFilename(keywords: string, originalName: string, index: number, isWeb: boolean, extension = 'jpg'): string {
  const slug = slugify(keywords);
  const original = originalName.replace(/\.[^.]+$/, '');
  const base = slug ? `${slug}-${index + 1}` : `in-scene-${original}`;
  return `${base}-${isWeb ? 'web' : 'full'}.${extension}`;
}

export function imageFileExtension(dataUrl: string): 'jpg' | 'webp' | 'png' {
  if (dataUrl.startsWith('data:image/jpeg;')) return 'jpg';
  if (dataUrl.startsWith('data:image/webp;')) return 'webp';
  return 'png';
}

export async function encodeCatalogueImage(source: string, maxWidth = Infinity, maxHeight = Infinity): Promise<string> {
  const image = new Image();
  image.src = source;
  await image.decode();
  const scale = Math.min(1, maxWidth / image.naturalWidth, maxHeight / image.naturalHeight);
  const fullSize = maxWidth === Infinity && maxHeight === Infinity;
  if (scale === 1 && /^data:image\/(webp|jpeg);base64,/.test(source) && (!fullSize || source.length <= 480000)) return source;
  const width = Math.max(1, Math.round(image.naturalWidth * scale));
  const height = Math.max(1, Math.round(image.naturalHeight * scale));

  // Downscale in halving steps: one large jump makes foliage shimmer and look crunchy.
  let current: HTMLCanvasElement | HTMLImageElement = image;
  let w = image.naturalWidth, h = image.naturalHeight;
  while (w / 2 >= width && h / 2 >= height) {
    w = Math.round(w / 2); h = Math.round(h / 2);
    current = drawScaled(current, w, h);
  }
  const canvas = drawScaled(current, width, height);

  // Web copy: one high quality setting, no file-size target. Squeezing to a byte budget is what
  // produced the blotchy greenery. Full-size cutout composites keep their previous behaviour.
  let encoded: Blob | null = null;
  const qualities = fullSize ? [0.92, 0.88] : [0.9];
  const targetBytes = Math.max(240000, width * height * 0.14);
  for (const quality of qualities) {
    encoded = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', quality));
    if (!encoded) throw new Error('Could not encode the catalogue image.');
    if (!fullSize || encoded.size <= targetBytes || encoded.type !== 'image/webp') break;
  }
  if (!encoded) throw new Error('Could not encode the catalogue image.');
  const result = await fileToBase64(new File([encoded], 'catalogue', { type: encoded.type }));
  return scale === 1 && source.length < result.length ? source : result;
}

function drawScaled(source: HTMLCanvasElement | HTMLImageElement, width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not prepare the catalogue image.');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, width, height);
  return canvas;
}

