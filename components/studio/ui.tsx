import React from 'react';

/*
 * Shared controls for Scene Studio. Neutral greys keep the workspace from colouring how photos are judged;
 * teak marks only the selected item and the main action.
 */

export const inputClass =
  'block w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-2 text-sm text-neutral-100 placeholder:text-neutral-500 focus:border-teak-500 focus:outline-none disabled:opacity-50';

type ButtonVariant = 'primary' | 'secondary' | 'quiet';
const buttonClasses: Record<ButtonVariant, string> = {
  primary: 'bg-teak-500 text-neutral-950 hover:bg-teak-400 font-semibold disabled:bg-neutral-800 disabled:text-neutral-500 disabled:opacity-100',
  secondary: 'border border-neutral-600 text-neutral-100 hover:border-neutral-400',
  quiet: 'text-neutral-300 hover:text-neutral-100 underline-offset-4 hover:underline',
};

export function Button({ variant = 'secondary', className = '', ...props }:
  React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant }) {
  return (
    <button type="button" {...props}
      className={`inline-flex items-center justify-center gap-2 rounded px-3 py-2 text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${buttonClasses[variant]} ${className}`} />
  );
}

/** A panel section in the right column. Collapsible, keyboard accessible. */
export function Section({ title, aside, children, defaultOpen = true }: {
  title: string; aside?: React.ReactNode; children: React.ReactNode; defaultOpen?: boolean;
}) {
  return (
    <details open={defaultOpen} className="group border-b border-neutral-800 [&_summary::-webkit-details-marker]:hidden">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-5 py-4">
        <h2 className="text-[15px] font-semibold tracking-tight text-neutral-100">{title}</h2>
        <span className="flex items-center gap-3 text-xs text-neutral-400">
          {aside}
          <span aria-hidden className="transition-transform group-open:rotate-180">⌄</span>
        </span>
      </summary>
      <div className="space-y-4 px-5 pb-5">{children}</div>
    </details>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: React.ReactNode; children: React.ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="block text-[13px] font-medium text-neutral-200">{label}</span>
      {children}
      {hint && <span className="block text-xs leading-relaxed text-neutral-400">{hint}</span>}
    </label>
  );
}

export function Slider({ label, value, min, max, step = 1, onChange, hint, disabled }: {
  label: string; value: number; min: number; max: number; step?: number;
  onChange: (value: number) => void; hint?: string; disabled?: boolean;
}) {
  return (
    <label className="block">
      <span className="flex items-baseline justify-between text-[13px] text-neutral-200">
        <span>{label}</span>
        <span className="tabular text-xs text-neutral-400">{value > 0 && min < 0 ? `+${value}` : value}</span>
      </span>
      <input type="range" min={min} max={max} step={step} value={value} disabled={disabled}
        onChange={event => onChange(Number(event.target.value))}
        className="mt-1.5 w-full accent-teak-500 disabled:opacity-40" />
      {hint && <span className="block text-xs text-neutral-500">{hint}</span>}
    </label>
  );
}

export function Toggle({ checked, onChange, label, description, disabled }: {
  checked: boolean; onChange: (checked: boolean) => void; label: string; description?: React.ReactNode; disabled?: boolean;
}) {
  return (
    <label className="flex items-start gap-3">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={event => onChange(event.target.checked)}
        className="mt-0.5 h-4 w-4 shrink-0 accent-teak-500" />
      <span className="space-y-0.5">
        <span className="block text-[13px] font-medium text-neutral-200">{label}</span>
        {description && <span className="block text-xs leading-relaxed text-neutral-400">{description}</span>}
      </span>
    </label>
  );
}

/** Checkerboard behind transparent images (the cutout). */
export const checkerboard: React.CSSProperties = {
  backgroundColor: '#3f3f3f',
  backgroundImage: 'linear-gradient(45deg, #525252 25%, transparent 25%), linear-gradient(-45deg, #525252 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #525252 75%), linear-gradient(-45deg, transparent 75%, #525252 75%)',
  backgroundSize: '16px 16px',
  backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0',
};
