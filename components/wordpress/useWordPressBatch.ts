import { useEffect, useRef, useState } from 'react';
import type { ImageItem, WordPressLink } from '../../types';
import { getBatchPlan, listProducts, saveBatchPlan, saveBatchPlanOnExit, type BatchPlan, type WpImage, type WpProduct } from '../../services/wordpress';
import { isAccountProblem } from './sendToReview';

/**
 * Runs one product's photos through the studio's own Go flow and returns them, finished and stored, in the
 * same order. Each studio photo keeps its link to the product photo it came from.
 */
export type RunProduct = (files: File[], description: string, links: WordPressLink[]) => Promise<ImageItem[]>;

export interface BatchJob {
  product: WpProduct;
  images: WpImage[];
  description: string;
  status: 'waiting' | 'running' | 'done' | 'failed' | 'stopped';
  /** Photos stored for review, photos that failed, and photos never attempted (an earlier step failed). */
  saved: number;
  failed: number;
  notMade: number;
  message?: string;
}

type NewJob = Pick<BatchJob, 'product' | 'images' | 'description'>;

/** The product's photo as a File, exactly as uploaded to WordPress. */
async function photoFile(image: WpImage) {
  const response = await fetch(image.url, { credentials: 'same-origin' });
  if (!response.ok) throw new Error(`${image.filename || 'A photo'} could not be loaded from your site (HTTP ${response.status}).`);
  const blob = await response.blob();
  return new File([blob], image.filename || `image-${image.id}.jpg`, { type: blob.type || 'image/jpeg' });
}

const HEARTBEAT = 20_000;

/**
 * Batches run in this tab, one product after another. Their plan is kept on the server and updated after
 * each product, so a batch stopped by a closed tab or a crash can be resumed: finished products are
 * skipped, and a product that was cut off is made again (its stored photos stay, as earlier versions).
 */
