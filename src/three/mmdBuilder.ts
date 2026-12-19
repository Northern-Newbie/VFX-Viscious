import * as THREE from 'three';
import { CCDIKSolver } from 'three/addons/animation/CCDIKSolver.js';
import { TGALoader } from 'three/addons/loaders/TGALoader.js';
import JSZip from 'jszip';
import { Parser as MmdParser } from 'mmd-parser';
import { prepareGeometryForCoating } from './createSubjects';
import {
  createViscousSubjectMaterial,
  type MudUniformSet,
} from './mudShaders';

export interface ParsedPmxVertex {
  position: ArrayLike<number>;
  normal: ArrayLike<number>;
  uv: ArrayLike<number>;
  skinIndices: ArrayLike<number>;
  skinWeights: ArrayLike<number>;
}

export interface ParsedPmxMaterial {
  name: string;
  englishName?: string;
  diffuse: ArrayLike<number>;
  specular?: ArrayLike<number>;
  shininess?: number;
  flag: number;
  textureIndex: number;
  fileName?: string;
  faceCount: number;
}

export interface ParsedPmxIkLink {
  index: number;
  angleLimitation: number;
  lowerLimitationAngle?: ArrayLike<number>;
  upperLimitationAngle?: ArrayLike<number>;
}

export interface ParsedPmxBone {
  name: string;
  englishName?: string;
  position: ArrayLike<number>;
  parentIndex: number;
  transformationClass?: number;
  flag?: number;
  grant?: {
    isLocal: boolean;
    affectRotation: boolean;
    affectPosition: boolean;
    parentIndex: number;
    ratio: number;
  };
  ik?: {
    effector: number;
    iteration: number;
    maxAngle: number;
    links: ParsedPmxIkLink[];
  };
}

export interface ParsedPmdIk {
  target: number;
  effector: number;
  iteration: number;
  maxAngle: number;
  links: Array<{ index: number }>;
}

export interface ParsedPmxMorph {
  name: string;
  type: number;
  elements: Array<{ index: number; position?: ArrayLike<number> }>;
}

export interface ParsedPmxModel {
  metadata: {
    format?: string;
    modelName?: string;
    englishModelName?: string;
    vertexCount: number;
    faceCount: number;
  };
  vertices: ParsedPmxVertex[];
  faces: Array<{ indices?: ArrayLike<number> } | ArrayLike<number>>;
  textures?: string[];
  materials: ParsedPmxMaterial[];
  bones: ParsedPmxBone[];
  iks?: ParsedPmdIk[];
  morphs?: ParsedPmxMorph[];
}

export interface ParsedVmdMotionFrame {
  boneName: string;
  frameNum: number;
  position: ArrayLike<number>;
  rotation: ArrayLike<number>;
  interpolation?: ArrayLike<number>;
}

export interface ParsedVmdMorphFrame {
  morphName: string;
  frameNum: number;
  weight: number;
}

export interface ParsedVmdData {
  motions: ParsedVmdMotionFrame[];
  morphs: ParsedVmdMorphFrame[];
  cameras?: Array<{ frameNum: number }>;
}

export interface PmxGrantRule {
  index: number;
  parentIndex: number;
  ratio: number;
  affectRotation: boolean;
  affectPosition: boolean;
  isLocal: boolean;
  transformationClass: number;
}

export interface BuiltPmxRuntime {
  root: THREE.Group;
  skinnedMesh: THREE.SkinnedMesh;
  materials: THREE.MeshPhysicalMaterial[];
  textures: THREE.Texture[];
  restPositions: THREE.Vector3[];
  savedBonePositions: THREE.Vector3[];
  savedBoneQuats: THREE.Quaternion[];
  preGrantQuats: THREE.Quaternion[];
  preGrantPositions: THREE.Vector3[];
  ikSolver: CCDIKSolver | null;
  grants: PmxGrantRule[];
  morphNameToIndex: Map<string, number>;
  mixer: THREE.AnimationMixer;
  dispose: () => void;
}

/**
 * Normalizes Windows/Japanese MMD relative paths (e.g. `tex\\Body.PNG` -> `tex/body.png`).
 */
export function normalizeAssetPath(rawPath: string): string {
  return rawPath
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+/, '')
    .trim()
    .toLowerCase();
}

/**
 * Resolves a PMX relative texture reference against an available texture URL map
 * using exact path match first, then suffix/basename fallback.
 */
export function resolveTextureUrl(
  texRef: string,
  textureUrls?: Map<string, string>,
): string | null {
  if (!textureUrls || textureUrls.size === 0 || !texRef) return null;
  const norm = normalizeAssetPath(texRef);
  if (textureUrls.has(norm)) return textureUrls.get(norm)!;

  const baseName = norm.split('/').pop() || norm;
  for (const [key, url] of textureUrls.entries()) {
    if (key.endsWith(`/${norm}`) || key.endsWith(norm)) {
      return url;
    }
  }
  for (const [key, url] of textureUrls.entries()) {
    const keyBase = key.split('/').pop() || key;
    if (keyBase === baseName) {
      return url;
    }
  }
  return null;
}

/**
 * Computes uniform scale factor so any PMX character (~18-22 MMD units tall)
 * stands naturally at targetHeight meters inside the mud basin.
 */
export function computePmxNormalizedScale(
  rawHeight: number,
  targetHeight = 1.72,
): number {
  if (!Number.isFinite(rawHeight) || rawHeight <= 0.001) return 0.085;
  return targetHeight / rawHeight;
}

