import React, { useEffect, useState } from 'react';
import type { ImageItem } from '../../types';
import { Button, checkerboard } from './ui';
import { stageList, type StageKey } from './stages';

interface StageViewerProps {
  item: ImageItem | null;
  stage: StageKey;
  onStage: (stage: StageKey) => void;
  /** The result was made with earlier settings: show it, but say so. */
  stale: boolean;
  progress: string;
  busy: boolean;
  primaryLabel: string;
  onPrimary: () => void;
  primaryDisabled: boolean;
  onRegenerateBackground: () => void;
  onDownload: () => void;
  downloadLabel: string;
  canDownload: boolean;
  onAdd: () => void;
  onDropFiles: (files: File[]) => void;
  /** Extra content under the photo, e.g. engine comparisons. */
  footer?: React.ReactNode;
  /** This photo is the batch colour reference (its stage 5 equals stage 4). */
  isReference?: boolean;
  /** Switch between the crop and the model's whole wider frame ("no crop"). */
  onWideFrame?: (wide: boolean) => void;
}

/** Amplified difference between two images, so small changes between stages are visible. */
async function differenceImage(currentUrl: string, previousUrl: string) {
  const load = async (url: string) => { const image = new Image(); image.src = url; await image.decode(); return image; };
  const [current, previous] = await Promise.all([load(currentUrl), load(previousUrl)]);
  const width = Math.min(1600, current.naturalWidth);
  const height = Math.round(width * current.naturalHeight / current.naturalWidth);
  const draw = (image: HTMLImageElement) => {
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    const k = Math.max(width / image.naturalWidth, height / image.naturalHeight);
    context.drawImage(image, (width - image.naturalWidth * k) / 2, (height - image.naturalHeight * k) / 2, image.naturalWidth * k, image.naturalHeight * k);
    return { canvas, context, data: context.getImageData(0, 0, width, height) };
  };
  const a = draw(current), b = draw(previous);
  const out = a.context.createImageData(width, height);
  for (let i = 0; i < out.data.length; i += 4) {
    for (let c = 0; c < 3; c++) out.data[i + c] = Math.min(255, Math.abs(a.data.data[i + c] - b.data.data[i + c]) * 5);
    out.data[i + 3] = 255;
  }
  a.context.putImageData(out, 0, 0);
  return a.canvas.toDataURL('image/jpeg', 0.9);
}

const extensionOf = (url: string) =>
  url.startsWith('data:image/png') ? 'png' : url.startsWith('data:image/webp') ? 'webp' : 'jpg';

/**
 * The selected photo on a neutral canvas, with the pipeline as a filmstrip above it: Original, then
 * stages 1 to 5. Any stage can be compared with the original and downloaded on its own.
 */
