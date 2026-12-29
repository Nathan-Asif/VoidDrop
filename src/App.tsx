import { useCallback, useEffect, useState } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'framer-motion';
import { GlassBackground } from './components/GlassBackground';
import { HomeView, type ActiveSessionState } from './components/HomeView';
import { Navbar } from './components/Navbar';
import { SessionRoomView } from './components/SessionRoomView';
import { fetchServerHealth, fetchSessionApi } from './lib/api';
import { deriveSessionKey, deriveSessionLookupToken, formatSessionCode, normalizeSessionCode } from './lib/crypto';
import type { ToastNotice } from './lib/types';

export default function App() {
  const [isDark, setIsDark] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('void-drop-theme');
      return saved ? saved === 'dark' : true;
    } catch {
      return true;
    }
  });

  const [activeSession, setActiveSession] = useState<ActiveSessionState | null>(null);
  const [allocatedStorageGb, setAllocatedStorageGb] = useState(100);
  const [maxSingleFileMb, setMaxSingleFileMb] = useState(50);
  const [toasts, setToasts] = useState<ToastNotice[]>([]);

  const pushToast = useCallback((message: string, tone: 'info' | 'success' | 'error' = 'info') => {
    const id = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    setToasts((prev) => [...prev.slice(-2), { id, message, tone }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3400);
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
    try {
      localStorage.setItem('void-drop-theme', isDark ? 'dark' : 'light');
    } catch {
      // Ignore storage failures
    }
  }, [isDark]);

  // Fetch server storage allocation metadata (defaults to 100 GB)
  useEffect(() => {
    fetchServerHealth()
      .then((h) => {
        if (h.allocatedStorageGb) setAllocatedStorageGb(h.allocatedStorageGb);
        if (h.maxSingleFileMb) setMaxSingleFileMb(h.maxSingleFileMb);
      })
      .catch(() => undefined);
  }, []);

  // Auto-join isolated session if opened via share link (?code=XXXX-XXXX)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const codeParam = params.get('code');
    if (!codeParam || normalizeSessionCode(codeParam).length < 4) return;

    const formatted = formatSessionCode(codeParam);
    window.history.replaceState({}, '', window.location.pathname);

    (async () => {
      try {
        const lookupToken = await deriveSessionLookupToken(formatted);
        const summary = await fetchSessionApi(lookupToken);
        const cryptoKey = await deriveSessionKey(formatted, summary.salt);
        setActiveSession({ code: formatted, lookupToken, cryptoKey, summary });
        pushToast(`Joined session ${formatted}`, 'success');
      } catch (err: unknown) {
        pushToast(
          err instanceof Error ? err.message : 'That session link expired or was deleted.',
          'error'
        );
      }
    })();
  }, [pushToast]);

  const handleSessionExpired = useCallback(
    (message: string) => {
      setActiveSession(null);
      pushToast(message, 'info');
    },
    [pushToast]
  );

  return (
    <MotionConfig reducedMotion="user">
      <div className="relative flex min-h-screen flex-col text-[#1A0D2E] dark:text-white">
        <GlassBackground isDark={isDark} />

        <Navbar
          hasActiveSession={Boolean(activeSession)}
          onGoHome={() => setActiveSession(null)}
          isDark={isDark}
          onToggleTheme={() => setIsDark((prev) => !prev)}
        />

        <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col justify-center px-4 py-10 sm:px-6 sm:py-14 lg:px-8">
          <AnimatePresence mode="wait">
            {activeSession ? (
              <motion.div
                key={`session-${activeSession.summary.id}`}
                initial={{ opacity: 0, y: 14 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -10 }}
                transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
              >
                <SessionRoomView
                  session={activeSession}
                  maxSingleFileMb={maxSingleFileMb}
                  isDark={isDark}
                  onSessionExpired={handleSessionExpired}
                  onLeave={() => setActiveSession(null)}
                  onToast={pushToast}
                />
              </motion.div>
            ) : (
              <motion.div
                key="home-view"
                initial={{ opacity: 0, y: 14 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -10 }}
                transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
              >
                <HomeView
                  allocatedStorageGb={allocatedStorageGb}
                  onEnterSession={setActiveSession}
                  onToast={pushToast}
                />
              </motion.div>
            )}
          </AnimatePresence>
        </main>

        <footer className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-2 px-4 py-6 text-xs text-violet-950/60 sm:px-6 lg:px-8 dark:text-purple-200/55">
          <span>Void Drop &middot; Isolated global sharing sessions</span>
          <span>End-to-end AES-256-GCM &middot; No account required</span>
        </footer>

        {/* Subtle glossy toast notifications */}
        <div
          className="pointer-events-none fixed bottom-5 right-5 z-50 flex flex-col items-end gap-2"
          aria-live="polite"
        >
          <AnimatePresence>
            {toasts.map((t) => (
              <motion.div
                key={t.id}
                initial={{ opacity: 0, y: 12, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 8, scale: 0.96 }}
                transition={{ duration: 0.18 }}
                className={`glass-panel pointer-events-auto rounded-xl px-4 py-2.5 text-xs font-semibold ${
                  t.tone === 'error'
                    ? 'text-rose-700 dark:text-rose-300'
                    : t.tone === 'success'
                      ? 'text-violet-800 dark:text-purple-200'
                      : 'text-[#1A0D2E] dark:text-white'
                }`}
              >
                {t.message}
              </motion.div>
            ))}
          </AnimatePresence>
        </div>
      </div>
    </MotionConfig>
  );
}