/**
 * Converts PMX left-handed IK Euler angle limits into Three.js right-handed space
 * (matching mmd-parser DataCreationHelper.leftToRightEulerRange) and detects pure
 * single-axis hinges (such as MMD knees) to prevent 3D gimbal-lock twisting.
 */
export function convertPmxIkLimitation(
  lower: ArrayLike<number>,
  upper: ArrayLike<number>,
): {
  rotationMin: THREE.Vector3;
  rotationMax: THREE.Vector3;
  limitation?: THREE.Vector3;
} {
  const lx = Number.isFinite(lower[0]) ? lower[0] : 0;
  const ly = Number.isFinite(lower[1]) ? lower[1] : 0;
  const lz = Number.isFinite(lower[2]) ? lower[2] : 0;
  const ux = Number.isFinite(upper[0]) ? upper[0] : 0;
  const uy = Number.isFinite(upper[1]) ? upper[1] : 0;
  const uz = Number.isFinite(upper[2]) ? upper[2] : 0;

  // Left-handed -> right-handed negates and swaps X and Y ranges; Z stays the same.
  const minX = Math.min(-ux, -lx) || 0;
  const maxX = Math.max(-ux, -lx) || 0;
  const minY = Math.min(-uy, -ly) || 0;
  const maxY = Math.max(-uy, -ly) || 0;
  const minZ = Math.min(lz, uz) || 0;
  const maxZ = Math.max(lz, uz) || 0;

  const rotationMin = new THREE.Vector3(minX, minY, minZ);
  const rotationMax = new THREE.Vector3(maxX, maxY, maxZ);

  const eps = 1e-4;
  const xFree = Math.abs(minX) > eps || Math.abs(maxX) > eps;
  const yFree = Math.abs(minY) > eps || Math.abs(maxY) > eps;
  const zFree = Math.abs(minZ) > eps || Math.abs(maxZ) > eps;

  let limitation: THREE.Vector3 | undefined;
  if (xFree && !yFree && !zFree) {
    limitation = new THREE.Vector3(1, 0, 0);
  } else if (!xFree && yFree && !zFree) {
    limitation = new THREE.Vector3(0, 1, 0);
  } else if (!xFree && !yFree && zFree) {
    limitation = new THREE.Vector3(0, 0, 1);
  }

  return { rotationMin, rotationMax, limitation };
}

/**
 * Topologically orders PMX Grant rules by PMX deformation level and parent-before-child
 * dependency so chained grants (e.g. twist/deform bones) propagate accurately in one pass.
 */
export function sortPmxGrantRules(rules: PmxGrantRule[]): PmxGrantRule[] {
  if (rules.length <= 1) return rules.slice();
  const byTarget = new Map<number, PmxGrantRule>();
  for (const r of rules) byTarget.set(r.index, r);

  const ordered: PmxGrantRule[] = [];
  const state = new Map<number, 'visiting' | 'visited'>();

  const baseSorted = rules
    .slice()
    .sort(
      (a, b) =>
        a.transformationClass - b.transformationClass || a.index - b.index,
    );

  const visit = (rule: PmxGrantRule) => {
    const st = state.get(rule.index);
    if (st === 'visited' || st === 'visiting') return;
    state.set(rule.index, 'visiting');
    const parentRule = byTarget.get(rule.parentIndex);
    if (parentRule && !rule.isLocal) {
      visit(parentRule);
    }
    state.set(rule.index, 'visited');
    ordered.push(rule);
  };

  for (const rule of baseSorted) {
    visit(rule);
  }
  return ordered;
}

export interface UnpackedZipModel {
  name: string;
  format: 'pmx' | 'glb';
  buffer: ArrayBuffer;
  textures: Array<{ path: string; blob: Blob }>;
}

export interface UnpackedZipMotion {
  name: string;
  buffer: ArrayBuffer;
  boneFrameCount?: number;
  morphFrameCount?: number;
  cameraFrameCount?: number;
}

export interface UnpackedZipAudio {
  name: string;
  mimeType: string;
  buffer: ArrayBuffer;
}

export interface UnpackedAssetZip {
  models: UnpackedZipModel[];
  motions: UnpackedZipMotion[];
  audio: UnpackedZipAudio[];
  summary: string;
}

function guessAudioMimeType(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.wav')) return 'audio/wav';
  if (lower.endsWith('.ogg') || lower.endsWith('.opus')) return 'audio/ogg';
  if (lower.endsWith('.m4a') || lower.endsWith('.aac')) return 'audio/mp4';
  if (lower.endsWith('.flac')) return 'audio/flac';
  return 'audio/mpeg';
}

function decodeZipFileName(raw: string[] | Uint8Array | Buffer): string {
  if (Array.isArray(raw)) {
    return raw.join('');
  }
  const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    try {
      return new TextDecoder('shift-jis').decode(bytes);
    } catch {
      return new TextDecoder('utf-8').decode(bytes);
    }
  }
}

interface VmdScoreInfo {
  boneFrameCount: number;
  morphFrameCount: number;
  cameraFrameCount: number;
  isCameraOnly: boolean;
  priorityScore: number;
}

