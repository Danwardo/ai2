import React, { useEffect, useMemo, useState } from 'react';
import { Button, Field, Toggle, inputClass } from '../studio/ui';
import {
  listCategories, listProducts, restoreImages, wordpress, type WpCategory, type WpProduct,
} from '../../services/wordpress';
import { writeVariations } from '../../services/sceneVariations';
import { readSetting, writeSetting } from '../../services/testPhotos';
import type { WordPressBatch } from './useWordPressBatch';

interface Selection { product: WpProduct; imageIds: number[] }

interface ProductsScreenProps {
  batch: WordPressBatch;
  hasKey: boolean;
  settingsUrl: string;
  /** The studio's own scene description, the starting point for the batch's. */
  studioDescription: string;
  /** The studio is busy with something else. */
  studioBusy: boolean;
  onStarted: () => void;
  /** Opens the product in Review, to change its images without new photos. */
  onEdit: (productId: number) => void;
}

const dateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });

const ProductsScreen: React.FC<ProductsScreenProps> = ({ batch, hasKey, settingsUrl, studioDescription, studioBusy, onStarted, onEdit }) => {
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState(0);
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [products, setProducts] = useState<WpProduct[]>([]);
  const [pages, setPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [categories, setCategories] = useState<WpCategory[]>([]);
  const [selected, setSelected] = useState<Record<number, Selection>>({});
  const [brief, setBrief] = useState(() => readSetting('wp-brief') ?? studioDescription);
  const [vary, setVary] = useState(() => readSetting('wp-vary') !== 'off');
  /** What ticking a product picks: all its photos, or only its main image. */
  const [tickMode, setTickMode] = useState<'all' | 'main'>(() => readSetting('wp-tick') === 'main' ? 'main' : 'all');
  useEffect(() => writeSetting('wp-tick', tickMode), [tickMode]);
  const [scenes, setScenes] = useState<Record<number, string>>({});
  const [writing, setWriting] = useState(false);
  const [restoring, setRestoring] = useState<number | null>(null);
  const [notice, setNotice] = useState('');

  useEffect(() => writeSetting('wp-brief', brief), [brief]);
  useEffect(() => writeSetting('wp-vary', vary ? 'on' : 'off'), [vary]);

  // Search as you type, a moment after the last key.
  useEffect(() => {
    const timer = setTimeout(() => { setQuery(search.trim()); setPage(1); }, 350);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    listCategories().then(result => setCategories(result.categories)).catch(() => undefined);
  }, []);

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const result = await listProducts({ search: query, category: category || undefined, page, status: status || undefined });
      setProducts(result.products);
      setPages(Math.max(1, result.pages));
      setTotal(result.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The products could not be loaded.');
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void load(); }, [query, category, status, page]);

  const chosen = useMemo(() => Object.values(selected).filter(entry => entry.imageIds.length > 0), [selected]);
  const photoCount = chosen.reduce((sum, entry) => sum + entry.imageIds.length, 0);

  const toggleProduct = (product: WpProduct) => setSelected(prev => {
    const next = { ...prev };
    if (next[product.id]) delete next[product.id];
    else next[product.id] = { product, imageIds: (tickMode === 'main' ? product.images.slice(0, 1) : product.images).map(image => image.id) };
    return next;
  });

  const toggleImage = (product: WpProduct, imageId: number) => setSelected(prev => {
    const current = prev[product.id]?.imageIds ?? [];
    const imageIds = current.includes(imageId) ? current.filter(id => id !== imageId)
      // Keep the product's own order, so its first photo (the scene) stays first.
      : product.images.map(image => image.id).filter(id => id === imageId || current.includes(id));
    const next = { ...prev };
    if (imageIds.length) next[product.id] = { product, imageIds };
    else delete next[product.id];
    return next;
  });

  const replaceProduct = (product: WpProduct) => {
    setProducts(prev => prev.map(item => item.id === product.id ? product : item));
    setSelected(prev => prev[product.id] ? { ...prev, [product.id]: { ...prev[product.id], product } } : prev);
  };

  const restore = async (product: WpProduct) => {
    setRestoring(product.id);
    setNotice('');
    try {
      const result = await restoreImages(product.id);
      replaceProduct(result.product);
      setNotice(result.restored
        ? `${product.name}: the previous images are back on the product.`
        : `${product.name}: nothing to put back.`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'The previous images could not be put back.');
    } finally {
      setRestoring(null);
    }
  };

  const write = async () => {
    if (!brief.trim() || !chosen.length) return;
    setWriting(true);
    setError('');
    try {
      const variations = await writeVariations(brief, chosen.length);
      setScenes(Object.fromEntries(chosen.map((entry, index) => [entry.product.id, variations[index % variations.length]])));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The variations could not be written.');
    } finally {
      setWriting(false);
    }
  };

  const sceneFor = (productId: number) => (vary ? scenes[productId]?.trim() : '') || brief.trim();

  const run = () => {
    if (!chosen.length || !brief.trim()) return;
    void batch.start(chosen.map(entry => ({
      product: entry.product,
      images: entry.imageIds.map(id => entry.product.images.find(image => image.id === id)!).filter(Boolean),
      description: sceneFor(entry.product.id),
    })));
    onStarted();
  };

  const canRun = hasKey && !batch.running && !studioBusy && chosen.length > 0 && !!brief.trim();
  const atOnce = Math.min(3, wordpress?.maxRequests ?? 2);

  return (
    <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto lg:grid-cols-[minmax(0,1fr)_24rem] lg:overflow-hidden">
      <main className="flex min-h-0 flex-col bg-neutral-900">
        <div className="flex flex-wrap items-end gap-3 border-b border-neutral-800 px-5 py-4">
          <label className="min-w-[14rem] flex-1">
            <span className="mb-1 block text-xs text-neutral-400">Search products or SKU</span>
            <input type="search" value={search} onChange={event => setSearch(event.target.value)} className={inputClass}
              placeholder="Bench, table, set…" />
          </label>
          <label className="w-56">
            <span className="mb-1 block text-xs text-neutral-400">Category</span>
            <select value={category} onChange={event => { setCategory(Number(event.target.value)); setPage(1); }} className={inputClass}>
              <option value={0}>All categories</option>
              {categories.map(item => <option key={item.id} value={item.id}>{item.name} ({item.count})</option>)}
            </select>
          </label>
          <label className="w-48">
            <span className="mb-1 block text-xs text-neutral-400">Show</span>
            <select value={status} onChange={event => { setStatus(event.target.value); setPage(1); }} className={inputClass}>
              <option value="">All products</option>
              <option value="pending">Awaiting review</option>
              <option value="replaced">Images replaced</option>
            </select>
          </label>
        </div>

        {notice && <p role="status" className="border-b border-neutral-800 px-5 py-2.5 text-sm text-neutral-200">{notice}</p>}
        {error && <p role="alert" className="border-b border-neutral-800 bg-red-950/40 px-5 py-2.5 text-sm text-red-200">{error}</p>}

        <div className="min-h-0 flex-1 overflow-y-auto">
          {loading && !products.length && <p className="px-5 py-8 text-sm text-neutral-400">Loading products…</p>}
          {!loading && !products.length && !error && (
            <p className="px-5 py-8 text-sm text-neutral-400">No products match. Try another search or category.</p>
          )}
          <ul className={`divide-y divide-neutral-800 ${loading ? 'opacity-60' : ''}`}>
            {products.map(product => {
              const selection = selected[product.id];
              const replaced = product.history.find(entry => !entry.restored);
              return (
                <li key={product.id} className={`px-5 py-4 ${selection ? 'bg-neutral-800/50' : ''}`}>
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <label className="flex min-w-0 items-baseline gap-2.5">
                      <input type="checkbox" checked={!!selection} onChange={() => toggleProduct(product)}
                        disabled={!product.images.length} className="translate-y-0.5 accent-teak-500" />
                      <span className="truncate font-medium text-neutral-100">{product.name}</span>
                    </label>
                    {product.sku && <span className="text-xs text-neutral-500">{product.sku}</span>}
                    {product.status !== 'publish' && <span className="text-xs text-neutral-500">{product.status}</span>}
                    {product.pending.length > 0 && (
                      <span className="text-xs text-teak-300">{product.pending.length} awaiting review</span>
                    )}
                    {replaced && (
                      <span className="flex items-baseline gap-2 text-xs text-neutral-400">
                        Images changed {dateFormat.format(new Date(replaced.time * 1000))}
                        <button type="button" disabled={restoring === product.id} onClick={() => void restore(product)}
                          className="text-teak-300 underline decoration-teak-700 underline-offset-2 hover:text-teak-200 disabled:opacity-50">
                          {restoring === product.id ? 'Putting back…' : 'Restore previous images'}
                        </button>
                      </span>
                    )}
                    <span className="ml-auto flex gap-3 text-xs">
                      <button type="button" onClick={() => onEdit(product.id)} className="text-neutral-300 hover:text-neutral-100"
                        title="Choose which images stay on the product, and take any off">Edit images</button>
                      <a href={product.editUrl} target="_blank" rel="noreferrer" className="text-neutral-400 hover:text-neutral-200">
                        Edit in WordPress
                      </a>
                    </span>
                  </div>
                  {product.images.length ? (
                    <ul className="mt-3 flex flex-wrap gap-2" aria-label={`Photos of ${product.name}`}>
                      {product.images.map(image => {
                        const on = !!selection?.imageIds.includes(image.id);
                        return (
                          <li key={image.id}>
                            <button type="button" aria-pressed={on} onClick={() => toggleImage(product, image.id)}
                              title={`${image.filename}${image.role === 'featured' ? ' (main image)' : ''}`}
                              className={`relative block h-20 w-20 overflow-hidden rounded ${on ? 'ring-2 ring-teak-500' : 'opacity-50 ring-1 ring-neutral-700 hover:opacity-80'}`}>
                              <img src={image.thumb} alt={image.filename} loading="lazy" className="h-full w-full object-cover" />
                              {image.role === 'featured' && (
                                <span className="absolute bottom-0 left-0 bg-neutral-950/85 px-1 text-[10px] text-neutral-200">Main</span>
                              )}
                              {on && <span aria-hidden className="absolute right-1 top-1 flex h-4 w-4 items-center justify-center rounded-full bg-teak-500 text-[9px] text-white"><i className="fa-solid fa-check" /></span>}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <p className="mt-2 text-xs text-neutral-500">No images on this product.</p>
                  )}
                </li>
              );
            })}
          </ul>
        </div>

        <nav aria-label="Pages" className="flex items-center justify-between border-t border-neutral-800 px-5 py-3 text-sm text-neutral-400">
          <span className="tabular">{total} product{total === 1 ? '' : 's'}</span>
          <span className="flex items-center gap-2">
            <Button disabled={page <= 1 || loading} onClick={() => setPage(page - 1)}>Previous</Button>
            <span className="tabular">Page {page} of {pages}</span>
            <Button disabled={page >= pages || loading} onClick={() => setPage(page + 1)}>Next</Button>
          </span>
        </nav>
      </main>

      <aside aria-label="Batch" className="flex min-h-0 flex-col border-l border-neutral-800">
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-5">
          <div>
            <h2 className="text-base font-semibold" style={{ fontStretch: '88%' }}>New photos for these products</h2>
            <p className="mt-1 text-sm text-neutral-400">
              {chosen.length
                ? <><span className="tabular">{chosen.length}</span> product{chosen.length === 1 ? '' : 's'}, <span className="tabular">{photoCount}</span> photo{photoCount === 1 ? '' : 's'}. </>
                : 'Click photos to choose them one by one, or tick a product to choose its photos in one go. '}
              {chosen.length > 0 && (
                <button type="button" onClick={() => { setSelected({}); setScenes({}); }} className="text-teak-300 underline underline-offset-2">Clear</button>
              )}
            </p>
          </div>

          <fieldset className="space-y-1.5">
            <legend className="text-[13px] font-medium text-neutral-200">Ticking a product chooses</legend>
            {([['all', 'All its photos'], ['main', 'Only its main image']] as const).map(([value, label]) => (
              <label key={value} className="flex items-center gap-2 text-sm text-neutral-300">
                <input type="radio" name="tick-mode" checked={tickMode === value} onChange={() => setTickMode(value)} className="accent-teak-500" />
                {label}
              </label>
            ))}
            <p className="text-xs leading-relaxed text-neutral-500">Either way, click photos to add or leave them out. The first chosen photo of each product sets its scene.</p>
          </fieldset>

          {!hasKey && (
            <p role="alert" className="rounded border border-amber-700/60 bg-amber-950/30 px-3 py-2.5 text-sm text-amber-100">
              Add your Gemini API key first, in <a href={settingsUrl} className="underline">Settings, Scene Studio</a>.
            </p>
          )}

          <Field label="Scene description">
            <textarea value={brief} onChange={event => setBrief(event.target.value)} rows={4} className={inputClass}
              placeholder="Walled cottage garden in June, sunny day, no house in background. Hydrangeas and roses" />
          </Field>

          <Toggle checked={vary} onChange={setVary} label="A different garden for each product"
            description="Writes a variation of the description for each product, so the shop's photos don't all show the same garden. All the photos of one product share one garden." />

          {vary && chosen.length > 0 && (
            <div className="space-y-3">
              <Button className="w-full" disabled={writing || !brief.trim() || !hasKey} onClick={() => void write()}>
                {writing ? 'Writing…' : Object.keys(scenes).length ? 'Write new variations' : `Write ${chosen.length} variation${chosen.length === 1 ? '' : 's'}`}
              </Button>
              {chosen.map(entry => (
                <Field key={entry.product.id} label={entry.product.name}>
                  <textarea value={scenes[entry.product.id] ?? ''} rows={3} className={`${inputClass} text-xs leading-relaxed`}
                    placeholder={brief.trim() ? 'Uses the scene description until variations are written' : ''}
                    onChange={event => setScenes(prev => ({ ...prev, [entry.product.id]: event.target.value }))} />
                </Field>
              ))}
            </div>
          )}
        </div>

        <div className="shrink-0 space-y-2 border-t border-neutral-800 bg-neutral-900 px-5 py-4">
          <Button variant="primary" className="w-full py-3" disabled={!canRun} onClick={run}>
            {batch.running ? 'A batch is running' : `Make new photos (${photoCount})`}
          </Button>
          <p className="text-xs leading-relaxed text-neutral-400">
            {studioBusy && !batch.running ? 'The studio is busy; wait for it to finish. '
              : `Products go one after another, ${atOnce === 1 ? 'one photo' : `${atOnce} photos`} at a time. Keep this tab open while it runs. `}
            Each photo is stored on your site the moment it's done, so a closed tab loses nothing; you can resume the rest.
            Nothing on your products changes until you save it in Review.
          </p>
        </div>
      </aside>
    </div>
  );
};

export default ProductsScreen;
