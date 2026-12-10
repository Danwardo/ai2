import React, { useEffect, useState } from 'react';
import { Button } from '../studio/ui';
import {
  discardImages, listPending, replaceImages, restoreImages, type WpPendingImage, type WpProduct,
} from '../../services/wordpress';

interface ReviewScreenProps {
  /** Changes whenever the batch saves new photos, to reload. */
  refreshKey: number;
  onCount: (count: number) => void;
}

type Choice = { use: boolean; variant: 'main' | 'wide' };
const key = (productId: number, sourceId: number) => `${productId}:${sourceId}`;

interface Viewing { product: WpProduct; image: WpPendingImage; variant: 'main' | 'wide' }

/** Before and after, full size, for judging one photo properly. */
const Lightbox: React.FC<{ viewing: Viewing; onClose: () => void }> = ({ viewing, onClose }) => {
  const [showNew, setShowNew] = useState(true);
  const after = viewing.image[viewing.variant] ?? viewing.image.main!;
  const before = viewing.image.source;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
      if (event.key === ' ' && before) { event.preventDefault(); setShowNew(value => !value); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, before]);
  return (
    <div role="dialog" aria-modal="true" aria-label={`${viewing.product.name}, full size`}
      className="fixed inset-0 z-50 flex flex-col bg-neutral-950/95">
      <div className="flex flex-wrap items-center gap-3 border-b border-neutral-800 px-5 py-3">
        <span className="text-sm font-medium text-neutral-100">{viewing.product.name}</span>
        {before && (
          <span className="inline-flex overflow-hidden rounded border border-neutral-600" role="group" aria-label="Show">
            {([[false, 'Now on the site'], [true, 'New']] as const).map(([isNew, label]) => (
              <button key={label} type="button" aria-pressed={showNew === isNew} onClick={() => setShowNew(isNew)}
                className={`px-3 py-1.5 text-sm ${showNew === isNew ? 'bg-teak-500 text-neutral-950' : 'text-neutral-200 hover:bg-neutral-800'}`}>
                {label}
              </button>
            ))}
          </span>
        )}
        <span className="text-xs text-neutral-500">{before ? 'Space switches between them. ' : ''}Esc closes.</span>
        <Button className="ml-auto" onClick={onClose} autoFocus>Close</Button>
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center p-4" onClick={onClose}>
        <img src={showNew || !before ? after.url : before.url} alt={showNew ? 'New photo' : 'Photo now on the site'}
          onClick={event => event.stopPropagation()}
          className="max-h-full max-w-full object-contain" />
      </div>
    </div>
  );
};