const StageViewer: React.FC<StageViewerProps> = ({
  item, stage, onStage, stale, progress, busy, primaryLabel, onPrimary, primaryDisabled,
  onRegenerateBackground, onDownload, downloadLabel, canDownload, onAdd, onDropFiles, footer, isReference, onWideFrame,
}) => {
  const [compare, setCompare] = useState(false);
  const [showChanges, setShowChanges] = useState(false);
  const [changesUrl, setChangesUrl] = useState<string | null>(null);
  const [split, setSplit] = useState(50);
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (item?.status !== 'processing') return;
    const started = Date.now();
    setElapsed(0);
    const timer = setInterval(() => setElapsed((Date.now() - started) / 1000), 200);
    return () => clearInterval(timer);
  }, [item?.id, item?.status]);

  const views = item ? stageList(item) : [];
  const shown = views.find(view => view.key === stage) ?? views[views.length - 1];
  const previousView = shown?.previous ? views.find(view => view.key === shown.previous) : undefined;
  useEffect(() => {
    setChangesUrl(null);
    if (!showChanges || !shown || !previousView || item?.status === 'processing') return;
    let cancelled = false;
    differenceImage(shown.url, previousView.url).then(url => { if (!cancelled) setChangesUrl(url); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [showChanges, shown?.url, previousView?.url, item?.status]);

  // The image gets the height its area actually has: the notes and buttons below it vary (a batch banner,
  // the framing choice), and a fixed allowance let them cover the bottom of the photo.
  const [area, setArea] = useState<HTMLDivElement | null>(null);
  const [room, setRoom] = useState<number | null>(null);
  useEffect(() => {
    if (!area) return;
    const measure = () => {
      const style = getComputedStyle(area);
      setRoom(Math.max(120, area.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(area);
    return () => observer.disconnect();
  }, [area]);
  // Only on wide screens is the area's height set by the window; on narrow ones the page scrolls and the
  // area grows with the photo, so the old allowance stays.
  const wide = typeof window !== 'undefined' && window.matchMedia('(min-width: 1024px)').matches;
  const fit: React.CSSProperties = { maxHeight: room && wide ? room : 'calc(100vh - 17rem)' };

  if (!item) {
    return (
      <main className="flex min-h-0 flex-col items-center justify-center gap-3 bg-neutral-800 p-8 text-center"
        onDragOver={event => event.preventDefault()}
        onDrop={event => {
          event.preventDefault();
          const files = Array.from<File>(event.dataTransfer?.files ?? []).filter(file => file.type.startsWith('image/'));
          if (files.length) onDropFiles(files);
        }}>
        <p className="text-lg font-medium text-neutral-100">Add the furniture photos for this batch</p>
        <p className="max-w-md text-sm text-neutral-400">
          Drop them anywhere here. You'll see every stage of each photo: the cutout, the new background,
          the colour cast, edges and shadows, and the batch colour match.
        </p>
        <Button variant="primary" onClick={onAdd}>Add photos</Button>
      </main>
    );
  }

  const list = views;
  const current = shown;
  const original = list[0];
  const processing = item.status === 'processing';
  const changing = showChanges && !!previousView && !processing;
  const comparing = compare && current.key !== 'original' && !processing && !changing;

  return (
    <main className="flex min-h-0 flex-col bg-neutral-800">
      {list.length > 1 && (
        <nav aria-label="Stages" className="border-b border-neutral-900 bg-neutral-900/60 px-4 pt-3">
          <ol className="flex gap-2 overflow-x-auto pb-3">
            {list.map(view => {
              const selected = view.key === current.key;
              return (
                <li key={view.key} className="shrink-0">
                  <button type="button" onClick={() => onStage(view.key)} aria-current={selected ? 'step' : undefined}
                    className={`block w-32 rounded text-left ${selected ? 'ring-2 ring-teak-500' : view.rejected ? 'ring-1 ring-red-400/60 hover:ring-red-300' : 'ring-1 ring-neutral-700 hover:ring-neutral-500'}`}>
                    <span className="block aspect-[3/2] overflow-hidden rounded-t" style={view.transparent ? checkerboard : undefined}>
                      <img src={view.url} alt="" className="h-full w-full object-contain" />
                    </span>
                    <span className="flex items-baseline gap-1.5 px-2 py-1 text-[11px]">
                      {view.number !== undefined && <span className={`tabular font-semibold ${selected ? 'text-teak-400' : 'text-neutral-500'}`}>{view.number}</span>}
                      <span className={`truncate ${view.rejected ? 'text-red-300' : selected ? 'text-neutral-100' : 'text-neutral-400'}`} title={view.label}>{view.label}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>
      )}

      <div ref={setArea} className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-4">
        <div className="relative max-h-full" style={current.transparent && !comparing ? checkerboard : undefined}>
          {comparing ? (
            <div className="relative">
              <img src={original.url} alt={`Original of ${item.file.name}`} className="block w-auto max-w-full object-contain" style={fit} />
              <img src={current.url} alt={`${current.label} of ${item.file.name}`}
                className="absolute inset-0 h-full w-full object-contain"
                style={{ clipPath: `inset(0 0 0 ${split}%)`, ...(current.transparent ? checkerboard : {}) }} />
              <span aria-hidden className="absolute inset-y-0 w-px bg-teak-400" style={{ left: `${split}%` }} />
              <span className="absolute left-2 top-2 rounded-sm bg-neutral-950/80 px-1.5 py-0.5 text-[11px]">Original</span>
              <span className="absolute right-2 top-2 rounded-sm bg-neutral-950/80 px-1.5 py-0.5 text-[11px]">{current.label}</span>
            </div>
          ) : changing ? (
            changesUrl
              ? <img src={changesUrl} alt={`What changed from ${previousView?.label} to ${current.label}`} className="block w-auto max-w-full object-contain" style={fit} />
              : <p className="text-sm text-neutral-400">Working out what changed…</p>
          ) : (
            <img src={processing ? item.previewUrl : current.url} alt={`${current.label} of ${item.file.name}`}
              className={`block w-auto max-w-full object-contain ${processing ? 'opacity-40' : ''}`} style={fit} />
          )}
        </div>
        {processing && (
          <div role="status" className="absolute inset-x-0 bottom-6 mx-auto w-fit rounded bg-neutral-950/90 px-4 py-2.5 text-center">
            <p className="text-sm text-neutral-100">{progress || 'Working on this photo'}</p>
            <p className="tabular text-xs text-neutral-400">{elapsed.toFixed(1)} s</p>
          </div>
        )}
      </div>

      <div className="space-y-3 border-t border-neutral-900 bg-neutral-900/60 px-4 py-3">
        {item.status === 'error' && item.error && (
          <p role="alert" className="text-sm text-red-300">{item.error}</p>
        )}
        {stale && item.resultUrl && (
          <p className="text-sm text-neutral-300">This result was made with earlier settings. Generate it again to apply the current ones.</p>
        )}
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-neutral-400">
          <span className="truncate text-sm text-neutral-200">{item.file.name}</span>
          {item.model && <span>Model: {item.model}</span>}
          {item.stages && (
            <span title="How closely the model kept your photo's framing. Below 0.50 it moved the furniture.">
              Line-up match: <span className="tabular">{item.stages.score.toFixed(2)}</span>
            </span>
          )}
          {item.stages?.furnitureRestored === false && (
            <span className="text-amber-300">{item.stages.moved
              ? 'The model moved the furniture, so this is its own drawing of it, not your photo'
              : "The model's own furniture, lined up with your photo"}</span>
          )}
          {item.processingTimeMs !== undefined && item.status === 'completed' && (
            <span>Took <span className="tabular">{(item.processingTimeMs / 1000).toFixed(1)}</span> s</span>
          )}
        </div>
        {onWideFrame && item.status === 'completed' && item.stages?.furnitureRestored === false &&
          item.stages.rawUrl && item.stages.croppedUrl && (
          <fieldset className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <legend className="sr-only">Framing of the result</legend>
            <span className="text-sm text-neutral-300">Framing</span>
            <span className="inline-flex overflow-hidden rounded border border-neutral-600">
              {([[false, 'As photographed'], [true, 'Wider, no crop']] as const).map(([wide, label]) => (
                <button key={label} type="button" aria-pressed={!!item.stages?.wide === wide}
                  onClick={() => onWideFrame(wide)}
                  className={`px-3 py-1.5 text-sm ${!!item.stages?.wide === wide ? 'bg-teak-500 text-neutral-950' : 'text-neutral-200 hover:bg-neutral-700'}`}>
                  {label}
                </button>
              ))}
            </span>
            <span className="text-xs text-neutral-400">
              {item.stages.wide ? 'The model\'s whole image: more of the garden, furniture smaller in the frame.' : 'Cropped back to your photo\'s framing.'}
            </span>
          </fieldset>
        )}
        {list.length > 1 && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <label className="flex items-center gap-2 text-sm text-neutral-300">
              <input type="checkbox" checked={compare} onChange={event => setCompare(event.target.checked)}
                disabled={current.key === 'original'} className="accent-teak-500" />
              Compare with original
            </label>
            {comparing && (
              <input type="range" min={0} max={100} value={split} onChange={event => setSplit(Number(event.target.value))}
                aria-label="Comparison divider" className="w-48 accent-teak-500" />
            )}
            <label className="flex items-center gap-2 text-sm text-neutral-300">
              <input type="checkbox" checked={showChanges} onChange={event => setShowChanges(event.target.checked)}
                disabled={!previousView} className="accent-teak-500" />
              Show what changed{previousView ? ` from ${previousView.label.toLowerCase()}` : ''}
            </label>
          </div>
        )}
        {current.key === 'final' && isReference && (
          <p className="text-xs text-neutral-400">This photo is the colour reference, so stage 5 is the same as stage 4. The other photos are matched to it.</p>
        )}
        {changing && (
          <p className="text-xs text-neutral-400">Bright areas changed between the two stages; black is unchanged. Differences are amplified five times.</p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" disabled={primaryDisabled} onClick={onPrimary}>{primaryLabel}</Button>
          {item.stages && (
            <Button disabled={busy} onClick={onRegenerateBackground}
              title="A new Nano Banana request for stage 2 only. Uses API credit.">
              Regenerate background
            </Button>
          )}
          {current.key !== 'original' && !processing && (
            <a href={current.url} download={`${current.file}.${extensionOf(current.url)}`}
              className="inline-flex items-center rounded border border-neutral-600 px-3 py-2 text-sm text-neutral-100 hover:border-neutral-400">
              Download this stage
            </a>
          )}
          {item.resultUrl && !stale && (
            <Button disabled={!canDownload} onClick={onDownload}>{downloadLabel}</Button>
          )}
        </div>
        {footer}
      </div>
    </main>
  );
};

export default StageViewer;
