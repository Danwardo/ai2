import type { ImageItem } from '../../types';
import { ALIGN_THRESHOLD } from '../../services/registration';

export type StageKey = string;

export interface StageView {
  key: StageKey;
  /** Shown on the filmstrip frame; stages of the pipeline are numbered 1 to 5. */
  number?: number;
  label: string;
  url: string;
  /** File name without extension, for downloads and the test pack. */
  file: string;
  transparent?: boolean;
  /** The stage this one is compared with by "Show what changed". */
  previous?: StageKey;
  rejected?: boolean;
}

export const baseName = (item: ImageItem) => item.file.name.replace(/\.[^.]+$/, '');

/** The images to show for one photo, in pipeline order, with any rejected attempts after the original. */
export function stageList(item: ImageItem): StageView[] {
  const base = baseName(item);
  const list: StageView[] = [{ key: 'original', label: 'Original', url: item.previewUrl, file: `${base}-0-original` }];
  (item.rejected ?? []).forEach((attempt, index) => list.push({
    key: `rejected-${index}`, label: `Rejected ${index + 1}, match ${attempt.score.toFixed(2)}`, url: attempt.url,
    file: `${base}-x-rejected-attempt-${index + 1}`, previous: 'original', rejected: true,
  }));
  const s = item.stages;
  if (s) {
    if (s.rawUrl) {
      const by = item.model?.startsWith('gpt-image') ? 'GPT Image' : 'Nano Banana';
      list.push({ key: 'raw', label: s.padded ? `${by} as returned, wider frame` : `${by} as returned`,
        url: s.rawUrl, file: `${base}-2a-nano-banana-raw`, previous: 'original' });
    }
    list.push(
      { key: 'cutout', number: 1, label: 'Cutout', url: s.cutoutUrl, file: `${base}-1-cutout`, transparent: true },
    );
    if (s.gardenUrl) {
      list.push({ key: 'garden', label: 'Garden pass', url: s.gardenUrl, file: `${base}-2b-garden-pass`, previous: 'original' });
    }
    const realLawn = s.groundMode === 'refresh' && !s.gardenUrl;
    const skipped = s.furnitureRestored === false ? (s.moved ? 'skipped (moved)' : "skipped (model's furniture)") : '';
    list.push({ key: 'background', number: 2, label: realLawn ? 'Background, real lawn kept' : 'Background', url: s.backgroundUrl,
      file: `${base}-2-background`, previous: s.gardenUrl ? 'garden' : 'original' });
    if (s.relightUrl) {
      const used = (s.relightScore ?? 0) >= ALIGN_THRESHOLD;
      list.push({ key: 'relight', label: used ? 'Relight pass' : `Relight pass (not used, match ${(s.relightScore ?? 0).toFixed(2)})`,
        url: s.relightUrl, file: `${base}-2c-relight-pass`, previous: 'background', rejected: !used });
    }
    list.push(
      { key: 'colour', number: 3, label: skipped ? `Colour cast, ${skipped}` : 'Colour cast', url: s.colourUrl, file: `${base}-3-colour-cast`, previous: 'background' },
      { key: 'edges', number: 4, label: skipped ? `Edges, ${skipped}` : 'Edges and shadows', url: s.edgesUrl, file: `${base}-4-edges-shadows`, previous: 'colour' },
      { key: 'final', number: 5, label: 'Batch colour', url: s.finalUrl, file: `${base}-5-final`, previous: 'edges' },
    );
  } else if (item.resultUrl) {
    list.push({ key: 'result', label: 'Result', url: item.resultUrl, file: `${base}-result`, previous: 'original' });
  }
  return list;
}
