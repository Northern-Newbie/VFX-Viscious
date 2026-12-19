import { useState } from 'react';
import { Check, Copy, Download, HardDriveUpload, X } from 'lucide-react';
import type { ExportTarget, MudShaderParams } from '../types/shader';
import { generatePipelineCode } from '../utils/coatingMath';

interface ShaderExportModalProps {
  open: boolean;
  params: MudShaderParams;
  isDriveSignedIn: boolean;
  onClose: () => void;
  onRequestSaveToDrive: () => void;
}

const EXPORT_TABS: Array<{ id: ExportTarget; label: string; ext: string }> = [
  { id: 'unity-hlsl', label: 'Unity / VRChat HLSL', ext: 'shader' },
  { id: 'blender-bpy', label: 'Blender Python (bpy)', ext: 'py' },
  { id: 'mme-fx', label: 'MME / Ray-MMD (.fx)', ext: 'fx' },
  { id: 'glsl', label: 'WebGL GLSL', ext: 'glsl' },
];

export function ShaderExportModal({
  open,
  params,
  isDriveSignedIn,
  onClose,
  onRequestSaveToDrive,
}: ShaderExportModalProps) {
  const [target, setTarget] = useState<ExportTarget>('unity-hlsl');
  const [copied, setCopied] = useState(false);

  if (!open) return null;

  const code = generatePipelineCode(target, params);
  const currentTab = EXPORT_TABS.find((t) => t.id === target) ?? EXPORT_TABS[0];

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  const handleDownload = () => {
    const blob = new Blob([code], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `viscousfx_${params.archetype}.${currentTab.ext}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-black/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="shader-export-title"
    >
      <div className="flex max-h-[86vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-white/12 bg-[#17191d] shadow-2xl">
        <div className="flex items-center justify-between gap-4 border-b border-white/10 px-6 py-4">
          <div>
            <h2
              id="shader-export-title"
              className="text-base font-semibold text-[#f3f4f6]"
            >
              Export Pipeline Shader Parameters
            </h2>
            <p className="mt-0.5 text-xs text-[#9ca3af]">
              Generated live from your current{' '}
              {params.archetype === 'chocolate-glaze'
                ? 'Chocolate-Glaze Sheath'
                : 'Tidal-Flat Sludge'}{' '}
              values.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close shader export dialog"
            className="rounded-lg p-1.5 text-[#9ca3af] hover:bg-white/5 hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 bg-[#131519] px-6 py-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {EXPORT_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setTarget(tab.id)}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  target === tab.id
                    ? 'bg-[#262a33] text-white'
                    : 'text-[#9ca3af] hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#1f2228] px-3 py-1.5 text-xs font-medium text-[#e5e7eb] hover:bg-[#2a2e37] whitespace-nowrap shrink-0 cursor-pointer"
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  Copy Code
                </>
              )}
            </button>
            <button
              type="button"
              onClick={handleDownload}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#1f2228] px-3 py-1.5 text-xs font-medium text-[#e5e7eb] hover:bg-[#2a2e37] whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" />
              Download .{currentTab.ext}
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-auto bg-[#101216] p-5">
          <pre className="font-mono text-xs leading-relaxed text-[#dbe2ee] whitespace-pre-wrap break-words">
            <code>{code}</code>
          </pre>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 px-6 py-3.5">
          <span className="text-xs text-[#9ca3af]">
            Save the full JSON parameter preset directly to Google Drive to share with your Antigravity session.
          </span>
          <button
            type="button"
            onClick={onRequestSaveToDrive}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#d97706] px-4 py-2 text-xs font-semibold text-white hover:bg-[#b45309] whitespace-nowrap shrink-0 cursor-pointer"
          >
            <HardDriveUpload className="h-3.5 w-3.5" />
            {isDriveSignedIn
              ? 'Save Preset to Google Drive'
              : 'Connect Google Drive to Save'}
          </button>
        </div>
      </div>
    </div>
  );
}
