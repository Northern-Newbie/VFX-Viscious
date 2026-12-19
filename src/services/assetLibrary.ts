import type {
  PersistedStageAssignment,
  StoredAssetKind,
  StoredAssetMeta,
  StoredAssetRecord,
  StoredTextureBlob,
} from '../types/shader';
import { normalizeAssetPath } from '../three/mmdBuilder';

const DB_NAME = 'viscousfx-asset-library';
const DB_VERSION = 1;
const ASSETS_STORE = 'assets';
const STAGE_STORE = 'stageState';
const ACTIVE_STAGE_KEY = 'active-stage';

export interface LibraryUsageSummary {
  totalBytes: number;
  modelCount: number;
  motionCount: number;
  audioCount: number;
  mediaCount: number;
  fileCount: number;
}

export interface RenderFrameEntry {
  asset: StoredAssetMeta;
  frameNumber: number;
}

export interface RenderFrameSequence {
  key: string;
  label: string;
  folderPath: string;
  prefix: string;
  extension: string;
  count: number;
  totalBytes: number;
  frames: RenderFrameEntry[];
}

export interface RenderTrimPlan {
  keepIds: string[];
  deleteIds: string[];
  freedBytes: number;
}

export function formatStorageBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function summarizeLibraryUsage(
  assets: StoredAssetMeta[],
): LibraryUsageSummary {
  let totalBytes = 0;
  let modelCount = 0;
  let motionCount = 0;
  let audioCount = 0;
  let mediaCount = 0;
  let fileCount = 0;
  for (const item of assets) {
    totalBytes += Math.max(0, item.sizeBytes || 0);
    if (item.kind === 'model') modelCount++;
    else if (item.kind === 'motion') motionCount++;
    else if (item.kind === 'audio') audioCount++;
    else if (item.kind === 'video' || item.kind === 'image') mediaCount++;
    else fileCount++;
  }
  return {
    totalBytes,
    modelCount,
    motionCount,
    audioCount,
    mediaCount,
    fileCount,
  };
}

/**
 * Classifies any file into a StoredAssetKind without ever rejecting or dropping unknown formats.
 */
export function classifyStoredAssetKind(
  fileName: string,
  mimeType = '',
): { kind: StoredAssetKind; format: string } {
  const lower = fileName.toLowerCase();
  const extMatch = lower.match(/\.([a-z0-9]{1,10})$/);
  const ext = extMatch ? extMatch[1] : '';

  if (ext === 'pmx' || ext === 'pmd') {
    return { kind: 'model', format: 'pmx' };
  }
  if (ext === 'glb' || ext === 'gltf') {
    return { kind: 'model', format: 'glb' };
  }
  if (ext === 'vmd') {
    return { kind: 'motion', format: 'vmd' };
  }
  if (
    mimeType.startsWith('audio/') ||
    /^(mp3|wav|ogg|m4a|flac|aac|opus)$/.test(ext)
  ) {
    return { kind: 'audio', format: 'audio' };
  }
  if (
    mimeType.startsWith('video/') ||
    /^(mp4|webm|mov|m4v|mkv|avi)$/.test(ext)
  ) {
    return { kind: 'video', format: ext || 'mp4' };
  }
  if (
    mimeType.startsWith('image/') ||
    /^(png|jpe?g|webp|gif|bmp|tga|hdr|exr|sph|spa)$/.test(ext)
  ) {
    return { kind: 'image', format: ext || 'png' };
  }
  return { kind: 'file', format: ext || 'file' };
}

export function isInspectableTextAsset(
  fileName: string,
  mimeType = '',
): boolean {
  const lower = fileName.toLowerCase();
  if (mimeType.startsWith('text/') || mimeType === 'application/json') {
    return true;
  }
  return /\.(md|markdown|txt|py|json|fx|fxsub|hlsl|glsl|shader|cginc|yaml|yml|toml|ini|cfg|csv|xml|html|css|js|ts|log)$/i.test(
    lower,
  );
}

