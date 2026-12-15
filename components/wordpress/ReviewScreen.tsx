import React, { useEffect, useState } from 'react';
import { Button } from '../studio/ui';
import {
  applyChanges, discardImages, listPending, listProducts, restoreImages, type WpImage, type WpPendingImage, type WpProduct,
} from '../../services/wordpress';

interface ReviewScreenProps {
  /** Changes whenever new photos are stored, to reload. */
  refreshKey: number;
  onCount: (count: number) => void;
  /** A product opened from Products ("Edit images"), shown first even with no new photos. */
  editing: number | null;
}

/** What happens to one of the product's images when the changes are saved. */
interface Choice { use: boolean; version: number; variant: 'main' | 'wide' }

const dateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

interface Viewing { name: string; before: string | null; after: string }

/** Before and after, full size, for judging one photo properly. */
const Lightbox: React.FC<{ viewing: Viewing; onClose: () => void }> = ({ viewing, onClose }) => {
  const [showNew, setShowNew] = useState(true);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
      if (event.key === ' ' && viewing.before) { event.preventDefault(); setShowNew(value => !value); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, viewing.before]);
  return (
    <div role="dialog" aria-modal="true" aria-label={`${viewing.name}, full size`} className="fixed inset-0 z-50 flex flex-col bg-neutral-950/95">
      <div className="flex flex-wrap items-center gap-3 border-b border-neutral-800 px-5 py-3">
        <span className="text-sm font-medium text-neutral-100">{viewing.name}</span>
        {viewing.before && (
          <span className="inline-flex overflow-hidden rounded border border-neutral-600" role="group" aria-label="Show">
            {([[false, 'Now on the site'], [true, 'New']] as const).map(([isNew, label]) => (
              <button key={label} type="button" aria-pressed={showNew === isNew} onClick={() => setShowNew(isNew)}
                className={`px-3 py-1.5 text-sm ${showNew === isNew ? 'bg-teak-500 text-neutral-950' : 'text-neutral-200 hover:bg-neutral-800'}`}>
                {label}
              </button>
            ))}
          </span>
        )}
        <span className="text-xs text-neutral-500">{viewing.before ? 'Space switches between them. ' : ''}Esc closes.</span>
        <Button className="ml-auto" onClick={onClose} autoFocus>Close</Button>
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center p-4" onClick={onClose}>
        <img src={showNew || !viewing.before ? viewing.after : viewing.before} alt={showNew ? 'New photo' : 'Photo now on the site'}
          onClick={event => event.stopPropagation()} className="max-h-full max-w-full object-contain" />
      </div>
    </div>
  );
};

function Segmented<T extends string | boolean>({ value, options, onChange, label }: {
  value: T; options: readonly (readonly [T, string])[]; onChange: (value: T) => void; label: string;
}) {
  return (
    <span className="inline-flex overflow-hidden rounded border border-neutral-600" role="group" aria-label={label}>
      {options.map(([option, text]) => (
        <button key={String(option)} type="button" aria-pressed={value === option} onClick={() => onChange(option)}
          className={`px-2.5 py-1 text-xs ${value === option ? 'bg-teak-500 text-neutral-950' : 'text-neutral-200 hover:bg-neutral-700'}`}>
          {text}
        </button>
      ))}
    </span>
  );
}

