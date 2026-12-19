import { useEffect, useRef, useState } from 'react';
import {
  Camera,
  Check,
  Copy,
  Maximize2,
  Minimize2,
  SkipBack,
  SkipForward,
  Sparkles,
  X,
} from 'lucide-react';
import {
  formatVideoTimestamp,
  parseTimestampInput,
} from '../utils/coatingMath';
import type {
  InspectedNote,
  MudShaderParams,
  PinnedReference,
} from '../types/shader';

interface ReferenceBoardProps {
  pinnedRef: PinnedReference | null;
  inspectedNote: InspectedNote | null;
  onCloseRef: () => void;
  onCloseNote: () => void;
  onApplyPresetFromJson: (params: Partial<MudShaderParams>) => void;
  onNotify?: (message: string) => void;
}

export function ReferenceBoard({
  pinnedRef,
  inspectedNote,
  onCloseRef,
  onCloseNote,
  onApplyPresetFromJson,
  onNotify,
}: ReferenceBoardProps) {
  const [opacity, setOpacity] = useState(0.96);
  const [expanded, setExpanded] = useState(false);
  const [mediaFailed, setMediaFailed] = useState(false);
  const [copiedNote, setCopiedNote] = useState(false);
  const [jumpInput, setJumpInput] = useState('0:27');
  const [currentSec, setCurrentSec] = useState(0);
  const [savedFrameFlash, setSavedFrameFlash] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    setMediaFailed(false);
    setCurrentSec(0);
    if (pinnedRef?.mediaType === 'video') {
      setExpanded(true);
    }
  }, [pinnedRef?.url, pinnedRef?.mediaType]);

  const handleJumpToTime = (e: React.FormEvent) => {
    e.preventDefault();
    const vid = videoRef.current;
    if (!vid) return;
    const sec = parseTimestampInput(jumpInput);
    if (sec === null) return;
    const clamped =
      Number.isFinite(vid.duration) && vid.duration > 0
        ? Math.min(vid.duration, sec)
        : sec;
    vid.currentTime = clamped;
    setCurrentSec(clamped);
  };

  const handleStepVideo = (deltaSec: number) => {
    const vid = videoRef.current;
    if (!vid) return;
    vid.pause();
    const maxDur =
      Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration : Infinity;
    const next = Math.max(0, Math.min(maxDur, vid.currentTime + deltaSec));
    vid.currentTime = next;
    setCurrentSec(next);
  };

  const handleCaptureVideoFrame = () => {
    const vid = videoRef.current;
    if (!vid || !pinnedRef || vid.videoWidth === 0 || vid.videoHeight === 0) {
      onNotify?.('Wait for the video frame to load before capturing a PNG.');
      return;
    }
    const canvas = document.createElement('canvas');
    canvas.width = vid.videoWidth;
    canvas.height = vid.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(vid, 0, 0, canvas.width, canvas.height);

    const stamp = formatVideoTimestamp(vid.currentTime).replace(':', 'm') + 's';
    const stem = pinnedRef.name.replace(/\.[^.]+$/, '');
    const fileName = `${stem}_${stamp}.png`;

    canvas.toBlob((blob) => {
      if (!blob) return;
      const dlUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = dlUrl;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(dlUrl), 3000);
      setSavedFrameFlash(true);
      window.setTimeout(() => setSavedFrameFlash(false), 1800);
      onNotify?.(`Saved video frame "${fileName}" — you can attach it in chat.`);
    }, 'image/png');
  };

  let parsedPreset: Partial<MudShaderParams> | null = null;
  if (inspectedNote) {
    try {
      const parsed = JSON.parse(inspectedNote.content) as {
        format?: string;
        params?: Partial<MudShaderParams>;
      };
      if (parsed && parsed.format === 'viscousfx-preset-v1' && parsed.params) {
        parsedPreset = parsed.params;
      }
    } catch {
      parsedPreset = null;
    }
  }

  return (
    <>
      {/* Floating dockable 2D material reference swatch or reference video player */}
      {pinnedRef && (
        <aside
          aria-label={
            pinnedRef.mediaType === 'video'
              ? 'Pinned reference video'
              : 'Pinned 2D reference image'
          }
          data-testid="pinned-reference-panel"
          style={{ opacity }}
          className={`fixed top-18 left-5 z-20 overflow-hidden rounded-xl border border-white/12 bg-[#17191d] shadow-2xl transition-all ${
            expanded
              ? pinnedRef.mediaType === 'video'
                ? 'w-96 sm:w-[440px]'
                : 'w-80 sm:w-96'
              : 'w-64'
          }`}
        >
          <div className="flex items-center justify-between gap-2 border-b border-white/10 px-3 py-2">
            <span
              className="truncate text-xs font-medium text-[#e5e7eb]"
              title={pinnedRef.name}
            >
              {pinnedRef.name}
            </span>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => setExpanded((prev) => !prev)}
                aria-label={
                  expanded ? 'Shrink reference preview' : 'Expand reference preview'
                }
                className="rounded p-1 text-[#9ca3af] hover:bg-white/5 hover:text-white cursor-pointer"
              >
                {expanded ? (
                  <Minimize2 className="h-3.5 w-3.5" />
                ) : (
                  <Maximize2 className="h-3.5 w-3.5" />
                )}
              </button>
              <button
                type="button"
                onClick={onCloseRef}
                aria-label="Close reference media"
                className="rounded p-1 text-[#9ca3af] hover:bg-white/5 hover:text-white cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="relative bg-[#101216]">
            {!mediaFailed ? (
              pinnedRef.mediaType === 'video' ? (
                <video
                  ref={videoRef}
                  src={pinnedRef.url}
                  controls
                  playsInline
                  onTimeUpdate={(e) => setCurrentSec(e.currentTarget.currentTime)}
                  onError={() => setMediaFailed(true)}
                  className={`w-full bg-black object-contain ${
                    expanded ? 'max-h-72' : 'max-h-44'
                  }`}
                />
              ) : (
                <img
                  src={pinnedRef.url}
                  alt={`Reference material swatch: ${pinnedRef.name}`}
                  referrerPolicy="no-referrer"
                  onError={() => setMediaFailed(true)}
                  className={`w-full object-contain ${
                    expanded ? 'max-h-96' : 'max-h-52'
                  }`}
                />
              )
            ) : (
              <div className="flex h-40 items-center justify-center p-4 text-center text-xs text-[#9ca3af]">
                Preview unavailable for this media format in the current browser.
              </div>
            )}
          </div>

          {pinnedRef.mediaType === 'video' && (
            <div className="space-y-2 border-t border-white/10 px-3 py-2">
              <div className="flex items-center justify-between gap-2">
                <form
                  onSubmit={handleJumpToTime}
                  className="flex items-center gap-1"
                >
                  <input
                    type="text"
                    value={jumpInput}
                    onChange={(e) => setJumpInput(e.target.value)}
                    placeholder="0:27"
                    aria-label="Jump to video timestamp"
                    className="w-16 rounded border border-white/10 bg-[#101216] px-2 py-1 font-mono text-[11px] text-[#f3f4f6] focus:border-[#d97706] focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="rounded border border-white/10 bg-[#1f2228] px-2 py-1 text-[11px] font-medium text-[#e5e7eb] hover:bg-[#2a2e37] cursor-pointer"
                  >
                    Jump
                  </button>
                </form>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => handleStepVideo(-0.1)}
                    aria-label="Step back 0.1 seconds"
                    title="-0.1s"
                    className="rounded border border-white/10 bg-[#1f2228] p-1 text-[#d1d5db] hover:bg-[#2a2e37] cursor-pointer"
                  >
                    <SkipBack className="h-3 w-3" />
                  </button>
                  <span className="font-mono text-[11px] text-[#a1a7b3] tabular-nums min-w-[2.4rem] text-center">
                    {formatVideoTimestamp(currentSec)}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleStepVideo(0.1)}
                    aria-label="Step forward 0.1 seconds"
                    title="+0.1s"
                    className="rounded border border-white/10 bg-[#1f2228] p-1 text-[#d1d5db] hover:bg-[#2a2e37] cursor-pointer"
                  >
                    <SkipForward className="h-3 w-3" />
                  </button>
                </div>

                <button
                  type="button"
                  onClick={handleCaptureVideoFrame}
                  className="inline-flex items-center gap-1 rounded bg-[#d97706] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#b45309] whitespace-nowrap cursor-pointer"
                >
                  {savedFrameFlash ? (
                    <>
                      <Check className="h-3 w-3" />
                      Saved
                    </>
                  ) : (
                    <>
                      <Camera className="h-3 w-3" />
                      Save PNG
                    </>
                  )}
                </button>
              </div>
            </div>
          )}

          <div className="flex items-center gap-3 border-t border-white/10 px-3 py-2">
            <label
              htmlFor="ref-opacity-slider"
              className="text-[11px] text-[#9ca3af] whitespace-nowrap"
            >
              Opacity
            </label>
            <input
              id="ref-opacity-slider"
              type="range"
              min={0.35}
              max={1}
              step={0.05}
              value={opacity}
              onChange={(e) => setOpacity(parseFloat(e.target.value))}
              className="studio-slider flex-1"
            />
            <span className="font-mono text-[11px] text-[#e5e7eb] tabular-nums">
              {Math.round(opacity * 100)}%
            </span>
          </div>
        </aside>
      )}

      {/* Shader / Note / Preset Inspector Modal */}
      {inspectedNote && (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/70 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="note-inspector-title"
        >
          <div className="flex max-h-[82vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-white/12 bg-[#17191d] shadow-2xl">
            <div className="flex items-center justify-between gap-4 border-b border-white/10 px-6 py-4">
              <div className="min-w-0">
                <h2
                  id="note-inspector-title"
                  className="truncate text-base font-semibold text-[#f3f4f6]"
                >
                  {inspectedNote.name}
                </h2>
                <p className="text-xs text-[#9ca3af]">
                  {inspectedNote.source === 'drive'
                    ? 'Google Drive asset'
                    : 'Local asset'}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {parsedPreset && (
                  <button
                    type="button"
                    onClick={() => {
                      onApplyPresetFromJson(parsedPreset!);
                      onCloseNote();
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#d97706] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#b45309] whitespace-nowrap cursor-pointer"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    Apply Preset
                  </button>
                )}
                <button
                  type="button"
                  onClick={async () => {
                    await navigator.clipboard.writeText(inspectedNote.content);
                    setCopiedNote(true);
                    window.setTimeout(() => setCopiedNote(false), 1600);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#1f2228] px-3 py-1.5 text-xs font-medium text-[#e5e7eb] hover:bg-[#2a2e37] whitespace-nowrap cursor-pointer"
                >
                  {copiedNote ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      Copy
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={onCloseNote}
                  aria-label="Close asset viewer"
                  className="rounded-lg p-1.5 text-[#9ca3af] hover:bg-white/5 hover:text-white cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-auto bg-[#101216] p-5">
              <pre className="font-mono text-xs leading-relaxed text-[#dbe2ee] whitespace-pre-wrap break-words">
                {inspectedNote.content}
              </pre>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
