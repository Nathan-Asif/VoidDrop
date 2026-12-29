import { Moon, Sun } from 'lucide-react';

interface NavbarProps {
  hasActiveSession: boolean;
  onGoHome: () => void;
  isDark: boolean;
  onToggleTheme: () => void;
}

export function Navbar({ hasActiveSession, onGoHome, isDark, onToggleTheme }: NavbarProps) {
  return (
    <header className="glass-nav sticky top-0 z-40">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-8 px-4 sm:px-6 lg:px-8">
        {/* Zone 1: Bold comic-display brand wordmark */}
        <button
          type="button"
          onClick={onGoHome}
          className="font-display text-2xl font-extrabold uppercase tracking-[0.04em] text-[#1A0D2E] dark:text-white whitespace-nowrap shrink-0 transition-opacity hover:opacity-85"
        >
          Void Drop
        </button>

        {/* Zone 2: Minimal navigation */}
        <nav aria-label="Primary navigation" className="flex items-center gap-6">
          <button
            type="button"
            onClick={onGoHome}
            className="text-sm font-semibold text-violet-900/75 hover:text-[#1A0D2E] dark:text-purple-200/80 dark:hover:text-white whitespace-nowrap shrink-0 transition-colors"
          >
            {hasActiveSession ? 'Switch Session' : 'Isolated Rooms'}
          </button>
        </nav>

        {/* Zone 3: Single theme action */}
        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-violet-900/15 bg-white/70 text-violet-950 transition-colors hover:bg-white dark:border-purple-200/20 dark:bg-purple-500/12 dark:text-white dark:hover:bg-purple-500/22"
          >
            {isDark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
        </div>
      </div>
    </header>
  );
}
