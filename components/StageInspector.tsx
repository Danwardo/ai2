import React, { useState } from 'react';
import type { ImageItem, PhotoStages } from '../types';
import { DEFAULT_STAGE_SETTINGS, type StageSettings } from '../services/colourLogic';

type StageKey = 'original' | 'cutout' | 'background' | 'colour' | 'edges' | 'final';

interface StageInspectorProps {
  item: ImageItem;
  stages: PhotoStages;
  isReference: boolean;
  gradeStrength: number;
  busy: boolean;
  onSettings: (change: Partial<StageSettings>) => void;
  onApplyToAll: () => void;
  onRegenerate: () => void;
  onUseAsReference: () => void;
  onGradeStrength: (value: number) => void;
}

const checkerboard: React.CSSProperties = {
  backgroundColor: '#1e293b',
  backgroundImage: 'linear-gradient(45deg, #334155 25%, transparent 25%), linear-gradient(-45deg, #334155 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #334155 75%), linear-gradient(-45deg, transparent 75%, #334155 75%)',
  backgroundSize: '20px 20px',
  backgroundPosition: '0 0, 0 10px, 10px -10px, -10px 0',
};

function Slider({ label, value, min, max, step = 1, onChange, disabled, hint }: {
  label: string; value: number; min: number; max: number; step?: number;
  onChange: (value: number) => void; disabled?: boolean; hint?: string;
}) {
  return (
    <label className="block text-xs text-slate-300">
      <span className="flex justify-between">
        <span>{label}</span>
        <span className="tabular-nums text-slate-400">{value}</span>
      </span>
      <input type="range" min={min} max={max} step={step} value={value} disabled={disabled}
        onChange={event => onChange(Number(event.target.value))}
        className="mt-1 w-full accent-blue-500" />
      {hint && <span className="block text-[11px] text-slate-500">{hint}</span>}
    </label>
  );
}

/**
 * Shows every stage of one photo and the controls for each. Moving a slider re-renders stages 3 to 5 in
 * the browser; only "Regenerate background" calls Nano Banana again.
 */