export function triggerBrowserDownload(
  data: Blob | ArrayBuffer,
  fileName: string,
  mimeType = 'application/octet-stream',
): void {
  const blob =
    data instanceof Blob ? data : new Blob([data], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

const IMAGE_FRAME_EXT_RE = /^(png|jpe?g|webp|bmp|tga|exr|tif|tiff)$/i;
const NUMBERED_FRAME_NAME_RE = /^(.*?)(\d{3,7})\.([a-z0-9]+)$/i;

/**
 * Detects sequentially numbered render-frame image sequences (e.g., 0001.png..2000.png
 * or frame_0001.png..frame_2000.png) so users can trim thousands of rendered frames
 * down to evenly spaced keyframes in one click.
 */
export function detectRenderFrameSequences(
  assets: StoredAssetMeta[],
  minSequenceLength = 20,
): RenderFrameSequence[] {
  const groups = new Map<
    string,
    {
      folderPath: string;
      prefix: string;
      extension: string;
      frames: RenderFrameEntry[];
      totalBytes: number;
    }
  >();

  for (const asset of assets) {
    const match = asset.name.match(NUMBERED_FRAME_NAME_RE);
    if (!match) continue;
    const [, prefix, numStr, ext] = match;
    if (!IMAGE_FRAME_EXT_RE.test(ext)) continue;

    const frameNumber = Number.parseInt(numStr, 10);
    if (!Number.isFinite(frameNumber)) continue;

    let folderPath = asset.folderName ?? '';
    if (asset.relativePath) {
      const normalized = asset.relativePath.replace(/\\/g, '/');
      const slashIdx = normalized.lastIndexOf('/');
      folderPath = slashIdx >= 0 ? normalized.slice(0, slashIdx) : '';
    }

    const key = `${folderPath.toLowerCase()}::${prefix.toLowerCase()}::${ext.toLowerCase()}`;
    const existing = groups.get(key);
    if (existing) {
      existing.frames.push({ asset, frameNumber });
      existing.totalBytes += Math.max(0, asset.sizeBytes || 0);
    } else {
      groups.set(key, {
        folderPath,
        prefix,
        extension: ext.toLowerCase(),
        frames: [{ asset, frameNumber }],
        totalBytes: Math.max(0, asset.sizeBytes || 0),
      });
    }
  }

  const sequences: RenderFrameSequence[] = [];
  for (const [key, group] of groups.entries()) {
    if (group.frames.length < minSequenceLength) continue;
    group.frames.sort((a, b) => a.frameNumber - b.frameNumber);
    const labelPrefix = group.folderPath ? `${group.folderPath}/` : '';
    sequences.push({
      key,
      label: `${labelPrefix}${group.prefix}####.${group.extension}`,
      folderPath: group.folderPath,
      prefix: group.prefix,
      extension: group.extension,
      count: group.frames.length,
      totalBytes: group.totalBytes,
      frames: group.frames,
    });
  }

  sequences.sort((a, b) => b.count - a.count);
  return sequences;
}

/**
 * Computes which frames to keep (evenly spaced including first and last frame)
 * and which redundant frames to delete from a render sequence.
 */
export function planRenderSequenceTrim(
  sequence: RenderFrameSequence,
  keepCount = 12,
): RenderTrimPlan {
  const total = sequence.frames.length;
  const clampedKeep = Math.max(0, Math.min(total, Math.floor(keepCount)));

  const keepIndices = new Set<number>();
  if (clampedKeep === 1 && total > 0) {
    keepIndices.add(0);
  } else if (clampedKeep >= 2) {
    for (let i = 0; i < clampedKeep; i++) {
      const idx = Math.round((i * (total - 1)) / (clampedKeep - 1));
      keepIndices.add(idx);
    }
  }

  const keepIds: string[] = [];
  const deleteIds: string[] = [];
  let freedBytes = 0;

  sequence.frames.forEach((entry, index) => {
    if (keepIndices.has(index)) {
      keepIds.push(entry.asset.id);
    } else {
      deleteIds.push(entry.asset.id);
      freedBytes += Math.max(0, entry.asset.sizeBytes || 0);
    }
  });

  return { keepIds, deleteIds, freedBytes };
}

export function stripAssetBinary(record: StoredAssetRecord): StoredAssetMeta {
  return {
    id: record.id,
    name: record.name,
    kind: record.kind,
    format: record.format,
    sizeBytes: record.sizeBytes,
    textureCount: record.textureCount,
    mimeType: record.mimeType,
    relativePath: record.relativePath,
    folderName: record.folderName,
    source: record.source,
    sourceLabel: record.sourceLabel,
    driveFileId: record.driveFileId,
    createdAt: record.createdAt,
  };
}

export function computeStoredRecordSize(
  buffer: ArrayBuffer,
  textures?: StoredTextureBlob[],
): number {
  let total = buffer.byteLength;
  if (textures) {
    for (const tex of textures) {
      total += tex.blob.size;
    }
  }
  return total;
}

/**
 * Generates a deterministic ID for Drive-imported entries so re-importing
 * the same Drive file updates the stored copy instead of duplicating megabytes.
 */
export function makeStoredAssetId(
  kind: StoredAssetKind,
  name: string,
  driveFileId?: string,
): string {
  const cleanName = name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '_')
    .slice(0, 64);
  if (driveFileId) {
    return `drive_${driveFileId}_${kind}_${cleanName}`;
  }
  const rand = Math.random().toString(36).slice(2, 8);
  return `local_${Date.now()}_${rand}_${kind}_${cleanName}`;
}

/**
 * Converts persisted texture Blobs into fresh Object URLs for Three.js TextureLoader.
 */
export function hydrateTextureUrlMap(
  textures?: StoredTextureBlob[],
): Map<string, string> {
  const map = new Map<string, string>();
  if (!textures || textures.length === 0) return map;
  for (const tex of textures) {
    const url = URL.createObjectURL(tex.blob);
    map.set(normalizeAssetPath(tex.path), url);
  }
  return map;
}

function isIndexedDbAvailable(): boolean {
  return typeof indexedDB !== 'undefined';
}

function openLibraryDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!isIndexedDbAvailable()) {
      reject(new Error('IndexedDB is unavailable in this browser environment.'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(ASSETS_STORE)) {
        db.createObjectStore(ASSETS_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STAGE_STORE)) {
        db.createObjectStore(STAGE_STORE, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () =>
      reject(req.error ?? new Error('Unable to open ViscousFX App Storage.'));
  });
}

export async function listStoredAssets(): Promise<StoredAssetMeta[]> {
  if (!isIndexedDbAvailable()) return [];
  const db = await openLibraryDb();
  try {
    return await new Promise<StoredAssetMeta[]>((resolve, reject) => {
      const tx = db.transaction(ASSETS_STORE, 'readonly');
      const store = tx.objectStore(ASSETS_STORE);
      const metas: StoredAssetMeta[] = [];
      const cursorReq = store.openCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (!cursor) {
          metas.sort((a, b) => b.createdAt - a.createdAt);
          resolve(metas);
          return;
        }
        const record = cursor.value as StoredAssetRecord;
        metas.push(stripAssetBinary(record));
        cursor.continue();
      };
      cursorReq.onerror = () =>
        reject(cursorReq.error ?? new Error('Failed to list App Storage assets.'));
    });
  } finally {
    db.close();
  }
}