/** One product: its images as they are now, the new photos for them, and what to change. */
const ProductEditor: React.FC<{
  product: WpProduct;
  onChanged: (product: WpProduct) => void;
  onView: (viewing: Viewing) => void;
}> = ({ product, onChanged, onView }) => {
  const [choices, setChoices] = useState<Record<number, Choice>>({});
  const [remove, setRemove] = useState<number[]>([]);
  const [working, setWorking] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const pendingFor = (sourceId: number) => product.pending.find(entry => entry.sourceId === sourceId);
  const choice = (entry: WpPendingImage): Choice =>
    choices[entry.sourceId] ?? { use: !!entry.source, version: entry.versions.length - 1, variant: 'main' };
  const setChoice = (entry: WpPendingImage, change: Partial<Choice>) =>
    setChoices(prev => ({ ...prev, [entry.sourceId]: { ...choice(entry), ...change } }));
  const toggleRemove = (id: number) => setRemove(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);

  const replacing = product.pending.filter(entry => entry.source && choice(entry).use && !remove.includes(entry.sourceId));
  const seen = product.pending.flatMap(entry => entry.versions.map(version => version.id));
  const lastChange = product.history.find(entry => !entry.restored);
  const orphans = product.pending.filter(entry => !entry.source);
  const changes = replacing.length + remove.length;

  const run = async (action: () => Promise<void>) => {
    setWorking(true);
    setError('');
    setMessage('');
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work. Try again.');
    } finally {
      setWorking(false);
    }
  };

  const save = () => run(async () => {
    const result = await applyChanges(product.id, {
      replace: replacing.map(entry => {
        const current = choice(entry);
        const version = entry.versions[current.version];
        return { sourceId: entry.sourceId, versionId: version.id, variant: current.variant === 'wide' && version.wide ? 'wide' as const : 'main' as const };
      }),
      remove, seen,
    });
    const parts = [];
    if (result.replaced) parts.push(`${result.replaced} replaced`);
    if (result.removed) parts.push(`${result.removed} taken off`);
    setMessage(`${parts.length ? parts.join(', ') + '.' : 'Nothing on the product changed.'}${result.kept ? ` ${result.kept} unused new photo${result.kept === 1 ? '' : 's'} kept in your media library.` : ''}`);
    setChoices({});
    setRemove([]);
    onChanged(result.product);
  });

  const deleteNew = () => run(async () => {
    setConfirmDelete(false);
    const result = await discardImages(product.id, seen);
    setMessage(`${result.discarded} new photo${result.discarded === 1 ? '' : 's'} deleted.`);
    setChoices({});
    onChanged(result.product);
  });

  const restore = () => run(async () => {
    const result = await restoreImages(product.id);
    setMessage(result.restored ? 'The previous images are back on the product.' : 'Nothing to put back.');
    setRemove([]);
    onChanged(result.product);
  });

  const tile = (image: WpImage, label: string) => {
    const entry = pendingFor(image.id);
    const removing = remove.includes(image.id);
    const current = entry ? choice(entry) : null;
    const version = entry && current ? entry.versions[current.version] : null;
    const shown = version && current ? (current.variant === 'wide' && version.wide ? version.wide : version.main) : null;
    return (
      <li key={image.id} className={`space-y-2 rounded p-3 ring-1 ${removing ? 'bg-neutral-900 ring-red-900/70' : current?.use ? 'bg-neutral-800/70 ring-teak-600/70' : 'bg-neutral-800/30 ring-neutral-800'}`}>
        <p className="flex items-baseline justify-between text-xs text-neutral-400">
          <span>{label}</span>
          {removing && <span className="text-red-300">Comes off the product</span>}
        </p>
        <div className={`grid gap-2 ${shown ? 'grid-cols-[2fr_3fr]' : 'grid-cols-1'} ${removing ? 'opacity-40' : ''}`}>
          <figure className="space-y-1">
            <button type="button" className="block w-full overflow-hidden rounded" title="See full size"
              onClick={() => onView({ name: `${product.name}, ${label.toLowerCase()}`, before: null, after: image.url })}>
              <img src={image.large} alt={`${label}, now on the site`} loading="lazy" className="aspect-[4/3] w-full bg-neutral-950 object-contain" />
            </button>
            <figcaption className="text-[11px] text-neutral-500">Now on the site</figcaption>
          </figure>
          {shown && entry && current && (
            <figure className="space-y-1">
              <button type="button" className="block w-full overflow-hidden rounded" title="See full size"
                onClick={() => onView({ name: `${product.name}, ${label.toLowerCase()}`, before: image.url, after: shown.url })}>
                <img src={shown.large} alt={`${label}, new`} loading="lazy" className="aspect-[4/3] w-full bg-neutral-950 object-contain" />
              </button>
              <figcaption className="text-[11px] text-neutral-500">
                New{entry.versions.length > 1 ? `, version ${current.version + 1} of ${entry.versions.length}` : ''}. Click to see full size
              </figcaption>
            </figure>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          {entry && current && !removing && (
            <>
              <Segmented label="This image" value={current.use} onChange={use => setChoice(entry, { use })}
                options={[[false, 'Keep current'], [true, 'Use new']] as const} />
              {entry.versions.length > 1 && current.use && (
                <span className="inline-flex items-center gap-1 text-xs text-neutral-300" role="group" aria-label="Version">
                  <button type="button" disabled={current.version === 0} onClick={() => setChoice(entry, { version: current.version - 1 })}
                    className="rounded px-1.5 py-0.5 hover:bg-neutral-700 disabled:opacity-30" aria-label="Earlier version">‹</button>
                  <span className="tabular">{current.version + 1}/{entry.versions.length}</span>
                  <button type="button" disabled={current.version === entry.versions.length - 1} onClick={() => setChoice(entry, { version: current.version + 1 })}
                    className="rounded px-1.5 py-0.5 hover:bg-neutral-700 disabled:opacity-30" aria-label="Later version">›</button>
                </span>
              )}
              {version?.wide && current.use && (
                <Segmented label="Framing" value={current.variant} onChange={variant => setChoice(entry, { variant })}
                  options={[['main', 'As photographed'], ['wide', 'Wider, no crop']] as const} />
              )}
            </>
          )}
          <label className="ml-auto flex items-center gap-1.5 text-xs text-neutral-300">
            <input type="checkbox" checked={removing} onChange={() => toggleRemove(image.id)} className="accent-red-500" />
            Take off the product
          </label>
        </div>
      </li>
    );
  };

  let galleryIndex = 0;
  const descriptions = Array.from(new Set(product.pending.flatMap(entry => entry.versions.map(version => version.description)).filter(Boolean)));
  return (
    <section aria-labelledby={`review-${product.id}`} className="space-y-4 border-t border-neutral-800 pt-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 max-w-3xl">
          <h3 id={`review-${product.id}`} className="text-base font-semibold text-neutral-100">
            {product.name} {product.sku && <span className="text-xs font-normal text-neutral-500">{product.sku}</span>}
          </h3>
          <p className="mt-1 flex flex-wrap gap-x-3 text-xs text-neutral-400">
            <a href={product.editUrl} target="_blank" rel="noreferrer" className="hover:text-neutral-200">Edit in WordPress</a>
            <a href={product.permalink} target="_blank" rel="noreferrer" className="hover:text-neutral-200">View product</a>
            {lastChange && (
              <span>
                Last change {dateFormat.format(new Date(lastChange.time * 1000))}: {lastChange.changes}.{' '}
                <button type="button" disabled={working} onClick={() => void restore()}
                  className="text-teak-300 underline underline-offset-2 hover:text-teak-200 disabled:opacity-50">Restore previous images</button>
              </span>
            )}
          </p>
          {descriptions.map(text => <p key={text} className="mt-1 text-xs leading-relaxed text-neutral-500">Scene: {text}</p>)}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {seen.length > 0 && (confirmDelete ? (
            <>
              <span className="text-sm text-neutral-300">Delete the {seen.length} new photo{seen.length === 1 ? '' : 's'}?</span>
              <Button onClick={() => void deleteNew()}>Delete them</Button>
              <Button variant="quiet" onClick={() => setConfirmDelete(false)}>Keep</Button>
            </>
          ) : (
            <Button disabled={working} onClick={() => setConfirmDelete(true)}>Delete new photos</Button>
          ))}
          <Button variant="primary" disabled={working || changes === 0} onClick={() => void save()}>
            {working ? 'Working…' : changes ? `Save ${changes} change${changes === 1 ? '' : 's'}` : 'Save changes'}
          </Button>
        </div>
      </div>
      {message && <p role="status" className="text-sm text-teak-300">{message}</p>}
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}

      <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {product.images.map(image => tile(image, image.role === 'featured' ? 'Main image' : `Gallery ${++galleryIndex}`))}
      </ul>
      {orphans.length > 0 && (
        <p className="text-xs text-neutral-500">
          Some new photos were made from images no longer on this product. Delete new photos removes them; saving keeps them in your media library.
        </p>
      )}
    </section>
  );
};