function inspectVmdCandidate(name: string, buffer: ArrayBuffer): VmdScoreInfo {
  const lower = name.toLowerCase();
  const nameLooksCamera = /(camera|cam\b|カメラ|視点)/i.test(lower);
  const nameLooksFaceOnly = /(lip|mouth|face|facial|eye|口パク|表情|リップ)/i.test(lower);

  try {
    const parsed = parseVmdBuffer(buffer);
    const boneFrameCount = parsed.motions?.length ?? 0;
    const morphFrameCount = parsed.morphs?.length ?? 0;
    const cameraFrameCount = parsed.cameras?.length ?? 0;
    const isCameraOnly =
      boneFrameCount === 0 && morphFrameCount === 0 && cameraFrameCount > 0;

    let priorityScore = 0;
    if (boneFrameCount > 0) {
      priorityScore = 1_000_000 + boneFrameCount * 10 + morphFrameCount;
      if (nameLooksCamera) priorityScore -= 250_000;
    } else if (morphFrameCount > 0) {
      priorityScore = 10_000 + morphFrameCount;
    } else if (isCameraOnly) {
      priorityScore = -10_000;
    }
    return {
      boneFrameCount,
      morphFrameCount,
      cameraFrameCount,
      isCameraOnly,
      priorityScore,
    };
  } catch {
    // Non-standard or minimal buffer fallback: rank by filename heuristics
    let priorityScore = 100;
    if (nameLooksCamera) priorityScore = -500;
    else if (nameLooksFaceOnly) priorityScore = 10;
    return {
      boneFrameCount: 0,
      morphFrameCount: 0,
      cameraFrameCount: 0,
      isCameraOnly: false,
      priorityScore,
    };
  }
}

/**
 * Universally unpacks any MMD `.zip` archive:
 * - Character packs (`.pmx` / `.pmd` / `.glb` + textures, including Shift-JIS filenames)
 * - Motion + song packs (`.vmd` + `.mp3`/`.wav`/`.ogg`), automatically prioritizing
 *   full-body character dance VMDs ahead of camera-only or lip-only `.vmd` files.
 * - Standalone motion or song archives, or combined all-in-one packs.
 */
export async function unpackAssetZip(
  buffer: ArrayBuffer,
): Promise<UnpackedAssetZip> {
  const zip = await JSZip.loadAsync(buffer, {
    decodeFileName: decodeZipFileName,
  });
  const rawModels: Array<{
    path: string;
    format: 'pmx' | 'glb';
    file: JSZip.JSZipObject;
  }> = [];
  const rawTextures: Array<{ path: string; blob: Blob }> = [];
  const rawMotions: Array<UnpackedZipMotion & { score: VmdScoreInfo }> = [];
  const audio: UnpackedZipAudio[] = [];

  const entries = Object.entries(zip.files);
  for (const [path, file] of entries) {
    if (file.dir) continue;
    const lower = path.toLowerCase();
    if (
      lower.startsWith('__macosx/') ||
      lower.includes('/__macosx/') ||
      lower.endsWith('.ds_store')
    ) {
      continue;
    }

    const baseName = path.split('/').pop() || path;
    if (lower.endsWith('.pmx') || lower.endsWith('.pmd')) {
      rawModels.push({ path, format: 'pmx', file });
    } else if (lower.endsWith('.glb') || lower.endsWith('.gltf')) {
      rawModels.push({ path, format: 'glb', file });
    } else if (lower.endsWith('.vmd')) {
      const vmdBuf = await file.async('arraybuffer');
      const score = inspectVmdCandidate(baseName, vmdBuf);
      rawMotions.push({
        name: baseName,
        buffer: vmdBuf,
        boneFrameCount: score.boneFrameCount,
        morphFrameCount: score.morphFrameCount,
        cameraFrameCount: score.cameraFrameCount,
        score,
      });
    } else if (/\.(mp3|wav|ogg|m4a|flac|aac|opus)$/i.test(lower)) {
      const audioBuf = await file.async('arraybuffer');
      audio.push({
        name: baseName,
        mimeType: guessAudioMimeType(baseName),
        buffer: audioBuf,
      });
    } else if (/\.(png|jpe?g|webp|bmp|gif|tga|sph|spa)$/i.test(lower)) {
      const blob = await file.async('blob');
      rawTextures.push({ path: normalizeAssetPath(path), blob });
    }
  }

  // Sort body dance VMDs first and omit pure camera-only VMDs if character motions exist
  const hasCharacterMotion = rawMotions.some((m) => !m.score.isCameraOnly);
  const motions: UnpackedZipMotion[] = rawMotions
    .filter((m) => !(hasCharacterMotion && m.score.isCameraOnly))
    .sort((a, b) => b.score.priorityScore - a.score.priorityScore)
    .map(({ score: _score, ...rest }) => rest);

  if (rawModels.length === 0 && motions.length === 0 && audio.length === 0) {
    throw new Error(
      'No supported models (.pmx/.pmd/.glb), motions (.vmd), or songs (.mp3/.wav/.ogg) were found in that .zip archive.',
    );
  }

  const models: UnpackedZipModel[] = [];
  for (const m of rawModels) {
    const modelBuffer = await m.file.async('arraybuffer');
    const modelName = m.path.split('/').pop() || m.path;

    // Pair model with archive textures + model-folder-relative aliases for PMX lookup
    const modelDir = m.path.includes('/')
      ? normalizeAssetPath(m.path.slice(0, m.path.lastIndexOf('/') + 1))
      : '';
    const textures: Array<{ path: string; blob: Blob }> = [];
    if (m.format === 'pmx') {
      const seenPaths = new Set<string>();
      for (const tex of rawTextures) {
        if (!seenPaths.has(tex.path)) {
          textures.push(tex);
          seenPaths.add(tex.path);
        }
        if (modelDir && tex.path.startsWith(modelDir)) {
          const rel = tex.path.slice(modelDir.length);
          if (rel && !seenPaths.has(rel)) {
            textures.push({ path: rel, blob: tex.blob });
            seenPaths.add(rel);
          }
        }
      }
    }

    models.push({
      name: modelName,
      format: m.format,
      buffer: modelBuffer,
      textures,
    });
  }

  const parts: string[] = [];
  if (models.length > 0) {
    parts.push(`${models.length} model${models.length > 1 ? 's' : ''}`);
  }
  if (motions.length > 0) {
    parts.push(`${motions.length} motion${motions.length > 1 ? 's' : ''}`);
  }
  if (audio.length > 0) {
    parts.push(`${audio.length} song${audio.length > 1 ? 's' : ''}`);
  }

  return {
    models,
    motions,
    audio,
    summary: parts.join(', '),
  };
}

