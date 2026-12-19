import { useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import type { ConfirmDialogState } from '../types/shader';

interface ConfirmDialogProps {
  dialog: ConfirmDialogState | null;
  onClose: () => void;
}

export function ConfirmDialog({ dialog, onClose }: ConfirmDialogProps) {
  const [busy, setBusy] = useState(false);

  if (!dialog) return null;

  const handleConfirm = async () => {
    setBusy(true);
    try {
      await dialog.onConfirm();
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
    >
      <div className="w-full max-w-md rounded-xl border border-white/12 bg-[#17191d] p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                dialog.destructive
                  ? 'bg-red-500/15 text-red-400'
                  : 'bg-[#d97706]/15 text-[#f59e0b]'
              }`}
            >
              <AlertTriangle className="h-4 w-4" aria-hidden="true" />
            </div>
            <h2
              id="confirm-dialog-title"
              className="text-base font-semibold text-[#f3f4f6]"
            >
              {dialog.title}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label="Close confirmation dialog"
            className="rounded-md p-1.5 text-[#9ca3af] hover:bg-white/5 hover:text-white focus-visible:outline-2 focus-visible:outline-[#d97706]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mt-4 text-sm leading-relaxed text-[#b4bac6]">
          {dialog.description}
        </p>

        <div className="mt-6 flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="rounded-lg border border-white/10 bg-[#1f2228] px-4 py-2 text-xs font-medium text-[#d1d5db] transition-colors hover:bg-[#282c34] whitespace-nowrap shrink-0"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={busy}
            className={`rounded-lg px-4 py-2 text-xs font-semibold text-white transition-colors whitespace-nowrap shrink-0 ${
              dialog.destructive
                ? 'bg-red-600 hover:bg-red-500'
                : 'bg-[#d97706] hover:bg-[#b45309]'
            }`}
          >
            {busy ? 'Working...' : dialog.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
