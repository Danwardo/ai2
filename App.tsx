import type { Engine } from './types';
import React, { useState, useRef, useEffect } from 'react';
import ReferenceSceneManager from './components/ReferenceSceneManager';
import PlacementControls from './components/PlacementControls';
import { 
  generateEmptyScene,
  setOpenAIOptions,
  describeScene,
  fileToBase64, 
  getClosestAspectRatio, 
  SupportedAspectRatio, 
  generateSeoKeywords 
} from './services/geminiService';
import { encodeCatalogueImage, imageFileExtension, generateSeoFilename, resizeImageToMax, urlToBase64 } from './services/imageProcessor';
import { PhotoStages, RejectedAttempt, ImageItem, ReferenceScene, InsertionSettings, type GroundMode, type FurnitureInsertion, type WordPressLink } from './types';
import { composeFurniture, getFurnitureCutout } from './services/furnitureCompositor';
import { analysePhoto, compositeLocked, alignModel, measureModel, cropTopStrip, makeEditMask, makeRegionMask, compositeFurniture, furnitureTouchesEdge, padPhoto, cropPadded } from './services/lockedComposite';
import { ALIGN_THRESHOLD } from './services/registration';
import { renderStages } from './services/stagedComposite';
import { DEFAULT_STAGE_SETTINGS, type StageSettings } from './services/colourLogic';
import PhotoRail from './components/studio/PhotoRail';
import StageViewer from './components/studio/StageViewer';
import AdjustPanel from './components/studio/AdjustPanel';
import { Button, Field, Section, Toggle, inputClass } from './components/studio/ui';
import { stageList, baseName, type StageKey } from './components/studio/stages';
import { createZip, dataUrlBytes, dataUrlExtension, type ZipEntry } from './services/zip';
import { APP_VERSION, APP_COMMIT, APP_BUILT } from './services/version';
import { loadTestPhotos, DEFAULT_SCENE_DESCRIPTION, readSetting, writeSetting } from './services/testPhotos';
import { isWordPress, wordpress } from './services/wordpress';
import { useWordPressBatch } from './components/wordpress/useWordPressBatch';
import { useAutoStore } from './components/wordpress/useAutoStore';
import ProductsScreen from './components/wordpress/ProductsScreen';
import ReviewScreen from './components/wordpress/ReviewScreen';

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

/** The garden strip above the furniture must be at least this share of the scene photo's height. */
const MIN_GARDEN_STRIP = 0.1;

/** A photo whose Nano Banana results could not be lined up; keeps them so they can be inspected. */
class RejectedAttemptsError extends Error {
  constructor(message: string, readonly attempts: RejectedAttempt[]) {
    super(message);
  }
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
  // Off by default: the model's image is kept exactly as it comes back. Raise it to match colour across a set.
  const [gradeStrength, setGradeStrength] = useState(0);
  const gradeStrengthRef = useRef(0);
  const restageVersions = useRef(new Map<string, number>());
  const restageTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  // The description stays between visits; it starts as the test scene.
  const [prompt, setPrompt] = useState<string>(() => readSetting('description') ?? DEFAULT_SCENE_DESCRIPTION);
  useEffect(() => writeSetting('description', prompt), [prompt]);
  // Send the scene photo with every other photo, asking for that garden from each photo's own angle.
  const [shareScenePhoto, setShareScenePhoto] = useState(() => readSetting('share-scene-photo') !== 'off');
  useEffect(() => writeSetting('share-scene-photo', shareScenePhoto ? 'on' : 'off'), [shareScenePhoto]);
  // A second, quick request that relights the real furniture on the new background, for stage 3.
  // Off from 2.5: the whole-photo edit relights the furniture itself.
  const [relightPass, setRelightPass] = useState(() => readSetting('relight-pass-2.5') === 'on');
  useEffect(() => writeSetting('relight-pass-2.5', relightPass ? 'on' : 'off'), [relightPass]);
  // When the model moves the furniture: keep its image (its own drawing of the furniture), or reject and retry.
  const [keepMoved, setKeepMoved] = useState(() => readSetting('keep-moved') !== 'off');
  useEffect(() => writeSetting('keep-moved', keepMoved ? 'on' : 'off'), [keepMoved]);
  // Put the real furniture from the photo back over the model's. Off from 2.8: the model's own furniture,
  // when it lines up, was sharper and sat in the scene better than the (often smaller) photo enlarged.
  const [putBack, setPutBack] = useState(() => readSetting('put-back') === 'on');
  useEffect(() => writeSetting('put-back', putBack ? 'on' : 'off'), [putBack]);
  // In WordPress the photos come from the products, so the test photos are opt-in there.
  const [openWithTestPhotos, setOpenWithTestPhotos] = useState(() =>
    isWordPress ? readSetting('test-photos') === 'on' : readSetting('test-photos') !== 'off');
  useEffect(() => writeSetting('test-photos', openWithTestPhotos ? 'on' : 'off'), [openWithTestPhotos]);
  
  // Reference Scene state
  const [activeScene, setActiveScene] = useState<ReferenceScene | null>(null);
  