const ReviewScreen: React.FC<ReviewScreenProps> = ({ refreshKey, onCount }) => {
  const [products, setProducts] = useState<WpProduct[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [working, setWorking] = useState<number | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState<number | null>(null);
  const [done, setDone] = useState<{ product: WpProduct; replaced: number; restored?: number }[]>([]);
  const [messages, setMessages] = useState<Record<number, string>>({});
  const [viewing, setViewing] = useState<Viewing | null>(null);

  const load = async () => {
    setError('');
    try {
      const result = await listPending();
      setProducts(result.products);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The photos awaiting review could not be loaded.');
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void load(); }, [refreshKey]);
  useEffect(() => onCount(products.reduce((sum, product) => sum + product.pending.length, 0)), [products]);

  const choice = (product: WpProduct, image: WpPendingImage): Choice =>
    choices[key(product.id, image.sourceId)] ?? { use: !!image.source, variant: 'main' };
  const setChoice = (product: WpProduct, image: WpPendingImage, change: Partial<Choice>) =>
    setChoices(prev => ({ ...prev, [key(product.id, image.sourceId)]: { ...choice(product, image), ...change } }));

  const afterChange = (product: WpProduct) =>
    setProducts(prev => product.pending.length
      ? prev.map(item => item.id === product.id ? product : item)
      : prev.filter(item => item.id !== product.id));

  const replace = async (product: WpProduct) => {
    const items = product.pending.filter(image => choice(product, image).use)
      .map(image => ({ sourceId: image.sourceId, variant: choice(product, image).variant }));
    if (!items.length) return;
    setWorking(product.id);
    setMessages(prev => ({ ...prev, [product.id]: '' }));
    try {
      const result = await replaceImages(product.id, items);
      afterChange(result.product);
      setDone(prev => [{ product: result.product, replaced: result.replaced }, ...prev.filter(entry => entry.product.id !== product.id)]);
      if (result.replaced < items.length) {
        setMessages(prev => ({ ...prev, [product.id]: `${items.length - result.replaced} could not be replaced: their old image is no longer on the product.` }));
      }
    } catch (err) {
      setMessages(prev => ({ ...prev, [product.id]: err instanceof Error ? err.message : 'The images could not be replaced.' }));
    } finally {
      setWorking(null);
    }
  };

  const discard = async (product: WpProduct) => {
    setConfirmDiscard(null);
    setWorking(product.id);
    try {
      const result = await discardImages(product.id);
      afterChange(result.product);
    } catch (err) {
      setMessages(prev => ({ ...prev, [product.id]: err instanceof Error ? err.message : 'The new photos could not be discarded.' }));
    } finally {
      setWorking(null);
    }
  };

  const restore = async (product: WpProduct) => {
    setWorking(product.id);
    try {
      const result = await restoreImages(product.id);
      setDone(prev => prev.map(entry => entry.product.id === product.id ? { ...entry, product: result.product, restored: result.restored } : entry));
    } catch (err) {
      setMessages(prev => ({ ...prev, [product.id]: err instanceof Error ? err.message : 'The previous images could not be put back.' }));
    } finally {
      setWorking(null);
    }
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-neutral-900">
      <div className="mx-auto max-w-6xl space-y-8 px-5 py-6">
        <header className="flex flex-wrap items-baseline justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold" style={{ fontStretch: '88%' }}>Review new photos</h2>
            <p className="mt-1 max-w-2xl text-sm text-neutral-400">
              Replacing puts the new photo on the product in the old one's place. The old photo stays in your media
              library, so it can be put back with Restore previous images.
            </p>
          </div>
          <Button onClick={() => { setLoading(true); void load(); }} disabled={loading}>Refresh</Button>
        </header>

        {error && <p role="alert" className="rounded bg-red-950/40 px-4 py-3 text-sm text-red-200">{error}</p>}

        {done.length > 0 && (
          <section aria-label="Replaced" className="space-y-2">
            {done.map(entry => (
              <p key={entry.product.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded border border-neutral-800 px-4 py-3 text-sm">
                <span className="font-medium text-neutral-100">{entry.product.name}</span>
                <span className="text-neutral-300">
                  {entry.restored !== undefined
                    ? `${entry.restored} previous image${entry.restored === 1 ? '' : 's'} put back.`
                    : `${entry.replaced} image${entry.replaced === 1 ? '' : 's'} replaced on the product.`}
                </span>
                {entry.restored === undefined && (
                  <button type="button" disabled={working === entry.product.id} onClick={() => void restore(entry.product)}
                    className="text-teak-300 underline underline-offset-2 hover:text-teak-200 disabled:opacity-50">
                    Restore previous images
                  </button>
                )}
                <a href={entry.product.permalink} target="_blank" rel="noreferrer" className="ml-auto text-neutral-400 hover:text-neutral-200">View product</a>
              </p>
            ))}
          </section>
        )}

        {loading && !products.length && <p className="text-sm text-neutral-400">Loading…</p>}
        {!loading && !products.length && !error && (
          <p className="text-sm text-neutral-400">Nothing is awaiting review. New photos appear here as a batch saves them.</p>
        )}

        {products.map(product => {
          const using = product.pending.filter(image => choice(product, image).use).length;
          const descriptions = Array.from(new Set(product.pending.map(image => image.description).filter(Boolean)));
          return (
            <section key={product.id} aria-labelledby={`review-${product.id}`} className="space-y-4 border-t border-neutral-800 pt-6">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0 max-w-3xl">
                  <h3 id={`review-${product.id}`} className="text-base font-semibold text-neutral-100">
                    {product.name} {product.sku && <span className="text-xs font-normal text-neutral-500">{product.sku}</span>}
                  </h3>
                  {descriptions.map(text => <p key={text} className="mt-1 text-xs leading-relaxed text-neutral-400">{text}</p>)}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {confirmDiscard === product.id ? (
                    <>
                      <span className="text-sm text-neutral-300">Delete these {product.pending.length} new photos?</span>
                      <Button onClick={() => void discard(product)}>Delete them</Button>
                      <Button variant="quiet" onClick={() => setConfirmDiscard(null)}>Keep</Button>
                    </>
                  ) : (
                    <Button disabled={working === product.id} onClick={() => setConfirmDiscard(product.id)}>Discard</Button>
                  )}
                  <Button variant="primary" disabled={working === product.id || using === 0} onClick={() => void replace(product)}>
                    {working === product.id ? 'Working…' : `Replace ${using} image${using === 1 ? '' : 's'}`}
                  </Button>
                </div>
              </div>
              {messages[product.id] && <p role="alert" className="text-sm text-red-300">{messages[product.id]}</p>}

              <ul className="grid gap-5 md:grid-cols-2">
                {product.pending.map(image => {
                  const current = choice(product, image);
                  const shown = image[current.variant] ?? image.main!;
                  return (
                    <li key={image.sourceId} className={`space-y-2 rounded p-3 ${current.use ? 'bg-neutral-800/70 ring-1 ring-teak-600/70' : 'bg-neutral-800/30 ring-1 ring-neutral-800'}`}>
                      <div className="grid grid-cols-[2fr_3fr] gap-2">
                        <figure className="space-y-1">
                          {image.source
                            ? <img src={image.source.large} alt="Now on the site" loading="lazy" className="aspect-[4/3] w-full rounded bg-neutral-950 object-contain" />
                            : <div className="flex aspect-[4/3] items-center justify-center rounded bg-neutral-900 p-2 text-center text-xs text-neutral-500">No longer on the product</div>}
                          <figcaption className="text-[11px] text-neutral-500">Now on the site</figcaption>
                        </figure>
                        <figure className="space-y-1">
                          <button type="button" onClick={() => setViewing({ product, image, variant: current.variant })}
                            className="block w-full overflow-hidden rounded" title="See full size">
                            <img src={shown.large} alt="New photo" loading="lazy" className="aspect-[4/3] w-full bg-neutral-950 object-contain" />
                          </button>
                          <figcaption className="text-[11px] text-neutral-500">New. Click to see full size</figcaption>
                        </figure>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                        <label className="flex items-center gap-2 text-sm text-neutral-200">
                          <input type="checkbox" checked={current.use} disabled={!image.source}
                            onChange={event => setChoice(product, image, { use: event.target.checked })} className="accent-teak-500" />
                          Replace this image
                        </label>
                        {image.wide && (
                          <span className="inline-flex overflow-hidden rounded border border-neutral-600" role="group" aria-label="Framing">
                            {([['main', 'As photographed'], ['wide', 'Wider, no crop']] as const).map(([variant, label]) => (
                              <button key={variant} type="button" aria-pressed={current.variant === variant}
                                onClick={() => setChoice(product, image, { variant })}
                                className={`px-2.5 py-1 text-xs ${current.variant === variant ? 'bg-teak-500 text-neutral-950' : 'text-neutral-200 hover:bg-neutral-700'}`}>
                                {label}
                              </button>
                            ))}
                          </span>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>
      {viewing && <Lightbox viewing={viewing} onClose={() => setViewing(null)} />}
    </div>
  );
};

export default ReviewScreen;
