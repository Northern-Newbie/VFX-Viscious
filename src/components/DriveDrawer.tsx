import { useCallback, useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Box,
  Check,
  ChevronRight,
  Download,
  Eye,
  File,
  FileCode2,
  FileText,
  Film,
  Folder,
  FolderDown,
  FolderUp,
  HardDrive,
  HardDriveUpload,
  Image as ImageIcon,
  LogOut,
  Music,
  Package,
  RefreshCw,
  Save,
  Scissors,
  Search,
  Trash2,
  UploadCloud,
  Video,
  X,
} from 'lucide-react';
import {
  classifyStoredAssetKind,
  computeStoredRecordSize,
  deleteStoredAssetsBatch,
  detectRenderFrameSequences,
  formatStorageBytes,
  getStoredAsset,
  isInspectableTextAsset,
  makeStoredAssetId,
  planRenderSequenceTrim,
  saveStoredAsset,
  summarizeLibraryUsage,
  triggerBrowserDownload,
} from '../services/assetLibrary';
import {
  fetchWorkspaceSyncedSummary,
  syncAssetsToWorkspace,
  type WorkspaceSyncedSummary,
  type WorkspaceSyncProgress,
} from '../services/workspaceSync';
import {
  deleteDriveFile,
  downloadDriveBlob,
  downloadDriveFileRaw,
  downloadDriveFolderTextureBlobs,
  downloadDriveText,
  formatFileSize,
  listDriveFiles,
  listDriveFolderTreeRecursive,
  savePresetToDrive,
  type FolderImportProgress,
} from '../services/googleDrive';
import { unpackAssetZip } from '../three/mmdBuilder';
import type {
  AssetDrawerTab,
  CharacterSlot,
  ConfirmDialogState,
  DriveAssetCategory,
  DriveBreadcrumb,
  DriveFileItem,
  LibraryFilterCategory,
  MudShaderParams,
  StoredAssetMeta,
  StoredAssetRecord,
} from '../types/shader';

export interface ActiveStageAssetIds {
  slot1ModelId: string | null;
  slot1VmdId: string | null;
  slot2ModelId: string | null;
  slot2VmdId: string | null;
  audioAssetId: string | null;
}

interface DriveDrawerProps {
  open: boolean;
  activeTab: AssetDrawerTab;
  initialDriveCategory: DriveAssetCategory;
  initialLibraryFilter: LibraryFilterCategory;
  user: User | null;
  accessToken: string | null;
  isSigningIn: boolean;
  authError: string | null;
  currentParams: MudShaderParams;
  libraryAssets: StoredAssetMeta[];
  activeAssetIds: ActiveStageAssetIds;
  onChangeTab: (tab: AssetDrawerTab) => void;
  onClose: () => void;
  onSignIn: () => void;
  onSignOut: () => void;
  onPinReferenceMedia: (
    id: string,
    name: string,
    blob: Blob,
    mediaType: 'image' | 'video',
  ) => void;
  onImportRecords: (
    records: StoredAssetRecord[],
    options: {
      applyToSlot?: CharacterSlot;
      applyNow: boolean;
      sourceSummary: string;
    },
  ) => Promise<void>;
  onLibraryChanged: () => Promise<void>;
  onApplyLibraryAsset: (
    asset: StoredAssetMeta,
    slot?: CharacterSlot,
  ) => Promise<void>;
  onDeleteLibraryAsset: (asset: StoredAssetMeta) => Promise<void>;
  onTriggerLocalImport: () => void;
  onInspectDriveNote: (id: string, name: string, content: string) => void;
  onRequestConfirm: (dialog: ConfirmDialogState) => void;
  onNotify: (message: string) => void;
}

const DRIVE_CATEGORY_TABS: Array<{ id: DriveAssetCategory; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'model3d', label: 'Models' },
  { id: 'motion', label: 'Motions' },
  { id: 'audio', label: 'Audio' },
  { id: 'video', label: 'Videos' },
  { id: 'image', label: 'Images' },
  { id: 'shader', label: 'Docs/FX' },
];

const LIBRARY_FILTER_TABS: Array<{
  id: LibraryFilterCategory;
  label: string;
}> = [
  { id: 'all', label: 'All' },
  { id: 'model', label: 'Models' },
  { id: 'motion', label: 'Motions' },
  { id: 'audio', label: 'Audio' },
  { id: 'media', label: 'Media' },
  { id: 'file', label: 'Files' },
];

