import { useCallback, useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import { BottomControlDock } from './components/BottomControlDock';
import { ConfirmDialog } from './components/ConfirmDialog';
import {
  DriveDrawer,
  type ActiveStageAssetIds,
} from './components/DriveDrawer';
import { MudViewport } from './components/MudViewport';
import { ReferenceBoard } from './components/ReferenceBoard';
import { ShaderExportModal } from './components/ShaderExportModal';
import { TopBar } from './components/TopBar';
import {
  classifyStoredAssetKind,
  computeStoredRecordSize,
  deleteStoredAsset,
  getStoredAsset,
  hydrateTextureUrlMap,
  isInspectableTextAsset,
  listStoredAssets,
  loadStageAssignment,
  makeStoredAssetId,
  saveStageAssignment,
  saveStoredAsset,
  triggerBrowserDownload,
} from './services/assetLibrary';
import { googleSignIn, initAuth, logout } from './services/googleAuth';
import { MmdAudioMuxController } from './services/mmdAudioMux';
import { unpackAssetZip } from './three/mmdBuilder';
import type {
  AssetDrawerContext,
  AssetDrawerTab,
  AudioTrackPayload,
  CameraPreset,
  CharacterSlot,
  ConfirmDialogState,
  CustomModelPayload,
  DriveAssetCategory,
  InspectedNote,
  LibraryFilterCategory,
  MaterialArchetype,
  MotionPlaybackTelemetry,
  MudShaderParams,
  PinnedReference,
  SimulationState,
  StoredAssetMeta,
  StoredAssetRecord,
  VmdMotionPayload,
} from './types/shader';
import { MATERIAL_PRESETS } from './utils/coatingMath';

function revokeTextureMap(urls?: Map<string, string>) {
  if (!urls) return;
  const seen = new Set<string>();
  for (const url of urls.values()) {
    if (url.startsWith('blob:') && !seen.has(url)) {
      seen.add(url);
      URL.revokeObjectURL(url);
    }
  }
}

export default function App() {
  const [params, setParams] = useState<MudShaderParams>(
    MATERIAL_PRESETS['chocolate-glaze'],
  );
  const [simState, setSimState] = useState<SimulationState>({
    isPlaying: true,
    dunkCycleSpeed: 1.0,
    subject: 'mannequin',
    debugPass: 'final',
    cameraPreset: 'hero',
    customMeshName: null,
    customModelFormat: null,
    vmdMotionName: null,
    secondaryEnabled: false,
    secondaryMeshName: null,
    secondaryModelFormat: null,
    secondaryVmdName: null,
    characterSpacing: 0.72,
    audioTrackName: null,
    audioMuted: false,
    audioVolume: 0.85,
    audioOffsetSec: 0,
    isRecording: false,
  });

  const [coveragePct, setCoveragePct] = useState(14);
  const [wetnessPct, setWetnessPct] = useState(84);
  const [motionTelemetry, setMotionTelemetry] =
    useState<MotionPlaybackTelemetry>({
      currentTime: 0,
      duration: 0,
      hasVmd: false,
      hasAudio: false,
    });
  const [dockCollapsed, setDockCollapsed] = useState(false);

  // Persistent App Library state
  const [libraryAssets, setLibraryAssets] = useState<StoredAssetMeta[]>([]);
  const [activeAssetIds, setActiveAssetIds] = useState<ActiveStageAssetIds>({
    slot1ModelId: null,
    slot1VmdId: null,
    slot2ModelId: null,
    slot2VmdId: null,
    audioAssetId: null,
  });
  const storageHydratedRef = useRef(false);

  // Imperative viewport triggers & dual-slot MMD payloads
  const [resetCoatTrigger, setResetCoatTrigger] = useState(0);
  const [cameraTrigger, setCameraTrigger] = useState(0);
  const [activeSlot, setActiveSlot] = useState<CharacterSlot>(1);

  const [customModel, setCustomModel] = useState<CustomModelPayload | null>(
    null,
  );
  const [vmdMotion, setVmdMotion] = useState<VmdMotionPayload | null>(null);
  const [secondaryModel, setSecondaryModel] =
    useState<CustomModelPayload | null>(null);
  const [secondaryVmdMotion, setSecondaryVmdMotion] =
    useState<VmdMotionPayload | null>(null);
  const [audioTrack, setAudioTrack] = useState<AudioTrackPayload | null>(null);
  const [vmdSeekRequest, setVmdSeekRequest] = useState<{
    time: number;
    seq: number;
  } | null>(null);

  // Asset Studio drawer, modals, and transient status banner
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<AssetDrawerTab>('library');
  const [drawerDriveCategory, setDrawerDriveCategory] =
    useState<DriveAssetCategory>('all');
  const [drawerLibraryFilter, setDrawerLibraryFilter] =
    useState<LibraryFilterCategory>('all');
  const [exportOpen, setExportOpen] = useState(false);
  const [pinnedRef, setPinnedRef] = useState<PinnedReference | null>(null);
  const [inspectedNote, setInspectedNote] = useState<InspectedNote | null>(null);
  const [confirmDialog, setConfirmDialog] =
    useState<ConfirmDialogState | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Google Drive Auth state (strictly in-memory access token)
  const [driveUser, setDriveUser] = useState<User | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const vmdInputRef = useRef<HTMLInputElement | null>(null);
  const audioInputRef = useRef<HTMLInputElement | null>(null);
  const uploadSlotRef = useRef<CharacterSlot>(1);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioMuxRef = useRef<MmdAudioMuxController | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const payloadSeqRef = useRef(1);

  const showNotice = useCallback((message: string) => {
    setToastMessage(message);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null);
    }, 4200);
  }, []);

  const handleLoadModel = useCallback(
    (
      slot: CharacterSlot,
      payload: Omit<CustomModelPayload, 'id'>,
      assetId: string | null = null,
    ) => {
      const id = payloadSeqRef.current++;
      if (slot === 2) {
        setSecondaryModel({ ...payload, id });
        setSimState((prev) => ({
          ...prev,
          secondaryEnabled: true,
          secondaryMeshName: payload.name,
          secondaryModelFormat: payload.format,
        }));
        setActiveAssetIds((prev) => ({ ...prev, slot2ModelId: assetId }));
      } else {
        setCustomModel({ ...payload, id });
        setSimState((prev) => ({
          ...prev,
          subject: 'custom',
          customMeshName: payload.name,
          customModelFormat: payload.format,
        }));
        setActiveAssetIds((prev) => ({ ...prev, slot1ModelId: assetId }));
      }
    },
    [],
  );

  const handleLoadMotion = useCallback(
    (
      slot: CharacterSlot,
      payload: Omit<VmdMotionPayload, 'id'>,
      assetId: string | null = null,
    ) => {
      const id = payloadSeqRef.current++;
      if (slot === 2) {
        setSecondaryVmdMotion({ ...payload, id });
        setSimState((prev) => ({
          ...prev,
          secondaryEnabled: true,
          secondaryVmdName: payload.name,
          isPlaying: true,
        }));
        setActiveAssetIds((prev) => ({ ...prev, slot2VmdId: assetId }));
      } else {
        setVmdMotion({ ...payload, id });
        setSimState((prev) => ({
          ...prev,
          vmdMotionName: payload.name,
          isPlaying: true,
        }));
        setActiveAssetIds((prev) => ({ ...prev, slot1VmdId: assetId }));
      }
      audioMuxRef.current?.seekToMotionTime(0, simState.audioOffsetSec);
    },
    [simState.audioOffsetSec],
  );

  const handleLoadAudio = useCallback(
    (
      payload: Omit<AudioTrackPayload, 'id'>,
      assetId: string | null = null,
      autoPlay = true,
    ) => {
      const id = payloadSeqRef.current++;
      const ctrl = audioMuxRef.current;
      if (ctrl) {
        ctrl.loadTrack(payload.url, payload.name);
        ctrl.setSettings({
          volume: simState.audioVolume,
          muted: simState.audioMuted,
          playbackRate: simState.dunkCycleSpeed,
        });
        if (autoPlay && simState.isPlaying) {
          void ctrl.play();
        }
      }
      setAudioTrack({ ...payload, id });
      setSimState((prev) => ({
        ...prev,
        audioTrackName: payload.name,
      }));
      setActiveAssetIds((prev) => ({ ...prev, audioAssetId: assetId }));
      setMotionTelemetry((prev) => ({ ...prev, hasAudio: true }));
    },
    [
      simState.audioMuted,
      simState.audioVolume,
      simState.dunkCycleSpeed,
      simState.isPlaying,
    ],
  );

  const applyStoredRecord = useCallback(
    (
      record: StoredAssetRecord,
      slot: CharacterSlot = 1,
      options: { autoPlayAudio?: boolean } = {},
    ) => {
      if (record.kind === 'model') {
        const format = record.format === 'glb' ? 'glb' : 'pmx';
        const textureUrls =
          format === 'pmx' ? hydrateTextureUrlMap(record.textures) : undefined;
        handleLoadModel(
          slot,
          {
            name: record.name,
            format,
            buffer: record.buffer.slice(0),
            textureUrls,
          },
          record.id,
        );
      } else if (record.kind === 'motion') {
        handleLoadMotion(
          slot,
          {
            name: record.name,
            buffer: record.buffer.slice(0),
          },
          record.id,
        );
      } else if (record.kind === 'audio') {
        const blob = new Blob([record.buffer], {
          type: record.mimeType || 'audio/mpeg',
        });
        const url = URL.createObjectURL(blob);
        handleLoadAudio(
          { name: record.name, url },
          record.id,
          options.autoPlayAudio ?? true,
        );
      } else if (record.kind === 'video') {
        const blob = new Blob([record.buffer], {
          type: record.mimeType || 'video/mp4',
        });
        const url = URL.createObjectURL(blob);
        setPinnedRef({
          id: record.id,
          name: record.name,
          url,
          mediaType: 'video',
          source: record.source,
        });
      } else if (record.kind === 'image') {
        const blob = new Blob([record.buffer], {
          type: record.mimeType || 'image/png',
        });
        const url = URL.createObjectURL(blob);
        setPinnedRef({
          id: record.id,
          name: record.name,
          url,
          mediaType: 'image',
          source: record.source,
        });
      } else if (isInspectableTextAsset(record.name, record.mimeType)) {
        const content = new TextDecoder().decode(record.buffer);
        setInspectedNote({
          id: record.id,
          name: record.name,
          content,
          source: record.source,
        });
      } else {
        triggerBrowserDownload(
          record.buffer,
          record.name,
          record.mimeType || 'application/octet-stream',
        );
      }
    },
    [handleLoadAudio, handleLoadModel, handleLoadMotion],
  );

  const refreshLibraryList = useCallback(async () => {
    try {
      const metas = await listStoredAssets();
      setLibraryAssets(metas);
      return metas;
    } catch {
      return [];
    }
  }, []);

  // Initialize Firebase Auth listener, AudioMux controller, and hydrate persistent App Storage
  useEffect(() => {
    const controller = new MmdAudioMuxController();
    audioMuxRef.current = controller;

    const unsubscribe = initAuth(
      (user, token) => {
        setDriveUser(user);
        setAccessToken(token);
      },
      () => {
        setDriveUser(null);
        setAccessToken(null);
      },
    );

    let cancelled = false;
    const hydrateFromStorage = async () => {
      try {
        const [metas, assignment] = await Promise.all([
          listStoredAssets(),
          loadStageAssignment(),
        ]);
        if (cancelled) return;
        setLibraryAssets(metas);

        if (assignment) {
          setSimState((prev) => ({
            ...prev,
            secondaryEnabled: assignment.slot2Enabled,
            characterSpacing: assignment.characterSpacing,
            audioOffsetSec: assignment.audioOffsetSec,
          }));

          const [s1Model, s1Vmd, s2Model, s2Vmd, audRec] = await Promise.all([
            assignment.slot1ModelId
              ? getStoredAsset(assignment.slot1ModelId)
              : Promise.resolve(null),
            assignment.slot1VmdId
              ? getStoredAsset(assignment.slot1VmdId)
              : Promise.resolve(null),
            assignment.slot2ModelId
              ? getStoredAsset(assignment.slot2ModelId)
              : Promise.resolve(null),
            assignment.slot2VmdId
              ? getStoredAsset(assignment.slot2VmdId)
              : Promise.resolve(null),
            assignment.audioAssetId
              ? getStoredAsset(assignment.audioAssetId)
              : Promise.resolve(null),
          ]);
          if (cancelled) return;

          const restoredParts: string[] = [];
          if (s1Model) {
            applyStoredRecord(s1Model, 1);
            restoredParts.push(s1Model.name);
          }
          if (s1Vmd) {
            applyStoredRecord(s1Vmd, 1);
            restoredParts.push(s1Vmd.name);
          }
          if (s2Model) {
            applyStoredRecord(s2Model, 2);
            restoredParts.push(`S2: ${s2Model.name}`);
          }
          if (s2Vmd) {
            applyStoredRecord(s2Vmd, 2);
          }
          if (audRec) {
            applyStoredRecord(audRec, 1, { autoPlayAudio: false });
            restoredParts.push(audRec.name);
          }
          if (restoredParts.length > 0) {
            showNotice(`Restored saved stage: ${restoredParts.join(' · ')}`);
          }
        }
      } catch {
        // Ignore IndexedDB unavailability cleanly
      } finally {
        storageHydratedRef.current = true;
      }
    };

    void hydrateFromStorage();

    return () => {
      cancelled = true;
      unsubscribe();
      controller.dispose();
      audioMuxRef.current = null;
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Persist active stage assignments whenever slots, song, or spacing change
  useEffect(() => {
    if (!storageHydratedRef.current) return;
    void saveStageAssignment({
      slot1ModelId:
        simState.subject === 'custom' ? activeAssetIds.slot1ModelId : null,
      slot1VmdId: activeAssetIds.slot1VmdId,
      slot2Enabled: simState.secondaryEnabled,
      slot2ModelId: activeAssetIds.slot2ModelId,
      slot2VmdId: activeAssetIds.slot2VmdId,
      audioAssetId: activeAssetIds.audioAssetId,
      characterSpacing: simState.characterSpacing,
      audioOffsetSec: simState.audioOffsetSec,
    });
  }, [
    activeAssetIds,
    simState.subject,
    simState.secondaryEnabled,
    simState.characterSpacing,
    simState.audioOffsetSec,
  ]);

  // Sync audio playback rate, volume, mute, and play/pause state with MMD suite
  useEffect(() => {
    const ctrl = audioMuxRef.current;
    if (!ctrl || !audioTrack) return;
    ctrl.setSettings({
      volume: simState.audioVolume,
      muted: simState.audioMuted,
      playbackRate: simState.dunkCycleSpeed,
    });
    if (simState.isPlaying) {
      void ctrl.play();
    } else {
      ctrl.pause();
    }
  }, [
    audioTrack,
    simState.isPlaying,
    simState.audioMuted,
    simState.audioVolume,
    simState.dunkCycleSpeed,
  ]);

  // Poll audio timeline when a song is loaded
  useEffect(() => {
    if (!audioTrack) return;
    const timer = window.setInterval(() => {
      const ctrl = audioMuxRef.current;
      if (!ctrl) return;
      const audioDur = ctrl.getDuration();
      const audioTime = ctrl.getCurrentTime();
      setMotionTelemetry((prev) => ({
        currentTime: prev.hasVmd ? prev.currentTime : audioTime,
        duration: Math.max(prev.duration, audioDur),
        hasVmd: prev.hasVmd,
        hasAudio: true,
      }));
    }, 250);
    return () => window.clearInterval(timer);
  }, [audioTrack]);

  // Keyboard shortcuts: 'H' toggles dock collapse, 'Escape' closes top modal/drawer
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (confirmDialog) {
          setConfirmDialog(null);
        } else if (inspectedNote) {
          setInspectedNote(null);
        } else if (exportOpen) {
          setExportOpen(false);
        } else if (drawerOpen) {
          setDrawerOpen(false);
        }
        return;
      }
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'h' || e.key === 'H') {
        setDockCollapsed((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [confirmDialog, inspectedNote, exportOpen, drawerOpen]);

  // Clean up blob URLs on replace/unmount
  useEffect(() => {
    return () => {
      if (pinnedRef?.url.startsWith('blob:')) {
        URL.revokeObjectURL(pinnedRef.url);
      }
    };
  }, [pinnedRef]);

  useEffect(() => {
    const urls = customModel?.textureUrls;
    return () => revokeTextureMap(urls);
  }, [customModel]);

  useEffect(() => {
    const urls = secondaryModel?.textureUrls;
    return () => revokeTextureMap(urls);
  }, [secondaryModel]);

  useEffect(() => {
    const url = audioTrack?.url;
    return () => {
      if (url?.startsWith('blob:')) {
        URL.revokeObjectURL(url);
      }
    };
  }, [audioTrack]);

  const handleOpenAssetStudio = useCallback((ctx: AssetDrawerContext) => {
    setDrawerTab(ctx.tab);
    if (ctx.slot) setActiveSlot(ctx.slot);
    setDrawerDriveCategory(ctx.driveCategory ?? 'all');
    setDrawerLibraryFilter(ctx.libraryFilter ?? 'all');
    setDrawerOpen(true);
  }, []);

  const handleSignIn = async () => {
    setIsSigningIn(true);
    setAuthError(null);
    try {
      const res = await googleSignIn();
      if (res) {
        setDriveUser(res.user);
        setAccessToken(res.accessToken);
        showNotice('Connected to Google Drive.');
      }
    } catch (err) {
      setAuthError(
        err instanceof Error
          ? err.message
          : 'Google sign-in was cancelled or blocked by the browser.',
      );
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    await logout();
    setDriveUser(null);
    setAccessToken(null);
    showNotice('Signed out of Google Drive.');
  };

  const handleSelectArchetype = (archetype: MaterialArchetype) => {
    setParams((prev) => ({
      ...MATERIAL_PRESETS[archetype],
      fluidLevel: prev.fluidLevel,
      floorLevel: prev.floorLevel,
    }));
  };

  const handlePatchParams = (patch: Partial<MudShaderParams>) => {
    setParams((prev) => ({ ...prev, ...patch }));
  };

  const handlePatchSim = (patch: Partial<SimulationState>) => {
    setSimState((prev) => ({ ...prev, ...patch }));
  };

  const handleSelectCamera = (preset: CameraPreset) => {
    setSimState((prev) => ({ ...prev, cameraPreset: preset }));
    setCameraTrigger((n) => n + 1);
  };

  const handlePinReferenceBlob = (
    id: string,
    name: string,
    blob: Blob,
    mediaType: 'image' | 'video' = 'image',
  ) => {
    const url = URL.createObjectURL(blob);
    setPinnedRef({ id, name, url, mediaType, source: 'drive' });
  };

  const handleClearVmd = useCallback(
    (slot: CharacterSlot) => {
      if (slot === 2) {
        setSecondaryVmdMotion(null);
        setSimState((prev) => ({ ...prev, secondaryVmdName: null }));
        setActiveAssetIds((prev) => ({ ...prev, slot2VmdId: null }));
      } else {
        setVmdMotion(null);
        setSimState((prev) => ({ ...prev, vmdMotionName: null }));
        setActiveAssetIds((prev) => ({ ...prev, slot1VmdId: null }));
      }
      setMotionTelemetry((prev) => ({
        ...prev,
        hasVmd:
          slot === 1 ? Boolean(secondaryVmdMotion) : Boolean(vmdMotion),
      }));
    },
    [secondaryVmdMotion, vmdMotion],
  );

  const handleClearAudio = useCallback(() => {
    audioMuxRef.current?.clearTrack();
    setAudioTrack(null);
    setSimState((prev) => ({ ...prev, audioTrackName: null }));
    setActiveAssetIds((prev) => ({ ...prev, audioAssetId: null }));
    setMotionTelemetry((prev) => ({ ...prev, hasAudio: false }));
    showNotice('Cleared active song track.');
  }, [showNotice]);

  /**
   * Saves one or more imported assets (from Google Drive or Local files / ZIPs)
   * into persistent IndexedDB App Storage and optionally applies them onto the stage.
   */
  const handleImportRecords = useCallback(
    async (
      records: StoredAssetRecord[],
      options: {
        applyToSlot?: CharacterSlot;
        applyNow: boolean;
        sourceSummary: string;
      },
    ) => {
      for (const rec of records) {
        await saveStoredAsset(rec);
      }
      await refreshLibraryList();

      if (options.applyNow) {
        const slot = options.applyToSlot ?? 1;
        const firstModel = records.find((r) => r.kind === 'model');
        const firstMotion = records.find((r) => r.kind === 'motion');
        const firstAudio = records.find((r) => r.kind === 'audio');

        if (firstModel) {
          applyStoredRecord(firstModel, slot);
        }
        if (firstMotion) {
          applyStoredRecord(firstMotion, slot);
        }
        if (firstAudio) {
          applyStoredRecord(firstAudio, slot);
        }

        showNotice(`Saved to App Library & loaded ${options.sourceSummary}.`);
      } else {
        showNotice(`Saved ${options.sourceSummary} to App Library.`);
      }
    },
    [applyStoredRecord, refreshLibraryList, showNotice],
  );

  const handleApplyLibraryAsset = useCallback(
    async (meta: StoredAssetMeta, slot: CharacterSlot = 1) => {
      const rec = await getStoredAsset(meta.id);
      if (!rec) {
        showNotice(`"${meta.name}" was not found in App Storage.`);
        return;
      }
      applyStoredRecord(rec, slot);
      if (meta.kind === 'video') {
        setDrawerOpen(false);
        showNotice(
          `Opened reference video "${meta.name}" — scrub or click Save PNG.`,
        );
      } else if (meta.kind === 'image') {
        setDrawerOpen(false);
        showNotice(`Pinned reference image "${meta.name}".`);
      } else if (meta.kind === 'file') {
        const inspectable = isInspectableTextAsset(meta.name, meta.mimeType);
        if (inspectable) setDrawerOpen(false);
        showNotice(
          inspectable
            ? `Opened "${meta.name}" in Note Inspector.`
            : `Downloaded "${meta.name}" to your device.`,
        );
      } else if (meta.kind === 'audio') {
        showNotice(`Loaded song "${meta.name}" from App Library.`);
      } else {
        showNotice(
          `Loaded "${meta.name}" into Character ${slot} from App Library.`,
        );
      }
    },
    [applyStoredRecord, showNotice],
  );

  const handleDeleteLibraryAsset = useCallback(
    async (meta: StoredAssetMeta) => {
      await deleteStoredAsset(meta.id);
      await refreshLibraryList();
      if (activeAssetIds.slot1ModelId === meta.id) {
        setActiveAssetIds((prev) => ({ ...prev, slot1ModelId: null }));
      }
      if (activeAssetIds.slot2ModelId === meta.id) {
        setActiveAssetIds((prev) => ({ ...prev, slot2ModelId: null }));
      }
      if (activeAssetIds.slot1VmdId === meta.id) {
        handleClearVmd(1);
      }
      if (activeAssetIds.slot2VmdId === meta.id) {
        handleClearVmd(2);
      }
      if (activeAssetIds.audioAssetId === meta.id) {
        handleClearAudio();
      }
      showNotice(`Removed "${meta.name}" from App Library.`);
    },
    [
      activeAssetIds,
      handleClearAudio,
      handleClearVmd,
      refreshLibraryList,
      showNotice,
    ],
  );

  const handleSelectSlotModel = useCallback(
    (slot: CharacterSlot, value: string) => {
      if (value === 'mannequin' || value === 'shaderball') {
        if (slot === 1) {
          setSimState((prev) => ({ ...prev, subject: value }));
          setActiveAssetIds((prev) => ({ ...prev, slot1ModelId: null }));
        } else {
          setSecondaryModel(null);
          setSimState((prev) => ({
            ...prev,
            secondaryMeshName: null,
            secondaryModelFormat: null,
          }));
          setActiveAssetIds((prev) => ({ ...prev, slot2ModelId: null }));
        }
        return;
      }
      const meta = libraryAssets.find((a) => a.id === value);
      if (meta) {
        void handleApplyLibraryAsset(meta, slot);
      }
    },
    [handleApplyLibraryAsset, libraryAssets],
  );

  const handleSelectSlotVmd = useCallback(
    (slot: CharacterSlot, assetId: string) => {
      if (!assetId) {
        handleClearVmd(slot);
        return;
      }
      const meta = libraryAssets.find((a) => a.id === assetId);
      if (meta) {
        void handleApplyLibraryAsset(meta, slot);
      }
    },
    [handleApplyLibraryAsset, handleClearVmd, libraryAssets],
  );

  const handleSelectAudioAsset = useCallback(
    (assetId: string) => {
      if (!assetId) {
        handleClearAudio();
        return;
      }
      const meta = libraryAssets.find((a) => a.id === assetId);
      if (meta) {
        void handleApplyLibraryAsset(meta, 1);
      }
    },
    [handleApplyLibraryAsset, handleClearAudio, libraryAssets],
  );

  const handleSeekTimeline = useCallback(
    (timeSec: number) => {
      setVmdSeekRequest((prev) => ({
        time: timeSec,
        seq: (prev?.seq ?? 0) + 1,
      }));
      audioMuxRef.current?.seekToMotionTime(timeSec, simState.audioOffsetSec);
      setMotionTelemetry((prev) => ({ ...prev, currentTime: timeSec }));
    },
    [simState.audioOffsetSec],
  );

  const handleToggleRecordMux = useCallback(async () => {
    const ctrl = audioMuxRef.current;
    if (!ctrl) return;

    if (simState.isRecording) {
      const result = await ctrl.stopMuxRecording();
      setSimState((prev) => ({ ...prev, isRecording: false }));
      if (result) {
        const dlUrl = URL.createObjectURL(result.blob);
        const a = document.createElement('a');
        a.href = dlUrl;
        a.download = result.fileName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(dlUrl), 3000);
        showNotice(`Saved muxed recording "${result.fileName}".`);
      }
      return;
    }

    if (!canvasRef.current) {
      showNotice('3D viewport canvas is not ready yet.');
      return;
    }

    try {
      const info = ctrl.startMuxRecording(canvasRef.current);
      setSimState((prev) => ({ ...prev, isRecording: true, isPlaying: true }));
      if (audioTrack) {
        void ctrl.play();
      }
      showNotice(
        info.includesAudio
          ? `Recording ${info.extension.toUpperCase()} video muxed with "${audioTrack?.name}"...`
          : `Recording ${info.extension.toUpperCase()} stage video (load a song to mux audio)...`,
      );
    } catch (err) {
      showNotice(
        err instanceof Error ? err.message : 'Unable to start mux recording.',
      );
    }
  }, [audioTrack, showNotice, simState.isRecording]);

  const triggerModelUpload = useCallback((slot: CharacterSlot) => {
    uploadSlotRef.current = slot;
    setActiveSlot(slot);
    fileInputRef.current?.click();
  }, []);

  const triggerVmdUpload = useCallback((slot: CharacterSlot) => {
    uploadSlotRef.current = slot;
    setActiveSlot(slot);
    vmdInputRef.current?.click();
  }, []);

  const handleLocalFilePicked = async (
    e: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const lower = file.name.toLowerCase();
    const slot = uploadSlotRef.current;
    const now = Date.now();

    try {
      if (lower.endsWith('.zip')) {
        const buffer = await file.arrayBuffer();
        const unpacked = await unpackAssetZip(buffer);
        const records: StoredAssetRecord[] = [];

        for (const m of unpacked.models) {
          records.push({
            id: makeStoredAssetId('model', m.name),
            name: m.name,
            kind: 'model',
            format: m.format,
            sizeBytes: computeStoredRecordSize(m.buffer, m.textures),
            textureCount: m.textures.length,
            source: 'local',
            sourceLabel: file.name,
            createdAt: now,
            buffer: m.buffer,
            textures: m.textures,
          });
        }
        for (const mot of unpacked.motions) {
          records.push({
            id: makeStoredAssetId('motion', mot.name),
            name: mot.name,
            kind: 'motion',
            format: 'vmd',
            sizeBytes: mot.buffer.byteLength,
            source: 'local',
            sourceLabel: file.name,
            createdAt: now,
            buffer: mot.buffer,
          });
        }
        for (const aud of unpacked.audio) {
          records.push({
            id: makeStoredAssetId('audio', aud.name),
            name: aud.name,
            kind: 'audio',
            format: 'audio',
            mimeType: aud.mimeType,
            sizeBytes: aud.buffer.byteLength,
            source: 'local',
            sourceLabel: file.name,
            createdAt: now,
            buffer: aud.buffer,
          });
        }

        await handleImportRecords(records, {
          applyToSlot: slot,
          applyNow: true,
          sourceSummary: `"${file.name}" (${unpacked.summary})`,
        });
        return;
      }

      if (
        file.type.startsWith('audio/') ||
        /\.(mp3|wav|ogg|m4a|flac|aac|opus)$/i.test(lower)
      ) {
        const buffer = await file.arrayBuffer();
        const record: StoredAssetRecord = {
          id: makeStoredAssetId('audio', file.name),
          name: file.name,
          kind: 'audio',
          format: 'audio',
          mimeType: file.type || 'audio/mpeg',
          sizeBytes: buffer.byteLength,
          source: 'local',
          createdAt: now,
          buffer,
        };
        await handleImportRecords([record], {
          applyToSlot: slot,
          applyNow: true,
          sourceSummary: `song "${file.name}"`,
        });
        return;
      }

      if (lower.endsWith('.pmx') || lower.endsWith('.pmd')) {
        const buffer = await file.arrayBuffer();
        const record: StoredAssetRecord = {
          id: makeStoredAssetId('model', file.name),
          name: file.name,
          kind: 'model',
          format: 'pmx',
          sizeBytes: buffer.byteLength,
          textureCount: 0,
          source: 'local',
          createdAt: now,
          buffer,
          textures: [],
        };
        await handleImportRecords([record], {
          applyToSlot: slot,
          applyNow: true,
          sourceSummary: `"${file.name}"`,
        });
        return;
      }

      if (lower.endsWith('.vmd')) {
        const buffer = await file.arrayBuffer();
        const record: StoredAssetRecord = {
          id: makeStoredAssetId('motion', file.name),
          name: file.name,
          kind: 'motion',
          format: 'vmd',
          sizeBytes: buffer.byteLength,
          source: 'local',
          createdAt: now,
          buffer,
        };
        await handleImportRecords([record], {
          applyToSlot: slot,
          applyNow: true,
          sourceSummary: `VMD "${file.name}"`,
        });
        return;
      }

      if (lower.endsWith('.glb') || lower.endsWith('.gltf')) {
        const buffer = await file.arrayBuffer();
        const record: StoredAssetRecord = {
          id: makeStoredAssetId('model', file.name),
          name: file.name,
          kind: 'model',
          format: 'glb',
          sizeBytes: buffer.byteLength,
          source: 'local',
          createdAt: now,
          buffer,
        };
        await handleImportRecords([record], {
          applyToSlot: slot,
          applyNow: true,
          sourceSummary: `"${file.name}"`,
        });
        return;
      }

      const buffer = await file.arrayBuffer();
      const mimeType = file.type || 'application/octet-stream';
      const { kind, format } = classifyStoredAssetKind(file.name, mimeType);

      const record: StoredAssetRecord = {
        id: makeStoredAssetId(kind, file.name),
        name: file.name,
        kind,
        format,
        mimeType,
        sizeBytes: buffer.byteLength,
        source: 'local',
        createdAt: now,
        buffer,
      };
      await saveStoredAsset(record);
      await refreshLibraryList();

      if (kind === 'video') {
        const url = URL.createObjectURL(file);
        setPinnedRef({
          id: record.id,
          name: file.name,
          url,
          mediaType: 'video',
          source: 'local',
        });
        showNotice(
          `Saved & opened reference video "${file.name}" — scrub or click Save PNG.`,
        );
        return;
      }

      if (kind === 'image') {
        const url = URL.createObjectURL(file);
        setPinnedRef({
          id: record.id,
          name: file.name,
          url,
          mediaType: 'image',
          source: 'local',
        });
        showNotice(`Saved & pinned reference image "${file.name}".`);
        return;
      }

      if (isInspectableTextAsset(file.name, mimeType)) {
        const text = new TextDecoder().decode(buffer);
        setInspectedNote({
          id: record.id,
          name: file.name,
          content: text,
          source: 'local',
        });
        showNotice(`Saved "${file.name}" to App Library & opened inspector.`);
        return;
      }

      showNotice(`Saved "${file.name}" as-is to App Library.`);
    } catch (err) {
      showNotice(
        err instanceof Error ? err.message : `Could not load "${file.name}".`,
      );
    }
  };

  const handleCoatingTelemetry = useCallback((cov: number, wet: number) => {
    setCoveragePct(cov);
    setWetnessPct(wet);
  }, []);

  const handleMotionTelemetry = useCallback(
    (telemetry: MotionPlaybackTelemetry) => {
      setMotionTelemetry((prev) => ({
        ...telemetry,
        duration: Math.max(
          telemetry.duration,
          audioMuxRef.current?.getDuration() ?? 0,
        ),
        hasAudio: prev.hasAudio || Boolean(audioMuxRef.current?.getHasTrack()),
      }));
    },
    [],
  );

  const driveFirstName = driveUser?.displayName
    ? driveUser.displayName.split(' ')[0]
    : driveUser?.email
      ? driveUser.email.split('@')[0]
      : null;

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-[#111214] text-[#f3f4f6]">
      <TopBar
        activeArchetype={params.archetype}
        driveUserName={driveFirstName}
        libraryCount={libraryAssets.length}
        onSelectArchetype={handleSelectArchetype}
        onOpenExport={() => setExportOpen(true)}
        onOpenLibrary={() =>
          handleOpenAssetStudio({ tab: 'library', libraryFilter: 'all' })
        }
        onOpenDrive={() =>
          handleOpenAssetStudio({ tab: 'drive', driveCategory: 'all' })
        }
      />

      {/* Hidden local asset pickers (all accept universal .zip packs too) */}
      <input
        ref={fileInputRef}
        type="file"
        data-testid="local-asset-input"
        onChange={handleLocalFilePicked}
        className="hidden"
        aria-label="Upload any local file, PMX model, MMD ZIP pack, VMD motion, song audio, Blender file, or reference video"
      />
      <input
        ref={vmdInputRef}
        type="file"
        accept=".vmd,.zip"
        onChange={handleLocalFilePicked}
        className="hidden"
        aria-label="Upload local VMD motion or motion+song ZIP pack"
      />
      <input
        ref={audioInputRef}
        type="file"
        accept=".mp3,.wav,.ogg,.m4a,.flac,.aac,.zip,audio/*"
        onChange={handleLocalFilePicked}
        className="hidden"
        aria-label="Upload local song audio or motion+song ZIP pack"
      />

      {/* Full-viewport expanded 3D WebGL stage */}
      <main id="viewport" className="h-full w-full pt-14">
        <MudViewport
          params={params}
          simState={simState}
          customModel={customModel}
          vmdMotion={vmdMotion}
          secondaryModel={secondaryModel}
          secondaryVmdMotion={secondaryVmdMotion}
          vmdSeekRequest={vmdSeekRequest}
          resetCoatTrigger={resetCoatTrigger}
          cameraTrigger={cameraTrigger}
          canvasRef={canvasRef}
          onCoatingTelemetry={handleCoatingTelemetry}
          onMotionTelemetry={handleMotionTelemetry}
          onCustomModelError={(msg) => showNotice(msg)}
        />
      </main>

      {/* Non-blocking status notification */}
      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-18 right-5 z-30 max-w-sm rounded-lg border border-white/12 bg-[#17191d] px-4 py-2.5 text-xs font-medium text-[#f3f4f6] shadow-xl"
        >
          {toastMessage}
        </div>
      )}

      {/* Collapsible unified bottom control dock */}
      <BottomControlDock
        params={params}
        simState={simState}
        coveragePct={coveragePct}
        wetnessPct={wetnessPct}
        motionTelemetry={motionTelemetry}
        libraryAssets={libraryAssets}
        activeAssetIds={activeAssetIds}
        collapsed={dockCollapsed}
        onToggleCollapse={() => setDockCollapsed((prev) => !prev)}
        onSelectArchetype={handleSelectArchetype}
        onChangeParams={handlePatchParams}
        onChangeSim={handlePatchSim}
        onResetCoat={() => setResetCoatTrigger((n) => n + 1)}
        onSelectCamera={handleSelectCamera}
        onOpenExport={() => setExportOpen(true)}
        onOpenAssetStudio={handleOpenAssetStudio}
        onTriggerModelUpload={triggerModelUpload}
        onTriggerVmdUpload={triggerVmdUpload}
        onTriggerAudioUpload={() => audioInputRef.current?.click()}
        onSelectSlotModel={handleSelectSlotModel}
        onSelectSlotVmd={handleSelectSlotVmd}
        onSelectAudioAsset={handleSelectAudioAsset}
        onSeekTimeline={handleSeekTimeline}
        onClearAudio={handleClearAudio}
        onToggleRecordMux={() => void handleToggleRecordMux()}
      />

      {/* Floating 2D reference swatch / video player & note inspector */}
      <ReferenceBoard
        pinnedRef={pinnedRef}
        inspectedNote={inspectedNote}
        onCloseRef={() => setPinnedRef(null)}
        onCloseNote={() => setInspectedNote(null)}
        onApplyPresetFromJson={(loadedParams) => {
          handlePatchParams(loadedParams);
          showNotice('Applied shader preset parameters.');
        }}
        onNotify={showNotice}
      />

      {/* Shader code exporter modal */}
      <ShaderExportModal
        open={exportOpen}
        params={params}
        isDriveSignedIn={Boolean(accessToken)}
        onClose={() => setExportOpen(false)}
        onRequestSaveToDrive={() => {
          setExportOpen(false);
          handleOpenAssetStudio({ tab: 'drive', driveCategory: 'shader' });
        }}
      />

      {/* Unified Asset Studio (Persistent App Library + Google Drive Importer) */}
      <DriveDrawer
        open={drawerOpen}
        activeTab={drawerTab}
        initialDriveCategory={drawerDriveCategory}
        initialLibraryFilter={drawerLibraryFilter}
        user={driveUser}
        accessToken={accessToken}
        isSigningIn={isSigningIn}
        authError={authError}
        currentParams={params}
        libraryAssets={libraryAssets}
        activeAssetIds={activeAssetIds}
        onChangeTab={setDrawerTab}
        onClose={() => setDrawerOpen(false)}
        onSignIn={handleSignIn}
        onSignOut={handleSignOut}
        onPinReferenceMedia={handlePinReferenceBlob}
        onImportRecords={handleImportRecords}
        onLibraryChanged={async () => {
          await refreshLibraryList();
        }}
        onApplyLibraryAsset={handleApplyLibraryAsset}
        onDeleteLibraryAsset={handleDeleteLibraryAsset}
        onTriggerLocalImport={() => triggerModelUpload(activeSlot)}
        onInspectDriveNote={(id, name, content) =>
          setInspectedNote({ id, name, content, source: 'drive' })
        }
        onRequestConfirm={(dialog) => setConfirmDialog(dialog)}
        onNotify={showNotice}
      />

      {/* Explicit user confirmation dialog for mutating Google Drive operations */}
      <ConfirmDialog
        dialog={confirmDialog}
        onClose={() => setConfirmDialog(null)}
      />
    </div>
  );
}
