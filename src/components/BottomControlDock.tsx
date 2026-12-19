import { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Circle,
  CloudDownload,
  Film,
  FolderUp,
  HardDrive,
  Music,
  Pause,
  Play,
  RotateCcw,
  Square,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  AssetDrawerContext,
  CameraPreset,
  CharacterSlot,
  DebugPass,
  MaterialArchetype,
  MotionPlaybackTelemetry,
  MudShaderParams,
  SimulationState,
  StoredAssetMeta,
  SubjectMeshType,
} from '../types/shader';
import type { ActiveStageAssetIds } from './DriveDrawer';

type DockTab = 'material' | 'submersion' | 'stage' | 'inspect';

interface BottomControlDockProps {
  params: MudShaderParams;
  simState: SimulationState;
  coveragePct: number;
  wetnessPct: number;
  motionTelemetry: MotionPlaybackTelemetry;
  libraryAssets: StoredAssetMeta[];
  activeAssetIds: ActiveStageAssetIds;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onSelectArchetype: (archetype: MaterialArchetype) => void;
  onChangeParams: (patch: Partial<MudShaderParams>) => void;
  onChangeSim: (patch: Partial<SimulationState>) => void;
  onResetCoat: () => void;
  onSelectCamera: (preset: CameraPreset) => void;
  onOpenExport: () => void;
  onOpenAssetStudio: (ctx: AssetDrawerContext) => void;
  onTriggerModelUpload: (slot: CharacterSlot) => void;
  onTriggerVmdUpload: (slot: CharacterSlot) => void;
  onTriggerAudioUpload: () => void;
  onSelectSlotModel: (slot: CharacterSlot, value: string) => void;
  onSelectSlotVmd: (slot: CharacterSlot, assetId: string) => void;
  onSelectAudioAsset: (assetId: string) => void;
  onSeekTimeline: (timeSec: number) => void;
  onClearAudio: () => void;
  onToggleRecordMux: () => void;
}