export async function getStoredAsset(
  id: string,
): Promise<StoredAssetRecord | null> {
  if (!isIndexedDbAvailable()) return null;
  const db = await openLibraryDb();
  try {
    return await new Promise<StoredAssetRecord | null>((resolve, reject) => {
      const tx = db.transaction(ASSETS_STORE, 'readonly');
      const req = tx.objectStore(ASSETS_STORE).get(id);
      req.onsuccess = () =>
        resolve((req.result as StoredAssetRecord | undefined) ?? null);
      req.onerror = () =>
        reject(req.error ?? new Error(`Failed to read asset "${id}".`));
    });
  } finally {
    db.close();
  }
}

export async function saveStoredAsset(
  record: StoredAssetRecord,
): Promise<StoredAssetMeta> {
  if (!isIndexedDbAvailable()) return stripAssetBinary(record);
  const db = await openLibraryDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(ASSETS_STORE, 'readwrite');
      tx.objectStore(ASSETS_STORE).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(
          tx.error ??
            new Error(`Failed to save "${record.name}" into App Storage.`),
        );
    });
    return stripAssetBinary(record);
  } finally {
    db.close();
  }
}

export async function deleteStoredAsset(id: string): Promise<void> {
  if (!isIndexedDbAvailable()) return;
  const db = await openLibraryDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(ASSETS_STORE, 'readwrite');
      tx.objectStore(ASSETS_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(tx.error ?? new Error('Failed to delete asset from App Storage.'));
    });
  } finally {
    db.close();
  }
}

/**
 * Deletes many assets in a single IndexedDB readwrite transaction so trimming
 * thousands of render frames completes in milliseconds.
 */
export async function deleteStoredAssetsBatch(ids: string[]): Promise<number> {
  if (!isIndexedDbAvailable() || ids.length === 0) return 0;
  const db = await openLibraryDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(ASSETS_STORE, 'readwrite');
      const store = tx.objectStore(ASSETS_STORE);
      for (const id of ids) {
        store.delete(id);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(
          tx.error ??
            new Error('Failed to batch-delete assets from App Storage.'),
        );
    });
    return ids.length;
  } finally {
    db.close();
  }
}

export async function saveStageAssignment(
  assignment: PersistedStageAssignment,
): Promise<void> {
  if (!isIndexedDbAvailable()) return;
  const db = await openLibraryDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STAGE_STORE, 'readwrite');
      tx.objectStore(STAGE_STORE).put({
        key: ACTIVE_STAGE_KEY,
        ...assignment,
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(tx.error ?? new Error('Failed to persist active stage setup.'));
    });
  } finally {
    db.close();
  }
}

export async function loadStageAssignment(): Promise<PersistedStageAssignment | null> {
  if (!isIndexedDbAvailable()) return null;
  const db = await openLibraryDb();
  try {
    return await new Promise<PersistedStageAssignment | null>(
      (resolve, reject) => {
        const tx = db.transaction(STAGE_STORE, 'readonly');
        const req = tx.objectStore(STAGE_STORE).get(ACTIVE_STAGE_KEY);
        req.onsuccess = () => {
          const row = req.result as
            | ({ key: string } & PersistedStageAssignment)
            | undefined;
          if (!row) {
            resolve(null);
            return;
          }
          resolve({
            slot1ModelId: row.slot1ModelId ?? null,
            slot1VmdId: row.slot1VmdId ?? null,
            slot2Enabled: Boolean(row.slot2Enabled),
            slot2ModelId: row.slot2ModelId ?? null,
            slot2VmdId: row.slot2VmdId ?? null,
            audioAssetId: row.audioAssetId ?? null,
            characterSpacing:
              typeof row.characterSpacing === 'number'
                ? row.characterSpacing
                : 0.72,
            audioOffsetSec:
              typeof row.audioOffsetSec === 'number' ? row.audioOffsetSec : 0,
          });
        };
        req.onerror = () =>
          reject(req.error ?? new Error('Failed to load stage setup.'));
      },
    );
  } finally {
    db.close();
  }
}
