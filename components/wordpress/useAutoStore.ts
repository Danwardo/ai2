import { useEffect, useRef, useState } from 'react';
import type { ImageItem } from '../../types';
import { needsStoring, saveKey, storePhoto } from './sendToReview';

/**
 * Stores every finished photo that came from a product on the server as soon as it is done, one at a time,
 * so nothing is lost if the tab is closed or crashes. Photos that fail to store are listed, with a retry.
 */
export function useAutoStore(
  images: ImageItem[],
  isStale: (item: ImageItem) => boolean,
  describe: (item: ImageItem) => string,
  onStored: (stored: { id: string; key: string }[]) => void,
) {
  const chain = useRef<Promise<void>>(Promise.resolve());
  const started = useRef(new Set<string>());
  const stored = useRef(new Set<string>());
  const [storing, setStoring] = useState(0);
  const [failed, setFailed] = useState<Record<string, { name: string; message: string }>>({});
  const [retryTick, setRetryTick] = useState(0);

  useEffect(() => {
    for (const item of images) {
      if (!needsStoring(item) || isStale(item)) continue;
      const key = saveKey(item);
      const token = `${item.id}|${key}`;
      if (started.current.has(token)) continue;
      started.current.add(token);
      setStoring(count => count + 1);
      const description = describe(item);
      chain.current = chain.current.then(async () => {
        try {
          await storePhoto(item, description);
          stored.current.add(token);
          onStored([{ id: item.id, key }]);
          setFailed(prev => {
            if (!prev[item.id]) return prev;
            const next = { ...prev };
            delete next[item.id];
            return next;
          });
        } catch (error) {
          setFailed(prev => ({ ...prev, [item.id]: { name: item.file.name, message: error instanceof Error ? error.message : 'Could not be stored.' } }));
        } finally {
          setStoring(count => count - 1);
        }
      });
    }
  }, [images, retryTick]);

  /** Resolves once everything queued so far (and anything queued meanwhile) is stored or has failed. */
  const idle = async () => {
    let last: Promise<void>;
    do {
      last = chain.current;
      await last;
    } while (last !== chain.current);
  };

  /** Tries the failed ones again. */
  const retry = () => {
    for (const token of [...started.current]) {
      if (!stored.current.has(token) && failed[token.split('|')[0]]) started.current.delete(token);
    }
    setRetryTick(tick => tick + 1);
  };

  const wasStored = (item: ImageItem) => stored.current.has(`${item.id}|${saveKey(item)}`);

  return { storing, failed, idle, retry, wasStored };
}

export type AutoStore = ReturnType<typeof useAutoStore>;
