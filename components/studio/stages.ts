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
    // With the model's own image and no batch colour, the background is the result: shown once, as Result.
    const untouched = s.furnitureRestored === false && s.finalUrl === s.backgroundUrl;
    if (!untouched) {
      list.push({ key: 'background', number: 2, label: realLawn ? 'Background, real lawn kept' : 'Background', url: s.backgroundUrl,
        file: `${base}-2-background`, previous: s.gardenUrl ? 'garden' : 'original' });
    }
    if (s.relightUrl) {
      const used = (s.relightScore ?? 0) >= ALIGN_THRESHOLD;
      list.push({ key: 'relight', label: used ? 'Relight pass' : `Relight pass (not used, match ${(s.relightScore ?? 0).toFixed(2)})`,
        url: s.relightUrl, file: `${base}-2c-relight-pass`, previous: 'background', rejected: !used });
    }
    if (s.furnitureRestored === false) {
      // The model's own image, used as it came back: stages 3 and 4 do not apply, and 5 only when the
      // batch colour is on.
      const graded = s.finalUrl !== s.backgroundUrl;
      list.push({ key: 'final', number: graded ? 5 : undefined, label: graded ? 'Batch colour' : s.moved ? 'Result (furniture moved)' : 'Result',
        url: s.finalUrl, file: `${base}-5-final`, previous: graded ? 'background' : 'original' });
    } else {
      list.push(
        { key: 'colour', number: 3, label: 'Colour cast', url: s.colourUrl, file: `${base}-3-colour-cast`, previous: 'background' },
        { key: 'edges', number: 4, label: 'Edges and shadows', url: s.edgesUrl, file: `${base}-4-edges-shadows`, previous: 'colour' },
        { key: 'final', number: 5, label: 'Batch colour', url: s.finalUrl, file: `${base}-5-final`, previous: 'edges' },
      );
    }
  } else if (item.resultUrl) {
    list.push({ key: 'result', label: 'Result', url: item.resultUrl, file: `${base}-result`, previous: 'original' });
  }
  return list;
}