  // Placement and speed settings
  const [settings, setSettings] = useState<InsertionSettings>({
    anchor: 'center',
    customPoint: { x: 50, y: 72 },
    scaleDepth: 'natural',
    performanceSpeed: 'ultra',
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
  // GPT Image choices, kept between visits and sent with every GPT request.
  const [gptModel, setGptModel] = useState(() => readSetting('gpt-model') === 'gpt-image-2.6-sunburst' ? 'gpt-image-2.6-sunburst' : 'gpt-image-2.5-sunburst');
  const [gptQuality, setGptQuality] = useState(() => {
    const stored = readSetting('gpt-quality');
    return stored === 'high' || stored === 'max' ? stored : 'xhigh';
  });
  useEffect(() => {
    writeSetting('gpt-model', gptModel);
    writeSetting('gpt-quality', gptQuality);
    setOpenAIOptions({ model: gptModel, quality: gptQuality });
  }, [gptModel, gptQuality]);
  // How stage 2 treats the ground: the real ground's outline holds the camera's height and tilt.
  // Stored under a new name from 2.5, so the whole-photo edit is the starting point again.
  const [groundMode, setGroundMode] = useState<GroundMode>(() => {
    const stored = readSetting('ground-mode-2.5');
    return stored === 'refresh' || stored === 'keep' || stored === 'rebuild' ? stored : 'whole';
  });
  useEffect(() => writeSetting('ground-mode-2.5', groundMode), [groundMode]);
  const [varyViewpoints, setVaryViewpoints] = useState(true);
  const [useInspiration, setUseInspiration] = useState(false);
  const inspired = insertionMode === 'nano' && useInspiration && !!activeScene;
  const viewpoints = useRef(new WeakMap<File, { key: string; source: string }>());
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [actionError, setActionError] = useState('');
  const running = useRef(false);
  const compositionKey = (scene: ReferenceScene, sceneInspired = inspired) => JSON.stringify([
    scene.id, scene.sourceItemId && shareScenePhoto ? 'scene photo' : scene.sceneText ?? null, relightPass, insertionMode === 'cutout' ? [settings.anchor, settings.customPoint, settings.scaleDepth, settings.lockGroundShadows] : null,
    varyViewpoints, insertionMode, sceneInspired, insertionMode === 'nano' ? prompt.trim() : null, groundMode,
    insertionMode === 'nano' ? orientation.trim() : null,
    varyViewpoints || insertionMode === 'nano' ? settings.performanceSpeed : null,
  ]);
  const direct = !activeScene && insertionMode === 'nano' && !!prompt.trim();
  const currentKey = direct
    ? JSON.stringify(['direct', prompt.trim(), orientation.trim(), settings.performanceSpeed, relightPass])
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
    e.target.value = "";
    await addFiles(files);
  };

  const makeItems = (files: File[]): Promise<ImageItem[]> => Promise.all(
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

  const addFiles = async (files: File[]) => {
    if (files.length === 0) return;
    const newItems = await makeItems(files);
    setImages(prev => [...prev, ...newItems]);
    if (!activeId && newItems.length > 0) {
      setActiveId(newItems[0].id);
    }
  };

  const [loadingTestPhotos, setLoadingTestPhotos] = useState(false);
  const addTestPhotos = async () => {
    setLoadingTestPhotos(true);
    try {
      await addFiles(await loadTestPhotos());
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'The test photos could not be loaded.');
    } finally {
      setLoadingTestPhotos(false);
    }
  };
  // Open with the four test photos, so a test run is one click. Once per page load.
  const testPhotosRequested = useRef(false);
  useEffect(() => {
    if (testPhotosRequested.current || !openWithTestPhotos) return;
    testPhotosRequested.current = true;
    void addTestPhotos();
  }, []);

  // Send the real photo file whenever possible: no resizing or re-compression before the model sees it.
  const prepareSource = (item: ImageItem) => {
    const turbo = settings.performanceSpeed === 'turbo';
    // Through WordPress the photo travels in a request to your own server first, so keep it under the
    // request size most hosts' firewalls allow; larger files are re-saved at 3072 px, quality 0.98.
    const canUseOriginal = !turbo && item.file.size <= (isWordPress ? 6 : 8) * 1024 * 1024 &&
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
  const engineNames = { original: 'Nano Banana Pro', current: 'Previous', hybrid: 'Nano Banana 2.1', gpt: 'GPT Image 2.5 Sunburst' };
  // Nano Banana methods build the shared scene from one of the real photos.
  const sceneFirst = insertionMode === 'nano' && engine !== 'current';

  const gradeFor = (id: string) => {
    const refId = gradeRefRef.current;
    if (!refId || refId === id || gradeStrengthRef.current <= 0) return null;
    const reference = imagesRef.current.find(img => img.id === refId)?.stages?.stats;
    return reference ? { reference, strength: gradeStrengthRef.current } : null;
  };

  type StageBase = Omit<PhotoStages, 'settings' | 'cutoutUrl' | 'colourUrl' | 'edgesUrl' | 'finalUrl' | 'stats' | 'cutoutBox'>;
  const renderPhotoStages = async (item: ImageItem, base: StageBase, stageSettings: StageSettings): Promise<PhotoStages> => {
    const analysis = await analysePhoto(item.file, item.previewUrl, base.keepGround);
    const rendered = await renderStages(analysis, base.backgroundUrl, base.modelUrl, stageSettings, gradeFor(item.id),
      base.furnitureRestored !== false);
    return { ...base, settings: stageSettings, ...rendered };
  };

  const ATTEMPTS = 3;
  const lockedPhoto = async (item: ImageItem, setting: string, onModel: (model: string) => void,
    stageSettings: StageSettings = stageDefaults, requestedMode: GroundMode = groundMode, sceneImage?: string,
  ): Promise<{ resultUrl: string; stages?: PhotoStages; rejected: RejectedAttempt[] }> => {
    // GPT Image only does the whole-photo edit (its masks are guidance only).
    const mode: GroundMode = engine === 'gpt' ? 'whole' : requestedMode;
    const keepGround = mode === 'refresh' || mode === 'keep';
    // Stage 1, the cutout (and the real ground, found by scene labels), runs in the browser. The masks are made from it.
    let analysis: Awaited<ReturnType<typeof analysePhoto>> | null = null;
    try {
      analysis = await analysePhoto(item.file, item.previewUrl, keepGround);
    } catch (error) {
      console.error('Furniture cutout failed; asking for the background without a mask.', error);
    }
    const source = await prepareSource(item);
    if (!analysis) {
      // Without a cutout there is no mask and no stages; the model's own result is still usable.
      const generated = await generateEmptyScene(setting, settings.performanceSpeed, undefined,
        { source, aspectRatio: item.aspectRatio, refreshGround: true }, engine, onModel);
      return { resultUrl: generated, rejected: [] };
    }
    // With no ground found there is nothing to hold the camera; repaint everything but the furniture.
    const used: GroundMode = keepGround && analysis.groundShare < 0.02 ? 'rebuild' : mode;
    // Whole-photo edit: when the furniture is cut off by the edge, send the photo framed in a grey border so
    // Nano Banana has the room it would otherwise make by pulling the camera back.
    const padded = used === 'whole' && furnitureTouchesEdge(analysis);
    const request: FurnitureInsertion = used === 'whole'
      ? { source: padded ? padPhoto(analysis) : source, aspectRatio: item.aspectRatio, refreshGround: true, padded, sceneImage }
      : used === 'rebuild'
      ? { source, aspectRatio: item.aspectRatio, mask: makeEditMask(analysis, 'background'), sceneImage }
      : { source, aspectRatio: item.aspectRatio, mask: makeRegionMask(analysis, 'garden'), region: 'garden',
          groundReach: analysis.groundReach, sceneImage };
    const rejected: RejectedAttempt[] = [];
    if (used === 'whole' && !putBack) {
      // The February method: one edit of the whole photo, and the model's image used exactly as it comes back.
      // Nothing is warped, resized, pasted or re-saved; a wider frame is only cropped off again.
      for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
        const generated = await generateEmptyScene(setting, settings.performanceSpeed, undefined, request, engine, onModel);
        const framed = padded ? await cropPadded(generated) : generated;
        // Measured for information: how closely the model's furniture follows the photo's.
        const { scale, shiftX, shiftY, score } = await measureModel(analysis, framed);
        const moved = score < ALIGN_THRESHOLD;
        if (moved && !keepMoved) {
          rejected.push({ url: generated, score, scale, shiftX, shiftY });
          continue;
        }
        if (!gradeRefRef.current || !imagesRef.current.some(img => img.id === gradeRefRef.current)) {
          gradeRefRef.current = item.id;
          setGradeRefId(item.id);
        }
        // When the model re-composed a wider frame, its whole image is kept rather than a crop of it.
        const resultImage = moved && padded ? generated : framed;
        const stages = await renderPhotoStages(item, {
          backgroundUrl: resultImage, modelUrl: resultImage, setting, keepGround, score,
          alignment: { scale, shiftX, shiftY }, rawUrl: padded && !moved ? generated : undefined, padded,
          croppedUrl: padded && !moved ? framed : undefined,
          masked: false, sceneShared: !!sceneImage, groundMode: used, furnitureRestored: false, moved,
        }, stageSettings);
        return { resultUrl: stages.finalUrl, stages, rejected };
      }
      const best = Math.max(...rejected.map(r => r.score));
      throw new RejectedAttemptsError(
        `The model moved the furniture ${ATTEMPTS} times (best match ${best.toFixed(2)}). Turn on "Keep it when the model moves the furniture" to keep its images.`,
        rejected);
    }
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      // Garden pass (or the whole background in rebuild mode).
      const generated = await generateEmptyScene(setting, settings.performanceSpeed, undefined, request, engine, onModel);
      // The mask holds the furniture, but the model can still zoom or shift slightly. Measure that over the
      // furniture and undo it, keeping the photo's own crop; reject a changed angle or layout.
      const aligned = await alignModel(analysis, padded ? await cropPadded(generated) : generated);
      const { scale, shiftX, shiftY, score } = aligned.alignment;
      if (score < ALIGN_THRESHOLD) {
        if (keepMoved && used === 'whole') {
          // The model moved the furniture. Keep its whole image as it is (uncropped: it composed the full
          // frame), with its own drawing of the furniture; only the batch colour is applied.
          if (!gradeRefRef.current || !imagesRef.current.some(img => img.id === gradeRefRef.current)) {
            gradeRefRef.current = item.id;
            setGradeRefId(item.id);
          }
          const stages = await renderPhotoStages(item, {
            backgroundUrl: generated, modelUrl: generated, setting, keepGround, score,
            alignment: { scale, shiftX, shiftY }, padded, masked: false, sceneShared: !!sceneImage,
            groundMode: used, furnitureRestored: false, moved: true,
          }, stageSettings);
          return { resultUrl: stages.finalUrl, stages, rejected };
        }
        rejected.push({ url: generated, score, scale, shiftX, shiftY });
        console.warn(`Background for ${item.file.name} could not be lined up (match ${score.toFixed(2)}); retrying.`);
        continue;
      }
      if (!putBack && used === 'whole') {
        // The model's own furniture, lined up with the photo (the match score says how closely it follows
        // the real furniture). Nothing pasted back; only the batch colour is applied.
        if (!gradeRefRef.current || !imagesRef.current.some(img => img.id === gradeRefRef.current)) {
          gradeRefRef.current = item.id;
          setGradeRefId(item.id);
        }
        const stages = await renderPhotoStages(item, {
          backgroundUrl: aligned.url, modelUrl: aligned.url, setting, keepGround, score,
          alignment: { scale, shiftX, shiftY }, rawUrl: aligned.adjusted || padded ? generated : undefined, padded,
          masked: false, sceneShared: !!sceneImage, groundMode: used, furnitureRestored: false,
        }, stageSettings);
        return { resultUrl: stages.finalUrl, stages, rejected };
      }
      let backgroundUrl = aligned.url;
      let gardenUrl: string | undefined;
      let lawnScore: number | undefined;
      if (used === 'keep') {
        // The real ground exactly as photographed, over the model's copy of it.
        backgroundUrl = (await compositeLocked(analysis, aligned.url, true, false)).dataUrl;
      } else if (used === 'refresh') {
        // Lawn pass: the real lawn made well-kept inside its own outline, so its perspective cannot move.
        // If it does not line up twice, the real lawn from the garden pass is kept.
        for (let lawnAttempt = 0; lawnAttempt < 2; lawnAttempt++) {
          try {
            const lawn = await generateEmptyScene(setting, settings.performanceSpeed, undefined, {
              source: aligned.url, aspectRatio: item.aspectRatio, region: 'lawn',
              mask: makeRegionMask(analysis, 'lawn', aligned.width),
            }, engine);
            const lawnAligned = await alignModel(analysis, lawn);
            lawnScore = lawnAligned.alignment.score;
            if (lawnScore >= ALIGN_THRESHOLD) {
              gardenUrl = aligned.url;
              backgroundUrl = lawnAligned.url;
              break;
            }
          } catch (error) {
            console.error('The lawn pass failed; keeping the real lawn.', error);
            break;
          }
        }
      }

      // Relight pass: the real furniture on the new background, relit by Nano Banana inside a furniture mask.
      // Stage 3 copies only the smooth light from it onto the real furniture.
      let modelUrl = backgroundUrl;
      let relightUrl: string | undefined;
      let relightScore: number | undefined;
      if (relightPass && engine !== 'gpt' && (putBack || used !== 'whole')) {
        try {
          const composite = await compositeFurniture(analysis, backgroundUrl);
          const relit = await generateEmptyScene(setting, settings.performanceSpeed, undefined, {
            source: composite.dataUrl, aspectRatio: item.aspectRatio, relight: true,
            mask: makeEditMask(analysis, 'furniture', composite.width),
          }, engine);
          const relitAligned = await alignModel(analysis, relit);
          relightUrl = relitAligned.url;
          relightScore = relitAligned.alignment.score;
          if (relightScore >= ALIGN_THRESHOLD) modelUrl = relitAligned.url;
        } catch (error) {
          // Stage 3 then has only stage 2's light; the photo still finishes.
          console.error('The relight pass failed; continuing without it.', error);
        }
      }

      // The first finished photo becomes the batch colour reference unless one is chosen.
      if (!gradeRefRef.current || !imagesRef.current.some(img => img.id === gradeRefRef.current)) {
        gradeRefRef.current = item.id;
        setGradeRefId(item.id);
      }
      const stages = await renderPhotoStages(item, {
        backgroundUrl, modelUrl, setting, keepGround, score,
        alignment: { scale, shiftX, shiftY }, rawUrl: aligned.adjusted || padded ? generated : undefined, padded,
        masked: used !== 'whole', sceneShared: !!sceneImage, relightUrl, relightScore,
        groundMode: used, groundReach: analysis.groundReach, groundShare: analysis.groundShare, gardenUrl, lawnScore,
      }, stageSettings);
      return { resultUrl: stages.finalUrl, stages, rejected };
    }
    const best = Math.max(...rejected.map(r => r.score));
    throw new RejectedAttemptsError(
      `The model changed the angle or layout ${ATTEMPTS} times (best match ${best.toFixed(2)}, needs ${ALIGN_THRESHOLD}). The rejected attempts are shown above the photo. Try this photo again, or switch to Nano Banana 2.1 if Pro is selected.`,
      rejected);
  };

