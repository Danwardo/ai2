export type ProcessStatus = 'idle' | 'processing' | 'completed' | 'error';

export type SupportedAspectRatio = "1:1" | "3:2" | "2:3" | "3:4" | "4:3" | "4:5" | "5:4" | "9:16" | "16:9";

export type Engine = 'original' | 'hybrid' | 'current';
export type PhotoResult = Pick<ImageItem, 'status' | 'resultUrl' | 'seoKeywords' | 'processingTimeMs' | 'compositionKey' | 'backgroundUrl' | 'error' | 'model'>;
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
