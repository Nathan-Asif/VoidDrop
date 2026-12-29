import { useState } from 'react';
import { motion } from 'framer-motion';
import { ArrowRight, Plus, ShieldCheck } from 'lucide-react';
import { createSessionApi, fetchSessionApi } from '../lib/api';
import {
  deriveSessionKey,
  deriveSessionLookupToken,
  formatSessionCode,
  generateSaltB64,
  generateSessionCode,
  normalizeSessionCode,
} from '../lib/crypto';
import type { SessionSummary } from '../lib/types';

export interface ActiveSessionState {
  code: string;
  lookupToken: string;
  cryptoKey: CryptoKey;
  summary: SessionSummary;
}

interface HomeViewProps {
  allocatedStorageGb: number;
  onEnterSession: (session: ActiveSessionState) => void;
  onToast: (message: string, tone?: 'info' | 'success' | 'error') => void;
}

const EXPIRY_OPTIONS = [
  { label: '10 min', seconds: 600 },
  { label: '1 hour', seconds: 3600 },
  { label: '6 hours', seconds: 21600 },
  { label: '24 hours', seconds: 86400 },
  { label: '7 days', seconds: 604800 },
];

export function HomeView({ allocatedStorageGb, onEnterSession, onToast }: HomeViewProps) {
  const [expiresInSeconds, setExpiresInSeconds] = useState(86400);
  const [useCustomCode, setUseCustomCode] = useState(false);
  const [customCode, setCustomCode] = useState('');
  const [isCreating, setIsCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const [joinCode, setJoinCode] = useState('');
  const [isJoining, setIsJoining] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);

  const handleCreateSession = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError(null);
    setIsCreating(true);

    try {
      let chosenCode = useCustomCode ? formatSessionCode(customCode) : generateSessionCode(8);
      if (normalizeSessionCode(chosenCode).length < 4 || normalizeSessionCode(chosenCode).length > 16) {
        setCreateError('Custom code must be 4 to 16 letters or numbers.');
        setIsCreating(false);
        return;
      }

      let attempts = 0;
      while (attempts < 4) {
        const lookupToken = await deriveSessionLookupToken(chosenCode);
        const salt = generateSaltB64();
        try {
          const summary = await createSessionApi({
            lookupToken,
            salt,
            expiresInSeconds,
          });
          const cryptoKey = await deriveSessionKey(chosenCode, summary.salt);
          onEnterSession({ code: chosenCode, lookupToken, cryptoKey, summary });
          onToast(`Session ${chosenCode} is live`, 'success');
          return;
        } catch (err: unknown) {
          const status = (err as { status?: number })?.status;
          if (status === 409 && !useCustomCode) {
            chosenCode = generateSessionCode(8);
            attempts += 1;
            continue;
          }
          throw err;
        }
      }
      throw new Error('Could not generate a unique code. Please try again.');
    } catch (err: unknown) {
      setCreateError(err instanceof Error ? err.message : 'Could not start session.');
    } finally {
      setIsCreating(false);
    }
  };

  const handleJoinSession = async (e: React.FormEvent) => {
    e.preventDefault();
    const formatted = formatSessionCode(joinCode);
    if (normalizeSessionCode(formatted).length < 4) {
      setJoinError('Enter at least 4 letters or numbers.');
      return;
    }

    setJoinError(null);
    setIsJoining(true);
    try {
      const lookupToken = await deriveSessionLookupToken(formatted);
      const summary = await fetchSessionApi(lookupToken);
      const cryptoKey = await deriveSessionKey(formatted, summary.salt);
      onEnterSession({ code: formatted, lookupToken, cryptoKey, summary });
      onToast(`Joined session ${formatted}`, 'success');
    } catch (err: unknown) {
      setJoinError(err instanceof Error ? err.message : 'No active session matches that code.');
    } finally {
      setIsJoining(false);
    }
  };

  return (
    <div className="mx-auto max-w-5xl space-y-10">
      {/* Big bold white comic-style hero */}
      <div className="mx-auto max-w-4xl text-center space-y-4">
        <motion.h1
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.32, ease: [0.16, 1, 0.3, 1] }}
          className="comic-heading uppercase text-[clamp(3rem,7.2vw,5.4rem)] text-[#1A0D2E] dark:text-white comic-heading-light dark:[text-shadow:0_4px_0_rgba(22,6,48,0.95),0_18px_42px_rgba(124,58,237,0.38)]"
        >
          Drop Anywhere.
          <br />
          Only Your Code Gets In.
        </motion.h1>
        <motion.p
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.32, delay: 0.06, ease: [0.16, 1, 0.3, 1] }}
          className="mx-auto max-w-2xl text-base leading-relaxed text-violet-950/80 sm:text-lg dark:text-purple-100/80"
        >
          Share encrypted text and files globally across any network in isolated, zero-login rooms. Unlimited sessions run side by side—each locked behind its own temporary uppercase code.
        </motion.p>
      </div>

      {/* Balanced 2-column glossy glass action panels */}
      <div className="grid items-stretch gap-6 lg:grid-cols-2">
        {/* Start New Isolated Session */}
        <motion.form
          initial={{ opacity: 0, y: 18 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.3, delay: 0.08, ease: [0.16, 1, 0.3, 1] }}
          onSubmit={handleCreateSession}
          className="glass-panel flex flex-col justify-between rounded-3xl p-6 sm:p-8"
        >
          <div className="space-y-6">
            <div>
              <h2 className="comic-heading uppercase text-3xl text-[#1A0D2E] sm:text-4xl dark:text-white">
                Start New Session
              </h2>
              <p className="mt-2 text-sm text-violet-950/75 dark:text-purple-100/75">
                Spin up a private encrypted room with a fresh uppercase code to share text and files across devices.
              </p>
            </div>

            <div>
              <p className="mb-2 text-xs font-semibold uppercase tracking-[0.08em] text-violet-900/70 dark:text-purple-200/75">
                Session duration
              </p>
              <div className="grid grid-cols-3 gap-1.5 rounded-2xl bg-violet-950/8 p-1 sm:grid-cols-5 dark:bg-black/35">
                {EXPIRY_OPTIONS.map((opt) => (
                  <button
                    key={opt.seconds}
                    type="button"
                    onClick={() => setExpiresInSeconds(opt.seconds)}
                    className={`min-h-[38px] rounded-xl px-2 text-xs font-semibold whitespace-nowrap transition-all ${
                      expiresInSeconds === opt.seconds
                        ? 'bg-white text-violet-950 shadow-sm dark:bg-violet-600 dark:text-white'
                        : 'text-violet-900/70 hover:text-violet-950 dark:text-purple-200/70 dark:hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="mb-2 flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-[0.08em] text-violet-900/70 dark:text-purple-200/75">
                  Access code
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setUseCustomCode((prev) => !prev);
                    setCreateError(null);
                  }}
                  className="text-xs font-semibold text-violet-700 hover:text-violet-900 dark:text-purple-300 dark:hover:text-white transition-colors"
                >
                  {useCustomCode ? 'Use random code' : 'Choose custom code'}
                </button>
              </div>
              {useCustomCode ? (
                <input
                  type="text"
                  maxLength={18}
                  value={customCode}
                  onChange={(e) => {
                    setCustomCode(formatSessionCode(e.target.value));
                    setCreateError(null);
                  }}
                  placeholder="E.G. TEAM-8421"
                  className="glass-inset code-tabular h-12 w-full rounded-xl px-4 text-base font-bold uppercase tracking-[0.16em] text-[#1A0D2E] placeholder:font-normal placeholder:tracking-normal placeholder:text-violet-900/40 focus:border-violet-400 focus:outline-none dark:text-white dark:placeholder:text-purple-300/40"
                />
              ) : (
                <p className="glass-inset rounded-xl px-4 py-3 text-xs leading-relaxed text-violet-950/70 dark:text-purple-100/70">
                  Generates an 8-character uppercase code with over 1 trillion combinations. Completely isolated from every other session.
                </p>
              )}
            </div>
          </div>

          <div className="mt-7 space-y-2.5">
            {createError && (
              <p className="text-xs font-semibold text-rose-600 dark:text-rose-300">
                {createError}
              </p>
            )}
            <button
              type="submit"
              disabled={isCreating}
              className="btn-glossy inline-flex h-13 w-full items-center justify-center gap-2 rounded-2xl px-6 text-sm font-bold text-white disabled:opacity-55 whitespace-nowrap"
            >
              <Plus className="h-4.5 w-4.5" />
              {isCreating ? 'Creating encrypted room...' : 'Create Session'}
            </button>
          </div>
        </motion.form>

        {/* Join Existing Session */}
        <motion.form
          initial={{ opacity: 0, y: 18 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.3, delay: 0.14, ease: [0.16, 1, 0.3, 1] }}
          onSubmit={handleJoinSession}
          className="glass-panel flex flex-col justify-between rounded-3xl p-6 sm:p-8"
        >
          <div className="space-y-6">
            <div>
              <h2 className="comic-heading uppercase text-3xl text-[#1A0D2E] sm:text-4xl dark:text-white">
                Join Existing Session
              </h2>
              <p className="mt-2 text-sm text-violet-950/75 dark:text-purple-100/75">
                Already have a temporary code from another device or network? Enter it below—case does not matter.
              </p>
            </div>

            <div>
              <label
                htmlFor="join-session-code"
                className="mb-2 block text-xs font-semibold uppercase tracking-[0.08em] text-violet-900/70 dark:text-purple-200/75"
              >
                Temporary code
              </label>
              <input
                id="join-session-code"
                type="text"
                autoComplete="off"
                spellCheck={false}
                maxLength={18}
                value={joinCode}
                onChange={(e) => {
                  setJoinCode(formatSessionCode(e.target.value));
                  setJoinError(null);
                }}
                placeholder="XXXX-XXXX"
                className="glass-inset code-tabular h-16 w-full rounded-2xl px-5 text-center text-3xl font-bold uppercase tracking-[0.2em] text-[#1A0D2E] placeholder:text-violet-900/30 focus:border-violet-400 focus:outline-none dark:text-white dark:placeholder:text-purple-300/25"
              />
              <p className="mt-2.5 text-xs text-violet-950/65 dark:text-purple-200/65">
                Automatically formatted to all caps. Only files and text belonging to this exact session are visible.
              </p>
            </div>
          </div>

          <div className="mt-7 space-y-2.5">
            {joinError && (
              <p className="text-xs font-semibold text-rose-600 dark:text-rose-300">
                {joinError}
              </p>
            )}
            <button
              type="submit"
              disabled={isJoining || normalizeSessionCode(joinCode).length < 4}
              className="inline-flex h-13 w-full items-center justify-center gap-2 rounded-2xl border border-violet-900/18 bg-white/80 px-6 text-sm font-bold text-violet-950 transition-all hover:bg-white active:scale-[0.985] disabled:cursor-not-allowed disabled:opacity-45 dark:border-purple-200/25 dark:bg-white/10 dark:text-white dark:hover:bg-white/18 whitespace-nowrap"
            >
              {isJoining ? 'Unlocking session...' : 'Enter Session'}
              <ArrowRight className="h-4.5 w-4.5" />
            </button>
          </div>
        </motion.form>
      </div>

      {/* Quiet unboxed security line */}
      <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 text-xs font-medium text-violet-950/65 dark:text-purple-200/65">
        <span className="inline-flex items-center gap-1.5">
          <ShieldCheck className="h-3.5 w-3.5 text-violet-600 dark:text-purple-300" />
          AES-256-GCM browser encryption
        </span>
        <span aria-hidden="true">&middot;</span>
        <span>Strictly isolated per code</span>
        <span aria-hidden="true">&middot;</span>
        <span className="code-tabular">{allocatedStorageGb} GB vault pool</span>
        <span aria-hidden="true">&middot;</span>
        <span>No login required</span>
      </div>
    </div>
  );
}