  /** Re-renders stages 3 to 5 for one photo from what is already generated. No API call. */
  const restage = async (id: string, stageSettings?: StageSettings) => {
    const item = imagesRef.current.find(img => img.id === id);
    if (!item?.stages) return;
    const version = (restageVersions.current.get(id) ?? 0) + 1;
    restageVersions.current.set(id, version);
    const { settings: current, cutoutUrl, colourUrl, edgesUrl, finalUrl, stats, cutoutBox, ...base } = item.stages;
    try {
      const stages = await renderPhotoStages(item, base, stageSettings ?? current);
      if (restageVersions.current.get(id) !== version) return;
      setImages(prev => prev.map(img => img.id === id && img.stages ? { ...img, stages, resultUrl: stages.finalUrl } : img));
      // Keep imagesRef current for a following re-render in the same loop (e.g. after the reference).
      imagesRef.current = imagesRef.current.map(img => img.id === id ? { ...img, stages, resultUrl: stages.finalUrl } : img);
    } catch (error) {
      console.error('Re-rendering the stages failed.', error);
      setActionError(error instanceof Error ? error.message : 'Re-rendering the stages failed.');
    }
  };

  /**
   * "No crop": use the model's whole wider frame as this photo's result, or go back to the crop. Only for
   * photos sent in a wider frame whose furniture stayed put. No API call; the batch colour is re-applied.
   */
  const setWideFrame = (id: string, wide: boolean) => {
    const item = imagesRef.current.find(img => img.id === id);
    const s = item?.stages;
    if (!s?.rawUrl || !s.croppedUrl || s.furnitureRestored !== false || !!s.wide === wide) return;
    const url = wide ? s.rawUrl : s.croppedUrl;
    const stages = { ...s, wide, backgroundUrl: url, modelUrl: url, finalUrl: url };
    imagesRef.current = imagesRef.current.map(img => img.id === id ? { ...img, stages, resultUrl: url, seoKeywords: '' } : img);
    setImages(prev => prev.map(img => img.id === id && img.stages ? { ...img, stages, resultUrl: url, seoKeywords: '' } : img));
    void restage(id);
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

  // The scene photo, sent with every other photo when "Show the model the scene photo" is on.
  const scenePhotos = useRef(new Map<string, Promise<string>>());
  // Only the garden: the strip of the scene photo above its furniture, so there are no chairs to copy.
  const sceneImageFor = async (scene: ReferenceScene | null, item: ImageItem) => {
    if (!scene?.sourceItemId || !shareScenePhoto || item.id === scene.sourceItemId || scene.gardenTop === undefined) return undefined;
    let pending = scenePhotos.current.get(scene.id);
    if (!pending) {
      pending = cropTopStrip(scene.previewUrl, scene.gardenTop * 0.97, 2048);
      scenePhotos.current.set(scene.id, pending);
    }
    return pending;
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
      const out = await lockedPhoto(item, item.stages.setting, value => { model = value; }, item.stages.settings, groundMode,
        await sceneImageFor(activeScene, item));
      setImages(prev => prev.map(img => img.id === id ? {
        ...img, status: 'completed', model, resultUrl: out.resultUrl, stages: out.stages, rejected: out.rejected, seoKeywords: '',
        processingTimeMs: performance.now() - started,
      } : img));
      if (id === gradeRefRef.current) {
        for (const other of imagesRef.current) if (other.id !== id && other.stages) await restage(other.id);
      }
    } catch (error) {
      if (error instanceof RejectedAttemptsError) {
        setImages(prev => prev.map(img => img.id === id ? { ...img, rejected: error.attempts } : img));
      }
      setActionError(error instanceof Error ? error.message : 'The background could not be regenerated.');
    } finally {
      running.current = false;
      setBusy(false);
      setProgress('');
    }
  };

