import type { StageSettings, GradeStats } from './services/colourLogic';

export type ProcessStatus = 'idle' | 'processing' | 'completed' | 'error';

export type SupportedAspectRatio = "1:1" | "3:2" | "2:3" | "3:4" | "4:3" | "4:5" | "5:4" | "9:16" | "16:9";

export type Engine = 'original' | 'hybrid' | 'current';
export type PhotoResult = Pick<ImageItem, 'status' | 'resultUrl' | 'seoKeywords' | 'processingTimeMs' | 'compositionKey' | 'backgroundUrl' | 'error' | 'model' | 'stages'>;

export interface RejectedAttempt { url: string; score: number; scale: number; shiftX: number; shiftY: number }

/** Everything needed to show and re-render the stages of one photo without another model call. */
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
  /** With `mask`: the batch's scene photo, for the model to recreate that garden around this photo. */
  sceneImage?: string;
  aspectRatio?: SupportedAspectRatio;
}

export interface ReferenceScene {
  model?: string;
  /** Set when the scene is a finished product photo (the February master method). */
  sourceItemId?: string;
  /** Written description of the location, used instead of an image so each photo gets its own perspective. */
  sceneText?: string;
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