export function DriveDrawer({
  open,
  activeTab,
  initialDriveCategory,
  initialLibraryFilter,
  user,
  accessToken,
  isSigningIn,
  authError,
  currentParams,
  libraryAssets,
  activeAssetIds,
  onChangeTab,
  onClose,
  onSignIn,
  onSignOut,
  onPinReferenceMedia,
  onImportRecords,
  onLibraryChanged,
  onApplyLibraryAsset,
  onDeleteLibraryAsset,
  onTriggerLocalImport,
  onInspectDriveNote,
  onRequestConfirm,
  onNotify,
}: DriveDrawerProps) {
  const [breadcrumbs, setBreadcrumbs] = useState<DriveBreadcrumb[]>([
    { id: 'root', name: 'My Drive' },
  ]);
  const [category, setCategory] =
    useState<DriveAssetCategory>(initialDriveCategory);
  const [libraryFilter, setLibraryFilter] =
    useState<LibraryFilterCategory>(initialLibraryFilter);
  const [librarySearch, setLibrarySearch] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [files, setFiles] = useState<DriveFileItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyFileId, setBusyFileId] = useState<string | null>(null);
  const [busyLibraryId, setBusyLibraryId] = useState<string | null>(null);
  const [visibleLibraryCount, setVisibleLibraryCount] = useState(120);
  const [isTrimmingFrames, setIsTrimmingFrames] = useState(false);
  const [workspaceSyncProgress, setWorkspaceSyncProgress] =
    useState<WorkspaceSyncProgress | null>(null);
  const [workspaceSyncedSummary, setWorkspaceSyncedSummary] =
    useState<WorkspaceSyncedSummary | null>(null);
  const [folderImportProgress, setFolderImportProgress] =
    useState<FolderImportProgress | null>(null);
  const [presetFileName, setPresetFileName] = useState(
    `viscousfx_${currentParams.archetype}.json`,
  );

  const currentFolder = breadcrumbs[breadcrumbs.length - 1];
  const isFolderImporting = folderImportProgress !== null;
  const isWorkspaceSyncing = workspaceSyncProgress !== null;

  useEffect(() => {
    setCategory(initialDriveCategory);
  }, [initialDriveCategory, open]);

  useEffect(() => {
    setLibraryFilter(initialLibraryFilter);
  }, [initialLibraryFilter, open]);

  useEffect(() => {
    setVisibleLibraryCount(120);
  }, [libraryFilter, librarySearch, open]);

  useEffect(() => {
    if (open && activeTab === 'library') {
      void fetchWorkspaceSyncedSummary()
        .then((summary) => {
          if (summary) setWorkspaceSyncedSummary(summary);
        })
        .catch(() => {
          // Ignore silently if unauthenticated
        });
    }
  }, [open, activeTab, user]);

  useEffect(() => {
    setPresetFileName(`viscousfx_${currentParams.archetype}.json`);
  }, [currentParams.archetype]);

  const savedDriveIds = useMemo(() => {
    const set = new Set<string>();
    for (const item of libraryAssets) {
      if (item.driveFileId) set.add(item.driveFileId);
    }
    return set;
  }, [libraryAssets]);

  const libraryUsage = useMemo(
    () => summarizeLibraryUsage(libraryAssets),
    [libraryAssets],
  );

  const renderSequences = useMemo(
    () => detectRenderFrameSequences(libraryAssets, 20),
    [libraryAssets],
  );

  const totalRenderFrameCount = useMemo(
    () => renderSequences.reduce((sum, seq) => sum + seq.count, 0),
    [renderSequences],
  );

  const totalRenderFrameBytes = useMemo(
    () => renderSequences.reduce((sum, seq) => sum + seq.totalBytes, 0),
    [renderSequences],
  );

  const filteredLibraryAssets = useMemo(() => {
    const q = librarySearch.trim().toLowerCase();
    return libraryAssets.filter((item) => {
      if (libraryFilter === 'media') {
        if (item.kind !== 'video' && item.kind !== 'image') return false;
      } else if (libraryFilter !== 'all' && item.kind !== libraryFilter) {
        return false;
      }
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        (item.relativePath?.toLowerCase().includes(q) ?? false) ||
        (item.folderName?.toLowerCase().includes(q) ?? false) ||
        item.format.toLowerCase().includes(q)
      );
    });
  }, [libraryAssets, libraryFilter, librarySearch]);

  const visibleLibraryAssets = useMemo(
    () => filteredLibraryAssets.slice(0, visibleLibraryCount),
    [filteredLibraryAssets, visibleLibraryCount],
  );

  const fetchFiles = useCallback(async () => {
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const items = await listDriveFiles(accessToken, {
        folderId: currentFolder.id,
        searchTerm: appliedSearch,
        category,
        pageSize: 100,
      });
      setFiles(items);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load files from Google Drive.',
      );
    } finally {
      setLoading(false);
    }
  }, [accessToken, currentFolder.id, appliedSearch, category]);

  useEffect(() => {
    if (open && activeTab === 'drive' && accessToken) {
      void fetchFiles();
    }
  }, [open, activeTab, accessToken, fetchFiles]);

  if (!open) return null;

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setAppliedSearch(searchInput.trim());
  };

  const handleOpenFolder = (folder: DriveFileItem) => {
    setAppliedSearch('');
    setSearchInput('');
    setBreadcrumbs((prev) => [...prev, { id: folder.id, name: folder.name }]);
  };

  const handleNavigateBreadcrumb = (index: number) => {
    setAppliedSearch('');
    setSearchInput('');
    setBreadcrumbs((prev) => prev.slice(0, index + 1));
  };

  /**
   * Recursively imports an entire Google Drive folder and all nested subfolders
   * straight into persistent browser IndexedDB storage AS-IS (zero files filtered or dropped).
   */
  const handleSaveDriveFolder = async (
    folderId: string,
    folderName: string,
  ) => {
    if (!accessToken || isFolderImporting) return;
    setError(null);
    setBusyFileId(folderId);
    setFolderImportProgress({
      phase: 'scanning',
      scannedFolders: 0,
      discoveredFiles: 0,
      completedFiles: 0,
      totalFiles: 0,
      currentName: folderName,
    });

    try {
      const entries = await listDriveFolderTreeRecursive(
        accessToken,
        folderId,
        folderName,
        (progress) => setFolderImportProgress(progress),
      );

      if (entries.length === 0) {
        onNotify(`Folder "${folderName}" has no files to import.`);
        return;
      }

      let completed = 0;
      let totalBytes = 0;
      const failedNames: string[] = [];
      let nextIdx = 0;
      const concurrency = Math.min(4, entries.length);

      const worker = async () => {
        while (nextIdx < entries.length) {
          const idx = nextIdx++;
          const entry = entries[idx];
          setFolderImportProgress({
            phase: 'downloading',
            scannedFolders: 0,
            discoveredFiles: entries.length,
            completedFiles: completed,
            totalFiles: entries.length,
            currentName: entry.relativePath,
          });

          try {
            const { blob, resolvedMimeType, extensionSuffix } =
              await downloadDriveFileRaw(accessToken, entry.id, entry.mimeType);
            const buffer = await blob.arrayBuffer();
            const finalName =
              extensionSuffix &&
              !entry.name.toLowerCase().endsWith(extensionSuffix)
                ? `${entry.name}${extensionSuffix}`
                : entry.name;
            const finalRelPath =
              extensionSuffix &&
              !entry.relativePath.toLowerCase().endsWith(extensionSuffix)
                ? `${entry.relativePath}${extensionSuffix}`
                : entry.relativePath;

            const { kind, format } = classifyStoredAssetKind(
              finalName,
              resolvedMimeType,
            );
            const record: StoredAssetRecord = {
              id: makeStoredAssetId(kind, finalName, entry.id),
              name: finalName,
              kind,
              format,
              mimeType: resolvedMimeType,
              sizeBytes: buffer.byteLength,
              relativePath: finalRelPath,
              folderName,
              source: 'drive',
              sourceLabel: folderName,
              driveFileId: entry.id,
              createdAt: Date.now(),
              buffer,
            };
            await saveStoredAsset(record);
            totalBytes += buffer.byteLength;
          } catch {
            failedNames.push(entry.relativePath);
          } finally {
            completed++;
            setFolderImportProgress({
              phase: 'downloading',
              scannedFolders: 0,
              discoveredFiles: entries.length,
              completedFiles: completed,
              totalFiles: entries.length,
              currentName: entry.relativePath,
            });
          }
        }
      };

      await Promise.all(Array.from({ length: concurrency }, () => worker()));
      await onLibraryChanged();

      const savedCount = entries.length - failedNames.length;
      if (failedNames.length > 0) {
        setError(
          `Saved ${savedCount}/${entries.length} files from "${folderName}". Could not download: ${failedNames.slice(0, 3).join(', ')}${failedNames.length > 3 ? ` (+${failedNames.length - 3} more)` : ''}.`,
        );
      } else {
        onNotify(
          `Saved folder "${folderName}" (${savedCount} files, ${formatStorageBytes(totalBytes)}) as-is to App Library.`,
        );
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : `Failed to import folder "${folderName}".`,
      );
    } finally {
      setFolderImportProgress(null);
      setBusyFileId(null);
    }
  };

  /**
   * Direct browser download of any Google Drive file straight to the user's device.
   */
  const handleDownloadDriveFile = async (file: DriveFileItem) => {
    if (!accessToken) return;
    setBusyFileId(file.id);
    setError(null);
    try {
      const { blob, resolvedMimeType, extensionSuffix } =
        await downloadDriveFileRaw(accessToken, file.id, file.mimeType);
      const finalName =
        extensionSuffix && !file.name.toLowerCase().endsWith(extensionSuffix)
          ? `${file.name}${extensionSuffix}`
          : file.name;
      triggerBrowserDownload(blob, finalName, resolvedMimeType);
      onNotify(`Downloaded "${finalName}" to your device.`);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : `Failed to download "${file.name}".`,
      );
    } finally {
      setBusyFileId(null);
    }
  };

  /**
   * Saves any single Google Drive file as-is into local App Library without forcing a character slot.
   */
  const handleSaveDriveFileToLibrary = async (file: DriveFileItem) => {
    if (!accessToken) return;
    setBusyFileId(file.id);
    setError(null);
    try {
      const lower = file.name.toLowerCase();
      const now = Date.now();

      if (lower.endsWith('.pmx') || lower.endsWith('.pmd')) {
        const parentFolderId = file.parents?.[0] ?? currentFolder.id;
        const [blob, textures] = await Promise.all([
          downloadDriveBlob(accessToken, file.id),
          downloadDriveFolderTextureBlobs(accessToken, parentFolderId),
        ]);
        const buffer = await blob.arrayBuffer();
        const record: StoredAssetRecord = {
          id: makeStoredAssetId('model', file.name, file.id),
          name: file.name,
          kind: 'model',
          format: 'pmx',
          sizeBytes: computeStoredRecordSize(buffer, textures),
          textureCount: textures.length,
          source: 'drive',
          sourceLabel: currentFolder.name,
          folderName: currentFolder.name,
          relativePath: `${currentFolder.name}/${file.name}`,
          driveFileId: file.id,
          createdAt: now,
          buffer,
          textures,
        };
        await onImportRecords([record], {
          applyNow: false,
          sourceSummary: `"${file.name}" (${textures.length} textures)`,
        });
        return;
      }

      const { blob, resolvedMimeType, extensionSuffix } =
        await downloadDriveFileRaw(accessToken, file.id, file.mimeType);
      const buffer = await blob.arrayBuffer();
      const finalName =
        extensionSuffix && !file.name.toLowerCase().endsWith(extensionSuffix)
          ? `${file.name}${extensionSuffix}`
          : file.name;
      const { kind, format } = classifyStoredAssetKind(
        finalName,
        resolvedMimeType,
      );

      const record: StoredAssetRecord = {
        id: makeStoredAssetId(kind, finalName, file.id),
        name: finalName,
        kind,
        format,
        mimeType: resolvedMimeType,
        sizeBytes: buffer.byteLength,
        folderName: currentFolder.name,
        relativePath: `${currentFolder.name}/${finalName}`,
        source: 'drive',
        sourceLabel: currentFolder.name,
        driveFileId: file.id,
        createdAt: now,
        buffer,
      };
      await onImportRecords([record], {
        applyNow: false,
        sourceSummary: `"${finalName}"`,
      });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : `Failed to save "${file.name}".`,
      );
    } finally {
      setBusyFileId(null);
    }
  };

  /**
   * Unpacks an MMD .zip archive from Drive into persistent App Library without asking for a slot.
   */
  const handleUnpackDriveZip = async (file: DriveFileItem) => {
    if (!accessToken) return;
    setBusyFileId(file.id);
    setError(null);
    try {
      const now = Date.now();
      const blob = await downloadDriveBlob(accessToken, file.id);
      const buffer = await blob.arrayBuffer();
      const unpacked = await unpackAssetZip(buffer);
      const records: StoredAssetRecord[] = [];

      for (const m of unpacked.models) {
        records.push({
          id: makeStoredAssetId('model', m.name, file.id),
          name: m.name,
          kind: 'model',
          format: m.format,
          sizeBytes: computeStoredRecordSize(m.buffer, m.textures),
          textureCount: m.textures.length,
          source: 'drive',
          sourceLabel: file.name,
          driveFileId: file.id,
          createdAt: now,
          buffer: m.buffer,
          textures: m.textures,
        });
      }

      for (const mot of unpacked.motions) {
        records.push({
          id: makeStoredAssetId('motion', mot.name, file.id),
          name: mot.name,
          kind: 'motion',
          format: 'vmd',
          sizeBytes: mot.buffer.byteLength,
          source: 'drive',
          sourceLabel: file.name,
          driveFileId: file.id,
          createdAt: now,
          buffer: mot.buffer,
        });
      }

      for (const aud of unpacked.audio) {
        records.push({
          id: makeStoredAssetId('audio', aud.name, file.id),
          name: aud.name,
          kind: 'audio',
          format: 'audio',
          mimeType: aud.mimeType,
          sizeBytes: aud.buffer.byteLength,
          source: 'drive',
          sourceLabel: file.name,
          driveFileId: file.id,
          createdAt: now,
          buffer: aud.buffer,
        });
      }

      await onImportRecords(records, {
        applyNow: false,
        sourceSummary: `"${file.name}" (${unpacked.summary})`,
      });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : `Failed to unpack "${file.name}". Use Save to store the archive as-is.`,
      );
    } finally {
      setBusyFileId(null);
    }
  };

  /**
   * Quick preview for Drive images, videos, or text docs (without forcing slot selection).
   */
  const handleQuickPreviewDriveFile = async (file: DriveFileItem) => {
    if (!accessToken) return;
    setBusyFileId(file.id);
    setError(null);
    try {
      if (file.category === 'image') {
        const blob = await downloadDriveBlob(accessToken, file.id);
        onPinReferenceMedia(file.id, file.name, blob, 'image');
        onNotify(`Pinned reference image "${file.name}".`);
        onClose();
        return;
      }
      if (file.category === 'video') {
        const blob = await downloadDriveBlob(accessToken, file.id);
        onPinReferenceMedia(file.id, file.name, blob, 'video');
        onNotify(
          `Loaded reference video "${file.name}" — scrub to any timestamp or click Save PNG.`,
        );
        onClose();
        return;
      }
      const text = await downloadDriveText(accessToken, file.id, file.mimeType);
      onInspectDriveNote(file.id, file.name, text);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : `Failed to open "${file.name}".`,
      );
    } finally {
      setBusyFileId(null);
    }
  };

  const handleApplySaved = async (
    asset: StoredAssetMeta,
    slot?: CharacterSlot,
  ) => {
    setBusyLibraryId(asset.id);
    setError(null);
    try {
      await onApplyLibraryAsset(asset, slot);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : `Failed to open "${asset.name}".`,
      );
    } finally {
      setBusyLibraryId(null);
    }
  };

  const handleDownloadSaved = async (asset: StoredAssetMeta) => {
    setBusyLibraryId(asset.id);
    setError(null);
    try {
      const rec = await getStoredAsset(asset.id);
      if (!rec) {
        setError(`"${asset.name}" was not found in local storage.`);
        return;
      }
      triggerBrowserDownload(
        rec.buffer,
        rec.name,
        rec.mimeType || 'application/octet-stream',
      );
      onNotify(`Downloaded "${rec.name}" to your device.`);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : `Failed to download "${asset.name}".`,
      );
    } finally {
      setBusyLibraryId(null);
    }
  };

  const handleTrimRenderSequences = async (keepPerSequence: number) => {
    if (isTrimmingFrames || renderSequences.length === 0) return;
    setIsTrimmingFrames(true);
    setError(null);
    try {
      const idsToDelete: string[] = [];
      let keptTotal = 0;
      let freedBytes = 0;
      for (const seq of renderSequences) {
        const plan = planRenderSequenceTrim(seq, keepPerSequence);
        idsToDelete.push(...plan.deleteIds);
        keptTotal += plan.keepIds.length;
        freedBytes += plan.freedBytes;
      }
      if (idsToDelete.length === 0) {
        onNotify('Render frame sequence is already trimmed.');
        return;
      }
      const deletedCount = await deleteStoredAssetsBatch(idsToDelete);
      await onLibraryChanged();
      onNotify(
        keepPerSequence > 0
          ? `Trimmed ${deletedCount.toLocaleString()} render frames (kept ${keptTotal} keyframes, freed ${formatStorageBytes(freedBytes)}).`
          : `Removed ${deletedCount.toLocaleString()} render frames (freed ${formatStorageBytes(freedBytes)}).`,
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to trim render frame sequences.',
      );
    } finally {
      setIsTrimmingFrames(false);
    }
  };

  const handleSyncLibraryToWorkspace = async () => {
    if (isWorkspaceSyncing || libraryAssets.length === 0) return;
    setError(null);

    // Exclude redundant intermediate frames from untrimmed render sequences automatically
    const redundantFrameIds = new Set<string>();
    for (const seq of renderSequences) {
      const plan = planRenderSequenceTrim(seq, 12);
      for (const id of plan.deleteIds) redundantFrameIds.add(id);
    }
    const assetsToSync = libraryAssets.filter(
      (item) => !redundantFrameIds.has(item.id),
    );

    if (assetsToSync.length === 0) {
      onNotify('No files available to sync.');
      return;
    }

    setWorkspaceSyncProgress({
      completed: 0,
      total: assetsToSync.length,
      currentPath: 'Connecting...',
      uploadedBytes: 0,
      skippedCount: 0,
    });

    try {
      const result = await syncAssetsToWorkspace(assetsToSync, (progress) => {
        setWorkspaceSyncProgress(progress);
      });
      const summary = await fetchWorkspaceSyncedSummary();
      if (summary) setWorkspaceSyncedSummary(summary);

      if (result.failedPaths.length > 0) {
        setError(
          `Synced ${result.uploadedCount}/${assetsToSync.length} files (${formatStorageBytes(result.uploadedBytes)}). Failed: ${result.failedPaths.slice(0, 3).join(', ')}.`,
        );
      } else {
        const autoTrimNote =
          redundantFrameIds.size > 0
            ? ` (auto-skipped ${redundantFrameIds.size.toLocaleString()} redundant render frames)`
            : '';
        onNotify(
          `Synced ${result.uploadedCount} files (${formatStorageBytes(result.uploadedBytes)}) to workspace${autoTrimNote}.`,
        );
      }
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Unable to sync files to workspace.';
      if (/sign in with google/i.test(msg)) {
        setError(
          'Sign in with Google first (via Google Drive Importer tab) to authorize workspace sync.',
        );
      } else {
        setError(msg);
      }
    } finally {
      setWorkspaceSyncProgress(null);
    }
  };

  const handleDeleteClick = (file: DriveFileItem) => {
    if (!accessToken) return;
    onRequestConfirm({
      title: 'Delete file from Google Drive?',
      description: `This will permanently delete "${file.name}" from your Google Drive. This action cannot be undone.`,
      confirmLabel: 'Delete File',
      destructive: true,
      onConfirm: async () => {
        await deleteDriveFile(accessToken, file.id);
        setFiles((prev) => prev.filter((item) => item.id !== file.id));
        onNotify(`Deleted "${file.name}" from Google Drive.`);
      },
    });
  };

  const handleSavePresetClick = (e: React.FormEvent) => {
    e.preventDefault();
    if (!accessToken) return;
    const cleanName = presetFileName.trim();
    if (!cleanName) {
      setError('Enter a filename before saving to Google Drive.');
      return;
    }
    const finalName = cleanName.endsWith('.json')
      ? cleanName
      : `${cleanName}.json`;
    const existing = files.find(
      (f) =>
        f.category !== 'folder' &&
        f.name.toLowerCase() === finalName.toLowerCase(),
    );

    const payload = JSON.stringify(
      {
        format: 'viscousfx-preset-v1',
        exportedAt: new Date().toISOString(),
        params: currentParams,
      },
      null,
      2,
    );

    onRequestConfirm({
      title: existing
        ? 'Overwrite existing Google Drive file?'
        : 'Save shader preset to Google Drive?',
      description: existing
        ? `Replace the contents of "${existing.name}" in ${currentFolder.name} with your current ViscousFX shader settings?`
        : `Create "${finalName}" inside "${currentFolder.name}" in your Google Drive with your current ViscousFX shader parameters?`,
      confirmLabel: existing ? 'Overwrite File' : 'Save to Drive',
      destructive: Boolean(existing),
      onConfirm: async () => {
        await savePresetToDrive(accessToken, finalName, payload, {
          parentId: currentFolder.id,
          existingFileId: existing?.id,
        });
        onNotify(
          existing
            ? `Updated "${finalName}" in Google Drive.`
            : `Saved "${finalName}" to Google Drive.`,
        );
        await fetchFiles();
      },
    });
  };

  const getActiveTag = (asset: StoredAssetMeta): string | null => {
    const tags: string[] = [];
    if (asset.kind === 'model') {
      if (activeAssetIds.slot1ModelId === asset.id) tags.push('Slot 1');
      if (activeAssetIds.slot2ModelId === asset.id) tags.push('Slot 2');
    } else if (asset.kind === 'motion') {
      if (activeAssetIds.slot1VmdId === asset.id) tags.push('Slot 1');
      if (activeAssetIds.slot2VmdId === asset.id) tags.push('Slot 2');
    } else if (asset.kind === 'audio') {
      if (activeAssetIds.audioAssetId === asset.id) tags.push('Active');
    }
    return tags.length > 0 ? tags.join(' & ') : null;
  };

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-black/60"
      role="dialog"
      aria-modal="true"
      aria-labelledby="asset-studio-title"
    >
      <div className="flex h-full w-full max-w-xl flex-col border-l border-white/12 bg-[#14161a] shadow-2xl">
        {/* Drawer Header */}
        <div className="border-b border-white/10 px-6 py-4 space-y-3">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h2
                id="asset-studio-title"
                className="text-base font-semibold text-[#f3f4f6]"
              >
                Asset Studio
              </h2>
              <p className="mt-0.5 text-xs text-[#9ca3af]">
                {activeTab === 'library'
                  ? 'Persistent local browser storage — all imported folders & files kept as-is.'
                  : user
                    ? `Drive · ${user.displayName || user.email || 'Google User'}`
                    : 'Import entire folders as-is into local storage or download files directly.'}
              </p>
            </div>
            <div className="flex items-center gap-2">
              {activeTab === 'drive' && user && (
                <button
                  type="button"
                  onClick={onSignOut}
                  aria-label="Sign out of Google Drive"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#1f2228] px-2.5 py-1.5 text-xs font-medium text-[#d1d5db] hover:bg-[#2a2e37] hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                  Sign out
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                aria-label="Close Asset Studio drawer"
                className="rounded-lg p-1.5 text-[#9ca3af] hover:bg-white/5 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Top-level source switch: App Library vs Google Drive Importer */}
          <div
            role="tablist"
            aria-label="Asset Studio source"
            className="grid grid-cols-2 gap-1 rounded-lg bg-[#101216] p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'library'}
              onClick={() => {
                setError(null);
                onChangeTab('library');
              }}
              className={`inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                activeTab === 'library'
                  ? 'bg-[#262a33] text-white'
                  : 'text-[#9ca3af] hover:text-white'
              }`}
            >
              <HardDrive className="h-3.5 w-3.5" aria-hidden="true" />
              App Library ({libraryAssets.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'drive'}
              onClick={() => {
                setError(null);
                onChangeTab('drive');
              }}
              className={`inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                activeTab === 'drive'
                  ? 'bg-[#d97706] text-white'
                  : 'text-[#9ca3af] hover:text-white'
              }`}
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              Google Drive Importer
            </button>
          </div>
        </div>

        {/* APP LIBRARY TAB */}
        {activeTab === 'library' && (
          <>
            <div className="space-y-3 border-b border-white/10 px-6 py-4">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-mono text-[#9ca3af] tabular-nums truncate">
                  {libraryAssets.length}{' '}
                  {libraryAssets.length === 1 ? 'item' : 'items'} ·{' '}
                  {formatStorageBytes(libraryUsage.totalBytes)}
                  {libraryUsage.modelCount > 0
                    ? ` · ${libraryUsage.modelCount} mod`
                    : ''}
                  {libraryUsage.motionCount > 0
                    ? ` · ${libraryUsage.motionCount} mot`
                    : ''}
                  {libraryUsage.mediaCount > 0
                    ? ` · ${libraryUsage.mediaCount} media`
                    : ''}
                  {libraryUsage.fileCount > 0
                    ? ` · ${libraryUsage.fileCount} files`
                    : ''}
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  {libraryAssets.length > 0 && (
                    <button
                      type="button"
                      disabled={isWorkspaceSyncing || isTrimmingFrames}
                      onClick={() => void handleSyncLibraryToWorkspace()}
                      title="Upload saved files from browser storage into workspace so they can be indexed and inspected"
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#d97706] px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-[#b45309] whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                    >
                      <UploadCloud
                        className="h-3.5 w-3.5"
                        aria-hidden="true"
                      />
                      {isWorkspaceSyncing ? 'Syncing...' : 'Sync to Workspace'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onTriggerLocalImport}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#1f2228] px-2.5 py-1.5 text-xs font-medium text-[#e5e7eb] hover:bg-[#2a2e37] whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <FolderUp className="h-3.5 w-3.5" aria-hidden="true" />
                    Import Local
                  </button>
                </div>
              </div>

              {/* Render frame sequence trimmer banner (e.g. ~2,000 PNG frames) */}
              {renderSequences.length > 0 && (
                <div
                  data-testid="render-sequence-banner"
                  className="rounded-lg border border-[#d97706]/35 bg-[#d97706]/10 px-3.5 py-2.5 space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-[#fcd34d]">
                        {totalRenderFrameCount.toLocaleString()} render frames
                        detected ({formatStorageBytes(totalRenderFrameBytes)})
                      </p>
                      <p className="truncate font-mono text-[11px] text-[#d1d5db]">
                        {renderSequences[0].label}
                        {renderSequences.length > 1
                          ? ` (+${renderSequences.length - 1} more)`
                          : ''}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      disabled={isTrimmingFrames || isWorkspaceSyncing}
                      onClick={() => void handleTrimRenderSequences(12)}
                      className="inline-flex items-center gap-1 rounded-md bg-[#d97706] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#b45309] cursor-pointer disabled:opacity-50"
                    >
                      <Scissors className="h-3 w-3" aria-hidden="true" />
                      {isTrimmingFrames ? 'Trimming...' : 'Keep 12 Keyframes'}
                    </button>
                    <button
                      type="button"
                      disabled={isTrimmingFrames || isWorkspaceSyncing}
                      onClick={() => void handleTrimRenderSequences(0)}
                      className="rounded-md border border-white/15 bg-[#1f2228] px-2.5 py-1 text-xs font-medium text-[#e5e7eb] hover:bg-red-500/20 hover:text-red-200 cursor-pointer disabled:opacity-50"
                    >
                      Delete All Frames
                    </button>
                  </div>
                </div>
              )}

              {/* Live Workspace Sync progress or synced status */}
              {workspaceSyncProgress ? (
                <div
                  className="rounded-lg border border-[#d97706]/35 bg-[#d97706]/10 px-3.5 py-2.5 space-y-1.5"
                  role="status"
                  aria-live="polite"
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-[#fcd34d]">
                      Syncing to workspace · {workspaceSyncProgress.completed} /{' '}
                      {workspaceSyncProgress.total} (
                      {formatStorageBytes(workspaceSyncProgress.uploadedBytes)})
                    </span>
                    <span className="font-mono text-[11px] text-[#f3f4f6] tabular-nums">
                      {Math.round(
                        (workspaceSyncProgress.completed /
                          Math.max(1, workspaceSyncProgress.total)) *
                          100,
                      )}
                      %
                    </span>
                  </div>
                  <p className="truncate font-mono text-[11px] text-[#d1d5db]">
                    {workspaceSyncProgress.currentPath}
                  </p>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/40">
                    <div
                      className="h-full bg-[#d97706] transition-all duration-150"
                      style={{
                        width: `${Math.min(
                          100,
                          (workspaceSyncProgress.completed /
                            Math.max(1, workspaceSyncProgress.total)) *
                            100,
                        )}%`,
                      }}
                    />
                  </div>
                </div>
              ) : workspaceSyncedSummary &&
                workspaceSyncedSummary.fileCount > 0 ? (
                <p className="font-mono text-[11px] text-[#9ca3af]">
                  Workspace synced: {workspaceSyncedSummary.fileCount} files (
                  {formatStorageBytes(workspaceSyncedSummary.totalBytes)})
                </p>
              ) : null}

              {/* Search within saved local files & folders */}
              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#7b8290]"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  value={librarySearch}
                  onChange={(e) => setLibrarySearch(e.target.value)}
                  placeholder="Filter saved files by name, folder path, or extension..."
                  aria-label="Filter App Library files"
                  className="w-full rounded-lg border border-white/10 bg-[#101216] py-1.5 pl-9 pr-3 text-xs text-[#f3f4f6] placeholder:text-[#6b7280] focus:border-[#d97706] focus:outline-none"
                />
              </div>

              <div className="flex items-center gap-1 rounded-lg bg-[#101216] p-1">
                {LIBRARY_FILTER_TABS.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setLibraryFilter(tab.id)}
                    className={`flex-1 rounded-md px-2 py-1.5 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                      libraryFilter === tab.id
                        ? 'bg-[#262a33] text-white'
                        : 'text-[#9ca3af] hover:text-white'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto px-6 py-3">
              {error && (
                <div className="mb-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-200">
                  {error}
                </div>
              )}

              {filteredLibraryAssets.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-14 text-center space-y-4">
                  <div className="space-y-1.5 max-w-xs">
                    <p className="text-sm font-semibold text-[#f3f4f6]">
                      {libraryAssets.length === 0
                        ? 'Your App Library is empty'
                        : 'No saved files match this filter'}
                    </p>
                    <p className="text-xs leading-relaxed text-[#8b92a0]">
                      Import whole folders from Google Drive or any local files (
                      <span className="font-mono text-[#d1d5db]">.blend</span>,{' '}
                      <span className="font-mono text-[#d1d5db]">.py</span>,{' '}
                      <span className="font-mono text-[#d1d5db]">.md</span>,{' '}
                      <span className="font-mono text-[#d1d5db]">.mp4</span>,{' '}
                      <span className="font-mono text-[#d1d5db]">.pmx</span>,{' '}
                      <span className="font-mono text-[#d1d5db]">.vmd</span>,{' '}
                      <span className="font-mono text-[#d1d5db]">.zip</span>) —
                      everything is stored as-is in browser storage without dropping files.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => onChangeTab('drive')}
                      className="rounded-lg bg-[#d97706] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#b45309] cursor-pointer"
                    >
                      Open Google Drive Importer
                    </button>
                    <button
                      type="button"
                      onClick={onTriggerLocalImport}
                      className="rounded-lg border border-white/10 bg-[#1f2228] px-3.5 py-2 text-xs font-medium text-[#e5e7eb] hover:bg-[#2a2e37] cursor-pointer"
                    >
                      Upload Local File
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <ul
                    className="divide-y divide-white/8"
                    data-testid="app-library-list"
                  >
                    {visibleLibraryAssets.map((asset) => {
                    const isBusy = busyLibraryId === asset.id;
                    const activeTag = getActiveTag(asset);
                    const isTextFile =
                      asset.kind === 'file' &&
                      isInspectableTextAsset(asset.name, asset.mimeType);

                    return (
                      <li
                        key={asset.id}
                        className="flex items-center justify-between gap-3 py-3"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#1d2027] text-[#a1a7b3]">
                            {asset.kind === 'model' ? (
                              <Box className="h-4 w-4 text-[#e5e7eb]" />
                            ) : asset.kind === 'motion' ? (
                              <Film className="h-4 w-4 text-[#f59e0b]" />
                            ) : asset.kind === 'audio' ? (
                              <Music className="h-4 w-4 text-[#f59e0b]" />
                            ) : asset.kind === 'video' ? (
                              <Video className="h-4 w-4 text-[#f59e0b]" />
                            ) : asset.kind === 'image' ? (
                              <ImageIcon className="h-4 w-4 text-[#d1d5db]" />
                            ) : isTextFile ? (
                              <FileCode2 className="h-4 w-4 text-[#d1d5db]" />
                            ) : (
                              <File className="h-4 w-4 text-[#a1a7b3]" />
                            )}
                          </div>
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <p
                                className="truncate text-sm font-medium text-[#f3f4f6]"
                                title={asset.relativePath || asset.name}
                              >
                                {asset.name}
                              </p>
                              {activeTag && (
                                <span className="shrink-0 text-[10px] font-semibold uppercase tracking-wide text-[#f59e0b]">
                                  {activeTag}
                                </span>
                              )}
                            </div>
                            <p
                              className="text-xs text-[#8b92a0] font-mono tabular-nums truncate"
                              title={asset.relativePath || asset.sourceLabel}
                            >
                              {asset.format.toUpperCase()}
                              {asset.kind === 'model' &&
                              typeof asset.textureCount === 'number'
                                ? ` · ${asset.textureCount} tex`
                                : ''}
                              {' · '}
                              {formatStorageBytes(asset.sizeBytes)}
                              {asset.relativePath
                                ? ` · ${asset.relativePath}`
                                : ` · ${asset.source === 'drive' ? 'Drive' : 'Local'}${
                                    asset.sourceLabel
                                      ? ` (${asset.sourceLabel})`
                                      : ''
                                  }`}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {asset.kind === 'model' || asset.kind === 'motion' ? (
                            <>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleApplySaved(asset, 1)}
                                title="Load onto Character Slot 1"
                                className="rounded-lg border border-white/10 bg-[#1f2228] px-2.5 py-1.5 text-xs font-medium text-[#e5e7eb] hover:bg-[#2a2e37] whitespace-nowrap cursor-pointer disabled:opacity-50"
                              >
                                {isBusy ? '...' : 'S1'}
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleApplySaved(asset, 2)}
                                title="Load onto Character Slot 2"
                                className="rounded-lg border border-white/10 bg-[#1f2228] px-2.5 py-1.5 text-xs font-medium text-[#e5e7eb] hover:bg-[#2a2e37] whitespace-nowrap cursor-pointer disabled:opacity-50"
                              >
                                S2
                              </button>
                            </>
                          ) : asset.kind === 'audio' ? (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleApplySaved(asset)}
                              className="rounded-lg border border-white/10 bg-[#1f2228] px-2.5 py-1.5 text-xs font-medium text-[#e5e7eb] hover:bg-[#2a2e37] whitespace-nowrap cursor-pointer disabled:opacity-50"
                            >
                              {isBusy ? '...' : 'Load Song'}
                            </button>
                          ) : asset.kind === 'video' ? (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleApplySaved(asset)}
                              className="rounded-lg border border-white/10 bg-[#1f2228] px-2.5 py-1.5 text-xs font-medium text-[#e5e7eb] hover:bg-[#2a2e37] whitespace-nowrap cursor-pointer disabled:opacity-50"
                            >
                              {isBusy ? '...' : 'Watch'}
                            </button>
                          ) : asset.kind === 'image' ? (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleApplySaved(asset)}
                              className="rounded-lg border border-white/10 bg-[#1f2228] px-2.5 py-1.5 text-xs font-medium text-[#e5e7eb] hover:bg-[#2a2e37] whitespace-nowrap cursor-pointer disabled:opacity-50"
                            >
                              {isBusy ? '...' : 'Pin Ref'}
                            </button>
                          ) : isTextFile ? (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleApplySaved(asset)}
                              className="rounded-lg border border-white/10 bg-[#1f2228] px-2.5 py-1.5 text-xs font-medium text-[#e5e7eb] hover:bg-[#2a2e37] whitespace-nowrap cursor-pointer disabled:opacity-50"
                            >
                              {isBusy ? '...' : 'View'}
                            </button>
                          ) : null}

                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleDownloadSaved(asset)}
                            title="Download file to device"
                            aria-label={`Download ${asset.name} to device`}
                            className="rounded-lg border border-white/10 bg-[#1f2228] p-1.5 text-[#b4bac6] hover:bg-[#2a2e37] hover:text-white cursor-pointer disabled:opacity-50"
                          >
                            <Download className="h-3.5 w-3.5" />
                          </button>

                          <button
                            type="button"
                            onClick={() => void onDeleteLibraryAsset(asset)}
                            aria-label={`Remove ${asset.name} from App Library`}
                            className="rounded-lg p-1.5 text-[#8b92a0] hover:bg-red-500/15 hover:text-red-400 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </li>
                    );
                  })}
                  </ul>
                  {filteredLibraryAssets.length > visibleLibraryCount && (
                    <div className="py-3 text-center">
                      <button
                        type="button"
                        onClick={() =>
                          setVisibleLibraryCount((prev) => prev + 120)
                        }
                        className="rounded-lg border border-white/10 bg-[#1f2228] px-3.5 py-1.5 text-xs font-medium text-[#e5e7eb] hover:bg-[#2a2e37] cursor-pointer"
                      >
                        Show more (
                        {(
                          filteredLibraryAssets.length - visibleLibraryCount
                        ).toLocaleString()}{' '}
                        remaining)
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          </>
        )}

        {/* GOOGLE DRIVE IMPORTER TAB */}
        {activeTab === 'drive' && !accessToken && (
          <div className="flex flex-1 flex-col items-center justify-center px-8 py-12 text-center">
            <div className="max-w-sm space-y-5">
              <div className="space-y-2">
                <h3 className="text-lg font-semibold text-[#f3f4f6]">
                  Connect Google Drive Importer
                </h3>
                <p className="text-sm leading-relaxed text-[#a1a7b3]">
                  Mass-import entire folders as-is into local App Storage
                  (including <span className="font-mono text-xs text-[#e5e7eb]">.blend</span>,{' '}
                  <span className="font-mono text-xs text-[#e5e7eb]">.py</span>,{' '}
                  <span className="font-mono text-xs text-[#e5e7eb]">.md</span>,{' '}
                  <span className="font-mono text-xs text-[#e5e7eb]">.mp4</span>,{' '}
                  <span className="font-mono text-xs text-[#e5e7eb]">.pmx</span>,{' '}
                  <span className="font-mono text-xs text-[#e5e7eb]">.vmd</span>, and{' '}
                  <span className="font-mono text-xs text-[#e5e7eb]">.zip</span>)
                  or download any file directly to your device.
                </p>
              </div>

              {authError && (
                <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-left text-xs text-red-200">
                  {authError}
                </div>
              )}

              <div className="pt-2">
                <button
                  type="button"
                  onClick={onSignIn}
                  disabled={isSigningIn}
                  className="gsi-material-button"
                >
                  <div className="gsi-material-button-state" />
                  <div className="gsi-material-button-content-wrapper">
                    <div className="gsi-material-button-icon">
                      <svg
                        version="1.1"
                        xmlns="http://www.w3.org/2000/svg"
                        viewBox="0 0 48 48"
                        style={{ display: 'block' }}
                        aria-hidden="true"
                      >
                        <path
                          fill="#EA4335"
                          d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                        />
                        <path
                          fill="#4285F4"
                          d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                        />
                        <path
                          fill="#FBBC05"
                          d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                        />
                        <path
                          fill="#34A853"
                          d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                        />
                        <path fill="none" d="M0 0h48v48H0z" />
                      </svg>
                    </div>
                    <span className="gsi-material-button-contents">
                      {isSigningIn ? 'Signing in...' : 'Sign in with Google'}
                    </span>
                  </div>
                </button>
              </div>

              <p className="text-xs text-[#7b8290]">
                Access tokens stay strictly in browser memory. Saved folders and files persist locally in App Library—no character slot required until you load a model or motion onto the stage.
              </p>
            </div>
          </div>
        )}

        {activeTab === 'drive' && accessToken && (
          <>
            {/* Search & Filter Controls */}
            <div className="space-y-3 border-b border-white/10 px-6 py-4">
              <form onSubmit={handleSearchSubmit} className="flex gap-2">
                <div className="relative flex-1">
                  <Search
                    className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#7b8290]"
                    aria-hidden="true"
                  />
                  <input
                    type="text"
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                    placeholder="Search Drive folders or files..."
                    aria-label="Search Google Drive files"
                    className="w-full rounded-lg border border-white/10 bg-[#101216] py-2 pl-9 pr-3 text-xs text-[#f3f4f6] placeholder:text-[#6b7280] focus:border-[#d97706] focus:outline-none"
                  />
                </div>
                <button
                  type="submit"
                  className="rounded-lg border border-white/10 bg-[#1f2228] px-3 py-2 text-xs font-medium text-[#e5e7eb] hover:bg-[#2a2e37] whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Search
                </button>
                <button
                  type="button"
                  onClick={() => void fetchFiles()}
                  aria-label="Refresh Drive file list"
                  className="rounded-lg border border-white/10 bg-[#1f2228] p-2 text-[#d1d5db] hover:bg-[#2a2e37] hover:text-white cursor-pointer"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
                  />
                </button>
              </form>

              <div className="flex flex-wrap items-center gap-1 rounded-lg bg-[#101216] p-1">
                {DRIVE_CATEGORY_TABS.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setCategory(tab.id)}
                    className={`flex-1 rounded-md px-2 py-1.5 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                      category === tab.id
                        ? 'bg-[#262a33] text-white'
                        : 'text-[#9ca3af] hover:text-white'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {/* Breadcrumbs + Save This Folder button when inside any folder */}
              <div className="flex items-center justify-between gap-2">
                <nav
                  aria-label="Folder navigation"
                  className="flex min-w-0 flex-wrap items-center gap-1 text-xs text-[#9ca3af]"
                >
                  {breadcrumbs.map((crumb, idx) => (
                    <span
                      key={crumb.id}
                      className="inline-flex items-center gap-1"
                    >
                      {idx > 0 && (
                        <ChevronRight
                          className="h-3 w-3 text-[#6b7280]"
                          aria-hidden="true"
                        />
                      )}
                      <button
                        type="button"
                        onClick={() => handleNavigateBreadcrumb(idx)}
                        className={`hover:text-white cursor-pointer ${
                          idx === breadcrumbs.length - 1
                            ? 'font-medium text-[#f3f4f6]'
                            : ''
                        }`}
                      >
                        {crumb.name}
                      </button>
                    </span>
                  ))}
                  {appliedSearch && (
                    <span className="ml-1 text-[#f59e0b]">
                      · Search: &ldquo;{appliedSearch}&rdquo;
                    </span>
                  )}
                </nav>

                {currentFolder.id !== 'root' && (
                  <button
                    type="button"
                    disabled={isFolderImporting}
                    onClick={() =>
                      void handleSaveDriveFolder(
                        currentFolder.id,
                        currentFolder.name,
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#d97706] px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-[#b45309] whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                  >
                    <FolderDown className="h-3.5 w-3.5" aria-hidden="true" />
                    Save This Folder
                  </button>
                )}
              </div>

              {/* Live recursive folder import progress bar */}
              {folderImportProgress && (
                <div
                  className="rounded-lg border border-[#d97706]/35 bg-[#d97706]/10 px-3.5 py-2.5 space-y-1.5"
                  role="status"
                  aria-live="polite"
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-[#fcd34d]">
                      {folderImportProgress.phase === 'scanning'
                        ? `Scanning folders (${folderImportProgress.scannedFolders}) · ${folderImportProgress.discoveredFiles} files found`
                        : `Saving folder as-is · ${folderImportProgress.completedFiles} / ${folderImportProgress.totalFiles}`}
                    </span>
                    {folderImportProgress.phase === 'downloading' &&
                      folderImportProgress.totalFiles > 0 && (
                        <span className="font-mono text-[11px] text-[#f3f4f6] tabular-nums">
                          {Math.round(
                            (folderImportProgress.completedFiles /
                              folderImportProgress.totalFiles) *
                              100,
                          )}
                          %
                        </span>
                      )}
                  </div>
                  <p className="truncate font-mono text-[11px] text-[#d1d5db]">
                    {folderImportProgress.currentName}
                  </p>
                  {folderImportProgress.phase === 'downloading' &&
                    folderImportProgress.totalFiles > 0 && (
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/40">
                        <div
                          className="h-full bg-[#d97706] transition-all duration-150"
                          style={{
                            width: `${Math.min(
                              100,
                              (folderImportProgress.completedFiles /
                                folderImportProgress.totalFiles) *
                                100,
                            )}%`,
                          }}
                        />
                      </div>
                    )}
                </div>
              )}
            </div>

            {/* File list */}
            <div className="flex-1 overflow-y-auto px-6 py-3">
              {error && (
                <div className="mb-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-xs text-red-200">
                  {error}
                </div>
              )}

              {loading ? (
                <div className="space-y-2 py-4">
                  {[0, 1, 2, 3, 4].map((row) => (
                    <div
                      key={row}
                      className="h-12 rounded-lg bg-[#1b1e24] animate-pulse"
                    />
                  ))}
                </div>
              ) : files.length === 0 ? (
                <div className="py-12 text-center">
                  <p className="text-sm font-medium text-[#d1d5db]">
                    No matching files found
                  </p>
                  <p className="mt-1 text-xs text-[#8b92a0]">
                    Try switching the category filter or clearing your search query.
                  </p>
                </div>
              ) : (
                <ul className="divide-y divide-white/8">
                  {files.map((file) => {
                    const isFolder = file.category === 'folder';
                    const isBusy = busyFileId === file.id;
                    const isSaved = savedDriveIds.has(file.id);
                    const isZip =
                      file.category === 'pack' ||
                      file.name.toLowerCase().endsWith('.zip');
                    const canQuickPreview =
                      file.category === 'video' ||
                      file.category === 'image' ||
                      file.category === 'shader' ||
                      isInspectableTextAsset(file.name, file.mimeType);

                    return (
                      <li
                        key={file.id}
                        className="flex items-center justify-between gap-3 py-3"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#1d2027] text-[#a1a7b3]">
                            {isFolder ? (
                              <Folder className="h-4 w-4 text-[#f59e0b]" />
                            ) : isZip ? (
                              <Package className="h-4 w-4 text-[#f59e0b]" />
                            ) : file.category === 'video' ? (
                              <Video className="h-4 w-4 text-[#f59e0b]" />
                            ) : file.category === 'image' ? (
                              <ImageIcon className="h-4 w-4" />
                            ) : file.category === 'model3d' ? (
                              <Box className="h-4 w-4" />
                            ) : file.category === 'motion' ? (
                              <Film className="h-4 w-4 text-[#f59e0b]" />
                            ) : file.category === 'audio' ? (
                              <Music className="h-4 w-4 text-[#f59e0b]" />
                            ) : file.category === 'shader' ? (
                              <FileCode2 className="h-4 w-4" />
                            ) : (
                              <FileText className="h-4 w-4" />
                            )}
                          </div>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <p
                                className="truncate text-sm font-medium text-[#f3f4f6]"
                                title={file.name}
                              >
                                {file.name}
                              </p>
                              {isSaved && (
                                <span
                                  className="inline-flex items-center gap-0.5 shrink-0 text-[10px] font-semibold uppercase tracking-wide text-[#f59e0b]"
                                  title="Saved in App Library"
                                >
                                  <Check className="h-3 w-3" aria-hidden="true" />
                                  Saved
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-[#8b92a0] font-mono tabular-nums">
                              {isFolder
                                ? 'Folder · recursive import supported'
                                : `${
                                    isZip ? 'ZIP · ' : ''
                                  }${formatFileSize(file.size)} · ${
                                    file.modifiedTime
                                      ? new Date(
                                          file.modifiedTime,
                                        ).toLocaleDateString()
                                      : 'Drive file'
                                  }`}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {isFolder ? (
                            <>
                              <button
                                type="button"
                                disabled={isFolderImporting}
                                onClick={() =>
                                  void handleSaveDriveFolder(file.id, file.name)
                                }
                                title="Import entire folder & subfolders as-is into local App Library"
                                className="inline-flex items-center gap-1 rounded-lg bg-[#d97706] px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-[#b45309] whitespace-nowrap cursor-pointer disabled:opacity-50"
                              >
                                <FolderDown
                                  className="h-3.5 w-3.5"
                                  aria-hidden="true"
                                />
                                {isBusy ? 'Saving...' : 'Save Folder'}
                              </button>
                              <button
                                type="button"
                                disabled={isFolderImporting}
                                onClick={() => handleOpenFolder(file)}
                                className="rounded-lg border border-white/10 bg-[#1f2228] px-2.5 py-1.5 text-xs font-medium text-[#e5e7eb] hover:bg-[#2a2e37] whitespace-nowrap cursor-pointer disabled:opacity-50"
                              >
                                Open
                              </button>
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                disabled={isBusy || isFolderImporting}
                                onClick={() =>
                                  void handleSaveDriveFileToLibrary(file)
                                }
                                title="Save file as-is into local App Library"
                                className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#1f2228] px-2.5 py-1.5 text-xs font-medium text-[#e5e7eb] hover:bg-[#2a2e37] whitespace-nowrap cursor-pointer disabled:opacity-50"
                              >
                                <Save className="h-3 w-3" aria-hidden="true" />
                                {isBusy ? 'Saving...' : 'Save'}
                              </button>

                              {isZip && (
                                <button
                                  type="button"
                                  disabled={isBusy || isFolderImporting}
                                  onClick={() =>
                                    void handleUnpackDriveZip(file)
                                  }
                                  title="Unpack MMD models, VMD motions, and songs into App Library"
                                  className="rounded-lg border border-white/10 bg-[#1f2228] px-2.5 py-1.5 text-xs font-medium text-[#fcd34d] hover:bg-[#2a2e37] whitespace-nowrap cursor-pointer disabled:opacity-50"
                                >
                                  Unpack
                                </button>
                              )}

                              {canQuickPreview && (
                                <button
                                  type="button"
                                  disabled={isBusy || isFolderImporting}
                                  onClick={() =>
                                    void handleQuickPreviewDriveFile(file)
                                  }
                                  title={
                                    file.category === 'video'
                                      ? 'Open in Reference Video Player'
                                      : file.category === 'image'
                                        ? 'Pin reference image'
                                        : 'Inspect text / code'
                                  }
                                  aria-label={`Preview ${file.name}`}
                                  className="rounded-lg border border-white/10 bg-[#1f2228] p-1.5 text-[#b4bac6] hover:bg-[#2a2e37] hover:text-white cursor-pointer disabled:opacity-50"
                                >
                                  <Eye className="h-3.5 w-3.5" />
                                </button>
                              )}

                              <button
                                type="button"
                                disabled={isBusy || isFolderImporting}
                                onClick={() =>
                                  void handleDownloadDriveFile(file)
                                }
                                title="Download file directly to your device"
                                aria-label={`Download ${file.name} to device`}
                                className="rounded-lg border border-white/10 bg-[#1f2228] p-1.5 text-[#b4bac6] hover:bg-[#2a2e37] hover:text-white cursor-pointer disabled:opacity-50"
                              >
                                <Download className="h-3.5 w-3.5" />
                              </button>

                              <button
                                type="button"
                                disabled={isFolderImporting}
                                onClick={() => handleDeleteClick(file)}
                                aria-label={`Delete ${file.name} from Google Drive`}
                                className="rounded-lg p-1.5 text-[#8b92a0] hover:bg-red-500/15 hover:text-red-400 cursor-pointer disabled:opacity-50"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            {/* Save Current Shader Preset to Drive */}
            <form
              onSubmit={handleSavePresetClick}
              className="border-t border-white/10 bg-[#111214] px-6 py-4 space-y-2.5"
            >
              <label
                htmlFor="drive-preset-filename"
                className="block text-xs font-medium text-[#b4bac6]"
              >
                Save current shader preset to &ldquo;{currentFolder.name}&rdquo;
              </label>
              <div className="flex gap-2">
                <input
                  id="drive-preset-filename"
                  type="text"
                  value={presetFileName}
                  onChange={(e) => setPresetFileName(e.target.value)}
                  className="flex-1 rounded-lg border border-white/10 bg-[#17191d] px-3 py-2 font-mono text-xs text-[#f3f4f6] focus:border-[#d97706] focus:outline-none"
                />
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#d97706] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#b45309] whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <HardDriveUpload className="h-3.5 w-3.5" />
                  Save Preset
                </button>
              </div>
            </form>
          </>
        )}
      </div>
    </div>
  );
}
