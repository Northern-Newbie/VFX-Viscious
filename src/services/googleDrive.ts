import type { DriveAssetCategory, DriveFileItem } from '../types/shader';
import { buildDriveSearchQuery, classifyDriveAsset } from '../utils/coatingMath';
import { normalizeAssetPath } from '../three/mmdBuilder';

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';

interface RawDriveFile {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  thumbnailLink?: string;
  iconLink?: string;
  parents?: string[];
}

export async function listDriveFiles(
  accessToken: string,
  options: {
    folderId?: string;
    searchTerm?: string;
    category?: DriveAssetCategory;
    pageSize?: number;
  } = {},
): Promise<DriveFileItem[]> {
  const folderId = options.folderId ?? 'root';
  const searchTerm = options.searchTerm ?? '';
  const category = options.category ?? 'all';
  const pageSize = options.pageSize ?? 50;

  const q = buildDriveSearchQuery(folderId, searchTerm, category);
  const params = new URLSearchParams({
    q,
    pageSize: String(pageSize),
    orderBy: 'folder,modifiedTime desc',
    fields:
      'files(id,name,mimeType,size,modifiedTime,thumbnailLink,iconLink,parents)',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
  });

  const res = await fetch(`${DRIVE_API_BASE}/files?${params.toString()}`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => res.statusText);
    throw new Error(`Google Drive list failed (${res.status}): ${errText}`);
  }

  const data = (await res.json()) as { files?: RawDriveFile[] };
  return (data.files ?? []).map((f) => ({
    ...f,
    category: classifyDriveAsset(f.name, f.mimeType),
  }));
}

export async function downloadDriveBlob(
  accessToken: string,
  fileId: string,
): Promise<Blob> {
  const res = await fetch(
    `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
  );
  if (!res.ok) {
    throw new Error(`Could not download Drive file (${res.status}).`);
  }
  return res.blob();
}

/**
 * Downloads sibling and immediate-subfolder textures next to a `.pmx` file in Google Drive
 * as raw Blobs so they can be stored persistently in App Storage and hydrated into Three.js.
 */
export async function downloadDriveFolderTextureBlobs(
  accessToken: string,
  parentFolderId?: string,
  maxTextures = 48,
): Promise<Array<{ path: string; blob: Blob }>> {
  const textures: Array<{ path: string; blob: Blob }> = [];
  if (!parentFolderId) return textures;

  const isTextureFile = (name: string) =>
    /\.(png|jpe?g|webp|bmp|gif|tga|sph|spa)$/i.test(name);

  try {
    const rootItems = await listDriveFiles(accessToken, {
      folderId: parentFolderId,
      pageSize: 80,
    });

    const queue: Array<{ fileId: string; relPath: string }> = [];
    const subFolders: DriveFileItem[] = [];

    for (const item of rootItems) {
      if (item.category === 'folder') {
        subFolders.push(item);
      } else if (isTextureFile(item.name)) {
        queue.push({ fileId: item.id, relPath: item.name });
      }
    }

    // Scan up to 3 texture subfolders (e.g. tex/, textures/)
    for (const sub of subFolders.slice(0, 3)) {
      const subItems = await listDriveFiles(accessToken, {
        folderId: sub.id,
        pageSize: 60,
      });
      for (const item of subItems) {
        if (item.category !== 'folder' && isTextureFile(item.name)) {
          queue.push({ fileId: item.id, relPath: `${sub.name}/${item.name}` });
        }
      }
    }

    const bounded = queue.slice(0, maxTextures);
    await Promise.all(
      bounded.map(async (entry) => {
        try {
          const blob = await downloadDriveBlob(accessToken, entry.fileId);
          textures.push({ path: normalizeAssetPath(entry.relPath), blob });
        } catch {
          // Skip individual inaccessible texture cleanly
        }
      }),
    );
  } catch {
    return textures;
  }

  return textures;
}

export interface RecursiveDriveFileEntry {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  relativePath: string;
  rootFolderName: string;
}

export interface FolderImportProgress {
  phase: 'scanning' | 'downloading';
  scannedFolders: number;
  discoveredFiles: number;
  completedFiles: number;
  totalFiles: number;
  currentName: string;
}

/**
 * Lists ALL non-trashed children inside a Drive folder across all pages without filtering out any file type.
 */
async function listAllDriveChildrenUnfiltered(
  accessToken: string,
  folderId: string,
): Promise<RawDriveFile[]> {
  const safeFolder = folderId.replace(/'/g, "\\'");
  const results: RawDriveFile[] = [];
  let pageToken: string | undefined;

  do {
    const params = new URLSearchParams({
      q: `trashed = false and '${safeFolder}' in parents`,
      pageSize: '100',
      orderBy: 'folder,name',
      fields: 'nextPageToken,files(id,name,mimeType,size,modifiedTime,parents)',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
    });
    if (pageToken) {
      params.set('pageToken', pageToken);
    }

    const res = await fetch(`${DRIVE_API_BASE}/files?${params.toString()}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => res.statusText);
      throw new Error(`Google Drive folder scan failed (${res.status}): ${errText}`);
    }
    const data = (await res.json()) as {
      files?: RawDriveFile[];
      nextPageToken?: string;
    };
    if (data.files) {
      results.push(...data.files);
    }
    pageToken = data.nextPageToken;
  } while (pageToken);

  return results;
}

