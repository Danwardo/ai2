import React, { useState } from 'react';
import type { ImageItem } from '../../types';
import { Button } from './ui';

interface PhotoRailProps {
  images: ImageItem[];
  activeId: string | null;
  sceneSourceId?: string;
  colourRefId: string | null;
  busy: boolean;
  onSelect: (id: string) => void;
  onRemove: (id: string, event: React.MouseEvent) => void;
  onAdd: () => void;
  onClear: () => void;
  onLoadSamples: () => void;
  loadingSamples?: boolean;
  onDropFiles: (files: File[]) => void;
  /** True when the item's result was made with earlier settings. */
  isStale: (item: ImageItem) => boolean;
}

function statusText(item: ImageItem, stale: boolean) {
  if (item.status === 'processing') return { text: 'Working…', tone: 'text-teak-300' };
  if (item.status === 'error') return { text: 'Failed', tone: 'text-red-300' };
  if (item.status === 'completed' && item.resultUrl) {
    if (stale) return { text: 'Earlier settings', tone: 'text-neutral-400' };
    const time = item.processingTimeMs ? ` in ${(item.processingTimeMs / 1000).toFixed(0)} s` : '';
    return { text: `Done${time}`, tone: 'text-emerald-300' };
  }
  return { text: 'Not started', tone: 'text-neutral-500' };
}

/** Contact sheet of the batch. Shows the finished photo once there is one. */
const PhotoRail: React.FC<PhotoRailProps> = ({
  images, activeId, sceneSourceId, colourRefId, busy, onSelect, onRemove, onAdd, onClear, onLoadSamples, loadingSamples, onDropFiles, isStale,
}) => {
  const [dragging, setDragging] = useState(false);
  const drop = (event: React.DragEvent<HTMLElement>) => {
    event.preventDefault();
    setDragging(false);
    const files = Array.from<File>(event.dataTransfer?.files ?? []).filter(file => file.type.startsWith('image/'));
    if (files.length) onDropFiles(files);
  };

  return (
    <aside aria-labelledby="photos-title"
      onDragOver={event => { event.preventDefault(); setDragging(true); }}
      onDragLeave={() => setDragging(false)}
      onDrop={drop}
      className={`flex min-h-0 flex-col border-r border-neutral-800 ${dragging ? 'bg-neutral-800/60' : ''}`}>
      <div className="flex items-center justify-between gap-2 px-4 py-4">
        <h2 id="photos-title" className="text-[15px] font-semibold tracking-tight">
          Photos <span className="tabular font-normal text-neutral-400">{images.length}</span>
        </h2>
        <div className="flex items-center gap-1">
          {images.length > 0 && <Button variant="quiet" className="px-2 py-1 text-xs" disabled={busy} onClick={onClear}>Clear</Button>}
          <Button className="px-2.5 py-1 text-xs" onClick={onAdd}>Add photos</Button>
        </div>
      </div>

      {images.length === 0 ? (
        <div className="mx-4 mb-4 flex flex-1 flex-col items-center justify-center gap-3 rounded border border-dashed border-neutral-700 p-6 text-center">
          <p className="text-sm text-neutral-200">Drop furniture photos here</p>
          <p className="text-xs text-neutral-400">Full-size camera originals give the sharpest results.</p>
          <Button onClick={onAdd}>Add photos</Button>
          <Button variant="quiet" className="text-xs" disabled={loadingSamples} onClick={onLoadSamples}>{loadingSamples ? 'Loading the test photos…' : 'Load the four test photos'}</Button>
        </div>
      ) : (
        <ul className="grid min-h-0 flex-1 grid-cols-2 content-start gap-3 overflow-y-auto px-4 pb-4">
          {images.map(item => {
            const stale = isStale(item);
            const status = statusText(item, stale);
            const selected = item.id === activeId;
            const thumb = item.resultUrl && !stale ? item.resultUrl : item.previewUrl;
            return (
              <li key={item.id} className="group relative">
                <button type="button" onClick={() => onSelect(item.id)} aria-current={selected}
                  className={`block w-full rounded text-left outline-offset-2 ${selected ? 'ring-2 ring-teak-500' : 'ring-1 ring-neutral-800 hover:ring-neutral-600'}`}>
                  <span className="relative block aspect-[4/3] overflow-hidden rounded-t bg-neutral-800">
                    <img src={thumb} alt="" className="h-full w-full object-cover" />
                    {item.status === 'processing' && <span className="absolute inset-0 animate-pulse bg-neutral-950/50" />}
                  </span>
                  <span className="block space-y-0.5 px-2 py-1.5">
                    <span className="block truncate text-xs text-neutral-200" title={item.file.name}>{item.file.name}</span>
                    <span className={`block text-[11px] ${status.tone}`}>{status.text}</span>
                    {(item.id === sceneSourceId || item.id === colourRefId) && (
                      <span className="flex flex-wrap gap-1 pt-0.5">
                        {item.id === sceneSourceId && <span className="rounded-sm bg-neutral-800 px-1.5 py-px text-[10px] text-neutral-300">Scene</span>}
                        {item.id === colourRefId && <span className="rounded-sm bg-teak-900 px-1.5 py-px text-[10px] text-teak-200">Colour reference</span>}
                      </span>
                    )}
                    {item.longEdge !== undefined && item.longEdge < 2400 && (
                      <span className="block text-[11px] text-amber-300/90" title="The model keeps the detail it is given. A full-size camera original gives sharper grain and edges.">
                        Small: {item.longEdge}px
                      </span>
                    )}
                  </span>
                </button>
                <button type="button" onClick={event => onRemove(item.id, event)} disabled={busy}
                  aria-label={`Remove ${item.file.name}`}
                  className="absolute right-1.5 top-1.5 rounded bg-neutral-950/80 px-1.5 text-sm leading-6 text-neutral-200 opacity-0 transition-opacity hover:text-white focus:opacity-100 group-hover:opacity-100 disabled:hidden">
                  ×
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </aside>
  );
};

export default PhotoRail;