function formatTimecode(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const total = Math.floor(sec);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

interface SliderRowProps {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  displayValue: string;
  onChange: (value: number) => void;
}

function SliderControl({
  id,
  label,
  value,
  min,
  max,
  step,
  displayValue,
  onChange,
}: SliderRowProps) {
  return (
    <div className="flex flex-col gap-1.5 min-w-0">
      <div className="flex items-center justify-between gap-2 text-xs">
        <label htmlFor={id} className="text-[#b4bac6] truncate">
          {label}
        </label>
        <span className="font-mono text-[11px] text-[#f3f4f6] tabular-nums shrink-0">
          {displayValue}
        </span>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="studio-slider w-full"
      />
    </div>
  );
}

const DEBUG_PASSES: Array<{ id: DebugPass; label: string }> = [
  { id: 'final', label: 'Final PBR' },
  { id: 'mask', label: 'Coating Mask' },
  { id: 'wetness', label: 'Wetness' },
  { id: 'normals', label: 'Normals' },
  { id: 'roughness', label: 'Rough / Coat' },
];

const CAMERA_VIEWS: Array<{ id: CameraPreset; label: string }> = [
  { id: 'hero', label: 'Hero 3/4' },
  { id: 'wide', label: 'Wide Stage' },
  { id: 'closeup', label: 'Close-Up' },
  { id: 'meniscus', label: 'Top Meniscus' },
];

export function BottomControlDock({
  params,
  simState,
  coveragePct,
  wetnessPct,
  motionTelemetry,
  libraryAssets,
  activeAssetIds,
  collapsed,
  onToggleCollapse,
  onSelectArchetype,
  onChangeParams,
  onChangeSim,
  onResetCoat,
  onSelectCamera,
  onOpenExport,
  onOpenAssetStudio,
  onTriggerModelUpload,
  onTriggerVmdUpload,
  onTriggerAudioUpload,
  onSelectSlotModel,
  onSelectSlotVmd,
  onSelectAudioAsset,
  onSeekTimeline,
  onClearAudio,
  onToggleRecordMux,
}: BottomControlDockProps) {
  const [activeTab, setActiveTab] = useState<DockTab>('material');

  const savedModels = useMemo(
    () => libraryAssets.filter((a) => a.kind === 'model'),
    [libraryAssets],
  );
  const savedMotions = useMemo(
    () => libraryAssets.filter((a) => a.kind === 'motion'),
    [libraryAssets],
  );
  const savedSongs = useMemo(
    () => libraryAssets.filter((a) => a.kind === 'audio'),
    [libraryAssets],
  );

  const slot1ModelValue =
    simState.subject === 'custom' && activeAssetIds.slot1ModelId
      ? activeAssetIds.slot1ModelId
      : simState.subject === 'shaderball'
        ? 'shaderball'
        : 'mannequin';

  const slot2ModelValue = activeAssetIds.slot2ModelId ?? 'mannequin';

  const presetTitle =
    params.archetype === 'chocolate-glaze'
      ? 'Chocolate Glaze'
      : 'Tidal-Flat Sludge';

  const hasTimeline = motionTelemetry.hasVmd || motionTelemetry.hasAudio;

  return (
    <section
      aria-label="Shader lab controls"
      className="fixed bottom-4 left-1/2 z-20 w-[min(980px,95vw)] -translate-x-1/2 pointer-events-none"
    >
      {/* Collapse / Expand tab attached to top edge of dock */}
      <div className="flex justify-center">
        <button
          type="button"
          onClick={onToggleCollapse}
          aria-expanded={!collapsed}
          className="pointer-events-auto inline-flex items-center gap-1.5 rounded-t-lg border border-b-0 border-white/12 bg-[#17191d] px-3.5 py-1.5 text-xs font-medium text-[#d1d5db] transition-colors hover:bg-[#1f2228] hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
        >
          {collapsed ? (
            <>
              <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
              Show Controls
            </>
          ) : (
            <>
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              Hide Controls
            </>
          )}
        </button>
      </div>

      {/* Unified dock panel (no backdrop-blur over WebGL) */}
      <div
        className={`pointer-events-auto overflow-hidden rounded-xl border border-white/12 bg-[#17191d] shadow-2xl transition-transform duration-200 ${
          collapsed
            ? 'translate-y-[120%] opacity-0 pointer-events-none max-h-0 border-0'
            : 'translate-y-0 opacity-100'
        }`}
      >
        {/* Dock top bar: Tabs + quiet unboxed telemetry + playback controls */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 px-4 py-2.5">
          <div
            role="tablist"
            aria-label="Control categories"
            className="flex items-center gap-1 rounded-lg bg-[#111214] p-1"
          >
            {(
              [
                ['material', 'Material'],
                ['submersion', 'Submersion'],
                ['stage', 'Stage & Music'],
                ['inspect', 'Inspect'],
              ] as Array<[DockTab, string]>
            ).map(([tabId, label]) => (
              <button
                key={tabId}
                type="button"
                role="tab"
                aria-selected={activeTab === tabId}
                onClick={() => setActiveTab(tabId)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeTab === tabId
                    ? 'bg-[#262a33] text-white'
                    : 'text-[#9ca3af] hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* Quiet unboxed readout metadata */}
          <div className="flex items-center gap-2 text-xs text-[#9ca3af] font-mono tabular-nums">
            <span className="text-[#e5e7eb] font-sans font-medium">
              {presetTitle}
            </span>
            <span aria-hidden="true">·</span>
            <span data-testid="coverage-readout">Coat {coveragePct}%</span>
            <span aria-hidden="true">·</span>
            <span>Wet {wetnessPct}%</span>
            {simState.secondaryEnabled && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-[#f59e0b] font-sans">2 Models</span>
              </>
            )}
          </div>

          {/* Quick playback & coat reset actions */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onChangeSim({ isPlaying: !simState.isPlaying })}
              aria-label={
                simState.isPlaying
                  ? 'Pause motion and song playback'
                  : 'Play motion and song playback'
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#1f2228] px-3 py-1.5 text-xs font-medium text-[#e5e7eb] transition-colors hover:bg-[#2a2e37] whitespace-nowrap shrink-0 cursor-pointer"
            >
              {simState.isPlaying ? (
                <>
                  <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                  Pause
                </>
              ) : (
                <>
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                  Play
                </>
              )}
            </button>
            <button
              type="button"
              onClick={onResetCoat}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#1f2228] px-3 py-1.5 text-xs font-medium text-[#e5e7eb] transition-colors hover:bg-[#2a2e37] hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Clear Coat
            </button>
          </div>
        </div>

        {/* Tab content */}
        <div className="p-4">
          {activeTab === 'material' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onSelectArchetype('chocolate-glaze')}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      params.archetype === 'chocolate-glaze'
                        ? 'border-[#d97706] bg-[#d97706]/15 text-white'
                        : 'border-white/10 bg-[#1f2228] text-[#b4bac6] hover:text-white'
                    }`}
                  >
                    Chocolate Glaze
                  </button>
                  <button
                    type="button"
                    onClick={() => onSelectArchetype('tidal-sludge')}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      params.archetype === 'tidal-sludge'
                        ? 'border-[#d97706] bg-[#d97706]/15 text-white'
                        : 'border-white/10 bg-[#1f2228] text-[#b4bac6] hover:text-white'
                    }`}
                  >
                    Tidal-Flat Sludge
                  </button>
                </div>

                <div className="flex items-center gap-3">
                  <label className="flex items-center gap-2 text-xs text-[#b4bac6]">
                    <span>Albedo</span>
                    <input
                      type="color"
                      aria-label="Mud albedo color"
                      value={params.albedoHex}
                      onChange={(e) =>
                        onChangeParams({ albedoHex: e.target.value })
                      }
                      className="h-7 w-9 cursor-pointer rounded border border-white/15 bg-transparent"
                    />
                  </label>
                  <label className="flex items-center gap-2 text-xs text-[#b4bac6]">
                    <span>Edge Tint</span>
                    <input
                      type="color"
                      aria-label="Thin edge tint color"
                      value={params.subsurfaceTintHex}
                      onChange={(e) =>
                        onChangeParams({ subsurfaceTintHex: e.target.value })
                      }
                      className="h-7 w-9 cursor-pointer rounded border border-white/15 bg-transparent"
                    />
                  </label>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-x-5 gap-y-3 sm:grid-cols-3 lg:grid-cols-6">
                <SliderControl
                  id="slider-thickness"
                  label="Thickness"
                  value={params.thickness}
                  min={0.002}
                  max={0.042}
                  step={0.001}
                  displayValue={`${(params.thickness * 1000).toFixed(0)} mm`}
                  onChange={(thickness) => onChangeParams({ thickness })}
                />
                <SliderControl
                  id="slider-roughness"
                  label="Roughness"
                  value={params.baseRoughness}
                  min={0.06}
                  max={0.92}
                  step={0.01}
                  displayValue={params.baseRoughness.toFixed(2)}
                  onChange={(baseRoughness) => onChangeParams({ baseRoughness })}
                />
                <SliderControl
                  id="slider-clearcoat"
                  label="Wet Clearcoat"
                  value={params.clearcoat}
                  min={0}
                  max={1}
                  step={0.02}
                  displayValue={params.clearcoat.toFixed(2)}
                  onChange={(clearcoat) => onChangeParams({ clearcoat })}
                />
                <SliderControl
                  id="slider-stylized-spec"
                  label="Glaze Specular"
                  value={params.stylizedSpecular}
                  min={0}
                  max={1}
                  step={0.02}
                  displayValue={params.stylizedSpecular.toFixed(2)}
                  onChange={(stylizedSpecular) =>
                    onChangeParams({ stylizedSpecular })
                  }
                />
                <SliderControl
                  id="slider-viscosity"
                  label="Viscosity"
                  value={params.viscosity}
                  min={0.1}
                  max={1}
                  step={0.02}
                  displayValue={params.viscosity.toFixed(2)}
                  onChange={(viscosity) => onChangeParams({ viscosity })}
                />
                <SliderControl
                  id="slider-grain"
                  label="Silt Grain"
                  value={params.grainStrength}
                  min={0}
                  max={1}
                  step={0.02}
                  displayValue={params.grainStrength.toFixed(2)}
                  onChange={(grainStrength) => onChangeParams({ grainStrength })}
                />
              </div>
            </div>
          )}

          {activeTab === 'submersion' && (
            <div className="space-y-3.5">
              <div className="grid grid-cols-2 gap-x-5 gap-y-3 sm:grid-cols-3 lg:grid-cols-6">
                <SliderControl
                  id="slider-fluid-level"
                  label="Fluid Level"
                  value={params.fluidLevel}
                  min={0.08}
                  max={0.75}
                  step={0.01}
                  displayValue={`${params.fluidLevel.toFixed(2)} m`}
                  onChange={(fluidLevel) => onChangeParams({ fluidLevel })}
                />
                <SliderControl
                  id="slider-floor-level"
                  label="Floor Height"
                  value={params.floorLevel}
                  min={0.06}
                  max={0.78}
                  step={0.01}
                  displayValue={`${params.floorLevel.toFixed(2)} m`}
                  onChange={(floorLevel) => onChangeParams({ floorLevel })}
                />
                <SliderControl
                  id="slider-edge-soft"
                  label="Edge Softness"
                  value={params.edgeSoftness}
                  min={0.02}
                  max={0.4}
                  step={0.01}
                  displayValue={params.edgeSoftness.toFixed(2)}
                  onChange={(edgeSoftness) => onChangeParams({ edgeSoftness })}
                />
                <SliderControl
                  id="slider-drip-speed"
                  label="Drip / Drain"
                  value={params.dripSpeed}
                  min={0}
                  max={1}
                  step={0.02}
                  displayValue={params.dripSpeed.toFixed(2)}
                  onChange={(dripSpeed) => onChangeParams({ dripSpeed })}
                />
                <SliderControl
                  id="slider-dry-rate"
                  label="Drying Rate"
                  value={params.dryingRate}
                  min={0}
                  max={1}
                  step={0.02}
                  displayValue={params.dryingRate.toFixed(2)}
                  onChange={(dryingRate) => onChangeParams({ dryingRate })}
                />
                <SliderControl
                  id="slider-cycle-speed"
                  label="Play Speed"
                  value={simState.dunkCycleSpeed}
                  min={0.2}
                  max={2.4}
                  step={0.05}
                  displayValue={`${simState.dunkCycleSpeed.toFixed(2)}x`}
                  onChange={(dunkCycleSpeed) =>
                    onChangeSim({ dunkCycleSpeed })
                  }
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      onOpenAssetStudio({
                        tab: 'library',
                        slot: 1,
                        libraryFilter: 'all',
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#1f2228] px-3 py-1.5 text-xs font-medium text-[#e5e7eb] transition-colors hover:bg-[#2a2e37] hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <HardDrive className="h-3.5 w-3.5 text-[#f59e0b]" aria-hidden="true" />
                    Library ({libraryAssets.length})
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onOpenAssetStudio({
                        tab: 'drive',
                        slot: 1,
                        driveCategory: 'all',
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#1f2228] px-3 py-1.5 text-xs font-medium text-[#e5e7eb] transition-colors hover:bg-[#2a2e37] hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <CloudDownload className="h-3.5 w-3.5 text-[#f59e0b]" aria-hidden="true" />
                    Import Drive
                  </button>
                  <button
                    type="button"
                    onClick={() => onTriggerModelUpload(1)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#1f2228] px-3 py-1.5 text-xs font-medium text-[#e5e7eb] transition-colors hover:bg-[#2a2e37] hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <FolderUp className="h-3.5 w-3.5" aria-hidden="true" />
                    Upload / ZIP
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onChangeParams({ floorLevel: 0.1 })}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      params.floorLevel <= 0.18
                        ? 'border-[#d97706] bg-[#d97706]/15 text-white'
                        : 'border-white/10 bg-[#1f2228] text-[#d1d5db] hover:bg-[#2a2e37] hover:text-white'
                    }`}
                  >
                    Floor: Basin
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onChangeParams({ floorLevel: params.fluidLevel })
                    }
                    className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      Math.abs(params.floorLevel - params.fluidLevel) < 0.03
                        ? 'border-[#d97706] bg-[#d97706]/15 text-white'
                        : 'border-white/10 bg-[#1f2228] text-[#d1d5db] hover:bg-[#2a2e37] hover:text-white'
                    }`}
                  >
                    Floor: Mud Surface
                  </button>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'stage' && (
            <div className="space-y-3">
              {/* Dual Character Slots powered by persistent App Library + Drive/Local Importers */}
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {/* Slot 1 */}
                <div className="rounded-lg border border-white/10 bg-[#111214] p-2.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#f3f4f6]">
                      Character 1
                    </span>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          onOpenAssetStudio({
                            tab: 'drive',
                            slot: 1,
                            driveCategory: 'model3d',
                          })
                        }
                        className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-[#1f2228] px-2 py-1 text-[11px] font-medium text-[#e5e7eb] hover:bg-[#2a2e37] whitespace-nowrap cursor-pointer"
                      >
                        <CloudDownload className="h-3 w-3 text-[#f59e0b]" aria-hidden="true" />
                        Drive
                      </button>
                      <button
                        type="button"
                        onClick={() => onTriggerModelUpload(1)}
                        className="rounded-md border border-white/10 bg-[#1f2228] px-2 py-1 text-[11px] font-medium text-[#e5e7eb] hover:bg-[#2a2e37] whitespace-nowrap cursor-pointer"
                      >
                        Upload
                      </button>
                      <button
                        type="button"
                        onClick={() => onTriggerVmdUpload(1)}
                        className="rounded-md border border-white/10 bg-[#1f2228] px-2 py-1 text-[11px] font-medium text-[#e5e7eb] hover:bg-[#2a2e37] whitespace-nowrap cursor-pointer"
                      >
                        + VMD/ZIP
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <label className="flex flex-col gap-1 min-w-0">
                      <span className="text-[10px] uppercase tracking-wider text-[#8b92a0]">
                        Model
                      </span>
                      <select
                        aria-label="Character 1 model"
                        value={slot1ModelValue}
                        onChange={(e) => onSelectSlotModel(1, e.target.value)}
                        className="w-full truncate rounded-md border border-white/10 bg-[#191c22] px-2 py-1.5 text-xs text-[#f3f4f6] focus:border-[#d97706] focus:outline-none cursor-pointer"
                      >
                        <option value="mannequin">Built-in Mannequin</option>
                        <option value="shaderball">Built-in Shaderball</option>
                        {savedModels.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="flex flex-col gap-1 min-w-0">
                      <span className="text-[10px] uppercase tracking-wider text-[#8b92a0]">
                        Motion (.vmd)
                      </span>
                      <select
                        aria-label="Character 1 motion"
                        value={activeAssetIds.slot1VmdId ?? ''}
                        onChange={(e) => onSelectSlotVmd(1, e.target.value)}
                        className="w-full truncate rounded-md border border-white/10 bg-[#191c22] px-2 py-1.5 text-xs text-[#f3f4f6] focus:border-[#d97706] focus:outline-none cursor-pointer"
                      >
                        <option value="">No VMD Motion</option>
                        {savedMotions.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                </div>

                {/* Slot 2 */}
                <div className="rounded-lg border border-white/10 bg-[#111214] p-2.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-[#f3f4f6]">
                        Character 2
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          onChangeSim({
                            secondaryEnabled: !simState.secondaryEnabled,
                          })
                        }
                        className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer ${
                          simState.secondaryEnabled
                            ? 'bg-[#d97706] text-white'
                            : 'bg-[#1f2228] text-[#9ca3af] hover:text-white'
                        }`}
                      >
                        <Users className="h-3 w-3" aria-hidden="true" />
                        {simState.secondaryEnabled ? 'Active' : 'Enable'}
                      </button>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          onOpenAssetStudio({
                            tab: 'drive',
                            slot: 2,
                            driveCategory: 'model3d',
                          })
                        }
                        className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-[#1f2228] px-2 py-1 text-[11px] font-medium text-[#e5e7eb] hover:bg-[#2a2e37] whitespace-nowrap cursor-pointer"
                      >
                        <CloudDownload className="h-3 w-3 text-[#f59e0b]" aria-hidden="true" />
                        Drive
                      </button>
                      <button
                        type="button"
                        onClick={() => onTriggerModelUpload(2)}
                        className="rounded-md border border-white/10 bg-[#1f2228] px-2 py-1 text-[11px] font-medium text-[#e5e7eb] hover:bg-[#2a2e37] whitespace-nowrap cursor-pointer"
                      >
                        Upload
                      </button>
                      <button
                        type="button"
                        onClick={() => onTriggerVmdUpload(2)}
                        className="rounded-md border border-white/10 bg-[#1f2228] px-2 py-1 text-[11px] font-medium text-[#e5e7eb] hover:bg-[#2a2e37] whitespace-nowrap cursor-pointer"
                      >
                        + VMD/ZIP
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <label className="flex flex-col gap-1 min-w-0">
                      <span className="text-[10px] uppercase tracking-wider text-[#8b92a0]">
                        Model
                      </span>
                      <select
                        aria-label="Character 2 model"
                        value={slot2ModelValue}
                        onChange={(e) => onSelectSlotModel(2, e.target.value)}
                        className="w-full truncate rounded-md border border-white/10 bg-[#191c22] px-2 py-1.5 text-xs text-[#f3f4f6] focus:border-[#d97706] focus:outline-none cursor-pointer"
                      >
                        <option value="mannequin">Built-in Mannequin</option>
                        {savedModels.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="flex flex-col gap-1 min-w-0">
                      <span className="text-[10px] uppercase tracking-wider text-[#8b92a0]">
                        Motion (.vmd)
                      </span>
                      <select
                        aria-label="Character 2 motion"
                        value={activeAssetIds.slot2VmdId ?? ''}
                        onChange={(e) => onSelectSlotVmd(2, e.target.value)}
                        className="w-full truncate rounded-md border border-white/10 bg-[#191c22] px-2 py-1.5 text-xs text-[#f3f4f6] focus:border-[#d97706] focus:outline-none cursor-pointer"
                      >
                        <option value="">No VMD Motion</option>
                        {savedMotions.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                </div>
              </div>

              {/* Song Selector (App Library + Drive + Local/ZIP) + Spacing + Video Mux Recorder */}
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <div className="flex items-center gap-1.5">
                    <Music
                      className="h-3.5 w-3.5 text-[#f59e0b] shrink-0"
                      aria-hidden="true"
                    />
                    <select
                      aria-label="Active song track"
                      value={activeAssetIds.audioAssetId ?? ''}
                      onChange={(e) => onSelectAudioAsset(e.target.value)}
                      className="max-w-[190px] truncate rounded-lg border border-white/10 bg-[#111214] px-2.5 py-1.5 text-xs text-[#f3f4f6] focus:border-[#d97706] focus:outline-none cursor-pointer"
                    >
                      <option value="">No Song Selected</option>
                      {savedSongs.map((song) => (
                        <option key={song.id} value={song.id}>
                          {song.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      onOpenAssetStudio({
                        tab: 'drive',
                        slot: 1,
                        driveCategory: 'audio',
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#1f2228] px-2.5 py-1.5 text-xs font-medium text-[#e5e7eb] hover:bg-[#2a2e37] whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <CloudDownload className="h-3.5 w-3.5 text-[#f59e0b]" aria-hidden="true" />
                    Drive Song / ZIP
                  </button>

                  <button
                    type="button"
                    onClick={onTriggerAudioUpload}
                    className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#1f2228] px-2.5 py-1.5 text-xs font-medium text-[#e5e7eb] hover:bg-[#2a2e37] whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <FolderUp className="h-3.5 w-3.5" aria-hidden="true" />
                    Local / ZIP
                  </button>

                  {simState.audioTrackName && (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          onChangeSim({ audioMuted: !simState.audioMuted })
                        }
                        aria-label={
                          simState.audioMuted ? 'Unmute song' : 'Mute song'
                        }
                        className="rounded-lg border border-white/10 bg-[#1f2228] p-1.5 text-[#d1d5db] hover:text-white cursor-pointer"
                      >
                        {simState.audioMuted ? (
                          <VolumeX className="h-3.5 w-3.5" />
                        ) : (
                          <Volume2 className="h-3.5 w-3.5 text-[#f59e0b]" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={onClearAudio}
                        aria-label="Remove audio track"
                        className="rounded-lg border border-white/10 bg-[#1f2228] px-2 py-1.5 text-xs text-[#9ca3af] hover:text-white cursor-pointer"
                      >
                        Clear
                      </button>
                    </>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-end gap-3">
                  {simState.secondaryEnabled && (
                    <div className="w-32">
                      <SliderControl
                        id="slider-spacing"
                        label="Spacing"
                        value={simState.characterSpacing}
                        min={0.35}
                        max={2.4}
                        step={0.05}
                        displayValue={`${(simState.characterSpacing * 2).toFixed(1)} m`}
                        onChange={(characterSpacing) =>
                          onChangeSim({ characterSpacing })
                        }
                      />
                    </div>
                  )}

                  {simState.audioTrackName && (
                    <div className="w-32">
                      <SliderControl
                        id="slider-audio-offset"
                        label="Song Offset"
                        value={simState.audioOffsetSec}
                        min={-4}
                        max={4}
                        step={0.05}
                        displayValue={`${simState.audioOffsetSec >= 0 ? '+' : ''}${simState.audioOffsetSec.toFixed(2)}s`}
                        onChange={(audioOffsetSec) =>
                          onChangeSim({ audioOffsetSec })
                        }
                      />
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={onToggleRecordMux}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      simState.isRecording
                        ? 'bg-red-600 text-white hover:bg-red-700'
                        : 'bg-[#d97706] text-white hover:bg-[#b45309]'
                    }`}
                  >
                    {simState.isRecording ? (
                      <>
                        <Square className="h-3 w-3 fill-current" aria-hidden="true" />
                        Stop & Save Mux
                      </>
                    ) : (
                      <>
                        <Circle className="h-3 w-3 fill-current" aria-hidden="true" />
                        Record Video + Song
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'inspect' && (
            <div className="flex flex-wrap items-center justify-between gap-4">
              {/* Subject selector */}
              <div className="flex flex-col gap-1.5">
                <span className="text-xs text-[#9ca3af]">Slot 1 Subject</span>
                <div className="flex items-center gap-1.5">
                  {(
                    [
                      ['mannequin', 'Mannequin'],
                      ['shaderball', 'Shaderball'],
                    ] as Array<[SubjectMeshType, string]>
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => onChangeSim({ subject: id })}
                      className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        simState.subject === id
                          ? 'border-[#d97706] bg-[#d97706]/15 text-white'
                          : 'border-white/10 bg-[#1f2228] text-[#b4bac6] hover:text-white'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                  {simState.customMeshName && (
                    <button
                      type="button"
                      onClick={() => onChangeSim({ subject: 'custom' })}
                      className={`max-w-[130px] truncate rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                        simState.subject === 'custom'
                          ? 'border-[#d97706] bg-[#d97706]/15 text-white'
                          : 'border-white/10 bg-[#1f2228] text-[#b4bac6] hover:text-white'
                      }`}
                      title={simState.customMeshName}
                    >
                      {simState.customMeshName}
                    </button>
                  )}
                </div>
              </div>

              {/* Debug pass selector */}
              <div className="flex flex-col gap-1.5">
                <span className="text-xs text-[#9ca3af]">Shader Pass</span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {DEBUG_PASSES.map((pass) => (
                    <button
                      key={pass.id}
                      type="button"
                      onClick={() => onChangeSim({ debugPass: pass.id })}
                      className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        simState.debugPass === pass.id
                          ? 'border-[#d97706] bg-[#d97706]/15 text-white'
                          : 'border-white/10 bg-[#1f2228] text-[#b4bac6] hover:text-white'
                      }`}
                    >
                      {pass.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Camera presets */}
              <div className="flex flex-col gap-1.5">
                <span className="text-xs text-[#9ca3af]">Camera Angle</span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {CAMERA_VIEWS.map((view) => (
                    <button
                      key={view.id}
                      type="button"
                      onClick={() => onSelectCamera(view.id)}
                      className="rounded-lg border border-white/10 bg-[#1f2228] px-2.5 py-1.5 text-xs font-medium text-[#d1d5db] transition-colors hover:bg-[#2a2e37] hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {view.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => onTriggerModelUpload(1)}
                    className="md:hidden rounded-lg border border-white/10 bg-[#1f2228] px-2.5 py-1.5 text-xs font-medium text-[#d1d5db] hover:text-white whitespace-nowrap shrink-0"
                  >
                    Local Asset
                  </button>
                  <button
                    type="button"
                    onClick={onOpenExport}
                    className="md:hidden rounded-lg border border-white/10 bg-[#1f2228] px-2.5 py-1.5 text-xs font-medium text-[#d1d5db] hover:text-white whitespace-nowrap shrink-0"
                  >
                    Export Code
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Synchronized VMD + Song Timeline Scrubber */}
          {hasTimeline && (activeTab === 'submersion' || activeTab === 'stage') && (
            <div className="mt-3 flex items-center gap-3 rounded-lg border border-white/10 bg-[#111214] px-3 py-2">
              <div className="flex items-center gap-1.5 shrink-0 text-[#f59e0b]">
                {motionTelemetry.hasVmd && <Film className="h-3.5 w-3.5" aria-hidden="true" />}
                {motionTelemetry.hasAudio && <Music className="h-3.5 w-3.5" aria-hidden="true" />}
              </div>
              <span
                className="max-w-[180px] truncate text-xs font-medium text-[#f3f4f6]"
                title={simState.audioTrackName ?? simState.vmdMotionName ?? 'Timeline'}
              >
                {simState.audioTrackName ?? simState.vmdMotionName ?? 'MMD Timeline'}
              </span>
              <input
                type="range"
                aria-label="Scrub synced motion and song timeline"
                min={0}
                max={Math.max(0.1, motionTelemetry.duration)}
                step={0.033}
                value={Math.min(
                  motionTelemetry.currentTime,
                  Math.max(0.1, motionTelemetry.duration),
                )}
                onChange={(e) => onSeekTimeline(parseFloat(e.target.value))}
                className="studio-slider flex-1"
              />
              <span className="font-mono text-[11px] text-[#b4bac6] tabular-nums shrink-0">
                {formatTimecode(motionTelemetry.currentTime)} /{' '}
                {formatTimecode(motionTelemetry.duration)}
              </span>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
