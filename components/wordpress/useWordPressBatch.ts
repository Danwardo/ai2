import { useRef, useState } from 'react';
import type { ImageItem } from '../../types';
import { saveResult, type WpImage, type WpProduct } from '../../services/wordpress';

/** Runs one product's photos through the studio's own Go flow and returns them, finished, in the same order. */
export type RunProduct = (files: File[], description: string) => Promise<ImageItem[]>;

export interface BatchJob {
  product: WpProduct;
  images: WpImage[];
  description: string;
  status: 'waiting' | 'running' | 'saving' | 'done' | 'failed' | 'stopped';
  /** Photos saved for review, and photos that did not come out. */
  saved: number;
  failed: number;
  message?: string;
}

/** The product's photo as a File, exactly as uploaded to WordPress. */
async function photoFile(image: WpImage) {
  const response = await fetch(image.url, { credentials: 'same-origin' });
  if (!response.ok) throw new Error(`${image.filename || 'A photo'} could not be loaded from your site (HTTP ${response.status}).`);
  const blob = await response.blob();
  return new File([blob], image.filename || `image-${image.id}.jpg`, { type: blob.type || 'image/jpeg' });
}

/**
 * A JPEG for the media library. JPEGs (the cropped results) go as they are; PNGs from the model are
 * converted once, at high quality and full size.
 */
async function forUpload(url: string) {
  if (url.startsWith('data:image/jpeg')) return url;
  const image = new Image();
  image.src = url;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  canvas.getContext('2d')!.drawImage(image, 0, 0);
  return canvas.toDataURL('image/jpeg', 0.95);
}

/** The result to save, and the model's whole wider frame when the photo was sent in one (the "no crop" choice). */
function variants(item: ImageItem) {
  const s = item.stages;
  const main = s?.croppedUrl && s.wide ? s.croppedUrl : item.resultUrl;
  const wide = s?.croppedUrl && s.rawUrl && !s.moved ? s.rawUrl : undefined;
  return { main, wide };
}

export function useWordPressBatch(runProduct: RunProduct, onSaved: () => void) {
  const [jobs, setJobs] = useState<BatchJob[]>([]);
  const [running, setRunning] = useState(false);
  const stopRequested = useRef(false);
  const [stopping, setStopping] = useState(false);

  const update = (index: number, change: Partial<BatchJob>) =>
    setJobs(prev => prev.map((job, i) => i === index ? { ...job, ...change } : job));

  const runJob = async (job: BatchJob, index: number) => {
    update(index, { status: 'running', message: 'Loading the photos from your site…' });
    const files = await Promise.all(job.images.map(photoFile));
    update(index, { message: undefined });
    const results = await runProduct(files, job.description);
    update(index, { status: 'saving', message: 'Saving for review…' });
    let saved = 0;
    let failed = 0;
    const problems: string[] = [];
    // One at a time: each save updates the product's list of images awaiting review.
    for (let i = 0; i < job.images.length; i++) {
      const item = results[i];
      const source = job.images[i];
      if (!item || item.status !== 'completed' || !item.resultUrl) {
        failed++;
        if (item?.error) problems.push(item.error);
        continue;
      }
      const { main, wide } = variants(item);
      const name = item.seoKeywords || `${job.product.slug}-garden-${i + 1}`;
      try {
        await saveResult({ productId: job.product.id, sourceId: source.id, variant: 'main', image: await forUpload(main!),
          name, description: job.description, model: item.model || '' });
        if (wide) {
          await saveResult({ productId: job.product.id, sourceId: source.id, variant: 'wide', image: await forUpload(wide),
            name: `${name}-wider`, description: job.description, model: item.model || '' });
        }
        saved++;
      } catch (error) {
        failed++;
        problems.push(error instanceof Error ? error.message : 'A photo could not be saved.');
      }
    }
    update(index, {
      status: saved ? 'done' : 'failed', saved, failed,
      message: problems.length ? problems[0] : undefined,
    });
    if (saved) onSaved();
  };

  /** Runs the products one after another. Each product's photos share one scene, made from its own first photo. */
  const start = async (queue: Omit<BatchJob, 'status' | 'saved' | 'failed'>[]) => {
    if (running || !queue.length) return;
    const list: BatchJob[] = queue.map(job => ({ ...job, status: 'waiting', saved: 0, failed: 0 }));
    setJobs(list);
    setRunning(true);
    stopRequested.current = false;
    setStopping(false);
    try {
      for (let i = 0; i < list.length; i++) {
        if (stopRequested.current) {
          setJobs(prev => prev.map((job, j) => j >= i && job.status === 'waiting' ? { ...job, status: 'stopped' } : job));
          break;
        }
        try {
          await runJob(list[i], i);
        } catch (error) {
          update(i, { status: 'failed', message: error instanceof Error ? error.message : 'This product could not be done.' });
        }
      }
    } finally {
      setRunning(false);
      setStopping(false);
    }
  };

  const stop = () => {
    stopRequested.current = true;
    setStopping(true);
  };

  const current = jobs.findIndex(job => job.status === 'running' || job.status === 'saving');
  return { jobs, running, stopping, start, stop, current, clear: () => !running && setJobs([]) };
}

export type WordPressBatch = ReturnType<typeof useWordPressBatch>;
