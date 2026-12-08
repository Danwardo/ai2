import type { Engine } from './types';
import React, { useState, useRef } from 'react';
import ReferenceSceneManager from './components/ReferenceSceneManager';
import PlacementControls from './components/PlacementControls';
import ImageViewer from './components/ImageViewer';
import { 
  generateEmptyScene,
  describeScene,
  fileToBase64, 
  getClosestAspectRatio, 
  SupportedAspectRatio, 
  generateSeoKeywords 
} from './services/geminiService';
import { encodeCatalogueImage, imageFileExtension, generateSeoFilename, resizeImageToMax, urlToBase64 } from './services/imageProcessor';
import { PhotoStages, ImageItem, ReferenceScene, InsertionSettings } from './types';
import { composeFurniture, getFurnitureCutout } from './services/furnitureCompositor';
import { analysePhoto, makeFillSource, compositeLocked, alignmentScore } from './services/lockedComposite';
import { ALIGNMENT_THRESHOLD } from './services/maskLogic';
import { renderStages } from './services/stagedComposite';
import { DEFAULT_STAGE_SETTINGS, type StageSettings } from './services/colourLogic';
import StageInspector from './components/StageInspector';

const SAMPLE_FURNITURE_URLS = [
  {
    name: 'Scandi-Armchair.jpg',
    url: 'https://images.unsplash.com/photo-1598300042247-d088f8ab3a91?auto=format&fit=crop&w=800&q=80'
  },
  {
    name: 'Minimalist-Lounge-Chair.jpg',
    url: 'https://images.unsplash.com/photo-1567538096630-e0c55bd6374c?auto=format&fit=crop&w=800&q=80'
  },
  {
    name: 'Oak-Dining-Chair.jpg',
    url: 'https://images.unsplash.com/photo-1503602642458-232111445657?auto=format&fit=crop&w=800&q=80'
  }
];

const GARDEN_SPOTS = [
  'Move to the edge of the lawn beside the planted border. Frame across the lawn, with planting much closer to one side of the camera.',
  'Move to the far end of the garden and look back across the lawn from the opposite side. Show a different boundary and a different arrangement of near and distant plants.',
  'Move to a sheltered seating nook beside the garden path. Give the path a visible diagonal through the frame and use the planting at the nook as the backdrop.',
  'Move to the opposite side of the terrace or open area. Look diagonally towards the main planting and bring a different garden feature into the foreground.',
  'Move into a quieter corner near a hedge or wall that fits this garden. Use that boundary behind the product and show the rest of the garden off to one side.',
  'Move to an opening between two planted areas. Look through the opening across a different section of the garden, with planting framing both sides.',
];

function gardenSpot(index: number) {
  if (index <= 0) return '';
  const spot = GARDEN_SPOTS[(index - 1) % GARDEN_SPOTS.length];
  const repeat = Math.floor((index - 1) / GARDEN_SPOTS.length);
  return repeat === 0 ? spot : `${spot} Use another position in that area for photo ${index + 1}, with a different foreground and sightline.`;
}