/**
 * Recursively walks a Google Drive folder and every nested subfolder, collecting
 * every file as-is with its exact relativePath (nothing sorted out or dropped).
 */
export async function listDriveFolderTreeRecursive(
  accessToken: string,
  rootFolderId: string,
  rootFolderName: string,
  onProgress?: (progress: FolderImportProgress) => void,
): Promise<RecursiveDriveFileEntry[]> {
  const files: RecursiveDriveFileEntry[] = [];
  const visitedFolders = new Set<string>([rootFolderId]);
  const queue: Array<{ id: string; prefix: string }> = [
    { id: rootFolderId, prefix: rootFolderName },
  ];
  let scannedFolders = 0;

  while (queue.length > 0) {
    const current = queue.shift()!;
    scannedFolders++;
    onProgress?.({
      phase: 'scanning',
      scannedFolders,
      discoveredFiles: files.length,
      completedFiles: 0,
      totalFiles: files.length,
      currentName: current.prefix,
    });

    const children = await listAllDriveChildrenUnfiltered(accessToken, current.id);
    for (const child of children) {
      const relPath = `${current.prefix}/${child.name}`;
      if (child.mimeType === 'application/vnd.google-apps.folder') {
        if (!visitedFolders.has(child.id)) {
          visitedFolders.add(child.id);
          queue.push({ id: child.id, prefix: relPath });
        }
      } else {
        files.push({
          id: child.id,
          name: child.name,
          mimeType: child.mimeType,
          size: child.size,
          relativePath: relPath,
          rootFolderName,
        });
      }
    }
  }

  return files;
}

/**
 * Downloads any Drive file as raw binary Blob (exporting native Google Docs/Sheets to plain text/CSV if encountered).
 */
export async function downloadDriveFileRaw(
  accessToken: string,
  fileId: string,
  mimeType: string,
): Promise<{ blob: Blob; resolvedMimeType: string; extensionSuffix: string }> {
  if (mimeType === 'application/vnd.google-apps.document') {
    const res = await fetch(
      `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}/export?mimeType=text/plain`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (!res.ok) throw new Error(`Could not export Google Doc (${res.status}).`);
    return {
      blob: await res.blob(),
      resolvedMimeType: 'text/plain',
      extensionSuffix: '.txt',
    };
  }
  if (mimeType === 'application/vnd.google-apps.spreadsheet') {
    const res = await fetch(
      `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}/export?mimeType=text/csv`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (!res.ok) throw new Error(`Could not export Google Sheet (${res.status}).`);
    return {
      blob: await res.blob(),
      resolvedMimeType: 'text/csv',
      extensionSuffix: '.csv',
    };
  }

  const blob = await downloadDriveBlob(accessToken, fileId);
  return {
    blob,
    resolvedMimeType: blob.type || mimeType || 'application/octet-stream',
    extensionSuffix: '',
  };
}

export async function downloadDriveText(
  accessToken: string,
  fileId: string,
  mimeType: string,
): Promise<string> {
  const isGoogleDoc = mimeType === 'application/vnd.google-apps.document';
  const url = isGoogleDoc
    ? `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}/export?mimeType=text/plain`
    : `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`;

  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });
  if (!res.ok) {
    throw new Error(`Could not read Drive text file (${res.status}).`);
  }
  return res.text();
}

/**
 * Saves or overwrites a JSON shader preset in Google Drive.
 * Callers MUST present a user confirmation dialog before invoking this function.
 */
export async function savePresetToDrive(
  accessToken: string,
  fileName: string,
  jsonContent: string,
  options: { parentId?: string; existingFileId?: string } = {},
): Promise<{ id: string; name: string }> {
  const metadata: Record<string, unknown> = {
    name: fileName.endsWith('.json') ? fileName : `${fileName}.json`,
    mimeType: 'application/json',
  };
  if (!options.existingFileId && options.parentId && options.parentId !== 'root') {
    metadata.parents = [options.parentId];
  }

  const boundary = 'viscousfx_drive_boundary_9842';
  const body =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: application/json\r\n\r\n` +
    `${jsonContent}\r\n` +
    `--${boundary}--`;

  const isUpdate = Boolean(options.existingFileId);
  const url = isUpdate
    ? `${DRIVE_UPLOAD_BASE}/files/${encodeURIComponent(options.existingFileId!)}?uploadType=multipart`
    : `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart`;

  const res = await fetch(url, {
    method: isUpdate ? 'PATCH' : 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': `multipart/related; boundary=${boundary}`,
    },
    body,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => res.statusText);
    throw new Error(`Google Drive save failed (${res.status}): ${errText}`);
  }

  return (await res.json()) as { id: string; name: string };
}

/**
 * Deletes a file from Google Drive.
 * Callers MUST present a user confirmation dialog before invoking this function.
 */
export async function deleteDriveFile(
  accessToken: string,
  fileId: string,
): Promise<void> {
  const res = await fetch(
    `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?supportsAllDrives=true`,
    {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
  );
  if (!res.ok && res.status !== 204) {
    const errText = await res.text().catch(() => res.statusText);
    throw new Error(`Google Drive delete failed (${res.status}): ${errText}`);
  }
}

export function formatFileSize(sizeStr?: string): string {
  if (!sizeStr) return '—';
  const bytes = Number(sizeStr);
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
