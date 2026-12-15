import type { StageSettings, GradeStats } from './services/colourLogic';

export type ProcessStatus = 'idle' | 'processing' | 'completed' | 'error';

export type SupportedAspectRatio = "1:1" | "3:2" | "2:3" | "3:4" | "4:3" | "4:5" | "5:4" | "9:16" | "16:9";

export type Engine = 'original' | 'hybrid' | 'current' | 'gpt';
export type PhotoResult = Pick<ImageItem, 'status' | 'resultUrl' | 'seoKeywords' | 'processingTimeMs' | 'compositionKey' | 'backgroundUrl' | 'error' | 'model' | 'stages'>;

export interface RejectedAttempt { url: string; score: number; scale: number; shiftX: number; shiftY: number }

/** Everything needed to show and re-render the stages of one photo without another model call. */
/**
 * How stage 2 treats the ground.
 * whole:   Nano Banana edits the whole photo in one go (garden, ground and light together); the real
 *          furniture goes back on top. Cut-off furniture is framed in a border first so the camera stays.
 * refresh: new garden beyond the real lawn, then the lawn refreshed inside its own outline.
 * keep:    new garden beyond the real lawn; the real lawn stays exactly.
 * rebuild: everything but the furniture is repainted (the model chooses the camera, which can drift).
 */
export type GroundMode = 'whole' | 'refresh' | 'keep' | 'rebuild';

export interface PhotoStages {
  /** Stage 2: what the real furniture is placed on. */
  backgroundUrl: string;
  /** Nano Banana's full result; its furniture shows how the scene lights the real furniture. */
  modelUrl: string;
  /** The setting text sent to the model, reused by "Regenerate background". */
  setting: string;
  keepGround: boolean;
  /** How well the model's result lined up with the photo after correcting zoom and shift (0-1). */
  score: number;
  /** The zoom and shift the model's image was corrected by (scale 1 and shifts 0 when it kept the frame). */
  alignment?: { scale: number; shiftX: number; shiftY: number };
  /** Nano Banana's image as returned, when it had to be lined up. */
  rawUrl?: string;
  /** The wider frame cropped back to the photo's own framing (kept so the choice can be switched back). */
  croppedUrl?: string;
  /** The model's whole wider frame is used as the result instead of the crop ("no crop"). */
  wide?: boolean;
  /** The ground mode used (after falling back to rebuild when no ground was found). */
  groundMode?: GroundMode;
  /** How far down the frame the real ground ends (0 top, 1 bottom), and its share of the frame. */
  groundReach?: number;
  groundShare?: number;
  /** The garden pass (new garden beyond the real lawn), when the lawn pass then refreshed the lawn. */
  gardenUrl?: string;
  /** How well the lawn pass lined up; below ALIGN_THRESHOLD the real lawn from the garden pass is kept. */
  lawnScore?: number;
  /**
   * False when the model moved the furniture and its image was kept as it is: the model's own furniture,
   * not your real furniture put back (stages 3 and 4 then change nothing).
   */
  furnitureRestored?: boolean;
  /** The model moved the furniture (it did not line up) and its whole image was kept. */
  moved?: boolean;
  /** Stage 2 was sent framed in a grey border (furniture touched the photo's edge) and cropped back. */
  padded?: boolean;
  /** Stage 2 was a masked edit: the furniture was locked by a mask, not only by the prompt. */
  masked?: boolean;
  /** The batch's scene photo was sent with this photo's request. */
  sceneShared?: boolean;
  /** The relight pass: Nano Banana relit the real furniture on the new background (lined up). */
  relightUrl?: string;
  /** How well the relight pass lined up with the photo; its light is used only at ALIGN_THRESHOLD or above. */
  relightScore?: number;
  /** Where the cutout sits in the photo, as fractions of its width and height. */
  cutoutBox?: { left: number; top: number; width: number; height: number };
  settings: StageSettings;
  cutoutUrl: string;
  colourUrl: string;
  edgesUrl: string;
  finalUrl: string;
  stats: GradeStats;
}
export interface ImageItem {
  model?: string;
  versions?: Partial<Record<Engine | 'cutout', PhotoResult>>;
  id: string;
  file: File;
  previewUrl: string;
  resultUrl: string | null;
  aspectRatio: SupportedAspectRatio;
  status: ProcessStatus;
  error?: string | null;
  seoKeywords?: string;
  processingTimeMs?: number;
  cutoutFile?: File;
  /** Longest side of the uploaded photo in pixels. */
  longEdge?: number;
  /** The stages behind resultUrl, when it was made by the staged pipeline. */
  stages?: PhotoStages;
  /** Nano Banana results that could not be lined up with the photo (changed angle or layout). */
  rejected?: RejectedAttempt[];
  compositionKey?: string;
  backgroundUrl?: string;
  /** In WordPress: the product photo this came from, so the result can be sent back for review. */
  wp?: WordPressLink;
}

