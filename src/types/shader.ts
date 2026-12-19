export type MaterialArchetype = 'chocolate-glaze' | 'tidal-sludge';

export type DebugPass = 'final' | 'mask' | 'wetness' | 'normals' | 'roughness';

export type SubjectMeshType = 'mannequin' | 'shaderball' | 'custom';

export type CameraPreset = 'hero' | 'wide' | 'closeup' | 'meniscus';

export type ExportTarget = 'glsl' | 'unity-hlsl' | 'blender-bpy' | 'mme-fx';

export type DriveAssetCategory =
  | 'all'
  | 'image'
  | 'video'
  | 'model3d'
  | 'motion'
  | 'audio'
  | 'shader';

export type CharacterSlot = 1 | 2;

export interface MudShaderParams {
  archetype: MaterialArchetype;
  albedoHex: string;
  subsurfaceTintHex: string;
  baseRoughness: number;      // 0.05 - 0.95
  clearcoat: number;          // 0.0 - 1.0
  clearcoatRoughness: number; // 0.02 - 0.6
  stylizedSpecular: number;   // 0.0 (Natural PBR) - 1.0 (Crisp Anime Glaze Ribbons)
  thickness: number;          // 0.002 - 0.045 world units
  edgeSoftness: number;       // 0.02 - 0.40 (low = razor-sharp bulbous glaze rim)
  viscosity: number;          // 0.1 - 1.0 (high = clumpy/slow, low = smooth laminar glaze)
  grainStrength: number;      // 0.0 - 1.0 (silt micro-bump & roughness break-up)
  fluidLevel: number;         // 0.08 - 0.75 world Y
  floorLevel: number;         // 0.06 - 0.78 world Y (standing floor height relative to mud surface)
  dripSpeed: number;          // 0.0 - 1.0
  dryingRate: number;         // 0.0 - 1.0
  meniscusHeight: number;     // 0.0 - 0.16
}

export interface SimulationState {
  isPlaying: boolean;
  dunkCycleSpeed: number;
  subject: SubjectMeshType;
  debugPass: DebugPass;
  cameraPreset: CameraPreset;
  customMeshName: string | null;
  customModelFormat: 'glb' | 'pmx' | null;
  vmdMotionName: string | null;
  secondaryEnabled: boolean;
  secondaryMeshName: string | null;
  secondaryModelFormat: 'glb' | 'pmx' | null;
  secondaryVmdName: string | null;
  characterSpacing: number;
  audioTrackName: string | null;
  audioMuted: boolean;
  audioVolume: number;
  audioOffsetSec: number;
  isRecording: boolean;
}

export interface CustomModelPayload {
  id: number;
  name: string;
  format: 'glb' | 'pmx';
  buffer: ArrayBuffer;
  /** Optional map of normalized relative path -> Blob URL for PMX textures */
  textureUrls?: Map<string, string>;
}

export interface VmdMotionPayload {
  id: number;
  name: string;
  buffer: ArrayBuffer;
}

export interface AudioTrackPayload {
  id: number;
  name: string;
  url: string;
}

export interface MotionPlaybackTelemetry {
  currentTime: number;
  duration: number;
  hasVmd: boolean;
  hasAudio: boolean;
}

export interface DriveFileItem {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  thumbnailLink?: string;
  iconLink?: string;
  parents?: string[];
  category:
    | 'folder'
    | 'image'
    | 'video'
    | 'model3d'
    | 'pack'
    | 'motion'
    | 'audio'
    | 'shader'
    | 'other';
}

export type StoredAssetKind =
  | 'model'
  | 'motion'
  | 'audio'
  | 'video'
  | 'image'
  | 'file';

export interface StoredTextureBlob {
  path: string;
  blob: Blob;
}

export interface StoredAssetMeta {
  id: string;
  name: string;
  kind: StoredAssetKind;
  format: string;
  sizeBytes: number;
  textureCount?: number;
  mimeType?: string;
  relativePath?: string;
  folderName?: string;
  source: 'drive' | 'local';
  sourceLabel?: string;
  driveFileId?: string;
  createdAt: number;
}

export interface StoredAssetRecord extends StoredAssetMeta {
  buffer: ArrayBuffer;
  textures?: StoredTextureBlob[];
}

export interface PersistedStageAssignment {
  slot1ModelId: string | null;
  slot1VmdId: string | null;
  slot2Enabled: boolean;
  slot2ModelId: string | null;
  slot2VmdId: string | null;
  audioAssetId: string | null;
  characterSpacing: number;
  audioOffsetSec: number;
}

export type AssetDrawerTab = 'library' | 'drive';

export type LibraryFilterCategory =
  | 'all'
  | 'model'
  | 'motion'
  | 'audio'
  | 'media'
  | 'file';

export interface AssetDrawerContext {
  tab: AssetDrawerTab;
  slot?: CharacterSlot;
  driveCategory?: DriveAssetCategory;
  libraryFilter?: LibraryFilterCategory;
}

export interface DriveBreadcrumb {
  id: string;
  name: string;
}

export interface PinnedReference {
  id: string;
  name: string;
  url: string;
  mediaType: 'image' | 'video';
  source: 'drive' | 'local';
}

export interface InspectedNote {
  id: string;
  name: string;
  content: string;
  source: 'drive' | 'local';
}

export interface ConfirmDialogState {
  title: string;
  description: string;
  confirmLabel: string;
  destructive?: boolean;
  onConfirm: () => Promise<void> | void;
}
