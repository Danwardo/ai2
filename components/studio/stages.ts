import type { ImageItem } from '../../types';

export type StageKey = 'original' | 'cutout' | 'background' | 'colour' | 'edges' | 'final' | 'result';

export interface StageView {
  key: StageKey;
  /** Shown on the filmstrip frame; stages of the pipeline are numbered 1 to 5. */
  number?: number;
  label: string;
  url: string;
  /** File name without extension, for downloads and the test pack. */
  file: string;
  transparent?: boolean;
}

export const baseName = (item: ImageItem) => item.file.name.replace(/\.[^.]+$/, '');

/** The images to show for one photo, in pipeline order. */
export function stageList(item: ImageItem): StageView[] {
  const base = baseName(item);
  const list: StageView[] = [{ key: 'original', label: 'Original', url: item.previewUrl, file: `${base}-0-original` }];
  const s = item.stages;
  if (s) {
    list.push(
      { key: 'cutout', number: 1, label: 'Cutout', url: s.cutoutUrl, file: `${base}-1-cutout`, transparent: true },
      { key: 'background', number: 2, label: 'Background', url: s.backgroundUrl, file: `${base}-2-background` },
      { key: 'colour', number: 3, label: 'Colour cast', url: s.colourUrl, file: `${base}-3-colour-cast` },
      { key: 'edges', number: 4, label: 'Edges and shadows', url: s.edgesUrl, file: `${base}-4-edges-shadows` },
      { key: 'final', number: 5, label: 'Batch colour', url: s.finalUrl, file: `${base}-5-final` },
    );
  } else if (item.resultUrl) {
    list.push({ key: 'result', label: 'Result', url: item.resultUrl, file: `${base}-result` });
  }
  return list;
}
