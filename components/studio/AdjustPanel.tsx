import { ALIGN_THRESHOLD } from '../../services/registration';
import React from 'react';
import type { PhotoStages } from '../../types';
import type { StageSettings } from '../../services/colourLogic';
import { Button, Slider } from './ui';
import type { StageKey } from './stages';

interface AdjustPanelProps {
  stages: PhotoStages;
  isReference: boolean;
  gradeStrength: number;
  busy: boolean;
  onSettings: (change: Partial<StageSettings>) => void;
  onShowStage: (stage: StageKey) => void;
  onApplyToAll: () => void;
  onReset: () => void;
  onUseAsReference: () => void;
  onGradeStrength: (value: number) => void;
}

function Group({ number, title, children }: { number: number; title: string; children: React.ReactNode }) {
  return (
    <fieldset className="space-y-3">
      <legend className="mb-1 flex items-baseline gap-2 text-[13px] font-semibold text-neutral-100">
        <span className="tabular text-teak-400">{number}</span>{title}
      </legend>
      {children}
    </fieldset>
  );
}

/**
 * Stages 3 to 5 for the selected photo. Changes re-render in the browser within a second; no API call.
 * Moving a control shows the stage it changes.
 */
const AdjustPanel: React.FC<AdjustPanelProps> = ({
  stages, isReference, gradeStrength, busy, onSettings, onShowStage, onApplyToAll, onReset, onUseAsReference, onGradeStrength,
}) => {
  const s = stages.settings;
  const set = (stage: StageKey, change: Partial<StageSettings>) => {
    onShowStage(stage);
    onSettings(change);
  };
  return (
    <div className="space-y-6">
      <Group number={3} title="Colour cast">
        <Slider label="Match the scene's light" value={s.colourCast} min={0} max={100}
          hint={stages.relightUrl && (stages.relightScore ?? 0) >= ALIGN_THRESHOLD
            ? 'Light taken from the relight pass. 0 leaves the furniture as photographed'
            : stages.relightUrl ? 'The relight pass did not line up, so there is little light to take. 0 leaves the furniture as photographed'
            : '0 leaves the furniture as photographed'}
          onChange={value => set('colour', { colourCast: value })} />
        <Slider label="Warmth" value={s.warmth} min={-50} max={50} onChange={value => set('colour', { warmth: value })} />
        <Slider label="Brightness" value={s.brightness} min={-50} max={50} onChange={value => set('colour', { brightness: value })} />
      </Group>

      <Group number={4} title="Edges and shadows">
        <Slider label="Tighten edges" value={s.edgeTighten} min={0} max={100}
          hint="Removes the fringe of old background around the furniture"
          onChange={value => set('edges', { edgeTighten: value })} />
        <Slider label="Soften outline" value={s.edgeSoftness} min={0} max={4} step={0.5}
          onChange={value => set('edges', { edgeSoftness: value })} />
        <Slider label="Extra contact shadow" value={s.contactShadow} min={0} max={100}
          hint="Added under the feet, on top of the model's own shadows"
          onChange={value => set('edges', { contactShadow: value })} />
      </Group>

      <Group number={5} title="Batch colour">
        {isReference
          ? <p className="text-xs leading-relaxed text-teak-200">This photo is the colour reference. The other photos are matched to it.</p>
          : <Button className="w-full" disabled={busy} onClick={() => { onShowStage('final'); onUseAsReference(); }}>
              Use this photo as the colour reference
            </Button>}
        <Slider label="Match strength, all photos" value={gradeStrength} min={0} max={100}
          hint="Exposure, colour cast and saturation matched to the reference"
          onChange={value => { onShowStage('final'); onGradeStrength(value); }} />
      </Group>

      <div className="flex flex-wrap gap-2">
        <Button disabled={busy} onClick={onApplyToAll}>Apply to all photos</Button>
        <Button variant="quiet" disabled={busy} onClick={onReset}>Reset this photo</Button>
      </div>
    </div>
  );
};

export default AdjustPanel;