export interface WordPressLink {
  productId: number;
  /** The product image this photo is, and its result would replace. */
  sourceId: number;
  productSlug: string;
  productName: string;
  /** The scene description the batch gave the product. */
  description?: string;
  /** Identifies the result last stored on the server (see saveKey), so it is not stored twice. */
  sentKey?: string;
}

export type PlacementAnchor = 'center' | 'left' | 'right' | 'custom';
export type ScaleDepth = 'hero' | 'natural' | 'accent';
export type PerformanceSpeed = 'turbo' | 'studio' | 'ultra';

export interface InsertionSettings {
  anchor: PlacementAnchor;
  customPoint?: { x: number; y: number }; // percentages 0-100
  scaleDepth: ScaleDepth;
  performanceSpeed: PerformanceSpeed;
  lockGroundShadows: boolean;
  customPromptDetails?: string;
}

export interface FurnitureInsertion {
  source: string;
  orientation?: string;
  backgroundOnly?: boolean;
  /** Image 1 has its background cut away as flat grey; fill only that area. */
  fill?: boolean;
  /** Recreate the ground as a well-kept version of itself and replace the background; furniture is restored by the app. */
  refreshGround?: boolean;
  /**
   * Masked edit (Nano Banana 2.1): a black and white PNG the size of image 1. White is what the model may
   * paint, black is left alone. Without `relight`, white is everything but the furniture.
   */
  mask?: string;
  /** With `mask`: the white area is the furniture, and the model only changes how it is lit. */
  relight?: boolean;
  /** The batch's scene photo, for the model to recreate that garden around this photo (masked or refreshGround). */
  sceneImage?: string;
  /** With refreshGround: image 1 is the photo in the middle of a larger frame with a flat grey border to fill. */
  padded?: boolean;
  /**
   * With `mask`: which part is painted. 'garden': beyond the real ground, which stays and fixes the camera.
   * 'lawn': the real ground only, refreshed inside its own outline. Unset: everything but the furniture.
   */
  region?: 'garden' | 'lawn';
  /** With region 'garden': how far down the frame the real ground ends (0 top, 1 bottom). */
  groundReach?: number;
  aspectRatio?: SupportedAspectRatio;
}

export interface ReferenceScene {
  model?: string;
  /** Set when the scene is a finished product photo (the February master method). */
  sourceItemId?: string;
  /** Written description of the location, used instead of an image so each photo gets its own perspective. */
  sceneText?: string;
  /**
   * Where the furniture starts in the scene photo, as a share of its height from the top. Only the garden
   * above it is sent to the other photos: with the chairs in view, Nano Banana copied their layout.
   */
  gardenTop?: number;
  id: string;
  title: string;
  previewUrl: string;
  base64?: string;
  file?: File;
  isPreset?: boolean;
  description?: string;
  suggestedAnchor?: { x: number; y: number };
}

export interface GenerationState {
  isGenerating: boolean;
  error: string | null;
}

export interface ImagePreview {
  file: File;
  previewUrl: string;
}