export function useWordPressBatch(runProduct: RunProduct, wasStored: (item: ImageItem) => boolean) {
  const [jobs, setJobs] = useState<BatchJob[]>([]);
  const [running, setRunning] = useState(false);
  const stopRequested = useRef(false);
  const [stopping, setStopping] = useState(false);
  const plan = useRef<BatchPlan | null>(null);
  /** A batch left unfinished, found when the page opened. */
  const [unfinished, setUnfinished] = useState<BatchPlan | null>(null);
  const [resuming, setResuming] = useState(false);

  useEffect(() => {
    getBatchPlan().then(found => {
      if (found?.jobs.some(job => job.status === 'waiting')) setUnfinished(found);
    }).catch(() => undefined);
  }, []);

  const savePlan = () => saveBatchPlan(plan.current).catch(() => undefined);

  // While running: keep the plan's heartbeat fresh, keep the screen awake (where the browser allows), show
  // progress in the tab title, and warn before the tab is closed.
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      if (plan.current) { plan.current.heartbeat = Date.now(); void savePlan(); }
    }, HEARTBEAT);
    let wakeLock: { release: () => Promise<void> } | null = null;
    const wake = async () => {
      try {
        const nav = navigator as Navigator & { wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> } };
        if (document.visibilityState === 'visible' && nav.wakeLock) wakeLock = await nav.wakeLock.request('screen');
      } catch {
        // Not allowed here; the batch runs regardless.
      }
    };
    void wake();
    document.addEventListener('visibilitychange', wake);
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    // Closing the tab: mark the plan as no longer running, so the next visit offers Resume straight away.
    const leave = () => { if (plan.current) saveBatchPlanOnExit({ ...plan.current, heartbeat: 0 }); };
    window.addEventListener('pagehide', leave);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('beforeunload', warn);
      window.removeEventListener('pagehide', leave);
      void wakeLock?.release().catch(() => undefined);
    };
  }, [running]);

  const current = jobs.findIndex(job => job.status === 'running');
  useEffect(() => {
    const base = 'Scene Studio';
    document.title = running && current >= 0 ? `(${current + 1}/${jobs.length}) ${base}` : base;
  }, [running, current, jobs.length]);

  const update = (index: number, change: Partial<BatchJob>) =>
    setJobs(prev => prev.map((job, i) => i === index ? { ...job, ...change } : job));

  const markPlan = (productId: number, status: 'done' | 'failed') => {
    const job = plan.current?.jobs.find(entry => entry.productId === productId && entry.status === 'waiting');
    if (job) job.status = status;
    if (plan.current && plan.current.jobs.every(entry => entry.status !== 'waiting')) plan.current = null;
    return savePlan();
  };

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
    const saved = results.filter(item => item.status === 'completed' && wasStored(item)).length;
    const unsaved = results.filter(item => item.status === 'completed' && !wasStored(item)).length;
    const failed = results.filter(item => item.status === 'error').length + unsaved;
    const notMade = results.filter(item => item.status !== 'completed' && item.status !== 'error').length;
    const problems = results.map(item => item.error).filter((message): message is string => !!message);
    if (unsaved) problems.push(`${unsaved} finished photo${unsaved === 1 ? '' : 's'} could not be stored; they are still in the Studio.`);
    update(index, { status: saved ? 'done' : 'failed', saved, failed, notMade, message: problems[0] });
    const accountProblem = problems.find(isAccountProblem);
    // A billing or key problem leaves the product in the plan, to be made again on resume.
    if (!accountProblem) await markPlan(job.product.id, saved && !failed && !notMade ? 'done' : 'failed');
    return accountProblem;
  };

  const runAll = async (list: BatchJob[]) => {
    setJobs(list);
    setRunning(true);
    stopRequested.current = false;
    setStopping(false);
    try {
      for (let i = 0; i < list.length; i++) {
        if (list[i].status !== 'waiting') continue;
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
          else await markPlan(list[i].product.id, 'failed');
        }
        if (stopFor) {
          // Every other product would fail the same way: stop. The plan keeps them, to resume later.
          setJobs(prev => prev.map((job, j) => j > i && job.status === 'waiting' ? { ...job, status: 'stopped' } : job));
          break;
        }
      }
    } finally {
      setRunning(false);
      setStopping(false);
      // Stopped early (by you, or a billing problem): the rest can be resumed from the banner.
      if (plan.current?.jobs.some(job => job.status === 'waiting')) {
        plan.current.heartbeat = 0;
        await savePlan();
        setUnfinished({ ...plan.current });
      }
    }
  };

  /** Starts a new batch. Each product's photos share one scene, made from its own first chosen photo. */
  const start = async (queue: NewJob[]) => {
    if (running || !queue.length) return;
    plan.current = {
      id: `${Date.now()}`, started: Date.now(), heartbeat: Date.now(),
      jobs: queue.map(job => ({ productId: job.product.id, productName: job.product.name, imageIds: job.images.map(image => image.id),
        description: job.description, status: 'waiting' })),
    };
    setUnfinished(null);
    await savePlan();
    await runAll(queue.map(job => ({ ...job, status: 'waiting', saved: 0, failed: 0, notMade: 0 })));
  };

  /** Carries on with an unfinished batch: the products not yet done, with the same photos and scenes. */
  const resume = async () => {
    const found = unfinished;
    if (!found || running) return;
    setResuming(true);
    try {
      const waiting = found.jobs.filter(job => job.status === 'waiting');
      const { products } = await listProducts({ include: waiting.map(job => job.productId).join(',') });
      const list: BatchJob[] = [];
      for (const job of waiting) {
        const product = products.find(item => item.id === job.productId);
        const images = product ? job.imageIds.map(id => product.images.find(image => image.id === id)).filter((image): image is WpImage => !!image) : [];
        if (!product || !images.length) {
          job.status = 'failed';
          continue;
        }
        list.push({ product, images, description: job.description, status: 'waiting', saved: 0, failed: 0, notMade: 0 });
      }
      plan.current = { ...found, heartbeat: Date.now() };
      setUnfinished(null);
      await savePlan();
      if (list.length) await runAll(list);
    } finally {
      setResuming(false);
    }
  };

  /** Forgets an unfinished batch (its stored photos stay in Review). */
  const forget = async () => {
    setUnfinished(null);
    plan.current = null;
    await savePlan();
  };

  const stop = () => {
    stopRequested.current = true;
    setStopping(true);
  };

  /** True when another tab is running the unfinished batch right now. */
  const runningElsewhere = !!unfinished && Date.now() - unfinished.heartbeat < HEARTBEAT * 3;

  return {
    jobs, running, stopping, start, stop, current, unfinished, runningElsewhere, resume, resuming, forget,
    clear: () => !running && setJobs([]),
  };
}

export type WordPressBatch = ReturnType<typeof useWordPressBatch>;