/**
 * Builds a Three.js AnimationClip from parsed VMD bone & morph keyframes,
 * bound to a target SkinnedMesh's rest bone positions and morph targets,
 * with canonical quaternion shortest-path continuity to prevent limb flips.
 */
export function buildVmdAnimationClip(
  vmd: ParsedVmdData,
  bones: THREE.Bone[],
  restPositions: THREE.Vector3[],
  morphNameToIndex: Map<string, number>,
  clipName = 'VmdMotion',
): THREE.AnimationClip {
  const boneIndexByName = new Map<string, number>();
  bones.forEach((b, idx) => {
    // Keep the first matching bone index so duplicate helper bones never hijack main tracks
    if (b.name && !boneIndexByName.has(b.name)) {
      boneIndexByName.set(b.name, idx);
    }
    const eng = b.userData?.englishName as string | undefined;
    if (eng && !boneIndexByName.has(eng)) {
      boneIndexByName.set(eng, idx);
    }
  });

  // Group motion frames by bone index
  const framesByBone = new Map<number, ParsedVmdMotionFrame[]>();
  for (const frame of vmd.motions) {
    if (!Number.isFinite(frame.frameNum)) continue;
    const idx = boneIndexByName.get(frame.boneName);
    if (idx === undefined) continue;
    let list = framesByBone.get(idx);
    if (!list) {
      list = [];
      framesByBone.set(idx, list);
    }
    list.push(frame);
  }

  const tracks: THREE.KeyframeTrack[] = [];
  const FPS = 30;

  for (const [boneIdx, rawFrames] of framesByBone.entries()) {
    rawFrames.sort((a, b) => a.frameNum - b.frameNum);

    // Deduplicate identical frame numbers (keep last registered keyframe)
    const frames: ParsedVmdMotionFrame[] = [];
    for (const f of rawFrames) {
      if (frames.length > 0 && frames[frames.length - 1].frameNum === f.frameNum) {
        frames[frames.length - 1] = f;
      } else {
        frames.push(f);
      }
    }

    const times = new Float32Array(frames.length);
    const posValues = new Float32Array(frames.length * 3);
    const quatValues = new Float32Array(frames.length * 4);
    const rest = restPositions[boneIdx] ?? new THREE.Vector3();
    const q = new THREE.Quaternion();
    const prevQ = new THREE.Quaternion();

    let hasNonZeroPos = false;

    for (let i = 0; i < frames.length; i++) {
      const f = frames[i];
      times[i] = Math.max(0, f.frameNum) / FPS;

      const px = Number.isFinite(f.position[0]) ? f.position[0] : 0;
      const py = Number.isFinite(f.position[1]) ? f.position[1] : 0;
      const pz = Number.isFinite(f.position[2]) ? f.position[2] : 0;
      if (Math.abs(px) > 1e-5 || Math.abs(py) > 1e-5 || Math.abs(pz) > 1e-5) {
        hasNonZeroPos = true;
      }
      posValues[i * 3] = rest.x + px;
      posValues[i * 3 + 1] = rest.y + py;
      posValues[i * 3 + 2] = rest.z + pz;

      const qx = Number.isFinite(f.rotation[0]) ? f.rotation[0] : 0;
      const qy = Number.isFinite(f.rotation[1]) ? f.rotation[1] : 0;
      const qz = Number.isFinite(f.rotation[2]) ? f.rotation[2] : 0;
      const qw =
        f.rotation[3] === undefined || !Number.isFinite(f.rotation[3])
          ? 1
          : f.rotation[3];
      q.set(qx, qy, qz, qw);
      if (q.lengthSq() < 1e-8) {
        q.identity();
      } else {
        q.normalize();
      }

      // Enforce shortest-path quaternion hemisphere continuity across consecutive frames
      if (i > 0 && q.dot(prevQ) < 0) {
        q.set(-q.x, -q.y, -q.z, -q.w);
      }
      prevQ.copy(q);

      quatValues[i * 4] = q.x;
      quatValues[i * 4 + 1] = q.y;
      quatValues[i * 4 + 2] = q.z;
      quatValues[i * 4 + 3] = q.w;
    }

    const trackPrefix = `.bones[${boneIdx}]`;
    if (hasNonZeroPos) {
      tracks.push(
        new THREE.VectorKeyframeTrack(`${trackPrefix}.position`, times, posValues),
      );
    }
    tracks.push(
      new THREE.QuaternionKeyframeTrack(
        `${trackPrefix}.quaternion`,
        times,
        quatValues,
      ),
    );
  }

  // Facial / vertex morph tracks
  const morphFramesByIdx = new Map<number, ParsedVmdMorphFrame[]>();
  for (const mf of vmd.morphs) {
    if (!Number.isFinite(mf.frameNum)) continue;
    const idx = morphNameToIndex.get(mf.morphName);
    if (idx === undefined) continue;
    let list = morphFramesByIdx.get(idx);
    if (!list) {
      list = [];
      morphFramesByIdx.set(idx, list);
    }
    list.push(mf);
  }

  for (const [morphIdx, rawFrames] of morphFramesByIdx.entries()) {
    rawFrames.sort((a, b) => a.frameNum - b.frameNum);
    const frames: ParsedVmdMorphFrame[] = [];
    for (const mf of rawFrames) {
      if (frames.length > 0 && frames[frames.length - 1].frameNum === mf.frameNum) {
        frames[frames.length - 1] = mf;
      } else {
        frames.push(mf);
      }
    }
    const times = new Float32Array(frames.length);
    const weights = new Float32Array(frames.length);
    for (let i = 0; i < frames.length; i++) {
      times[i] = Math.max(0, frames[i].frameNum) / FPS;
      weights[i] = Number.isFinite(frames[i].weight) ? frames[i].weight : 0;
    }
    tracks.push(
      new THREE.NumberKeyframeTrack(
        `.morphTargetInfluences[${morphIdx}]`,
        times,
        weights,
      ),
    );
  }

  return new THREE.AnimationClip(clipName, -1, tracks);
}

