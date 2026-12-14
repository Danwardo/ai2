import { useRef, useState } from 'react';
import type { ImageItem, WordPressLink } from '../../types';
import type { WpImage, WpProduct } from '../../services/wordpress';
import { sendToReview, isAccountProblem } from './sendToReview';

/**
 * Runs one product's photos through the studio's own Go flow and returns them, finished, in the same order.
 * Each studio photo keeps its link to the product photo it came from.
 */
export type RunProduct = (files: File[], description: string, links: WordPressLink[]) => Promise<ImageItem[]>;

export interface BatchJob {
  product: WpProduct;
  images: WpImage[];
  description: string;
  status: 'waiting' | 'running' | 'saving' | 'done' | 'failed' | 'stopped';
  /** Photos saved for review, photos that failed, and photos never attempted (an earlier step failed). */
  saved: number;
  failed: number;
  notMade: number;
  message?: string;
}

/** The product's photo as a File, exactly as uploaded to WordPress. */
async function photoFile(image: WpImage) {
  const response = await fetch(image.url, { credentials: 'same-origin' });
  if (!response.ok) throw new Error(`${image.filename || 'A photo'} could not be loaded from your site (HTTP ${response.status}).`);
  const blob = await response.blob();
  return new File([blob], image.filename || `image-${image.id}.jpg`, { type: blob.type || 'image/jpeg' });
}

export function useWordPressBatch(runProduct: RunProduct, onSent: (sent: { id: string; url: string }[]) => void) {
  const [jobs, setJobs] = useState<BatchJob[]>([]);
  const [running, setRunning] = useState(false);
  const stopRequested = useRef(false);
  const [stopping, setStopping] = useState(false);

  const update = (index: number, change: Partial<BatchJob>) =>
    setJobs(prev => prev.map((job, i) => i === index ? { ...job, ...change } : job));

  /** Returns a message when the batch must stop (a billing or key problem every product would hit). */
  const runJob = async (job: BatchJob, index: number): Promise<string | undefined> => {
    update(index, { status: 'running', message: 'Loading the photos from your site…' });
    const files = await Promise.all(job.images.map(photoFile));
    update(index, { message: undefined });
    const links = job.images.map(image => ({
      productId: job.product.id, sourceId: image.id, productSlug: job.product.slug, productName: job.product.name,
      description: job.description,
    }));
    const results = await runProduct(files, job.description, links);
    update(index, { status: 'saving', message: 'Saving for review…' });
    let saved = 0;
    let failed = 0;
    let notMade = 0;
    const problems: string[] = [];
    const sent: { id: string; url: string }[] = [];
    // One at a time: each save updates the product's list of images awaiting review.
    for (const item of results) {
      if (item.status !== 'completed' || !item.resultUrl) {
        if (item.status === 'error') failed++;
        else notMade++;
        if (item.error) problems.push(item.error);
        continue;
      }
      try {
        sent.push({ id: item.id, url: await sendToReview(item, job.description) });
        saved++;
      } catch (error) {
        failed++;
        problems.push(error instanceof Error ? error.message : 'A photo could not be saved.');
      }
    }
    if (sent.length) onSent(sent);
    update(index, {
      status: saved ? 'done' : 'failed', saved, failed, notMade,
      message: problems[0],
    });
    return problems.find(isAccountProblem);
  };

  /** Runs the products one after another. Each product's photos share one scene, made from its own first photo. */
  const start = async (queue: Omit<BatchJob, 'status' | 'saved' | 'failed' | 'notMade'>[]) => {
    if (running || !queue.length) return;
    const list: BatchJob[] = queue.map(job => ({ ...job, status: 'waiting', saved: 0, failed: 0, notMade: 0 }));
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
        let stopFor: string | undefined;
        try {
          stopFor = await runJob(list[i], i);
        } catch (error) {
          const message = error instanceof Error ? error.message : 'This product could not be done.';
          update(i, { status: 'failed', message });
          if (isAccountProblem(message)) stopFor = message;
        }
        if (stopFor) {
          // Every other product would fail the same way: stop, and leave them waiting to run again.
          setJobs(prev => prev.map((job, j) => j > i && job.status === 'waiting' ? { ...job, status: 'stopped' } : job));
          break;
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
