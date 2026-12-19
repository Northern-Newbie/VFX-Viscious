import { getStoredAsset } from './assetLibrary';
import { getFirebaseIdToken } from './googleAuth';
import type { StoredAssetMeta } from '../types/shader';

const CHUNK_SIZE_BYTES = 4 * 1024 * 1024; // 4 MB chunks safely clear Cloud Run's 32 MB request limit
const MAX_SINGLE_FILE_BYTES = 500 * 1024 * 1024; // 500 MB per file

export interface WorkspaceSyncProgress {
  completed: number;
  total: number;
  currentPath: string;
  uploadedBytes: number;
  skippedCount: number;
}

export interface WorkspaceSyncResult {
  uploadedCount: number;
  uploadedBytes: number;
  skippedCount: number;
  failedPaths: string[];
}

export interface WorkspaceSyncedSummary {
  fileCount: number;
  totalBytes: number;
}

export async function fetchWorkspaceSyncedFiles(): Promise<{
  files: Map<string, number>;
  summary: WorkspaceSyncedSummary;
} | null> {
  const token = await getFirebaseIdToken();
  if (!token) return null;

  const res = await fetch('/api/workspace-sync/list', {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;

  const data = (await res.json()) as {
    files?: Array<{ relativePath: string; sizeBytes: number }>;
    totalBytes?: number;
  };
  const map = new Map<string, number>();
  for (const f of data.files ?? []) {
    map.set(f.relativePath, f.sizeBytes);
  }
  return {
    files: map,
    summary: {
      fileCount: map.size,
      totalBytes: data.totalBytes ?? 0,
    },
  };
}

export async function fetchWorkspaceSyncedSummary(): Promise<WorkspaceSyncedSummary | null> {
  const result = await fetchWorkspaceSyncedFiles();
  return result ? result.summary : null;
}

/**
 * Uploads selected App Library assets from browser IndexedDB to the app's
 * `/workspace_imports` directory using 4 MB chunked uploads (bypassing Cloud Run's
 * 32 MB single-request cap) and automatically skipping files already synced at the same size.
 */
export async function syncAssetsToWorkspace(
  assets: StoredAssetMeta[],
  onProgress?: (progress: WorkspaceSyncProgress) => void,
): Promise<WorkspaceSyncResult> {
  const token = await getFirebaseIdToken();
  if (!token) {
    throw new Error(
      'Sign in with Google first to sync files to the workspace.',
    );
  }

  const existingResult = await fetchWorkspaceSyncedFiles();
  const alreadySynced = existingResult?.files ?? new Map<string, number>();

  let completed = 0;
  let uploadedCount = 0;
  let uploadedBytes = 0;
  let skippedCount = 0;
  const failedPaths: string[] = [];

  let nextIdx = 0;
  const concurrency = Math.min(2, Math.max(1, assets.length));

  const worker = async () => {
    while (nextIdx < assets.length) {
      const idx = nextIdx++;
      const meta = assets[idx];
      const relPath = (meta.relativePath || meta.name).replace(/\\/g, '/');

      onProgress?.({
        completed,
        total: assets.length,
        currentPath: relPath,
        uploadedBytes,
        skippedCount,
      });

      try {
        if (meta.sizeBytes > MAX_SINGLE_FILE_BYTES) {
          skippedCount++;
          continue;
        }

        // Skip files already present in workspace_imports with identical byte length
        if (alreadySynced.get(relPath) === meta.sizeBytes) {
          skippedCount++;
          continue;
        }

        const record = await getStoredAsset(meta.id);
        if (!record) {
          skippedCount++;
          continue;
        }

        const totalBytes = record.buffer.byteLength;
        const totalChunks = Math.max(
          1,
          Math.ceil(totalBytes / CHUNK_SIZE_BYTES),
        );

        for (let chunkIdx = 0; chunkIdx < totalChunks; chunkIdx++) {
          const start = chunkIdx * CHUNK_SIZE_BYTES;
          const end = Math.min(totalBytes, start + CHUNK_SIZE_BYTES);
          const slice = record.buffer.slice(start, end);

          if (totalChunks > 1) {
            onProgress?.({
              completed,
              total: assets.length,
              currentPath: `${relPath} (part ${chunkIdx + 1}/${totalChunks})`,
              uploadedBytes,
              skippedCount,
            });
          }

          const res = await fetch('/api/workspace-sync/upload', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/octet-stream',
              'x-file-path': encodeURIComponent(relPath),
              'x-chunk-index': String(chunkIdx),
              'x-chunk-total': String(totalChunks),
            },
            body: slice,
          });

          if (!res.ok) {
            const errBody = (await res.json().catch(() => ({}))) as {
              error?: string;
            };
            throw new Error(errBody.error || `Upload failed (${res.status})`);
          }
          uploadedBytes += slice.byteLength;
        }

        uploadedCount++;
      } catch {
        failedPaths.push(relPath);
      } finally {
        completed++;
        onProgress?.({
          completed,
          total: assets.length,
          currentPath: relPath,
          uploadedBytes,
          skippedCount,
        });
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  return {
    uploadedCount,
    uploadedBytes,
    skippedCount,
    failedPaths,
  };
}
