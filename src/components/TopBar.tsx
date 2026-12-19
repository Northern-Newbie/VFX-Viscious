import type { MaterialArchetype } from '../types/shader';

interface TopBarProps {
  activeArchetype: MaterialArchetype;
  driveUserName: string | null;
  libraryCount: number;
  onSelectArchetype: (archetype: MaterialArchetype) => void;
  onOpenExport: () => void;
  onOpenLibrary: () => void;
  onOpenDrive: () => void;
}

export function TopBar({
  activeArchetype,
  driveUserName,
  libraryCount,
  onSelectArchetype,
  onOpenExport,
  onOpenLibrary,
  onOpenDrive,
}: TopBarProps) {
  return (
    <header className="fixed top-0 left-0 right-0 z-20 flex h-14 items-center justify-between gap-8 border-b border-white/10 bg-[#111214]/95 px-6">
      {/* Zone 1: Single-line brand wordmark */}
      <a
        href="#viewport"
        onClick={(e) => e.preventDefault()}
        className="text-base font-bold tracking-tight text-[#f3f4f6] whitespace-nowrap shrink-0"
      >
        ViscousFX
      </a>

      {/* Zone 2: Concise single-line navigation links */}
      <nav
        aria-label="Shader lab navigation"
        className="hidden md:flex items-center gap-6 text-sm font-medium text-[#a1a7b3]"
      >
        <button
          type="button"
          onClick={() => onSelectArchetype('chocolate-glaze')}
          className={`pb-0.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            activeArchetype === 'chocolate-glaze'
              ? 'text-[#f3f4f6] border-b border-[#d97706]'
              : 'hover:text-[#f3f4f6]'
          }`}
        >
          Chocolate Glaze
        </button>
        <button
          type="button"
          onClick={() => onSelectArchetype('tidal-sludge')}
          className={`pb-0.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            activeArchetype === 'tidal-sludge'
              ? 'text-[#f3f4f6] border-b border-[#d97706]'
              : 'hover:text-[#f3f4f6]'
          }`}
        >
          Tidal Sludge
        </button>
        <button
          type="button"
          onClick={onOpenLibrary}
          className="pb-0.5 transition-colors hover:text-[#f3f4f6] whitespace-nowrap shrink-0 cursor-pointer"
        >
          {libraryCount > 0 ? `Library (${libraryCount})` : 'App Library'}
        </button>
        <button
          type="button"
          onClick={onOpenExport}
          className="pb-0.5 transition-colors hover:text-[#f3f4f6] whitespace-nowrap shrink-0 cursor-pointer"
        >
          Export Code
        </button>
      </nav>

      {/* Zone 3: Single primary action */}
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={onOpenLibrary}
          className="md:hidden rounded-lg border border-white/10 bg-[#1f2228] px-3 py-2 text-xs font-medium text-[#e5e7eb] hover:bg-[#2a2e37] whitespace-nowrap shrink-0 cursor-pointer"
        >
          Library{libraryCount > 0 ? ` (${libraryCount})` : ''}
        </button>
        <button
          type="button"
          onClick={onOpenDrive}
          className="rounded-lg bg-[#d97706] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#b45309] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#f59e0b] whitespace-nowrap shrink-0 cursor-pointer"
        >
          {driveUserName ? `Drive · ${driveUserName}` : 'Google Drive'}
        </button>
      </div>
    </header>
  );
}