const StageInspector: React.FC<StageInspectorProps> = ({
  item, stages, isReference, gradeStrength, busy,
  onSettings, onApplyToAll, onRegenerate, onUseAsReference, onGradeStrength,
}) => {
  const [selected, setSelected] = useState<StageKey>('final');
  const s = stages.settings;
  const base = item.file.name.replace(/\.[^.]+$/, '');

  const list: { key: StageKey; label: string; url: string; file: string }[] = [
    { key: 'original', label: 'Original', url: item.previewUrl, file: `${base}-0-original` },
    { key: 'cutout', label: '1 Cutout', url: stages.cutoutUrl, file: `${base}-1-cutout` },
    { key: 'background', label: '2 Background', url: stages.backgroundUrl, file: `${base}-2-background` },
    { key: 'colour', label: '3 Colour cast', url: stages.colourUrl, file: `${base}-3-colour-cast` },
    { key: 'edges', label: '4 Edges & shadows', url: stages.edgesUrl, file: `${base}-4-edges-shadows` },
    { key: 'final', label: '5 Batch colour', url: stages.finalUrl, file: `${base}-5-final` },
  ];
  const current = list.find(stage => stage.key === selected) ?? list[list.length - 1];
  const extension = current.url.startsWith('data:image/png') ? 'png' : current.url.startsWith('data:image/webp') ? 'webp' : 'jpg';
  const change = (key: StageKey, value: Partial<StageSettings>) => {
    setSelected(key);
    onSettings(value);
  };

  return (
    <section aria-labelledby="stages-title" className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4 space-y-4">
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id="stages-title" className="text-sm font-bold text-slate-100">Stages · {item.file.name}</h3>
        <span className="text-xs text-slate-400" title="How closely Nano Banana's result lines up with your photo. Below 0.60 it is retried.">
          Line-up match {stages.score.toFixed(2)}
        </span>
      </header>

      <div className="grid grid-cols-3 gap-2 sm:grid-cols-6" role="tablist" aria-label="Stages">
        {list.map(stage => (
          <button key={stage.key} type="button" role="tab" aria-selected={selected === stage.key}
            onClick={() => setSelected(stage.key)}
            className={`rounded-lg border p-1 text-left text-[11px] ${selected === stage.key ? 'border-blue-500 bg-blue-500/10 text-slate-100' : 'border-slate-700 text-slate-400 hover:border-slate-500'}`}>
            <span className="block aspect-[4/3] overflow-hidden rounded" style={stage.key === 'cutout' ? checkerboard : undefined}>
              <img src={stage.url} alt="" className="h-full w-full object-contain" />
            </span>
            <span className="mt-1 block truncate">{stage.label}</span>
          </button>
        ))}
      </div>

      <figure className="space-y-2">
        <div className="overflow-hidden rounded-xl border border-slate-800" style={current.key === 'cutout' ? checkerboard : undefined}>
          <img src={current.url} alt={`${current.label} of ${item.file.name}`} className="mx-auto max-h-[520px] w-full object-contain" />
        </div>
        <figcaption className="flex items-center justify-between text-xs text-slate-400">
          <span>{current.label}</span>
          <a href={current.url} download={`${current.file}.${extension}`} className="rounded-lg border border-slate-700 px-3 py-1.5 text-slate-200 hover:border-slate-500">
            Download this stage
          </a>
        </figcaption>
      </figure>

      <div className="grid gap-4 sm:grid-cols-2">
        <fieldset className="space-y-2 rounded-xl border border-slate-800 p-3">
          <legend className="px-1 text-xs font-semibold text-slate-200">2 Background</legend>
          <p className="text-[11px] text-slate-400">Nano Banana's garden, ground and shadows for this photo's camera angle.</p>
          <button type="button" disabled={busy} onClick={() => { setSelected('background'); onRegenerate(); }}
            className="w-full rounded-lg border border-slate-700 px-3 py-2 text-xs text-slate-200 hover:border-slate-500 disabled:opacity-40">
            Regenerate background (uses API credit)
          </button>
        </fieldset>

        <fieldset className="space-y-2 rounded-xl border border-slate-800 p-3">
          <legend className="px-1 text-xs font-semibold text-slate-200">3 Colour cast</legend>
          <Slider label="Match the scene's light" value={s.colourCast} min={0} max={100}
            hint="0 = furniture as photographed, 100 = full light and colour of the scene"
            onChange={value => change('colour', { colourCast: value })} />
          <Slider label="Warmth" value={s.warmth} min={-50} max={50} onChange={value => change('colour', { warmth: value })} />
          <Slider label="Brightness" value={s.brightness} min={-50} max={50} onChange={value => change('colour', { brightness: value })} />
        </fieldset>

        <fieldset className="space-y-2 rounded-xl border border-slate-800 p-3">
          <legend className="px-1 text-xs font-semibold text-slate-200">4 Edges &amp; shadows</legend>
          <Slider label="Tighten edges" value={s.edgeTighten} min={0} max={100}
            hint="Removes the fringe of the old background around the furniture"
            onChange={value => change('edges', { edgeTighten: value })} />
          <Slider label="Soften outline" value={s.edgeSoftness} min={0} max={4} step={0.5}
            onChange={value => change('edges', { edgeSoftness: value })} />
          <Slider label="Extra contact shadow" value={s.contactShadow} min={0} max={100}
            hint="Added under the feet, on top of the model's own shadows"
            onChange={value => change('edges', { contactShadow: value })} />
        </fieldset>

        <fieldset className="space-y-2 rounded-xl border border-slate-800 p-3">
          <legend className="px-1 text-xs font-semibold text-slate-200">5 Batch colour</legend>
          {isReference
            ? <p className="text-[11px] text-emerald-300">This photo is the colour reference. Every other photo is matched to it.</p>
            : <button type="button" disabled={busy} onClick={() => { setSelected('final'); onUseAsReference(); }}
                className="w-full rounded-lg border border-slate-700 px-3 py-2 text-xs text-slate-200 hover:border-slate-500 disabled:opacity-40">
                Use this photo as the colour reference
              </button>}
          <Slider label="Match strength (all photos)" value={gradeStrength} min={0} max={100}
            hint="Exposure, colour cast and saturation matched to the reference"
            onChange={value => { setSelected('final'); onGradeStrength(value); }} />
        </fieldset>
      </div>

      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy} onClick={onApplyToAll}
          className="rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-40">
          Apply these settings to all photos
        </button>
        <button type="button" disabled={busy} onClick={() => onSettings({ ...DEFAULT_STAGE_SETTINGS })}
          className="rounded-lg border border-slate-700 px-3 py-2 text-xs text-slate-200 hover:border-slate-500 disabled:opacity-40">
          Reset this photo
        </button>
      </div>
    </section>
  );
};

export default StageInspector;