/**
 * Parses a binary `.vmd` buffer using mmd-parser (converted to Three.js right-handed coords).
 */
export function parseVmdBuffer(buffer: ArrayBuffer): ParsedVmdData {
  const parser = new MmdParser();
  return parser.parseVmd(buffer, true) as ParsedVmdData;
}

/**
 * Parses a binary `.pmx` or `.pmd` model and constructs a Three.js SkinnedMesh
 * with preserved original textures, live viscous mud coating shaders, accurate bind-pose
 * inverses, right-handed CCD IK limits, and topological Grant bone rules.
 */
export function buildPmxRuntime(
  buffer: ArrayBuffer,
  uniforms: MudUniformSet,
  renderer: THREE.WebGLRenderer,
  textureUrls?: Map<string, string>,
): BuiltPmxRuntime {
  const parser = new MmdParser();
  const magic = new TextDecoder().decode(new Uint8Array(buffer, 0, 4));
  const isPmd = magic.startsWith('Pmd');
  const parsed: ParsedPmxModel = isPmd
    ? (parser.parsePmd(buffer, true) as unknown as ParsedPmxModel)
    : (parser.parsePmx(buffer, true) as unknown as ParsedPmxModel);
  const textureTable = parsed.textures ?? [];

  const vertCount = parsed.vertices.length;
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const skinIndices = new Uint16Array(vertCount * 4);
  const skinWeights = new Float32Array(vertCount * 4);

  let minY = Infinity;
  let maxY = -Infinity;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  const boneCount = Math.max(1, parsed.bones.length);

  for (let i = 0; i < vertCount; i++) {
    const v = parsed.vertices[i];
    const px = v.position[0];
    const py = v.position[1];
    const pz = v.position[2];
    positions[i * 3] = px;
    positions[i * 3 + 1] = py;
    positions[i * 3 + 2] = pz;

    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (pz < minZ) minZ = pz;
    if (pz > maxZ) maxZ = pz;

    normals[i * 3] = v.normal[0];
    normals[i * 3 + 1] = v.normal[1];
    normals[i * 3 + 2] = v.normal[2];

    // PMX V-coordinate is top-down; Three.js Canvas/TextureLoader flips Y
    uvs[i * 2] = v.uv[0];
    uvs[i * 2 + 1] = 1.0 - v.uv[1];

    let wSum = 0;
    for (let j = 0; j < 4; j++) {
      const bIdx = v.skinIndices[j];
      const w = v.skinWeights[j] ?? 0;
      const safeIdx =
        bIdx !== undefined && bIdx >= 0 && bIdx < boneCount ? bIdx : 0;
      skinIndices[i * 4 + j] = safeIdx;
      skinWeights[i * 4 + j] = w > 0 ? w : 0;
      wSum += skinWeights[i * 4 + j];
    }
    if (wSum > 0) {
      for (let j = 0; j < 4; j++) skinWeights[i * 4 + j] /= wSum;
    } else {
      skinIndices[i * 4] = 0;
      skinWeights[i * 4] = 1;
    }
  }

  const faceCount = parsed.faces.length;
  const indices = new Uint32Array(faceCount * 3);
  for (let i = 0; i < faceCount; i++) {
    const face = parsed.faces[i];
    const tri = Array.isArray(face)
      ? face
      : (face as { indices?: ArrayLike<number> }).indices ?? [0, 0, 0];
    indices[i * 3] = tri[0];
    indices[i * 3 + 1] = tri[1];
    indices[i * 3 + 2] = tri[2];
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  prepareGeometryForCoating(geometry);

  // Build vertex morph targets (cap at 24 primary morphs to stay fast on software WebGL)
  const morphNameToIndex = new Map<string, number>();
  const morphPositionAttrs: THREE.BufferAttribute[] = [];
  if (parsed.morphs && parsed.morphs.length > 0) {
    for (const morph of parsed.morphs) {
      if (morph.type !== 1 || !morph.elements || morph.elements.length === 0) {
        continue;
      }
      if (morphPositionAttrs.length >= 24) break;
      const deltaArr = new Float32Array(vertCount * 3);
      for (const el of morph.elements) {
        if (el.index >= 0 && el.index < vertCount && el.position) {
          deltaArr[el.index * 3] = el.position[0];
          deltaArr[el.index * 3 + 1] = el.position[1];
          deltaArr[el.index * 3 + 2] = el.position[2];
        }
      }
      morphNameToIndex.set(morph.name, morphPositionAttrs.length);
      morphPositionAttrs.push(new THREE.BufferAttribute(deltaArr, 3));
    }
  }
  if (morphPositionAttrs.length > 0) {
    geometry.morphAttributes.position = morphPositionAttrs;
    geometry.morphTargetsRelative = true;
  }

  // Load referenced textures (supports PNG/JPG/WEBP/BMP + TGA)
  const texLoader = new THREE.TextureLoader();
  const tgaLoader = new TGALoader();
  const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const loadedTextures: THREE.Texture[] = [];
  const texCache = new Map<string, THREE.Texture>();

  const loadTextureForRef = (texRef: string): THREE.Texture | null => {
    const resolved = resolveTextureUrl(texRef, textureUrls);
    if (!resolved) return null;
    if (texCache.has(resolved)) return texCache.get(resolved)!;

    const isTga = texRef.toLowerCase().endsWith('.tga');
    const tex = isTga
      ? (tgaLoader.load(resolved) as THREE.Texture)
      : texLoader.load(resolved);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = maxAniso;
    texCache.set(resolved, tex);
    loadedTextures.push(tex);
    return tex;
  };

  // Build per-material ViscousSubjectMaterial groups preserving original diffuse texture & alpha
  const materials: THREE.MeshPhysicalMaterial[] = [];
  let indexOffset = 0;
  for (let mIdx = 0; mIdx < parsed.materials.length; mIdx++) {
    const m = parsed.materials[mIdx];
    const count = Math.round(m.faceCount * 3);
    geometry.addGroup(indexOffset, count, mIdx);
    indexOffset += count;

    const rawTexRef =
      m.textureIndex >= 0 && m.textureIndex < textureTable.length
        ? textureTable[m.textureIndex]
        : (m.fileName ?? '').split('*')[0];
    const diffuseMap = rawTexRef ? loadTextureForRef(rawTexRef) : null;

    const mat = createViscousSubjectMaterial(uniforms, {
      map: diffuseMap,
      baseColorHex: diffuseMap
        ? '#ffffff'
        : `#${new THREE.Color(
            m.diffuse[0] ?? 0.85,
            m.diffuse[1] ?? 0.8,
            m.diffuse[2] ?? 0.78,
          ).getHexString()}`,
      doubleSided: (m.flag & 0x01) !== 0,
      opacity: m.diffuse[3] ?? 1.0,
    });
    mat.name = m.name || `Material_${mIdx}`;
    materials.push(mat);
  }

  // Fallback material if PMX had zero materials
  if (materials.length === 0) {
    materials.push(createViscousSubjectMaterial(uniforms));
  }

  // Construct Three.js Skeleton & relative bone hierarchy
  const bones: THREE.Bone[] = [];
  const restPositions: THREE.Vector3[] = [];
  const savedBonePositions: THREE.Vector3[] = [];
  const savedBoneQuats: THREE.Quaternion[] = [];
  const preGrantQuats: THREE.Quaternion[] = [];
  const preGrantPositions: THREE.Vector3[] = [];
  for (let i = 0; i < parsed.bones.length; i++) {
    const bData = parsed.bones[i];
    const bone = new THREE.Bone();
    bone.name = bData.name;
    bone.userData.englishName = bData.englishName || '';
    bones.push(bone);
    savedBoneQuats.push(new THREE.Quaternion());
    preGrantQuats.push(new THREE.Quaternion());
    preGrantPositions.push(new THREE.Vector3());
  }

  for (let i = 0; i < parsed.bones.length; i++) {
    const bData = parsed.bones[i];
    const bone = bones[i];
    const pIdx = bData.parentIndex;
    if (pIdx >= 0 && pIdx < bones.length && pIdx !== i) {
      const parentPos = parsed.bones[pIdx].position;
      bone.position.set(
        bData.position[0] - parentPos[0],
        bData.position[1] - parentPos[1],
        bData.position[2] - parentPos[2],
      );
      bones[pIdx].add(bone);
    } else {
      bone.position.set(
        bData.position[0],
        bData.position[1],
        bData.position[2],
      );
    }
    const restPos = bone.position.clone();
    restPositions.push(restPos);
    savedBonePositions.push(restPos.clone());
  }

  const skinnedMesh = new THREE.SkinnedMesh(geometry, materials);
  skinnedMesh.castShadow = true;
  skinnedMesh.receiveShadow = true;
  skinnedMesh.frustumCulled = false;

  // Attach root bones to mesh, compute TRUE world matrices at bind pose, THEN bind skeleton!
  // Without updateMatrixWorld(true) first, Skeleton.calculateInverses() stores identity matrices
  // and every bone rotates around world origin (0,0,0) instead of its joint pivot.
  for (let i = 0; i < bones.length; i++) {
    const pIdx = parsed.bones[i].parentIndex;
    if (pIdx < 0 || pIdx >= bones.length || pIdx === i) {
      skinnedMesh.add(bones[i]);
    }
  }
  skinnedMesh.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(bones);
  skinnedMesh.bind(skeleton);

  // Extract CCD IK chains (PMX bone.ik + PMD top-level parsed.iks) & Grant bone rules
  const iks: Array<{
    target: number;
    effector: number;
    iteration: number;
    minAngle?: number;
    maxAngle?: number;
    links: Array<{
      index: number;
      enabled: boolean;
      limitation?: THREE.Vector3;
      rotationMin?: THREE.Vector3;
      rotationMax?: THREE.Vector3;
    }>;
  }> = [];
  const rawGrants: PmxGrantRule[] = [];

  for (let i = 0; i < parsed.bones.length; i++) {
    const bData = parsed.bones[i];
    if (bData.ik && bData.ik.links.length > 0) {
      const validLinks = bData.ik.links
        .filter((l) => l.index >= 0 && l.index < bones.length)
        .map((l) => {
          const linkObj: {
            index: number;
            enabled: boolean;
            limitation?: THREE.Vector3;
            rotationMin?: THREE.Vector3;
            rotationMax?: THREE.Vector3;
          } = {
            index: l.index,
            enabled: true,
          };
          if (
            l.angleLimitation === 1 &&
            l.lowerLimitationAngle &&
            l.upperLimitationAngle
          ) {
            const converted = convertPmxIkLimitation(
              l.lowerLimitationAngle,
              l.upperLimitationAngle,
            );
            linkObj.rotationMin = converted.rotationMin;
            linkObj.rotationMax = converted.rotationMax;
            if (converted.limitation) {
              linkObj.limitation = converted.limitation;
            }
          }
          return linkObj;
        });

      if (
        validLinks.length > 0 &&
        bData.ik.effector >= 0 &&
        bData.ik.effector < bones.length
      ) {
        iks.push({
          target: i,
          effector: bData.ik.effector,
          iteration: Math.min(40, Math.max(1, bData.ik.iteration || 10)),
          maxAngle:
            bData.ik.maxAngle && bData.ik.maxAngle > 0 ? bData.ik.maxAngle : 1.0,
          links: validLinks,
        });
      }
    }

    if (
      bData.grant &&
      bData.grant.parentIndex >= 0 &&
      bData.grant.parentIndex < bones.length &&
      bData.grant.parentIndex !== i
    ) {
      const afterPhysicsBonus =
        bData.flag && (bData.flag & 0x1000) !== 0 ? 1000 : 0;
      rawGrants.push({
        index: i,
        parentIndex: bData.grant.parentIndex,
        ratio: bData.grant.ratio,
        affectRotation: bData.grant.affectRotation,
        affectPosition: bData.grant.affectPosition,
        isLocal: Boolean(bData.grant.isLocal),
        transformationClass: (bData.transformationClass ?? 0) + afterPhysicsBonus,
      });
    }
  }

  // PMD models store IK chains in top-level parsed.iks
  if (isPmd && parsed.iks && parsed.iks.length > 0) {
    for (const pmdIk of parsed.iks) {
      if (
        pmdIk.target < 0 ||
        pmdIk.target >= bones.length ||
        pmdIk.effector < 0 ||
        pmdIk.effector >= bones.length
      ) {
        continue;
      }
      const validLinks = pmdIk.links
        .filter((l) => l.index >= 0 && l.index < bones.length)
        .map((l) => {
          const boneName = bones[l.index]?.name ?? '';
          const isKnee = boneName.includes('ひざ');
          return {
            index: l.index,
            enabled: true,
            ...(isKnee
              ? {
                  limitation: new THREE.Vector3(1, 0, 0),
                  rotationMin: new THREE.Vector3(0.0087, 0, 0),
                  rotationMax: new THREE.Vector3(Math.PI, 0, 0),
                }
              : {}),
          };
        });
      if (validLinks.length > 0) {
        iks.push({
          target: pmdIk.target,
          effector: pmdIk.effector,
          iteration: Math.min(40, Math.max(1, pmdIk.iteration || 10)),
          maxAngle: Math.max(0.1, (pmdIk.maxAngle || 0.25) * 4),
          links: validLinks,
        });
      }
    }
  }

  const grants = sortPmxGrantRules(rawGrants);

  let ikSolver: CCDIKSolver | null = null;
  if (iks.length > 0) {
    try {
      ikSolver = new CCDIKSolver(skinnedMesh, iks);
    } catch {
      ikSolver = null;
    }
  }

  // Normalize height to stand cleanly in the mud basin
  const rawHeight = maxY - minY;
  const scale = computePmxNormalizedScale(rawHeight, 1.72);
  const centerX = (minX + maxX) * 0.5;
  const centerZ = (minZ + maxZ) * 0.5;

  const root = new THREE.Group();
  root.name = parsed.metadata.modelName || 'PmxModel';
  skinnedMesh.scale.setScalar(scale);
  skinnedMesh.position.set(
    -centerX * scale,
    -minY * scale,
    -centerZ * scale,
  );
  root.add(skinnedMesh);

  const mixer = new THREE.AnimationMixer(skinnedMesh);

  return {
    root,
    skinnedMesh,
    materials,
    textures: loadedTextures,
    restPositions,
    savedBonePositions,
    savedBoneQuats,
    preGrantQuats,
    preGrantPositions,
    ikSolver,
    grants,
    morphNameToIndex,
    mixer,
    dispose: () => {
      mixer.stopAllAction();
      geometry.dispose();
      for (const m of materials) m.dispose();
      for (const t of loadedTextures) t.dispose();
      skeleton.dispose();
    },
  };
}

const _grantQ = new THREE.Quaternion();
const _srcQ = new THREE.Quaternion();
const _identityQ = new THREE.Quaternion();
const _grantPos = new THREE.Vector3();
const _axis = new THREE.Vector3();

/**
 * Computes scaled quaternion q^ratio accurately for positive, zero, and negative ratios
 * (critical for PMX shoulder-cancel bones like `肩C` which use ratio = -1.0).
 */
export function scaleQuaternionByRatio(
  source: THREE.Quaternion,
  ratio: number,
  target: THREE.Quaternion,
): THREE.Quaternion {
  if (!Number.isFinite(ratio) || Math.abs(ratio) < 1e-6) {
    return target.identity();
  }
  _srcQ.copy(source);
  if (_srcQ.lengthSq() < 1e-8) {
    return target.identity();
  }
  _srcQ.normalize();

  const absRatio = Math.abs(ratio);
  if (ratio < 0) {
    _srcQ.invert();
  }

  if (absRatio <= 1.0) {
    return target.copy(_identityQ).slerp(_srcQ, absRatio).normalize();
  }

  // Extrapolate |ratio| > 1 cleanly via shortest-arc axis-angle scaling
  if (_srcQ.w < 0) {
    _srcQ.set(-_srcQ.x, -_srcQ.y, -_srcQ.z, -_srcQ.w);
  }
  const halfAngle = Math.acos(Math.max(-1, Math.min(1, _srcQ.w)));
  const sinHalf = Math.sin(halfAngle);
  if (sinHalf < 1e-6) {
    return target.identity();
  }
  _axis.set(_srcQ.x / sinHalf, _srcQ.y / sinHalf, _srcQ.z / sinHalf).normalize();
  return target.setFromAxisAngle(_axis, halfAngle * 2 * absRatio).normalize();
}

/**
 * Resets every PMX bone and saved pre-IK/Grant snapshot to its exact rest pose.
 */
export function resetPmxBonesToRest(runtime: BuiltPmxRuntime): void {
  const bones = runtime.skinnedMesh.skeleton.bones;
  const restPositions = runtime.restPositions;
  for (let i = 0; i < bones.length; i++) {
    const rest = restPositions[i];
    if (rest) {
      bones[i].position.copy(rest);
      runtime.savedBonePositions[i]?.copy(rest);
    }
    bones[i].quaternion.identity();
    runtime.savedBoneQuats[i]?.identity();
  }
}

/**
 * Applies PMX Grant bone rotation/position inheritance after AnimationMixer + CCD IK.
 * Handles negative ratios (shoulder cancel), chained grants in topological order,
 * and PMX `isLocal` grant flags without per-frame drift.
 */
export function applyPmxGrants(runtime: BuiltPmxRuntime): void {
  if (runtime.grants.length === 0) return;
  const bones = runtime.skinnedMesh.skeleton.bones;

  // Snapshot pre-grant transforms for any bone using PMX `isLocal` inheritance
  const needsLocalSnapshot = runtime.grants.some((g) => g.isLocal);
  if (needsLocalSnapshot) {
    for (let i = 0; i < bones.length; i++) {
      runtime.preGrantQuats[i].copy(bones[i].quaternion);
      runtime.preGrantPositions[i].copy(bones[i].position);
    }
  }

  for (const g of runtime.grants) {
    const bone = bones[g.index];
    const parent = bones[g.parentIndex];
    if (!bone || !parent) continue;

    if (g.affectRotation) {
      const srcQ = g.isLocal
        ? runtime.preGrantQuats[g.parentIndex]
        : parent.quaternion;
      scaleQuaternionByRatio(srcQ, g.ratio, _grantQ);
      bone.quaternion.multiply(_grantQ).normalize();
    }
    if (g.affectPosition) {
      const parentRest = runtime.restPositions[g.parentIndex];
      if (parentRest) {
        const srcPos = g.isLocal
          ? runtime.preGrantPositions[g.parentIndex]
          : parent.position;
        _grantPos.copy(srcPos).sub(parentRest).multiplyScalar(g.ratio);
        bone.position.add(_grantPos);
      }
    }
  }
}

/**
 * Evaluates one clean, non-compounding MMD animation frame matching Three.js MMDAnimationHelper:
 * Restore pre-IK/Grant pose -> AnimationMixer (VMD) -> Save post-mixer pose ->
 * World matrices -> CCD IK -> Grants -> Skeleton update.
 */
export function evaluatePmxFrame(
  runtime: BuiltPmxRuntime,
  dt: number,
  isPlaying: boolean,
  speed: number,
): void {
  const bones = runtime.skinnedMesh.skeleton.bones;

  // 1. Restore pure post-mixer pose (strips previous frame's IK & Grant deltas
  // while keeping tracked bones intact for Three.js PropertyMixer dirty-checking)
  for (let i = 0; i < bones.length; i++) {
    bones[i].position.copy(runtime.savedBonePositions[i]);
    bones[i].quaternion.copy(runtime.savedBoneQuats[i]);
  }

  // 2. Step VMD animation tracks
  runtime.mixer.timeScale = isPlaying ? speed : 0;
  runtime.mixer.update(dt);

  // 3. Snapshot pure post-mixer pose before IK & Grants mutate bones
  for (let i = 0; i < bones.length; i++) {
    runtime.savedBonePositions[i].copy(bones[i].position);
    runtime.savedBoneQuats[i].copy(bones[i].quaternion);
  }

  // 4. Solve CCD IK and topological Grant bones cleanly
  runtime.skinnedMesh.updateMatrixWorld(true);
  runtime.ikSolver?.update();
  applyPmxGrants(runtime);
  runtime.skinnedMesh.updateMatrixWorld(true);
  runtime.skinnedMesh.skeleton.update();
}