const App: React.FC = () => {
  const [images, setImages] = useState<ImageItem[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  // Latest images for async stage re-renders, which outlive the render that started them.
  const imagesRef = useRef<ImageItem[]>([]);
  imagesRef.current = images;
  // Stage settings for new photos, and the batch colour reference (stage 5).
  const [stageDefaults, setStageDefaults] = useState<StageSettings>(DEFAULT_STAGE_SETTINGS);
  const [gradeRefId, setGradeRefId] = useState<string | null>(null);
  const gradeRefRef = useRef<string | null>(null);
  const [gradeStrength, setGradeStrength] = useState(60);
  const gradeStrengthRef = useRef(60);
  const restageVersions = useRef(new Map<string, number>());
  const restageTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const [prompt, setPrompt] = useState<string>('');
  
  // Reference Scene state
  const [activeScene, setActiveScene] = useState<ReferenceScene | null>(null);
  
  // Placement and speed settings
  const [settings, setSettings] = useState<InsertionSettings>({
    anchor: 'center',
    customPoint: { x: 50, y: 72 },
    scaleDepth: 'natural',
    performanceSpeed: 'studio',
    lockGroundShadows: true,
  });

  const [insertionMode, setInsertionMode] = useState<'nano' | 'cutout'>('nano');
  const [engine, setEngine] = useState<Engine>('original');
  const selected = insertionMode === 'cutout' ? 'cutout' : engine;
  // Keep one result per method per upload. Switching never starts a paid request.
  const switchMethod = (next: Engine | 'cutout') => {
    if (busy || next === selected) return;
    setImages(items => items.map(item => {
      const { status, resultUrl, seoKeywords, processingTimeMs, compositionKey, backgroundUrl, error, model, stages, versions, ...source } = item;
      const saved = { status, resultUrl, seoKeywords, processingTimeMs, compositionKey, backgroundUrl, error, model, stages };
      return { ...source, ...(versions?.[next] ?? { status: 'idle' as const, resultUrl: null }),
        versions: { ...versions, [selected]: saved, [next]: undefined } };
    }));
    if (next !== 'cutout') setEngine(next);
    setInsertionMode(next === 'cutout' ? 'cutout' : 'nano');
  };
  const [orientation, setOrientation] = useState('');
  // Keep the real lawn or paving from each photo; the model only paints what is behind it.
  const [keepRealGround, setKeepRealGround] = useState(false);
  const [varyViewpoints, setVaryViewpoints] = useState(true);
  const [useInspiration, setUseInspiration] = useState(false);
  const inspired = insertionMode === 'nano' && useInspiration && !!activeScene;
  const viewpoints = useRef(new WeakMap<File, { key: string; source: string }>());
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [actionError, setActionError] = useState('');
  const running = useRef(false);
  const compositionKey = (scene: ReferenceScene, sceneInspired = inspired) => JSON.stringify([
    scene.id, scene.sceneText ?? null, insertionMode === 'cutout' ? [settings.anchor, settings.customPoint, settings.scaleDepth, settings.lockGroundShadows] : null,
    varyViewpoints, insertionMode, sceneInspired, insertionMode === 'nano' ? prompt.trim() : null, keepRealGround,
    insertionMode === 'nano' ? orientation.trim() : null,
    varyViewpoints || insertionMode === 'nano' ? settings.performanceSpeed : null,
  ]);
  const direct = !activeScene && insertionMode === 'nano' && !!prompt.trim();
  const currentKey = direct
    ? JSON.stringify(['direct', prompt.trim(), orientation.trim(), settings.performanceSpeed])
    : activeScene ? compositionKey(activeScene) : '';
  const pendingCount = images.filter(item => item.compositionKey !== currentKey || item.status !== 'completed').length;
  const cutoutInputRef = useRef<HTMLInputElement>(null);
  const [saveFullSize, setSaveFullSize] = useState(true);
  const [saveWebSize, setSaveWebSize] = useState(true);
  const [useSeoNaming, setUseSeoNaming] = useState(true);
  const [exporting, setExporting] = useState(false);
  const canDownload = !exporting && (saveFullSize || saveWebSize);
  
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []) as File[];
    if (files.length === 0) return;

    const newItems: ImageItem[] = await Promise.all(
      files.map(async (file) => {
        const url = URL.createObjectURL(file);
        const { aspectRatio, longEdge } = await new Promise<{ aspectRatio: SupportedAspectRatio; longEdge?: number }>((resolve) => {
          const img = new Image();
          img.onload = () => resolve({ aspectRatio: getClosestAspectRatio(img.width, img.height), longEdge: Math.max(img.width, img.height) });
          img.onerror = () => resolve({ aspectRatio: "1:1" });
          img.src = url;
        });

        return {
          id: Math.random().toString(36).substring(7),
          file,
          previewUrl: url,
          resultUrl: null,
          aspectRatio,
          longEdge,
          status: 'idle' as const,
        };
      })
    );

    e.target.value = "";
    setImages(prev => [...prev, ...newItems]);
    if (!activeId && newItems.length > 0) {
      setActiveId(newItems[0].id);
    }
  };

  const handleLoadSampleFurniture = async () => {
    try {
      const items: ImageItem[] = await Promise.all(
        SAMPLE_FURNITURE_URLS.map(async (sample) => {
          const res = await fetch(sample.url);
          const blob = await res.blob();
          const file = new File([blob], sample.name, { type: 'image/jpeg' });
          const previewUrl = URL.createObjectURL(file);
          
          return {
            id: Math.random().toString(36).substring(7),
            file,
            previewUrl,
            resultUrl: null,
            aspectRatio: '1:1' as const,
            status: 'idle' as const
          };
        })
      );

      setImages(prev => [...prev, ...items]);
      if (!activeId && items.length > 0) {
        setActiveId(items[0].id);
      }
    } catch (err) {
      console.error("Failed to load sample furniture:", err);
    }
  };

  // Send the real photo file whenever possible: no resizing or re-compression before the model sees it.
  const prepareSource = (item: ImageItem) => {
    const turbo = settings.performanceSpeed === 'turbo';
    const canUseOriginal = !turbo && item.file.size <= 8 * 1024 * 1024 &&
      ['image/jpeg', 'image/png', 'image/webp'].includes(item.file.type);
    return canUseOriginal ? fileToBase64(item.file)
      : resizeImageToMax(item.previewUrl, turbo ? 1536 : 3072, turbo ? 0.94 : 0.98);
  };

  // SEO naming runs alongside the next photo instead of holding up the batch.
  const nameInBackground = (id: string, url: string, index: number) => {
    if (!useSeoNaming) return;
    void namePhoto(url, index).then(seoKeywords => {
      if (seoKeywords) setImages(prev => prev.map(img => img.id === id && img.resultUrl === url ? { ...img, seoKeywords } : img));
    });
  };

  // ---- Staged pipeline -------------------------------------------------------------------------
  // 1 Cutout (real furniture, in the browser)  2 Background (Nano Banana, one request)
  // 3 Colour cast  4 Edges and shadows  5 Batch colour  (all in the browser, re-rendered on any change)
  const canLock = insertionMode === 'nano' && engine !== 'current' && !orientation.trim();

  const gradeFor = (id: string) => {
    const refId = gradeRefRef.current;
    if (!refId || refId === id || gradeStrengthRef.current <= 0) return null;
    const reference = imagesRef.current.find(img => img.id === refId)?.stages?.stats;
    return reference ? { reference, strength: gradeStrengthRef.current } : null;
  };

  const renderPhotoStages = async (item: ImageItem,
    base: Pick<PhotoStages, 'backgroundUrl' | 'modelUrl' | 'setting' | 'keepGround' | 'score'>, stageSettings: StageSettings,
  ): Promise<PhotoStages> => {
    const analysis = await analysePhoto(item.file, item.previewUrl, base.keepGround);
    const rendered = await renderStages(analysis, base.backgroundUrl, base.modelUrl, stageSettings, gradeFor(item.id));
    return { ...base, settings: stageSettings, ...rendered };
  };

  const lockedPhoto = async (item: ImageItem, setting: string, onModel: (model: string) => void,
    stageSettings: StageSettings = stageDefaults, keepGround = keepRealGround,
  ): Promise<{ resultUrl: string; stages?: PhotoStages }> => {
    // Stage 1 (the cutout) runs in the browser while Nano Banana works on stage 2.
    const analysisPending = analysePhoto(item.file, item.previewUrl, keepGround);
    analysisPending.catch(() => undefined);
    const source = keepGround ? makeFillSource(await analysisPending) : await prepareSource(item);
    const request = keepGround
      ? { source, aspectRatio: item.aspectRatio, fill: true }
      : { source, aspectRatio: item.aspectRatio, refreshGround: true };
    let score = 0;
    for (let attempt = 0; attempt < 2; attempt++) {
      const generated = await generateEmptyScene(setting, settings.performanceSpeed, undefined, request, engine, onModel);
      let analysis;
      try {
        analysis = await analysisPending;
      } catch (error) {
        // Without a cutout there are no stages; the model's own result is still usable.
        console.error('Furniture cutout failed; using the model result as is.', error);
        return { resultUrl: generated };
      }
      const background = keepGround ? await compositeLocked(analysis, generated, true, false) : null;
      score = background ? background.score : await alignmentScore(analysis, generated);
      if (score < ALIGNMENT_THRESHOLD) {
        console.warn(`Background for ${item.file.name} did not line up (match ${score.toFixed(2)}); retrying.`);
        continue;
      }
      // The first finished photo becomes the batch colour reference unless one is chosen.
      if (!gradeRefRef.current || !imagesRef.current.some(img => img.id === gradeRefRef.current)) {
        gradeRefRef.current = item.id;
        setGradeRefId(item.id);
      }
      const stages = await renderPhotoStages(item, {
        backgroundUrl: background ? background.dataUrl : generated, modelUrl: generated, setting, keepGround, score,
      }, stageSettings);
      return { resultUrl: stages.finalUrl, stages };
    }
    throw new Error(`Nano Banana moved the photo instead of only changing the background (match ${score.toFixed(2)}). Please try this photo again.`);
  };

  /** Re-renders stages 3 to 5 for one photo from what is already generated. No API call. */
  const restage = async (id: string, stageSettings?: StageSettings) => {
    const item = imagesRef.current.find(img => img.id === id);
    if (!item?.stages) return;
    const version = (restageVersions.current.get(id) ?? 0) + 1;
    restageVersions.current.set(id, version);
    const { backgroundUrl, modelUrl, setting, keepGround, score } = item.stages;
    try {
      const stages = await renderPhotoStages(item, { backgroundUrl, modelUrl, setting, keepGround, score },
        stageSettings ?? item.stages.settings);
      if (restageVersions.current.get(id) !== version) return;
      setImages(prev => prev.map(img => img.id === id && img.stages ? { ...img, stages, resultUrl: stages.finalUrl } : img));
      // Keep imagesRef current for a following re-render in the same loop (e.g. after the reference).
      imagesRef.current = imagesRef.current.map(img => img.id === id ? { ...img, stages, resultUrl: stages.finalUrl } : img);
    } catch (error) {
      console.error('Re-rendering the stages failed.', error);
      setActionError(error instanceof Error ? error.message : 'Re-rendering the stages failed.');
    }
  };

  /** The reference first, then every other photo, so stage 5 matches the latest reference. */
  const restageAll = async (stageSettings?: StageSettings) => {
    const ids = imagesRef.current.filter(img => img.stages).map(img => img.id);
    const ref = gradeRefRef.current;
    for (const id of ref && ids.includes(ref) ? [ref, ...ids.filter(i => i !== ref)] : ids) await restage(id, stageSettings);
  };

  const changeStageSettings = (id: string, change: Partial<StageSettings>) => {
    const item = imagesRef.current.find(img => img.id === id);
    if (!item?.stages) return;
    const next = { ...item.stages.settings, ...change };
    setImages(prev => prev.map(img => img.id === id && img.stages ? { ...img, stages: { ...img.stages, settings: next } } : img));
    clearTimeout(restageTimers.current.get(id));
    restageTimers.current.set(id, setTimeout(async () => {
      await restage(id, next);
      // A changed reference changes what every other photo is matched to.
      if (id === gradeRefRef.current) {
        for (const other of imagesRef.current) if (other.id !== id && other.stages) await restage(other.id);
      }
    }, 250));
  };

  const changeGradeStrength = (value: number) => {
    setGradeStrength(value);
    gradeStrengthRef.current = value;
    clearTimeout(restageTimers.current.get('grade'));
    restageTimers.current.set('grade', setTimeout(() => {
      void (async () => {
        for (const other of imagesRef.current) if (other.id !== gradeRefRef.current && other.stages) await restage(other.id);
      })();
    }, 300));
  };

  const setColourReference = (id: string) => {
    gradeRefRef.current = id;
    setGradeRefId(id);
    void restageAll();
  };

  const applyStageSettingsToAll = (stageSettings: StageSettings) => {
    setStageDefaults(stageSettings);
    void restageAll(stageSettings);
  };

  /** Stage 2 again for one photo: a new Nano Banana request, keeping that photo's stage settings. */
  const regenerateBackground = async (id: string) => {
    const item = imagesRef.current.find(img => img.id === id);
    if (!item?.stages || running.current) return;
    running.current = true;
    setBusy(true);
    setActionError('');
    setProgress('Regenerating the background for ' + item.file.name + '…');
    const started = performance.now();
    try {
      let model = '';
      const out = await lockedPhoto(item, item.stages.setting, value => { model = value; }, item.stages.settings, item.stages.keepGround);
      setImages(prev => prev.map(img => img.id === id ? {
        ...img, status: 'completed', model, resultUrl: out.resultUrl, stages: out.stages, seoKeywords: '',
        processingTimeMs: performance.now() - started,
      } : img));
      if (id === gradeRefRef.current) {
        for (const other of imagesRef.current) if (other.id !== id && other.stages) await restage(other.id);
      }
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'The background could not be regenerated.');
    } finally {
      running.current = false;
      setBusy(false);
      setProgress('');
    }
  };

  // The February method: the shared scene is a finished photo. The selected product photo is edited into
  // the described setting, and that result becomes the location every other photo is matched to.
  const buildSceneFromPhoto = async (description: string) => {
    const item = images.find(img => img.id === activeId) ?? images[0];
    if (!item) throw new Error('Add a furniture photo first. The scene is built from your real photo so it keeps its camera, light and focus.');
    const index = images.findIndex(img => img.id === item.id);
    const started = performance.now();
    setImages(prev => prev.map(img => img.id === item.id ? { ...img, status: 'processing', error: null, resultUrl: null } : img));
    let firstDone = false;
    try {
      const reference = inspired && activeScene ? {
        source: await resizeImageToMax(activeScene.base64 || activeScene.previewUrl, 2048, 0.95),
        viewpoint: '',
        inspiration: true,
        instructions: description,
      } : undefined;
      let model = '';
      const { resultUrl: result, stages } = canLock && !reference
        ? await lockedPhoto(item, description, value => { model = value; })
        : { resultUrl: await generateEmptyScene(description, settings.performanceSpeed, reference,
          { source: await prepareSource(item), orientation: orientation.trim(), aspectRatio: item.aspectRatio },
          engine, value => { model = value; }), stages: undefined };
      // Show the first photo straight away, then describe its location for the rest of the batch.
      setImages(prev => prev.map(img => img.id === item.id ? { ...img, status: 'completed', model, resultUrl: result, stages } : img));
      firstDone = true;
      // Share the place as words, not as a picture: an image reference gets pasted behind every photo
      // unchanged, while a description lets each photo get a background built for its own camera.
      const sceneText = await describeScene(result);
      const scene: ReferenceScene = {
        id: crypto.randomUUID(),
        title: 'Scene from ' + item.file.name.replace(/\.[^.]+$/, ''),
        model, description, previewUrl: result, base64: result, sourceItemId: item.id, sceneText,
      };
      setUseInspiration(false);
      setActiveScene(scene);
      setActiveId(item.id);
      setImages(prev => prev.map(img => img.id === item.id ? {
        ...img, status: 'completed', model, resultUrl: result, stages, seoKeywords: '', backgroundUrl: undefined,
        compositionKey: compositionKey(scene, false), processingTimeMs: performance.now() - started,
      } : img));
      nameInBackground(item.id, result, index);
      return scene;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'The scene could not be created.';
      if (firstDone) throw new Error('The first photo is done, but the shared scene could not be prepared from it. Please try again. ' + message);
      setImages(prev => prev.map(img => img.id === item.id ? { ...img, status: 'error', error: message } : img));
      throw error;
    }
  };

  const buildScene = async () => {
    const description = prompt.trim();
    if (!description && !inspired) throw new Error('Describe the background or choose an empty scene first.');
    if (insertionMode === 'nano' && engine !== 'current') return buildSceneFromPhoto(description);
    const reference = inspired && activeScene ? {
      source: await resizeImageToMax(activeScene.base64 || activeScene.previewUrl, 1536),
      viewpoint: '',
      inspiration: true,
      instructions: description,
    } : undefined;
    let model = '';
    const base64 = await generateEmptyScene(description, settings.performanceSpeed, reference, undefined,
      insertionMode === 'cutout' ? 'current' : engine, value => { model = value; });
    setUseInspiration(false);
    const scene: ReferenceScene = {
      id: crypto.randomUUID(),
      title: 'Generated background', model,
      description,
      previewUrl: base64,
      base64,
    };
    setActiveScene(scene);
    return scene;
  };

  const runSceneAction = async (items: ImageItem[], generateOnly = false) => {
    if (running.current || (!generateOnly && !currentKey)) return;
    running.current = true;
    setBusy(true);
    setActionError('');
    setProgress(generateOnly ? 'Generating background…' : 'Preparing the shared scene…');
    try {
      if (generateOnly) {
        await buildScene();
        return;
      }
      const scene = activeScene;
      const sceneSource = !scene ? '' : scene.base64 || (scene.file ? await fileToBase64(scene.file) : await urlToBase64(scene.previewUrl));
      let preparedReference: Promise<string> | undefined;
      const getReference = () => {
        const keepOriginal = settings.performanceSpeed !== 'turbo' && sceneSource.length <= 8 * 1024 * 1024 &&
          /^data:image\/(jpeg|png|webp);base64,/i.test(sceneSource);
        preparedReference ??= keepOriginal
          ? Promise.resolve(sceneSource)
          : resizeImageToMax(sceneSource, settings.performanceSpeed === 'turbo' ? 1024 : 2048, 0.95);
        return preparedReference;
      };
      const key = currentKey;

      const processItem = async (item: ImageItem) => {
        const started = performance.now();
        setImages(prev => prev.map(img => img.id === item.id
          ? { ...img, status: 'processing', error: null, resultUrl: null }
          : img));
        try {
          const index = images.findIndex(image => image.id === item.id);
          const viewpoint = varyViewpoints ? gardenSpot(index) : '';
          let background = sceneSource;
          let resultUrl: string;
          let stages: PhotoStages | undefined;
          let model = '';
          if (insertionMode === 'nano' && canLock && !inspired && (!scene || scene.sceneText)) {
            const setting = scene?.sceneText
              ? scene.sceneText + (prompt.trim() && prompt.trim() !== scene.description ? '\nAlso: ' + prompt.trim() : '')
              : prompt.trim();
            ({ resultUrl, stages } = await lockedPhoto(item, setting, value => { model = value; },
              item.stages?.settings ?? stageDefaults));
          } else if (insertionMode === 'nano') {
            const [reference, source] = await Promise.all([
              scene && !scene.sceneText ? getReference() : undefined,
              prepareSource(item),
            ]);
            const setting = scene?.sceneText
              ? scene.sceneText + (prompt.trim() && prompt.trim() !== scene.description ? '\nAlso: ' + prompt.trim() : '')
              : scene?.description || scene?.title || prompt.trim();
            resultUrl = await generateEmptyScene(setting, settings.performanceSpeed, reference ? {
              source: reference,
              viewpoint,
              inspiration: inspired,
              instructions: prompt.trim(),
            } : undefined, { source, orientation: orientation.trim(), aspectRatio: item.aspectRatio }, engine, value => { model = value; });
          } else {
            if (!scene) throw new Error("Choose a scene for cutout placement.");
            const file = item.cutoutFile ?? item.file;
            const source = item.cutoutFile ? await fileToBase64(file) : item.previewUrl;
            setProgress('Cutting out ' + item.file.name + '…');
            const cutout = await getFurnitureCutout(file, source, !!item.cutoutFile);
            const viewKey = JSON.stringify([scene.id, settings.performanceSpeed, index]);
            if (viewpoint) {
              const cached = viewpoints.current.get(item.file);
              if (cached?.key === viewKey) {
                background = cached.source;
              } else {
                try {
                  setProgress('Generating another viewpoint…');
                  background = await generateEmptyScene(scene.description || scene.title, settings.performanceSpeed, {
                    source: await getReference(),
                    viewpoint,
                  });
                } catch (error) {
                  const detail = error instanceof Error ? error.message : '';
                  throw new Error(detail || 'This viewpoint could not be generated. Retry or choose Identical background.');
                }
                viewpoints.current.set(item.file, { key: viewKey, source: background });
              }
            }
            resultUrl = await composeFurniture(cutout, background, settings);
          }
          // Keep the model's full-resolution output untouched; only the web copy is compressed on download.
          if (insertionMode === 'cutout') resultUrl = await encodeCatalogueImage(resultUrl);
          setImages(prev => prev.map(img => img.id === item.id ? {
            ...img, status: 'completed', model, resultUrl, stages, seoKeywords: '', backgroundUrl: background,
            compositionKey: key, processingTimeMs: performance.now() - started,
          } : img));
          nameInBackground(item.id, resultUrl, index);
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Furniture placement failed.';
          setImages(prev => prev.map(img => img.id === item.id
            ? { ...img, status: 'error', error: message }
            : img));
        }
      };

      if (insertionMode === 'nano') {
        if (items.length) setActiveId(items[0].id);
        setProgress(items.length > 1 ? 'Inserting batch with Nano Banana…' : 'Inserting with Nano Banana…');
        const queue = items.values();
        const runWorker = async () => {
          for (const item of queue) await processItem(item);
        };
        await Promise.all(Array.from({ length: Math.min(3, items.length) }, runWorker));
      } else {
        for (const item of items) {
          setActiveId(item.id);
          await processItem(item);
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'The background could not be loaded.';
      setActionError(message);
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  const handleBulkGenerate = () => runSceneAction(
    images.filter(item => item.compositionKey !== currentKey || item.status !== 'completed'),
  );

  const handleCutoutUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
    const cutoutFile = event.target.files?.[0];
    event.target.value = '';
    if (!cutoutFile || !activeId || busy) return;
    setImages(prev => prev.map(item => item.id === activeId
      ? { ...item, cutoutFile, status: 'idle', compositionKey: undefined, resultUrl: null, error: null }
      : item));
  };

  const namePhoto = async (url: string, index: number) => {
    const cues = ['setting or surface', 'planting or surroundings', 'product detail and viewpoint', 'light or architecture'];
    try {
      return await generateSeoKeywords(await resizeImageToMax(url, 1024), cues[index % cues.length]);
    } catch {
      return '';
    }
  };

  const downloadImages = async (items: ImageItem[]) => {
    if (!canDownload) return;
    setExporting(true);
    setActionError('');
    const warnings: string[] = [];
    try {
      for (const item of items) {
        const url = item.resultUrl;
        if (!url || item.compositionKey !== currentKey) continue;
        const index = images.findIndex(image => image.id === item.id);
        let keywords = item.seoKeywords || '';
        if (useSeoNaming && !keywords) {
          keywords = await namePhoto(url, index);
          if (keywords) {
            setImages(prev => prev.map(image => image.id === item.id && image.resultUrl === url
              ? { ...image, seoKeywords: keywords } : image));
          } else {
            warnings.push('Used original filename for ' + item.file.name + ' because SEO naming was unavailable.');
          }
        }
        for (const web of [false, true]) {
          if (web ? !saveWebSize : !saveFullSize) continue;
          try {
            // Web copy: 1920px on the long edge, resized from the full-size image.
            const data = web ? await encodeCatalogueImage(url, 1920, 1920) : url;
            const link = document.createElement('a');
            link.href = data;
            link.download = generateSeoFilename(useSeoNaming ? keywords : '', item.file.name, index, web, imageFileExtension(data));
            link.click();
            await new Promise(resolve => setTimeout(resolve, 350));
          } catch {
            warnings.push('Could not prepare the ' + (web ? 'web' : 'full') + ' copy of ' + item.file.name);
          }
        }
      }
    } finally {
      setActionError(warnings.join(' '));
      setExporting(false);
    }
  };

  const removeImage = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (running.current) return;
    setImages(prev => prev.filter(img => img.id !== id));
    if (activeId === id) {
      const remaining = images.filter(img => img.id !== id);
      setActiveId(remaining.length > 0 ? remaining[0].id : null);
    }
  };

  const clearQueue = () => {
    if (running.current) return;
    setImages([]);
    setActiveId(null);
  };

  const activeImage = images.find(img => img.id === activeId);

  return (
    <div className="min-h-screen bg-[#090d16] text-slate-100 font-sans selection:bg-blue-600 selection:text-white">
      {/* Header */}
      <header className="border-b border-slate-800/80 bg-slate-900/60 backdrop-blur-xl sticky top-0 z-40">
        <div className="max-w-7xl mx-auto px-6 h-20 flex items-center justify-between">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 bg-gradient-to-tr from-blue-700 to-indigo-500 rounded-2xl flex items-center justify-center shadow-lg shadow-blue-500/25 border border-white/10">
              <i className="fa-solid fa-couch text-xl text-white"></i>
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-lg font-bold tracking-tight text-white">
                  StudioPro <span className="text-blue-400">Scene Compositor</span>
                </h1>
                <span className="text-[9px] font-bold bg-blue-500/10 text-blue-400 border border-blue-500/25 px-2 py-0.5 rounded-full uppercase tracking-wider">
                  v2.0 Rapid
                </span>
              </div>
              <p className="text-[10px] text-slate-400 font-semibold tracking-wide flex items-center gap-2">
                <span>Direct Furniture-to-Scene Insertion</span>
                <span className="text-slate-600">•</span>
                <span className="text-blue-300">
                  {settings.performanceSpeed === 'turbo' ? '⚡ Turbo Mode (1K)' : '✨ High Quality'}
                </span>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <button 
              onClick={() => fileInputRef.current?.click()}
              className="px-4 py-2.5 bg-slate-800 hover:bg-slate-700 rounded-xl text-xs font-bold transition-all border border-slate-700 flex items-center gap-2 text-slate-200"
            >
              <i className="fa-solid fa-plus text-blue-400"></i> Import Furniture
            </button>
            <button 
              onClick={() => downloadImages(images)}
              disabled={!canDownload || images.filter(img => img.resultUrl && img.compositionKey === currentKey).length === 0}
              className="px-5 py-2.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-40 disabled:cursor-not-allowed rounded-xl text-xs font-bold transition-all shadow-lg shadow-blue-500/25 flex items-center gap-2 text-white"
            >
              <i className="fa-solid fa-cloud-arrow-down"></i> Export Composites
            </button>
          </div>
        </div>
      </header>

      {/* Main Content Area */}
      <main className="max-w-7xl mx-auto px-6 py-8 grid grid-cols-1 lg:grid-cols-12 gap-8">
        
        <section aria-labelledby="scene-design-title" className="lg:col-span-12 grid gap-5 lg:grid-cols-2">
          <form onSubmit={event => {
            event.preventDefault();
            if (prompt.trim() || inspired) void runSceneAction([], true);
          }} className="self-start rounded-3xl bg-slate-900/70 border border-slate-800 p-6 space-y-4">
            <h2 id="scene-design-title" className="text-lg font-bold">Design your scene</h2>
            <label htmlFor="scene-description" className="block text-sm font-semibold">{activeScene && insertionMode === 'nano' ? 'Scene and product instructions' : 'Describe the background'}</label>
            <textarea id="scene-description" value={prompt} onChange={event => setPrompt(event.target.value)}
              disabled={busy} rows={4} placeholder="A Cornish garden with a pale limestone terrace, olive trees and soft afternoon light"
              className="block w-full rounded-xl bg-slate-950 border border-slate-700 p-3 text-sm" />
            {!activeScene && insertionMode === 'nano' && (engine === 'current'
              ? <p className="text-sm text-slate-300">Describe the setting and generate a scene, or upload a location photo. Furniture is then placed into that scene.</p>
              : <p className="text-sm text-slate-300">Describe the setting, select your widest furniture photo and choose <strong>Create scene from selected photo</strong>. Only the background of that real photo is replaced, so it keeps the camera, light and focus. Once you approve it, every other photo is matched to that location.</p>)}
            {activeScene && insertionMode === 'nano' && (
              <>
                <label className="flex items-center gap-2 text-sm font-semibold">
                  <input type="checkbox" checked={inspired} disabled={busy}
                    onChange={event => setUseInspiration(event.target.checked)} />
                  Use this photo as inspiration
                </label>
                <p className="text-xs text-slate-300">
                  {inspired ? 'Create a fresh view from the first photo. Take furniture and engraving from your product photo.' : 'Use the selected view as the starting point.'}
                  {' '}Your instructions above apply when you insert furniture.
                </p>
              </>
            )}
            <button type="submit" disabled={busy || (!prompt.trim() && !inspired)}
              className="rounded-xl bg-blue-600 px-5 py-3 text-sm font-semibold disabled:opacity-40">
              {busy && progress === 'Generating background…' ? progress
                : insertionMode === 'nano' && engine !== 'current'
                  ? (activeScene ? 'Create a new scene from selected photo' : 'Create scene from selected photo')
                  : inspired ? 'Create a new background from this photo' : activeScene ? 'Generate another scene' : 'Generate scene'}
            </button>
            {busy && progress === 'Generating background…' &&
              <p role="status" className="text-xs text-slate-400">{insertionMode === 'nano' && engine !== 'current' ? 'Replacing the background of your selected photo.' : 'Creating your background with Nano Banana.'}</p>}
            {actionError && <p role="alert" className="text-sm text-red-300">{actionError}</p>}
            {activeScene && <p className="text-sm text-slate-300">{inspired ? 'Insert furniture directly below, or use the button above to replace the reference with a new scene.' : activeScene.sourceItemId ? 'Scene ready. Happy with it? Place the rest of your photos below: each gets this garden built around its own camera angle. Not quite right? Create a new one.' : 'Scene ready. Add your furniture photos below.'}</p>}
            {activeScene?.sceneText && !inspired && (
              <details className="text-xs text-slate-300">
                <summary className="cursor-pointer text-slate-200">The garden every photo is built from (editable)</summary>
                <textarea
                  value={activeScene.sceneText}
                  onChange={event => setActiveScene({ ...activeScene, sceneText: event.target.value })}
                  rows={7}
                  disabled={busy}
                  className="mt-2 w-full rounded-lg bg-slate-950/70 border border-slate-700 p-2 text-xs text-slate-200"
                />
              </details>
            )}
          </form>
          <ReferenceSceneManager
            showManualPlacement={insertionMode === 'cutout'}
            activeScene={activeScene}
            onSceneSelect={setActiveScene}
            settings={settings}
            onSettingsChange={setSettings}
            disabled={busy}
          />
        </section>

        {/* Left Column: Furniture Queue & Batches */}
        <div className="lg:col-span-3 space-y-5">
          <div className="bg-slate-900/60 rounded-3xl border border-slate-800 p-5 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-xs font-bold text-slate-300 uppercase tracking-wider">
                  Furniture Queue
                </h2>
                <p className="text-[10px] text-slate-500">
                  {images.length} item{images.length === 1 ? '' : 's'} loaded
                </p>
              </div>
              {images.length > 0 && (
                <button
                  onClick={clearQueue}
                  className="text-[10px] text-slate-500 hover:text-red-400 font-semibold transition-colors"
                >
                  Clear All
                </button>
              )}
            </div>

            {/* Queue items list */}
            <div className="space-y-2.5 max-h-[55vh] overflow-y-auto pr-1">
              {images.map(img => (
                <div
                  key={img.id}
                  onClick={() => setActiveId(img.id)}
                  className={`w-full group relative flex items-center gap-3 p-2 rounded-2xl border transition-all cursor-pointer ${
                    activeId === img.id 
                      ? 'border-blue-500 bg-blue-500/10 ring-2 ring-blue-500/20' 
                      : 'border-slate-800 bg-slate-950/40 hover:border-slate-700 hover:bg-slate-900/60'
                  }`}
                >
                  <div className="w-14 h-14 rounded-xl overflow-hidden bg-slate-950 flex-shrink-0 border border-slate-800">
                    <img 
                      src={img.resultUrl || img.previewUrl} 
                      className="w-full h-full object-cover" 
                      alt="Furniture item" 
                    />
                  </div>

                  <div className="flex-1 min-w-0 pr-2">
                    <p className="text-xs font-semibold text-slate-200 truncate">
                      {img.file.name}
                    </p>
                    {img.longEdge !== undefined && img.longEdge < 2400 && (
                      <p className="text-[9px] text-amber-300" title="The model keeps the detail it is given. A full-size camera original gives sharper grain and edges.">
                        Small photo ({img.longEdge}px). Use the camera original for sharper results.
                      </p>
                    )}
                    <div className="flex items-center gap-1.5 mt-1">
                      {img.status === 'completed' && (
                        <span className="text-[9px] font-bold text-green-400 flex items-center gap-1">
                          <i className="fa-solid fa-circle-check text-[8px]"></i>
                          Composited {img.processingTimeMs ? `(${(img.processingTimeMs / 1000).toFixed(1)}s)` : ''}
                        </span>
                      )}
                      {img.status === 'processing' && (
                        <span className="text-[9px] font-bold text-blue-400 flex items-center gap-1">
                          <i className="fa-solid fa-spinner fa-spin text-[8px]"></i> Inserting...
                        </span>
                      )}
                      {img.status === 'error' && (
                        <span className="text-[9px] font-bold text-red-400 flex items-center gap-1">
                          <i className="fa-solid fa-triangle-exclamation text-[8px]"></i> Failed
                        </span>
                      )}
                      {img.status === 'idle' && (
                        <span className="text-[9px] text-slate-500 font-medium">
                          Ready for scene
                        </span>
                      )}
                    </div>
                  </div>

                  <button
                    onClick={(e) => removeImage(img.id, e)}
                    className="opacity-0 group-hover:opacity-100 p-1.5 text-slate-500 hover:text-red-400 transition-opacity"
                    title="Remove item"
                  >
                    <i className="fa-solid fa-trash-can text-xs"></i>
                  </button>
                </div>
              ))}

              {images.length === 0 && (
                <div className="aspect-square rounded-2xl border-2 border-dashed border-slate-800/80 bg-slate-950/30 flex flex-col items-center justify-center text-slate-500 gap-3 p-6 text-center">
                  <div className="w-12 h-12 rounded-2xl bg-slate-800/40 flex items-center justify-center text-slate-600">
                    <i className="fa-solid fa-chair text-xl"></i>
                  </div>
                  <div>
                    <span className="text-xs font-bold text-slate-300 block mb-1">Queue Empty</span>
                    <span className="text-[10px] text-slate-500 leading-tight block">
                      Import chairs, sofas, tables or test sample furniture
                    </span>
                  </div>
                  <button
                    onClick={handleLoadSampleFurniture}
                    className="px-3 py-1.5 bg-blue-600/20 hover:bg-blue-600/30 border border-blue-500/30 text-blue-300 rounded-xl text-[10px] font-bold transition-all flex items-center gap-1.5"
                  >
                    <i className="fa-solid fa-wand-sparkles text-[9px]"></i> Load 3 Samples
                  </button>
                </div>
              )}
            </div>

            {images.length > 0 && (
              <button
                onClick={handleLoadSampleFurniture}
                className="w-full py-2 bg-slate-800/60 hover:bg-slate-800 text-slate-400 hover:text-slate-200 rounded-xl text-[10px] font-bold transition-all border border-slate-800 flex items-center justify-center gap-1.5"
              >
                <i className="fa-solid fa-plus text-[9px]"></i> Add Sample Armchairs
              </button>
            )}
          </div>
        </div>

        {/* Center Column: Interactive Visual Compositor & Inspector */}
        <div className="lg:col-span-5 space-y-6">
          {activeImage?.resultUrl && activeImage.compositionKey === currentKey && insertionMode === 'nano' &&
            (['original', 'current', 'hybrid'] as const).map(other => {
              const saved = activeImage.versions?.[other];
              if (!saved?.resultUrl || saved.compositionKey !== currentKey) return null;
              const names = { original: 'Original (Pro)', current: 'Previous', hybrid: 'Original instructions on Nano Banana 2.1' };
              return <details key={other} className="rounded-xl border border-slate-700 p-3 text-sm">
                <summary className="cursor-pointer">Compare {names[engine]} with {names[other]}</summary>
                <div className="mt-3 grid grid-cols-2 gap-2">
                  {[[names[engine], activeImage.resultUrl, activeImage.model], [names[other], saved.resultUrl, saved.model]].map(([name,url,model]) =>
                    <figure key={name}><img src={url} alt={name}/><figcaption>{name} · {model}</figcaption></figure>)}
                </div>
              </details>;
            })}
          <ImageViewer
            onDownload={() => activeImage && downloadImages([activeImage])}
            canDownload={canDownload}
            downloadLabel={exporting ? 'Preparing downloads…' : saveFullSize && saveWebSize ? 'Download both sizes' : 'Download image'}
            activeImage={activeImage?.resultUrl && activeImage.compositionKey !== currentKey
              ? { ...activeImage, status: 'idle', resultUrl: null }
              : activeImage || null}
            activeScene={activeScene && activeImage?.compositionKey === currentKey && activeImage.backgroundUrl
              ? { ...activeScene, previewUrl: activeImage.backgroundUrl }
              : activeScene}
            onRetry={() => activeImage && runSceneAction([activeImage])}
            onSelectPrompt={() => {}}
            onUploadClick={() => fileInputRef.current?.click()}
          />
          {activeImage && (
            <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400">
              {insertionMode === 'cutout' && <button type="button" disabled={busy} onClick={() => cutoutInputRef.current?.click()}
                className="rounded-lg border border-slate-700 px-3 py-2 disabled:opacity-40">
                Use transparent PNG cutout
              </button>}
              {insertionMode === 'cutout' && activeImage.cutoutFile && <span>{activeImage.cutoutFile.name}</span>}
              {activeImage.resultUrl && activeImage.compositionKey !== currentKey &&
                <span>Previous settings. Run again to update this image.</span>}
            </div>
          )}
          {activeImage?.stages && activeImage.status === 'completed' && (
            <StageInspector
              item={activeImage}
              stages={activeImage.stages}
              isReference={gradeRefId === activeImage.id}
              gradeStrength={gradeStrength}
              busy={busy}
              onSettings={change => changeStageSettings(activeImage.id, change)}
              onApplyToAll={() => activeImage.stages && applyStageSettingsToAll(activeImage.stages.settings)}
              onRegenerate={() => void regenerateBackground(activeImage.id)}
              onUseAsReference={() => setColourReference(activeImage.id)}
              onGradeStrength={changeGradeStrength}
            />
          )}
          {activeImage?.status === 'completed' && !activeImage.stages && insertionMode === 'nano' && (
            <p className="text-xs text-slate-500">Stages are shown for the Original and Faster engines when no furniture angle change or location photo is used.</p>
          )}
        </div>

        {/* Right Column: Designed Reference Scene & Placement Controls */}
        <div className="lg:col-span-4 space-y-6">
          {/* Placement, Depth & Speed Controls */}
          <PlacementControls
            showManualPlacement={insertionMode === 'cutout'}
            settings={settings}
            onSettingsChange={setSettings}
            disabled={busy}
          />

          <div className="space-y-3">
            <label className="block text-xs font-semibold text-slate-300">
              Insertion method
              <select value={insertionMode} disabled={busy}
                onChange={event => switchMethod(event.target.value === 'cutout' ? 'cutout' : engine)}
                className="mt-2 block w-full rounded-xl border border-slate-700 bg-slate-950 p-2 text-xs">
                <option value="nano">Nano Banana scene insertion</option>
                <option value="cutout">Exact cutout</option>
              </select>
            </label>
            {insertionMode === 'nano' && <>
              <label className="block text-xs font-semibold text-slate-300">
                Generation engine
                <select value={engine} disabled={busy} onChange={e => switchMethod(e.target.value as Engine)}
                  className="mt-2 block w-full rounded-xl border border-slate-700 bg-slate-950 p-2 text-xs">
                  <option value="original">Original · Nano Banana Pro · recommended</option>
                  <option value="current">Previous · detailed instructions and review</option>
                  <option value="hybrid">Faster · original instructions on Nano Banana 2.1</option>
                </select>
              </label>
              <p className="text-xs text-slate-400">Keep the same scene and generate once with each engine to compare. Switch here to view or download each result until you reload. Each generation uses API credit.</p>
              {engine !== 'current' && <p className="text-xs text-slate-400">One request per photo. Only the background of your real photo is replaced.</p>}
              {activeScene?.model && <p className="text-xs text-slate-400">Scene model · {activeScene.model}</p>}
              {activeImage?.resultUrl && <p className="text-xs text-slate-300">Photo model · {activeImage.model}
                {engine === 'original' && activeImage.model === 'gemini-nano-banana-2.1' && ' (Nano Banana Pro unavailable, original instructions retained)'}</p>}
            </>}
            {insertionMode === 'nano' && (
              <label className="block text-xs font-semibold text-slate-300">
                Change furniture angle (optional)
                <input value={orientation} onChange={event => setOrientation(event.target.value)}
                  disabled={busy} maxLength={500} placeholder="Automatic · stay close to the source angle"
                  className="mt-2 block w-full rounded-xl border border-slate-700 bg-slate-950 p-2 text-xs" />
                {orientation.trim() && engine !== 'current' && <span className="mt-1 block text-[11px] font-normal text-amber-300">Changing the angle means the model redraws the furniture, so the photo cannot be locked.</span>}
              </label>
            )}
            {insertionMode === 'nano' && engine !== 'current' && (
              <label className="flex items-start gap-2 text-xs text-slate-300">
                <input type="checkbox" checked={keepRealGround} disabled={busy}
                  onChange={event => setKeepRealGround(event.target.checked)} className="mt-0.5" />
                <span><strong className="text-slate-200">Keep the real lawn or paving exactly as photographed</strong>. Off (recommended): the furniture stays exactly as photographed and the model recreates a well-kept version of your ground, guided by the real one. On: the real ground and its shadows are kept too, for photos where the ground already looks good. Slower the first time.</span>
              </label>
            )}
            {!direct && <>
            <label className="block text-xs font-semibold text-slate-300">
              Batch backgrounds
              <select value={varyViewpoints ? 'varied' : 'identical'} disabled={busy}
                onChange={event => setVaryViewpoints(event.target.value === 'varied')}
                className="mt-2 block w-full rounded-xl border border-slate-700 bg-slate-950 p-2 text-xs">
                <option value="varied">{insertionMode === 'nano' && engine !== 'current' ? 'Let each photo\'s angle show more of the garden' : 'Different spots in the same garden'}</option>
                <option value="identical">{inspired ? 'Follow my instructions for every photo' : insertionMode === 'nano' ? 'Use approved garden view' : 'Identical background'}</option>
              </select>
            </label>
            <p className="text-xs text-slate-400">
              {insertionMode === 'nano' && engine !== 'current' && !inspired
                ? (activeScene?.sceneText ? 'Each photo gets this garden built for its own camera angle, so the perspective always matches.' : varyViewpoints ? 'Each photo keeps its own camera angle and may show a neighbouring part of the same garden.' : 'Each photo keeps its own camera angle and shows the approved view of the garden.')
                : inspired ? (varyViewpoints ? 'Every photo gets a fresh view of the same location.' : 'Each photo draws on this reference. For a shared view, create a new background above first.') : varyViewpoints ? 'The first photo uses the approved view. Later photos move to other spots in the same garden.' : (insertionMode === 'nano' ? 'Uses the same garden view as a reference for every photo.' : 'Reuses one background image across the entire batch.')}
            </p>

            </>}
          </div>

          {/* Export Preferences */}
          <div className="bg-slate-900/70 border border-slate-800 rounded-3xl p-5 space-y-3.5 shadow-xl">
            <label className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
              Export Preferences
            </label>
            
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => setSaveFullSize(!saveFullSize)}
                className={`p-2.5 rounded-xl border text-left transition-all ${
                  saveFullSize ? 'bg-blue-600/20 border-blue-500 text-blue-200' : 'bg-slate-950/60 border-slate-800 text-slate-400'
                }`}
              >
                <div className="flex items-center justify-between mb-1">
                  <span className="text-[10px] font-bold">Full Res</span>
                  {saveFullSize && <i className="fa-solid fa-check text-[9px] text-blue-400"></i>}
                </div>
                <span className="text-[8px] text-slate-500 block">Optimised file</span>
              </button>

              <button
                type="button"
                onClick={() => setSaveWebSize(!saveWebSize)}
                className={`p-2.5 rounded-xl border text-left transition-all ${
                  saveWebSize ? 'bg-blue-600/20 border-blue-500 text-blue-200' : 'bg-slate-950/60 border-slate-800 text-slate-400'
                }`}
              >
                <div className="flex items-center justify-between mb-1">
                  <span className="text-[10px] font-bold">Web 1080p</span>
                  {saveWebSize && <i className="fa-solid fa-check text-[9px] text-blue-400"></i>}
                </div>
                <span className="text-[8px] text-slate-500 block">Up to 1920 × 1080</span>
              </button>

              <button
                type="button"
                onClick={() => setUseSeoNaming(!useSeoNaming)}
                className={`p-2.5 rounded-xl border text-left transition-all ${
                  useSeoNaming ? 'bg-blue-600/20 border-blue-500 text-blue-200' : 'bg-slate-950/60 border-slate-800 text-slate-400'
                }`}
              >
                <div className="flex items-center justify-between mb-1">
                  <span className="text-[10px] font-bold">SEO Slugs</span>
                  {useSeoNaming && <i className="fa-solid fa-check text-[9px] text-blue-400"></i>}
                </div>
                <span className="text-[8px] text-slate-500 block">Keyword Named</span>
              </button>
            </div>
          </div>

          {/* Action Execution Buttons */}
          <div className="space-y-3">
            <button
              disabled={!currentKey || !activeImage || busy}
              onClick={() => activeImage && (activeImage.id === activeScene?.sourceItemId && insertionMode === 'nano'
                ? runSceneAction([], true) : runSceneAction([activeImage]))}
              className="w-full py-4 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 disabled:opacity-40 disabled:cursor-not-allowed rounded-2xl font-bold transition-all shadow-xl shadow-blue-500/20 flex items-center justify-center gap-2.5 text-sm text-white"
            >
              {activeImage?.status === 'processing' ? (
                <>
                  <i className="fa-solid fa-spinner fa-spin"></i>
                  <span>{progress}</span>
                </>
              ) : (
                <>
                  <i className="fa-solid fa-wand-magic-sparkles text-blue-200"></i>
                  <span>{direct ? 'Create photo from description'
                    : activeImage?.id === activeScene?.sourceItemId && insertionMode === 'nano' ? 'Recreate scene from this photo'
                    : 'Insert Active Item into Scene'}</span>
                </>
              )}
            </button>
            
            <button
              disabled={!currentKey || pendingCount === 0 || busy}
              onClick={handleBulkGenerate}
              className="w-full py-3.5 bg-slate-800 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed rounded-2xl font-bold transition-all border border-slate-700 flex items-center justify-center gap-2 text-xs text-slate-200"
            >
              {busy ? (
                <>
                  <i className="fa-solid fa-spinner fa-spin"></i>
                  <span role="status">{progress}</span>
                </>
              ) : (
                <>
                  <i className="fa-solid fa-layer-group text-blue-400"></i>
                  <span>{direct ? 'Create individual photos' : 'Place furniture in shared scene'} ({pendingCount})</span>
                </>
              )}
            </button>
          </div>
        </div>
      </main>

      <input type="file" ref={cutoutInputRef} onChange={handleCutoutUpload} accept="image/png" className="hidden" />
      <input
        type="file"
        ref={fileInputRef}
        onChange={handleFileChange}
        multiple
        accept="image/*"
        className="hidden"
      />
    </div>
  );
};

export default App;