  // The February method: the shared scene is a finished photo. The selected product photo is edited into
  // the described setting, and that result becomes the location every other photo is matched to.
  const buildSceneFromPhoto = async (description: string, chosen?: ImageItem) => {
    const item = chosen ?? images.find(img => img.id === activeId) ?? images[0];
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
      const { resultUrl: result, stages, rejected } = canLock && !reference
        ? await lockedPhoto(item, description, value => { model = value; })
        : { resultUrl: await generateEmptyScene(description, settings.performanceSpeed, reference,
          { source: await prepareSource(item), orientation: orientation.trim(), aspectRatio: item.aspectRatio },
          engine, value => { model = value; }), stages: undefined, rejected: undefined };
      // Show the first photo straight away, then describe its location for the rest of the batch.
      setImages(prev => prev.map(img => img.id === item.id ? { ...img, status: 'completed', model, resultUrl: result, stages, rejected } : img));
      firstDone = true;
      // With "Show the model the scene photo" on, the scene photo itself is sent (the mask stops it being
      // pasted in as a backdrop). Otherwise the place is shared as words.
      // The garden above the furniture is what the other photos are shown. Too thin a strip (or a photo whose
      // furniture moved) and the garden is described in words instead.
      const top = stages && !stages.moved ? stages.cutoutBox?.top : undefined;
      const gardenTop = top !== undefined && top >= MIN_GARDEN_STRIP ? top : undefined;
      const sceneText = shareScenePhoto && gardenTop !== undefined ? undefined : await describeScene(result);
      const scene: ReferenceScene = {
        id: crypto.randomUUID(),
        title: 'Scene from ' + item.file.name.replace(/\.[^.]+$/, ''),
        model, description, previewUrl: result, base64: result, sourceItemId: item.id, sceneText, gardenTop,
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
      setImages(prev => prev.map(img => img.id === item.id ? {
        ...img, status: 'error', error: message, rejected: error instanceof RejectedAttemptsError ? error.attempts : undefined,
      } : img));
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
      let scene = activeScene;
      // One click: with no scene yet, create it from the selected photo first, then do the rest.
      if (!scene && sceneFirst && prompt.trim() && items.length) {
        const first = items.find(item => item.id === activeId) ?? items[0];
        setProgress('Creating the scene from ' + first.file.name + '…');
        scene = await buildSceneFromPhoto(prompt.trim(), first);
        items = items.filter(item => item.id !== first.id);
        setProgress('Placing the furniture in the scene…');
      }
      // Shared as words: describe the scene photo once, if that has not been done.
      if (scene?.sourceItemId && (!shareScenePhoto || scene.gardenTop === undefined) && !scene.sceneText) {
        setProgress('Describing the scene…');
        scene = { ...scene, sceneText: await describeScene(scene.previewUrl) };
        setActiveScene(scene);
      }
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
      const key = scene ? compositionKey(scene) : currentKey;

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
          let rejected: RejectedAttempt[] | undefined;
          let model = '';
          if (insertionMode === 'nano' && canLock && !inspired && (!scene || scene.sceneText || scene.sourceItemId)) {
            const sceneImage = await sceneImageFor(scene, item);
            const setting = sceneImage || !scene?.sceneText
              ? prompt.trim() || scene?.description || ''
              : scene.sceneText + (prompt.trim() && prompt.trim() !== scene.description ? '\nAlso: ' + prompt.trim() : '');
            ({ resultUrl, stages, rejected } = await lockedPhoto(item, setting, value => { model = value; },
              item.stages?.settings ?? stageDefaults, groundMode, sceneImage));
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
            ...img, status: 'completed', model, resultUrl, stages, rejected, seoKeywords: '', backgroundUrl: background,
            compositionKey: key, processingTimeMs: performance.now() - started,
          } : img));
          nameInBackground(item.id, resultUrl, index);
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Furniture placement failed.';
          setImages(prev => prev.map(img => img.id === item.id
            ? { ...img, status: 'error', error: message, rejected: error instanceof RejectedAttemptsError ? error.attempts : img.rejected }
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

  // ---- WordPress batches -----------------------------------------------------------------------
  // Each product goes through exactly the Go flow above: its photos replace the studio's, its scene
  // description is set, and Go runs. The studio's state has to be rendered before Go reads it.
  const renderWaiters = useRef<(() => void)[]>([]);
  const [, setRenderTick] = useState(0);
  useEffect(() => {
    if (renderWaiters.current.length) renderWaiters.current.splice(0).forEach(resolve => resolve());
  });
  const afterRender = () => new Promise<void>(resolve => {
    renderWaiters.current.push(resolve);
    setRenderTick(tick => tick + 1);
  });
  const runSceneActionRef = useRef(runSceneAction);
  runSceneActionRef.current = runSceneAction;

  const runProduct = async (files: File[], description: string, links: WordPressLink[]) => {
    const items = (await makeItems(files)).map((item, i) => ({ ...item, wp: links[i] }));
    setImages(items);
    setActiveId(items[0]?.id ?? null);
    setActiveScene(null);
    setPrompt(description);
    setActionError('');
    gradeRefRef.current = null;
    setGradeRefId(null);
    await afterRender();
    await runSceneActionRef.current(items);
    // Each photo is stored as it finishes; wait for the last ones before moving on.
    await afterRender();
    await autoStoreRef.current.idle();
    await afterRender();
    return items.map(item => imagesRef.current.find(img => img.id === item.id) ?? item);
  };

  const [view, setView] = useState<'products' | 'studio' | 'review'>(isWordPress ? 'products' : 'studio');
  const [reviewCount, setReviewCount] = useState(0);
  const [storedTick, setStoredTick] = useState(0);
  const [editing, setEditing] = useState<number | null>(null);

  // Every finished photo from a product is stored on the server the moment it is done (WordPress only).
  const markStored = (stored: { id: string; key: string }[]) => {
    const keys = new Map(stored.map(entry => [entry.id, entry.key]));
    setImages(prev => prev.map(img => keys.has(img.id) && img.wp ? { ...img, wp: { ...img.wp, sentKey: keys.get(img.id) } } : img));
    setStoredTick(tick => tick + 1);
  };
  const autoStore = useAutoStore(isWordPress ? images : [], item => isStale(item),
    item => prompt.trim() || item.wp?.description || '', markStored);
  const autoStoreRef = useRef(autoStore);
  autoStoreRef.current = autoStore;
  const notStored = Object.values(autoStore.failed);

  const wpBatch = useWordPressBatch(runProduct, autoStore.wasStored);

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

  /**
   * One zip with everything needed to judge a test batch: each photo's original and every stage, the
   * settings and text sent to the model, and the scene. Built in the browser, nothing is uploaded.
   */
  const downloadTestPack = async () => {
    setExporting(true);
    setActionError('');
    try {
      const encoder = new TextEncoder();
      const stamp = new Date();
      const folder = `scene-studio-test-${stamp.toISOString().slice(0, 16).replace(/[:T]/g, '-')}`;
      const entries: ZipEntry[] = [];
      const add = (name: string, data: Uint8Array) => entries.push({ name: `${folder}/${name}`, data });
      const photos = [];
      for (const [index, item] of images.entries()) {
        const dir = `${String(index + 1).padStart(2, '0')}-${baseName(item)}`;
        const ext = item.file.name.split('.').pop() || 'jpg';
        add(`${dir}/0-original.${ext}`, new Uint8Array(await item.file.arrayBuffer()));
        for (const view of stageList(item).slice(1)) {
          if (view.url.startsWith('data:')) add(`${dir}/${view.file.slice(baseName(item).length + 1)}.${dataUrlExtension(view.url)}`, dataUrlBytes(view.url));
        }
        photos.push({
          folder: dir,
          file: item.file.name,
          status: item.status,
          error: item.error || undefined,
          currentSettings: item.compositionKey === currentKey,
          model: item.model,
          seconds: item.processingTimeMs ? Math.round(item.processingTimeMs / 100) / 10 : undefined,
          lineUpMatch: item.stages ? Math.round(item.stages.score * 1000) / 1000 : undefined,
          lineUpCorrection: item.stages?.alignment && {
            zoom: Math.round(item.stages.alignment.scale * 1000) / 1000,
            shiftRight: Math.round(item.stages.alignment.shiftX * 1000) / 1000,
            shiftDown: Math.round(item.stages.alignment.shiftY * 1000) / 1000,
          },
          cutoutBox: item.stages?.cutoutBox,
          rejectedAttempts: item.rejected?.map(r => ({
            match: Math.round(r.score * 1000) / 1000, zoom: Math.round(r.scale * 1000) / 1000,
            shiftRight: Math.round(r.shiftX * 1000) / 1000, shiftDown: Math.round(r.shiftY * 1000) / 1000,
          })),
          maskedEdit: item.stages?.masked,
          scenePhotoSent: item.stages?.sceneShared,
          relightPass: item.stages && (item.stages.relightUrl
            ? { match: Math.round((item.stages.relightScore ?? 0) * 1000) / 1000, usedForStage3: (item.stages.relightScore ?? 0) >= ALIGN_THRESHOLD }
            : 'not run'),
          stageSettings: item.stages?.settings,
          groundMode: item.stages?.groundMode,
          sentInWiderFrame: item.stages?.padded,
          wideFrameUsed: item.stages?.wide || undefined,
          realFurniturePutBack: item.stages ? item.stages.furnitureRestored !== false : undefined,
          lawnReachesUpFrame: item.stages?.groundReach !== undefined && item.stages.groundReach < 1
            ? `${Math.round((1 - item.stages.groundReach) * 100)}%` : undefined,
          lawnShareOfFrame: item.stages?.groundShare !== undefined ? Math.round(item.stages.groundShare * 1000) / 1000 : undefined,
          lawnPass: item.stages?.groundMode === 'refresh'
            ? { match: item.stages.lawnScore !== undefined ? Math.round(item.stages.lawnScore * 1000) / 1000 : undefined, used: !!item.stages.gardenUrl }
            : undefined,
          colourReference: item.id === gradeRefId,
          textSentToModel: item.stages?.setting,
        });
      }
      if (activeScene) {
        if (activeScene.previewUrl.startsWith('data:')) add(`scene/scene-photo.${dataUrlExtension(activeScene.previewUrl)}`, dataUrlBytes(activeScene.previewUrl));
        if (activeScene.sceneText) add('scene/scene-description-shared-with-batch.txt', encoder.encode(activeScene.sceneText));
      }
      const manifest = {
        app: { version: APP_VERSION, commit: APP_COMMIT, built: APP_BUILT },
        created: stamp.toISOString(),
        engine, backgroundModel: engineNames[engine], insertionMode, quality: settings.performanceSpeed, groundMode,
        shareScenePhoto, relightPass, keepMovedFurniture: keepMoved, putRealFurnitureBack: putBack, furnitureAngle: orientation.trim() || undefined,
        gptImage: engine === 'gpt' ? { model: gptModel, detail: gptQuality } : undefined,
        sceneDescription: prompt.trim(),
        scene: activeScene ? { title: activeScene.title, model: activeScene.model, sourcePhoto: images.find(i => i.id === activeScene.sourceItemId)?.file.name } : undefined,
        batchColour: { reference: images.find(i => i.id === gradeRefId)?.file.name, strength: gradeStrength },
        photos,
      };
      add('manifest.json', encoder.encode(JSON.stringify(manifest, null, 2)));
      add('README.txt', encoder.encode([
        `Scene Studio test pack, version ${APP_VERSION} (${APP_COMMIT}), ${stamp.toLocaleString('en-GB')}`,
        '',
        'One folder per photo:',
        '  0-original          the photo as uploaded',
        '  1-cutout            the real furniture, exactly as photographed',
        '  2-background        what the real furniture is placed on: Nano Banana\'s edit of the whole photo, cropped and lined up',
        '  2c-relight-pass     Nano Banana relighting the real furniture on that background; stage 3 copies its light',
        '  2a-nano-banana-raw  Nano Banana\'s image as returned, when it was sent in a wider frame or had to be lined up',
        '  2b-garden-pass      the new garden painted only beyond the real lawn (the lawn\'s outline holds the camera)',
        '  x-rejected-attempt  results that could not be lined up (changed angle or layout), with their match in manifest.json',
        '  3-colour-cast       real furniture on the background, with the scene\'s light and colour',
        '  4-edges-shadows     edge fringe removed, outline softened, extra contact shadows',
        '  5-final             matched to the batch colour reference (the image that gets exported)',
        '  result              photos made without stages (Previous engine, angle change or location photo)',
        '',
        'manifest.json lists the settings, model, timing and line-up match for every photo.',
        'scene/ holds the shared scene photo (sent with every other photo when shareScenePhoto is true)',
        'and, when it is shared as words instead, the description sent with every other photo.',
      ].join('\n')));
      const zip = createZip(entries, stamp);
      const url = URL.createObjectURL(new Blob([zip.buffer as ArrayBuffer], { type: 'application/zip' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `${folder}.zip`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (error) {
      setActionError(error instanceof Error ? 'The test pack could not be built: ' + error.message : 'The test pack could not be built.');
    } finally {
      setExporting(false);
    }
  };

  const activeImage = images.find(img => img.id === activeId);
  // Which stage the centre view shows. Kept when switching photos, to compare the same stage.
  const [viewStage, setViewStage] = useState<StageKey>('final');

  const isStale = (item: ImageItem) => !!item.resultUrl && item.compositionKey !== currentKey;
  const activeStale = !!activeImage && isStale(activeImage);
  const sceneSourceId = insertionMode === 'nano' ? activeScene?.sourceItemId : undefined;
  const doneCount = images.filter(item => item.resultUrl && !isStale(item)).length;
  const primaryLabel = direct && sceneFirst ? 'Create the scene from this photo'
    : direct ? 'Create photo from description'
    : activeImage?.id === sceneSourceId ? 'Recreate scene from this photo'
    : activeImage?.resultUrl ? 'Generate this photo again' : 'Generate this photo';
  const runPrimary = () => activeImage && (activeImage.id === sceneSourceId
    ? runSceneAction([], true) : runSceneAction([activeImage]));

  return (
    <div className="flex h-screen flex-col bg-neutral-900 text-neutral-100">
      <header className="flex min-h-14 shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-neutral-800 px-4 py-2">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h1 className="text-lg font-semibold tracking-tight" style={{ fontStretch: '88%' }}>Scene Studio</h1>
          <span className="tabular text-xs text-neutral-400" title={APP_BUILT ? `Built ${new Date(APP_BUILT).toLocaleString('en-GB')}` : undefined}>
            v{APP_VERSION} ({APP_COMMIT})
          </span>
          {wordpress && (
            <nav aria-label="Views" className="ml-2 flex items-baseline gap-1 self-center">
              {([['products', 'Products'], ['studio', 'Studio'], ['review', reviewCount ? `Review (${reviewCount})` : 'Review']] as const).map(([key, label]) => (
                <button key={key} type="button" aria-current={view === key ? 'page' : undefined} onClick={() => setView(key)}
                  className={`rounded px-3 py-1.5 text-sm ${view === key ? 'bg-neutral-800 text-neutral-100' : 'text-neutral-400 hover:text-neutral-100'}`}>
                  {label}
                </button>
              ))}
            </nav>
          )}
        </div>
        {wordpress && view !== 'studio' && (
          <a href={wordpress.adminUrl} className="text-sm text-neutral-400 hover:text-neutral-100">Back to WordPress</a>
        )}
        <div className={`flex items-center gap-2 ${view === 'studio' ? '' : 'hidden'}`}>
          {busy && progress && <span role="status" className="hidden max-w-xs truncate text-xs text-teak-300 md:inline">{progress}</span>}
          {wordpress && autoStore.storing > 0 && (
            <span role="status" className="text-xs text-neutral-300">Storing {autoStore.storing} photo{autoStore.storing === 1 ? '' : 's'}…</span>
          )}
          {wordpress && notStored.length > 0 && autoStore.storing === 0 && (
            <span role="alert" className="flex items-center gap-2 text-xs text-red-300" title={notStored[0].message}>
              {notStored.length} photo{notStored.length === 1 ? '' : 's'} not stored: {notStored[0].message}
              <Button onClick={autoStore.retry}>Try again</Button>
            </span>
          )}
          <Button onClick={() => fileInputRef.current?.click()}>Add photos</Button>
          <span className="hidden sm:block">
            <Button disabled={exporting || images.length === 0} onClick={() => void downloadTestPack()}
              title="Every photo's original and stages, with settings, in one zip">
              Download test pack
            </Button>
          </span>
          <Button variant="primary" disabled={!canDownload || doneCount === 0} onClick={() => downloadImages(images)}>
            Export {doneCount > 0 ? doneCount : ''} photo{doneCount === 1 ? '' : 's'}
          </Button>
        </div>
      </header>

      {wordpress && !wpBatch.running && wpBatch.unfinished && (
        <div role="status" className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-neutral-800 bg-neutral-950 px-4 py-2 text-sm">
          <span className="text-neutral-200">
            {wpBatch.runningElsewhere ? 'A batch is running in another tab: ' : 'A batch was left unfinished: '}
            <span className="tabular">{wpBatch.unfinished.jobs.filter(job => job.status !== 'waiting').length}</span> of{' '}
            <span className="tabular">{wpBatch.unfinished.jobs.length}</span> products done.
            <span className="text-neutral-400"> Its photos made so far are stored in Review.</span>
          </span>
          <span className="ml-auto flex items-center gap-2">
            <Button variant={wpBatch.runningElsewhere ? 'secondary' : 'primary'} disabled={wpBatch.resuming || busy}
              onClick={() => { setView('studio'); void wpBatch.resume(); }}
              title={wpBatch.runningElsewhere ? 'Only if that tab has closed or crashed in the last minute' : undefined}>
              {wpBatch.resuming ? 'Resuming…' : `${wpBatch.runningElsewhere ? 'Resume here anyway' : 'Resume'}: ${wpBatch.unfinished.jobs.filter(job => job.status === 'waiting').length} to go`}
            </Button>
            {!wpBatch.runningElsewhere && <Button variant="quiet" onClick={() => void wpBatch.forget()}>Forget it</Button>}
          </span>
        </div>
      )}

      {wordpress && wpBatch.jobs.length > 0 && (
        <div role="status" className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-neutral-800 bg-neutral-950 px-4 py-2 text-sm">
          {wpBatch.running ? (
            <span className="text-neutral-200">
              Product <span className="tabular">{Math.max(1, wpBatch.current + 1)}</span> of <span className="tabular">{wpBatch.jobs.length}</span>
              {wpBatch.current >= 0 && <>: {wpBatch.jobs[wpBatch.current].product.name}</>}
              <span className="text-teak-300"> {wpBatch.jobs[wpBatch.current]?.message || (busy && progress) || ''}</span>
            </span>
          ) : (
            <span className="text-neutral-200">
              Batch finished: <span className="tabular">{wpBatch.jobs.reduce((n, job) => n + job.saved, 0)}</span> photos stored for review
              {wpBatch.jobs.some(job => job.failed) && <>, <span className="tabular">{wpBatch.jobs.reduce((n, job) => n + job.failed, 0)}</span> failed</>}
              {wpBatch.jobs.some(job => job.notMade) && <>, <span className="tabular">{wpBatch.jobs.reduce((n, job) => n + job.notMade, 0)}</span> not made</>}
              {wpBatch.jobs.some(job => job.status === 'stopped') && ', stopped early'}.
              <span className="text-neutral-400"> Photos you make again in the Studio are stored too, as new versions.</span>
            </span>
          )}
          <details className="text-xs text-neutral-400">
            <summary className="cursor-pointer">Products</summary>
            <ol className="mt-1 space-y-0.5">
              {wpBatch.jobs.map(job => (
                <li key={job.product.id}>
                  {job.product.name}: {{ waiting: 'waiting', running: 'running', done: `${job.saved} stored`, failed: 'failed', stopped: 'not started' }[job.status]}
                  {job.failed > 0 && job.status === 'done' && `, ${job.failed} failed`}
                  {job.notMade > 0 && `, ${job.notMade} not made`}
                  {job.message && job.status !== 'running' && <span className="text-red-300"> {job.message}</span>}
                </li>
              ))}
            </ol>
          </details>
          <span className="ml-auto flex items-center gap-2">
            {wpBatch.running && (
              <Button disabled={wpBatch.stopping} onClick={wpBatch.stop}>{wpBatch.stopping ? 'Stopping after this product' : 'Stop after this product'}</Button>
            )}
            {view !== 'review' && <Button onClick={() => setView('review')}>Review{reviewCount ? ` (${reviewCount})` : ''}</Button>}
            {!wpBatch.running && <Button variant="quiet" onClick={wpBatch.clear}>Dismiss</Button>}
          </span>
        </div>
      )}

      {wordpress && (
        <div className={view === 'products' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
          <ProductsScreen batch={wpBatch} hasKey={wordpress.hasKey} settingsUrl={wordpress.settingsUrl}
            studioDescription={prompt} studioBusy={busy} onStarted={() => setView('studio')}
            onEdit={productId => { setEditing(productId); setView('review'); }} />
        </div>
      )}
      {wordpress && (
        <div className={view === 'review' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
          <ReviewScreen refreshKey={view === 'review' ? storedTick : -1} onCount={setReviewCount} editing={editing} />
        </div>
      )}

      <div className={`${view === 'studio' ? 'grid' : 'hidden'} min-h-0 flex-1 grid-cols-1 overflow-y-auto lg:grid-cols-[17rem_minmax(0,1fr)_23rem] lg:overflow-hidden`}>
        <PhotoRail
          images={images}
          activeId={activeId}
          sceneSourceId={sceneSourceId}
          colourRefId={gradeRefId}
          busy={busy}
          onSelect={setActiveId}
          onRemove={removeImage}
          onAdd={() => fileInputRef.current?.click()}
          onClear={clearQueue}
          onLoadSamples={() => void addTestPhotos()}
          loadingSamples={loadingTestPhotos}
          onDropFiles={files => void addFiles(files)}
          isStale={isStale}
        />

        <StageViewer
          item={activeImage ?? null}
          stage={viewStage}
          onStage={setViewStage}
          stale={activeStale}
          progress={progress}
          busy={busy}
          primaryLabel={primaryLabel}
          primaryDisabled={!currentKey || !activeImage || busy}
          onPrimary={runPrimary}
          onRegenerateBackground={() => activeImage && void regenerateBackground(activeImage.id)}
          onDownload={() => activeImage && downloadImages([activeImage])}
          downloadLabel={exporting ? 'Preparing…' : saveFullSize && saveWebSize ? 'Download full and web' : 'Download photo'}
          canDownload={canDownload}
          onAdd={() => fileInputRef.current?.click()}
          onDropFiles={files => void addFiles(files)}
          isReference={!!activeImage && gradeRefId === activeImage.id}
          onWideFrame={wide => activeImage && setWideFrame(activeImage.id, wide)}
          footer={activeImage?.resultUrl && !activeStale && insertionMode === 'nano' && (
            <>
              {(['original', 'gpt', 'hybrid', 'current'] as const).map(other => {
                const saved = activeImage.versions?.[other];
                if (other === engine || !saved?.resultUrl || saved.compositionKey !== currentKey) return null;
                return (
                  <details key={other} className="text-sm text-neutral-300">
                    <summary className="cursor-pointer">Compare {engineNames[engine]} with {engineNames[other]}</summary>
                    <div className="mt-2 grid grid-cols-2 gap-2">
                      {([[engineNames[engine], activeImage.resultUrl, activeImage.model], [engineNames[other], saved.resultUrl, saved.model]] as const).map(([name, url, model]) => (
                        <figure key={name} className="space-y-1">
                          <img src={url ?? ''} alt={name} className="w-full rounded" />
                          <figcaption className="text-xs text-neutral-400">{name}, {model}</figcaption>
                        </figure>
                      ))}
                    </div>
                  </details>
                );
              })}
              {!activeImage.stages && (
                <p className="text-xs text-neutral-500">No stages for this photo: they are made by the Nano Banana 2.1 and Pro methods when no furniture angle or location photo is used.</p>
              )}
            </>
          )}
        />

        <aside aria-label="Settings" className="flex min-h-0 flex-col border-l border-neutral-800">
          <div className="min-h-0 flex-1 overflow-y-auto">
            {actionError && (
              <p role="alert" className="border-b border-neutral-800 bg-red-950/40 px-5 py-3 text-sm text-red-200">{actionError}</p>
            )}

            <Section title="Scene" aside={activeScene ? 'Ready' : undefined}>
              <form className="space-y-3" onSubmit={event => {
                event.preventDefault();
                if (prompt.trim() || inspired) void runSceneAction([], true);
              }}>
                <Field label="Describe the setting"
                  hint={!activeScene && insertionMode === 'nano' && (sceneFirst
                    ? 'The selected photo is made first and becomes the scene. Every other photo is then given that garden from its own angle.'
                    : 'Generate a scene, or choose a location photo below. Furniture is then placed into it.')}>
                  <textarea id="scene-description" value={prompt} onChange={event => setPrompt(event.target.value)}
                    disabled={busy} rows={4} className={inputClass}
                    placeholder="A walled cottage garden in June: mown lawn, deep herbaceous borders with foxgloves and roses, a mellow brick wall behind" />
                </Field>
                <Button type="submit" variant={activeScene ? 'secondary' : 'primary'} className="w-full"
                  disabled={busy || (!prompt.trim() && !inspired) || (sceneFirst && images.length === 0)}>
                  {busy && progress === 'Generating background…' ? 'Creating the scene…'
                    : sceneFirst ? (activeScene ? 'Create a new scene from the selected photo' : 'Create scene from the selected photo')
                    : inspired ? 'Create a new background from this photo' : activeScene ? 'Generate another scene' : 'Generate scene'}
                </Button>
                {sceneFirst && images.length === 0 && <p className="text-xs text-neutral-500">Add a photo first: the scene is built from one of your photos.</p>}
              </form>

              {activeScene && (
                <figure className="space-y-2">
                  <img src={activeScene.previewUrl} alt={`Scene: ${activeScene.title}`} className="w-full rounded" />
                  <figcaption className="flex items-baseline justify-between gap-2 text-xs text-neutral-400">
                    <span className="truncate text-neutral-200">{activeScene.title}</span>
                    {activeScene.model && <span>{activeScene.model}</span>}
                  </figcaption>
                </figure>
              )}
              {sceneFirst && (
                <Toggle checked={shareScenePhoto} disabled={busy} onChange={setShareScenePhoto}
                  label="Show the model the scene photo"
                  description="Each photo is asked to recreate the scene photo's garden from its own angle. Off: a written description of the garden is sent instead." />
              )}
              {activeScene && insertionMode === 'nano' && !sceneFirst && (
                <Toggle checked={inspired} disabled={busy} onChange={setUseInspiration}
                  label="Use this scene only as inspiration"
                  description="Each photo gets a fresh view in the same spirit, instead of this exact garden." />
              )}
              {activeScene?.sceneText && !inspired && !(sceneFirst && shareScenePhoto) && (
                <Field label="Garden description sent with every photo"
                  hint="Written from the scene photo. Edit it to change what every other photo gets.">
                  <textarea value={activeScene.sceneText} rows={7} disabled={busy} className={`${inputClass} text-xs leading-relaxed`}
                    onChange={event => setActiveScene({ ...activeScene, sceneText: event.target.value })} />
                </Field>
              )}
              <details className="text-sm">
                <summary className="cursor-pointer text-neutral-300">Location photos and preset scenes</summary>
                <div className="pt-3">
                  <ReferenceSceneManager
                    showManualPlacement={insertionMode === 'cutout'}
                    activeScene={activeScene}
                    onSceneSelect={setActiveScene}
                    settings={settings}
                    onSettingsChange={setSettings}
                    disabled={busy}
                  />
                </div>
              </details>
            </Section>

            <Section title="Generate" aside={engineNames[insertionMode === 'cutout' ? 'current' : engine] && (insertionMode === 'cutout' ? 'Exact cutout' : engineNames[engine])}>
              <Field label="Method">
                <select value={insertionMode === 'cutout' ? 'cutout' : engine} disabled={busy} className={inputClass}
                  onChange={event => switchMethod(event.target.value as Engine | 'cutout')}>
                  <option value="original">Nano Banana Pro (recommended)</option>
                  {!isWordPress && <option value="gpt">GPT Image 2.5 Sunburst (OpenAI, needs a key)</option>}
                  <option value="hybrid">Nano Banana 2.1 (faster, lower quality)</option>
                  {!isWordPress && <option value="current">Previous: detailed instructions with a review pass</option>}
                  {!isWordPress && <option value="cutout">Exact cutout on a generated background</option>}
                </select>
              </Field>
              {engine === 'gpt' && insertionMode === 'nano' && (
                <div className="grid grid-cols-2 gap-3">
                  <Field label="GPT model">
                    <select value={gptModel} disabled={busy} className={inputClass} onChange={event => setGptModel(event.target.value)}>
                      <option value="gpt-image-2.5-sunburst">2.5 Sunburst</option>
                      <option value="gpt-image-2.6-sunburst">2.6 Sunburst (newer)</option>
                    </select>
                  </Field>
                  <Field label="GPT detail" hint={`${gptQuality === 'max' ? 'Slowest; costs several times High. ' : ''}GPT's largest standard size is 2560×1440, so Master gives the same size as Studio.`}>
                    <select value={gptQuality} disabled={busy} className={inputClass} onChange={event => setGptQuality(event.target.value)}>
                      <option value="high">High</option>
                      <option value="xhigh">Extra high</option>
                      <option value="max">Max</option>
                    </select>
                  </Field>
                </div>
              )}
              <PlacementControls
                showManualPlacement={insertionMode === 'cutout'}
                settings={settings}
                onSettingsChange={setSettings}
                disabled={busy}
              />
              {insertionMode === 'nano' && (
                <Field label="Change the furniture angle (optional)"
                  hint={orientation.trim() && engine !== 'current'
                    ? 'With an angle change the model redraws the furniture, so this photo will have no stages.'
                    : 'Leave empty to keep each photo\'s own angle.'}>
                  <input value={orientation} onChange={event => setOrientation(event.target.value)}
                    disabled={busy} maxLength={500} placeholder="For example: seen slightly more from the left" className={inputClass} />
                </Field>
              )}
              {sceneFirst && (
                <Toggle checked={keepMoved} disabled={busy || (engine !== 'gpt' && groundMode !== 'whole')} onChange={setKeepMoved}
                  label="Keep it when the model moves the furniture"
                  description="Uses the model's whole image with its own drawing of your furniture. Off: the photo is rejected and retried until the furniture lines up, so your real furniture can go back on top." />
              )}
              {activeImage?.model && engine === 'original' && activeImage.model === 'gemini-nano-banana-2.1' && (
                <p className="text-xs text-amber-300/90">Nano Banana Pro was unavailable for this photo, so Nano Banana 2.1 was used.</p>
              )}
              {insertionMode === 'cutout' && activeImage && (
                <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-400">
                  <Button disabled={busy} onClick={() => cutoutInputRef.current?.click()}>Use my own transparent PNG cutout</Button>
                  {activeImage.cutoutFile && <span>{activeImage.cutoutFile.name}</span>}
                </div>
              )}
            </Section>

            {(sceneFirst || !direct) && (
              <Section title="Experimental" defaultOpen={false} aside="Not needed for normal use">
              {sceneFirst && (
                <Field label="Ground and camera"
                  hint={engine === 'gpt'
                    ? 'GPT Image edits the whole photo in one go.'
                    : groundMode === 'whole'
                    ? 'February\'s method: the model redraws the garden, lawn and light together in one edit, and its image is used exactly as it comes back.'
                    : groundMode === 'rebuild'
                    ? 'Masked: Nano Banana repaints everything but the furniture, so it chooses the camera height and tilt. Furniture may not sit right.'
                    : 'Masked, in separate passes: the new garden starts where your real lawn ends. Can look assembled.'}>
                  <select value={engine === 'gpt' ? 'whole' : groundMode} disabled={busy || engine === 'gpt'} className={inputClass}
                    onChange={event => setGroundMode(event.target.value as GroundMode)}>
                    <option value="whole">Edit the whole photo in one go (recommended)</option>
                    <option value="refresh">Masked passes: garden beyond the lawn, then refresh the lawn</option>
                    <option value="keep">Masked: garden beyond the lawn, keep the real lawn</option>
                    <option value="rebuild">Masked: repaint everything but the furniture</option>
                  </select>
                </Field>
              )}
              {sceneFirst && (
                <Toggle checked={putBack} disabled={busy || (engine !== 'gpt' && groundMode !== 'whole')} onChange={setPutBack}
                  label="Put your real furniture back on top"
                  description="Exact to your photo, but it can't be sharper than your photo: small photos look soft next to the model's detail. Off: the model's own furniture is used when it lines up with your photo." />
              )}
              {sceneFirst && (
                <Toggle checked={relightPass && engine !== 'gpt'} disabled={busy || engine === 'gpt'} onChange={setRelightPass}
                  label="Relight the furniture for the garden"
                  description="An extra request per photo that relights your real furniture on the new background, for stage 3. Usually not needed with the whole-photo edit, which relights the furniture itself." />
              )}
              {!direct && !(sceneFirst && activeScene?.sceneText && !inspired) && (
                <Field label="Batch backgrounds">
                  <select value={varyViewpoints ? 'varied' : 'identical'} disabled={busy} className={inputClass}
                    onChange={event => setVaryViewpoints(event.target.value === 'varied')}>
                    <option value="varied">{sceneFirst ? 'Let each photo\'s angle show more of the garden' : 'Different spots in the same garden'}</option>
                    <option value="identical">{inspired ? 'Follow my instructions for every photo' : insertionMode === 'nano' ? 'Use the approved garden view' : 'Identical background'}</option>
                  </select>
                </Field>
              )}
              </Section>
            )}

            {activeImage?.stages && activeImage.status === 'completed' && (
              <Section title="Adjust this photo" aside="No API cost">
                <AdjustPanel
                  stages={activeImage.stages}
                  isReference={gradeRefId === activeImage.id}
                  gradeStrength={gradeStrength}
                  busy={busy}
                  onSettings={change => changeStageSettings(activeImage.id, change)}
                  onShowStage={setViewStage}
                  onApplyToAll={() => activeImage.stages && applyStageSettingsToAll(activeImage.stages.settings)}
                  onReset={() => changeStageSettings(activeImage.id, { ...DEFAULT_STAGE_SETTINGS })}
                  onUseAsReference={() => setColourReference(activeImage.id)}
                  onGradeStrength={changeGradeStrength}
                />
              </Section>
            )}

            <Section title="Testing" defaultOpen={false}>
              <Toggle checked={openWithTestPhotos} onChange={setOpenWithTestPhotos}
                label="Open with the four test photos"
                description="Loads the Adirondack set photos each time the app opens, with the walled cottage garden description." />
              <div className="flex flex-wrap gap-2">
                <Button disabled={busy || loadingTestPhotos} onClick={() => void addTestPhotos()}>
                  {loadingTestPhotos ? 'Loading…' : 'Add the test photos'}
                </Button>
                <Button disabled={busy || prompt === DEFAULT_SCENE_DESCRIPTION} onClick={() => setPrompt(DEFAULT_SCENE_DESCRIPTION)}>
                  Use the test description
                </Button>
              </div>
            </Section>

            <Section title="Export" defaultOpen={false}>
              <Toggle checked={saveFullSize} onChange={setSaveFullSize} label="Full size" description="The finished image at full resolution." />
              <Toggle checked={saveWebSize} onChange={setSaveWebSize} label="Web size" description="1920 pixels on the long edge, high-quality WebP." />
              <Toggle checked={useSeoNaming} onChange={setUseSeoNaming} label="Descriptive file names" description="Names each file from what is in the photo." />
              <div className="flex flex-wrap gap-2">
                <Button variant="primary" disabled={!canDownload || doneCount === 0} onClick={() => downloadImages(images)}>
                  Export {doneCount} photo{doneCount === 1 ? '' : 's'}
                </Button>
                <Button disabled={exporting || images.length === 0} onClick={() => void downloadTestPack()}>Download test pack</Button>
              </div>
              <p className="text-xs leading-relaxed text-neutral-400">
                The test pack is one zip with every photo's original and stages, plus the settings and text sent to the model.
              </p>
            </Section>
          </div>

          <div className="shrink-0 space-y-2 border-t border-neutral-800 bg-neutral-900 px-5 py-4">
            <Button variant="primary" className="w-full py-3" disabled={!currentKey || pendingCount === 0 || busy}
              onClick={handleBulkGenerate}>
              {busy ? 'Working…'
                : sceneFirst && !activeScene && direct ? `Go: create the scene, then the rest (${pendingCount})`
                : `${direct ? 'Create individual photos' : 'Place furniture in the scene'} (${pendingCount})`}
            </Button>
            <p className="text-xs text-neutral-400">
              {busy ? (progress || 'Working…')
                : !currentKey ? (sceneFirst ? 'Describe a setting and create the scene first, or describe a setting to create individual photos.' : 'Choose or generate a scene first.')
                : pendingCount === 0 ? 'Every photo is up to date with these settings.'
                : sceneFirst && !activeScene && direct
                  ? `The selected photo${activeImage ? ` (${activeImage.file.name})` : ''} becomes the scene, then the other ${Math.max(0, pendingCount - 1)} follow, three at a time.`
                : `${pendingCount} photo${pendingCount === 1 ? '' : 's'} to do. Three run at a time.`}
            </p>
          </div>
        </aside>
      </div>

      <input type="file" ref={cutoutInputRef} onChange={handleCutoutUpload} accept="image/png" className="hidden" />
      <input type="file" ref={fileInputRef} onChange={handleFileChange} multiple accept="image/*" className="hidden" />
    </div>
  );
};

export default App;