const ReviewScreen: React.FC<ReviewScreenProps> = ({ refreshKey, onCount, editing }) => {
  const [products, setProducts] = useState<WpProduct[]>([]);
  const [extra, setExtra] = useState<WpProduct | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [viewing, setViewing] = useState<Viewing | null>(null);

  const load = async () => {
    setError('');
    try {
      const result = await listPending();
      // Products already shown stay in view after their changes are saved, until a refresh.
      setProducts(prev => [...result.products, ...prev.filter(item => !result.products.some(fresh => fresh.id === item.id) && !item.pending.length)]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The new photos could not be loaded.');
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void load(); }, [refreshKey]);
  useEffect(() => onCount(products.reduce((sum, product) => sum + product.pending.reduce((n, entry) => n + entry.versions.length, 0), 0)), [products]);

  // A product opened from Products, even without new photos.
  useEffect(() => {
    if (!editing) { setExtra(null); return; }
    listProducts({ include: String(editing) }).then(result => setExtra(result.products[0] ?? null)).catch(() => setExtra(null));
  }, [editing]);

  const changed = (product: WpProduct) => {
    setProducts(prev => prev.map(item => item.id === product.id ? product : item));
    if (extra?.id === product.id) setExtra(product);
  };

  const list = [...(extra && !products.some(item => item.id === extra.id) ? [extra] : []), ...products];

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-neutral-900">
      <div className="mx-auto max-w-7xl space-y-8 px-5 py-6">
        <header className="flex flex-wrap items-baseline justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold" style={{ fontStretch: '88%' }}>Review</h2>
            <p className="mt-1 max-w-3xl text-sm text-neutral-400">
              For each image choose Keep current or Use new, tick any you want taken off the product, then save. Nothing
              is deleted: images replaced or taken off stay in your media library, unused new photos are kept there too,
              and Restore previous images puts the product back as it was.
            </p>
          </div>
          <Button onClick={() => { setLoading(true); setProducts([]); void load(); }} disabled={loading}>Refresh</Button>
        </header>

        {error && <p role="alert" className="rounded bg-red-950/40 px-4 py-3 text-sm text-red-200">{error}</p>}
        {loading && !list.length && <p className="text-sm text-neutral-400">Loading…</p>}
        {!loading && !list.length && !error && (
          <p className="text-sm text-neutral-400">
            No new photos to review. Each one appears here as soon as it is made. To take images off a product without
            new photos, use Edit images on Products.
          </p>
        )}
        {list.map(product => <ProductEditor key={product.id} product={product} onChanged={changed} onView={setViewing} />)}
      </div>
      {viewing && <Lightbox viewing={viewing} onClose={() => setViewing(null)} />}
    </div>
  );
};

export default ReviewScreen;
