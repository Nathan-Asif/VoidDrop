import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Check,
  Copy,
  Download,
  File as FileIcon,
  Link2,
  LogOut,
  QrCode,
  RefreshCw,
  Save,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  deleteSessionFileApi,
  downloadSessionFileApi,
  fetchSessionApi,
  fetchSessionTextApi,
  saveSessionTextApi,
  shredSessionApi,
  updateSessionExpiryApi,
  uploadSessionFileApi,
} from '../lib/api';
import {
  decryptBytes,
  decryptFileMeta,
  decryptText,
  encryptBytes,
  encryptFileMeta,
  encryptText,
  formatBytes,
  formatTimeRemaining,
} from '../lib/crypto';
import type { DecryptedSessionFile, SessionFileEntry, SessionSummary } from '../lib/types';
import { ConfirmModal } from './ConfirmModal';
import type { ActiveSessionState } from './HomeView';
import { QrCodeCard } from './QrCodeCard';

interface SessionRoomViewProps {
  session: ActiveSessionState;
  maxSingleFileMb: number;
  isDark: boolean;
  onSessionExpired: (message: string) => void;
  onLeave: () => void;
  onToast: (message: string, tone?: 'info' | 'success' | 'error') => void;
}

const EXPIRY_CHOICES = [
  { label: '1h', seconds: 3600 },
  { label: '6h', seconds: 21600 },
  { label: '24h', seconds: 86400 },
  { label: '7d', seconds: 604800 },
];

export function SessionRoomView({
  session,
  maxSingleFileMb,
  isDark,
  onSessionExpired,
  onLeave,
  onToast,
}: SessionRoomViewProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const lastRemoteTextVersionRef = useRef<number>(-1);
  const textDirtyRef = useRef(false);

  const [summary, setSummary] = useState<SessionSummary>(session.summary);
  const [textValue, setTextValue] = useState('');
  const [isDirty, setIsDirty] = useState(false);
  const [isSavingText, setIsSavingText] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [copiedKey, setCopiedKey] = useState<'code' | 'link' | 'text' | null>(null);
  const [showQr, setShowQr] = useState(false);

  const [decryptedFiles, setDecryptedFiles] = useState<DecryptedSessionFile[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [uploadStatus, setUploadStatus] = useState<{ label: string; pct: number } | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);

  const [fileToDelete, setFileToDelete] = useState<DecryptedSessionFile | null>(null);
  const [confirmShredOpen, setConfirmShredOpen] = useState(false);
  const [isMutating, setIsMutating] = useState(false);

  const shareUrl = `${window.location.origin}${window.location.pathname}?code=${encodeURIComponent(session.code)}`;

  const [countdownLabel, setCountdownLabel] = useState(() =>
    formatTimeRemaining(session.summary.expiresAt)
  );

  useEffect(() => {
    textDirtyRef.current = isDirty;
  }, [isDirty]);

  useEffect(() => {
    const tick = () => setCountdownLabel(formatTimeRemaining(summary.expiresAt));
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [summary.expiresAt]);

  const decodeFileEntries = useCallback(
    async (entries: SessionFileEntry[]): Promise<DecryptedSessionFile[]> => {
      const out: DecryptedSessionFile[] = [];
      for (const entry of entries) {
        try {
          const meta = await decryptFileMeta(
            session.cryptoKey,
            entry.metaCipherB64,
            entry.metaIv
          );
          out.push({
            id: entry.id,
            name: meta.name,
            size: meta.size,
            type: meta.type || 'application/octet-stream',
            encryptedSize: entry.encryptedSize,
            contentIv: entry.contentIv,
            uploadedAt: entry.uploadedAt,
          });
        } catch {
          // Skip entries that fail decryption
        }
      }
      return out;
    },
    [session.cryptoKey]
  );

  const syncRoom = useCallback(
    async (showSpinner = false) => {
      if (showSpinner) setIsSyncing(true);
      try {
        const latest = await fetchSessionApi(session.lookupToken);
        setSummary(latest);
        const decodedList = await decodeFileEntries(latest.files);
        setDecryptedFiles(decodedList);

        if (
          latest.textVersion !== lastRemoteTextVersionRef.current &&
          (!textDirtyRef.current || showSpinner)
        ) {
          if (latest.textIv && latest.textVersion > 0) {
            const textPayload = await fetchSessionTextApi(session.lookupToken);
            if (textPayload && textPayload.ivB64) {
              const plain = await decryptText(
                session.cryptoKey,
                textPayload.cipher,
                textPayload.ivB64
              );
              setTextValue(plain);
              setIsDirty(false);
            } else {
              setTextValue('');
              setIsDirty(false);
            }
          }
          lastRemoteTextVersionRef.current = latest.textVersion;
        }
      } catch (err: unknown) {
        const status = (err as { status?: number })?.status;
        if (status === 404) {
          onSessionExpired('This session expired or was shredded from another device.');
        }
      } finally {
        if (showSpinner) setIsSyncing(false);
      }
    },
    [decodeFileEntries, onSessionExpired, session.cryptoKey, session.lookupToken]
  );

  useEffect(() => {
    void syncRoom(true);
    const interval = window.setInterval(() => {
      void syncRoom(false);
    }, 4000);
    return () => window.clearInterval(interval);
  }, [syncRoom]);

  const handleSaveText = async () => {
    setIsSavingText(true);
    try {
      const { cipher, ivB64, plainSize } = await encryptText(session.cryptoKey, textValue);
      const updated = await saveSessionTextApi(session.lookupToken, cipher, ivB64, plainSize);
      setSummary(updated);
      lastRemoteTextVersionRef.current = updated.textVersion;
      setIsDirty(false);
      onToast('Encrypted text synced', 'success');
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : 'Could not save text', 'error');
    } finally {
      setIsSavingText(false);
    }
  };

  const handleClearText = async () => {
    setTextValue('');
    setIsDirty(true);
    setIsSavingText(true);
    try {
      const updated = await saveSessionTextApi(
        session.lookupToken,
        new Uint8Array(0),
        btoa('0123456789ab'),
        0
      );
      setSummary(updated);
      lastRemoteTextVersionRef.current = updated.textVersion;
      setIsDirty(false);
      onToast('Shared text cleared', 'info');
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : 'Could not clear text', 'error');
    } finally {
      setIsSavingText(false);
    }
  };

  const handleUploadFiles = async (incoming: FileList | File[]) => {
    const list = Array.from(incoming);
    if (list.length === 0) return;
    setFileError(null);

    const maxBytes = maxSingleFileMb * 1024 * 1024;
    for (let i = 0; i < list.length; i++) {
      const file = list[i];
      if (file.size > maxBytes) {
        setFileError(`"${file.name}" exceeds the ${maxSingleFileMb} MB per-file limit.`);
        continue;
      }

      try {
        setUploadStatus({
          label: `Encrypting ${file.name} (${i + 1}/${list.length})`,
          pct: Math.round(((i + 0.35) / list.length) * 100),
        });

        const rawBytes = await file.arrayBuffer();
        const { cipher, ivB64: contentIv } = await encryptBytes(session.cryptoKey, rawBytes);
        const { metaCipherB64, metaIv } = await encryptFileMeta(session.cryptoKey, {
          name: file.name,
          size: file.size,
          type: file.type || 'application/octet-stream',
        });

        setUploadStatus({
          label: `Uploading ${file.name} (${i + 1}/${list.length})`,
          pct: Math.round(((i + 0.8) / list.length) * 100),
        });

        const updated = await uploadSessionFileApi(session.lookupToken, cipher, {
          metaCipherB64,
          metaIv,
          contentIv,
          plainSize: file.size,
        });

        setSummary(updated);
        const decoded = await decodeFileEntries(updated.files);
        setDecryptedFiles(decoded);
        onToast(`Uploaded ${file.name}`, 'success');
      } catch (err: unknown) {
        setFileError(err instanceof Error ? err.message : `Failed to upload ${file.name}.`);
      }
    }

    setUploadStatus(null);
  };

  const handleDownloadFile = async (file: DecryptedSessionFile) => {
    setDownloadingId(file.id);
    setFileError(null);
    try {
      const fetched = await downloadSessionFileApi(session.lookupToken, file.id);
      const plainBytes = await decryptBytes(
        session.cryptoKey,
        fetched.cipher,
        fetched.contentIv || file.contentIv
      );
      const blob = new Blob([plainBytes as BlobPart], { type: file.type });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = file.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err: unknown) {
      setFileError(err instanceof Error ? err.message : 'Could not decrypt and download file.');
    } finally {
      setDownloadingId(null);
    }
  };

  const handleDownloadAll = () => {
    decryptedFiles.forEach((f, idx) => {
      window.setTimeout(() => {
        void handleDownloadFile(f);
      }, idx * 280);
    });
  };

  const handleConfirmDeleteFile = async () => {
    if (!fileToDelete) return;
    setIsMutating(true);
    try {
      const updated = await deleteSessionFileApi(session.lookupToken, fileToDelete.id);
      setSummary(updated);
      setDecryptedFiles(await decodeFileEntries(updated.files));
      onToast(`Removed ${fileToDelete.name}`, 'info');
      setFileToDelete(null);
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : 'Could not delete file', 'error');
    } finally {
      setIsMutating(false);
    }
  };

  const handleConfirmShredSession = async () => {
    setIsMutating(true);
    try {
      await shredSessionApi(session.lookupToken);
      setConfirmShredOpen(false);
      onSessionExpired(`Session ${session.code} has been permanently shredded.`);
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : 'Could not shred session', 'error');
    } finally {
      setIsMutating(false);
    }
  };

  const handleExtendExpiry = async (seconds: number) => {
    try {
      const updated = await updateSessionExpiryApi(session.lookupToken, seconds);
      setSummary(updated);
      onToast('Session timer updated', 'success');
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : 'Could not update expiry', 'error');
    }
  };

  const copyText = async (key: 'code' | 'link' | 'text', value: string, message: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      onToast(message, 'success');
      window.setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      onToast('Clipboard access blocked', 'error');
    }
  };

  const downloadTextAsFile = () => {
    if (!textValue) return;
    const blob = new Blob([textValue], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `void-drop-${session.code}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      {/* Glossy Isolated Session Header */}
      <div className="glass-panel rounded-3xl p-5 sm:p-7">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
          <div className="space-y-2">
            <p className="text-xs font-semibold uppercase tracking-[0.1em] text-violet-700 dark:text-purple-300">
              Isolated Session Code
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="comic-heading code-tabular text-4xl sm:text-5xl tracking-[0.14em] text-[#1A0D2E] dark:text-white comic-heading-light dark:[text-shadow:0_3px_0_rgba(22,6,48,0.95),0_12px_28px_rgba(124,58,237,0.35)]">
                {session.code}
              </h1>
              <button
                type="button"
                onClick={() => copyText('code', session.code, 'Code copied')}
                className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-violet-900/15 bg-white/75 px-3.5 text-xs font-semibold text-violet-950 transition-colors hover:bg-white dark:border-purple-200/20 dark:bg-white/10 dark:text-white dark:hover:bg-white/16 whitespace-nowrap"
              >
                {copiedKey === 'code' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedKey === 'code' ? 'Copied' : 'Copy Code'}
              </button>
              <button
                type="button"
                onClick={() => copyText('link', shareUrl, 'Share link copied')}
                className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-violet-900/15 bg-white/75 px-3.5 text-xs font-semibold text-violet-950 transition-colors hover:bg-white dark:border-purple-200/20 dark:bg-white/10 dark:text-white dark:hover:bg-white/16 whitespace-nowrap"
              >
                {copiedKey === 'link' ? <Check className="h-3.5 w-3.5" /> : <Link2 className="h-3.5 w-3.5" />}
                {copiedKey === 'link' ? 'Copied' : 'Copy Link'}
              </button>
              <button
                type="button"
                onClick={() => setShowQr((prev) => !prev)}
                className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-violet-900/15 bg-white/75 px-3.5 text-xs font-semibold text-violet-950 transition-colors hover:bg-white dark:border-purple-200/20 dark:bg-white/10 dark:text-white dark:hover:bg-white/16 whitespace-nowrap"
              >
                <QrCode className="h-3.5 w-3.5" />
                {showQr ? 'Hide QR' : 'QR'}
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-violet-950/70 dark:text-purple-100/70">
              <span className="code-tabular">{countdownLabel}</span>
              <span aria-hidden="true">&middot;</span>
              <span>
                {decryptedFiles.length} {decryptedFiles.length === 1 ? 'file' : 'files'}
              </span>
              <span aria-hidden="true">&middot;</span>
              <span className="code-tabular">{formatBytes(summary.usedBytes)} used</span>
              <span aria-hidden="true">&middot;</span>
              <span>Encrypted with AES-256-GCM</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 rounded-xl bg-violet-950/8 p-1 dark:bg-black/35">
              {EXPIRY_CHOICES.map((c) => (
                <button
                  key={c.seconds}
                  type="button"
                  onClick={() => handleExtendExpiry(c.seconds)}
                  title={`Reset expiry to ${c.label}`}
                  className="h-8 rounded-lg px-2.5 text-xs font-semibold text-violet-900/75 transition-colors hover:bg-white hover:text-violet-950 dark:text-purple-200/75 dark:hover:bg-violet-600 dark:hover:text-white whitespace-nowrap"
                >
                  {c.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => void syncRoom(true)}
              aria-label="Sync session"
              className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-violet-900/15 bg-white/75 text-violet-950 transition-colors hover:bg-white dark:border-purple-200/20 dark:bg-white/10 dark:text-white dark:hover:bg-white/16"
            >
              <RefreshCw className={`h-4 w-4 ${isSyncing ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onLeave}
              className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-violet-900/15 bg-white/75 px-3.5 text-xs font-semibold text-violet-950 transition-colors hover:bg-white dark:border-purple-200/20 dark:bg-white/10 dark:text-white dark:hover:bg-white/16 whitespace-nowrap"
            >
              <LogOut className="h-3.5 w-3.5" />
              Leave
            </button>
            <button
              type="button"
              onClick={() => setConfirmShredOpen(true)}
              className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-rose-500/35 bg-rose-500/12 px-3.5 text-xs font-semibold text-rose-700 transition-colors hover:bg-rose-500/22 dark:text-rose-300 whitespace-nowrap"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Shred
            </button>
          </div>
        </div>

        <AnimatePresence>
          {showQr && (
            <motion.div
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.2 }}
              className="mt-5 max-w-xs"
            >
              <QrCodeCard shareUrl={shareUrl} code={session.code} isDark={isDark} />
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Main 2-column AirForShare isolated workspace */}
      <div className="grid items-stretch gap-6 lg:grid-cols-12">
        {/* Shared Encrypted Text Pad */}
        <section className="glass-panel flex flex-col rounded-3xl p-5 sm:p-7 lg:col-span-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="comic-heading uppercase text-2xl sm:text-3xl text-[#1A0D2E] dark:text-white">
                Shared Text
              </h2>
              <p className="mt-1 text-xs text-violet-950/65 dark:text-purple-200/65">
                {isDirty
                  ? 'Unsaved edits — press Save & Sync to share'
                  : summary.textUpdatedAt
                    ? `Synced ${new Date(summary.textUpdatedAt).toLocaleTimeString()}`
                    : 'Paste notes, links, or code for devices in this room'}
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => copyText('text', textValue, 'Text copied')}
                disabled={!textValue}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-violet-900/15 bg-white/70 px-3 text-xs font-semibold text-violet-950 transition-colors hover:bg-white disabled:opacity-40 dark:border-purple-200/18 dark:bg-white/8 dark:text-white dark:hover:bg-white/14 whitespace-nowrap"
              >
                {copiedKey === 'text' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                Copy
              </button>
              <button
                type="button"
                onClick={downloadTextAsFile}
                disabled={!textValue}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-violet-900/15 bg-white/70 px-3 text-xs font-semibold text-violet-950 transition-colors hover:bg-white disabled:opacity-40 dark:border-purple-200/18 dark:bg-white/8 dark:text-white dark:hover:bg-white/14 whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5" />
                .txt
              </button>
            </div>
          </div>

          <textarea
            value={textValue}
            onChange={(e) => {
              setTextValue(e.target.value);
              setIsDirty(true);
            }}
            placeholder="Type or paste anything here. It stays encrypted and visible only to this session code..."
            className="glass-inset min-h-[280px] flex-1 resize-none rounded-2xl p-4 font-mono text-sm leading-relaxed text-[#1A0D2E] placeholder:text-violet-900/35 focus:border-violet-400 focus:outline-none dark:text-white dark:placeholder:text-purple-200/30"
          />

          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              onClick={handleClearText}
              disabled={!textValue && !summary.textIv}
              className="text-xs font-semibold text-violet-900/65 hover:text-rose-600 disabled:opacity-35 dark:text-purple-200/65 dark:hover:text-rose-300 transition-colors"
            >
              Clear text
            </button>
            <button
              type="button"
              onClick={handleSaveText}
              disabled={isSavingText || !isDirty}
              className="btn-glossy inline-flex h-10 items-center gap-2 rounded-xl px-5 text-xs font-bold text-white disabled:opacity-45 whitespace-nowrap"
            >
              <Save className="h-3.5 w-3.5" />
              {isSavingText ? 'Encrypting...' : 'Save & Sync'}
            </button>
          </div>
        </section>

        {/* Encrypted File Locker */}
        <section className="glass-panel flex flex-col rounded-3xl p-5 sm:p-7 lg:col-span-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="comic-heading uppercase text-2xl sm:text-3xl text-[#1A0D2E] dark:text-white">
                Shared Files
              </h2>
              <p className="mt-1 text-xs text-violet-950/65 dark:text-purple-200/65">
                Up to {maxSingleFileMb} MB per file &middot; real names encrypted before upload
              </p>
            </div>
            {decryptedFiles.length > 1 && (
              <button
                type="button"
                onClick={handleDownloadAll}
                className="btn-glossy inline-flex h-9 items-center gap-1.5 rounded-xl px-3.5 text-xs font-bold text-white whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5" />
                Download all
              </button>
            )}
          </div>

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              void handleUploadFiles(e.dataTransfer.files);
            }}
            onClick={() => fileInputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
            className={`flex min-h-[126px] cursor-pointer flex-col items-center justify-center rounded-2xl border border-dashed px-4 py-6 text-center transition-all ${
              isDragging
                ? 'border-violet-400 bg-violet-500/18 scale-[1.01]'
                : 'border-violet-900/22 bg-white/40 hover:border-violet-500/60 hover:bg-violet-500/8 dark:border-purple-200/22 dark:bg-black/25 dark:hover:border-purple-300/60 dark:hover:bg-purple-500/10'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              multiple
              onChange={(e) => {
                if (e.target.files) void handleUploadFiles(e.target.files);
                e.target.value = '';
              }}
              className="hidden"
            />
            <Upload className="h-5.5 w-5.5 text-violet-700 dark:text-purple-300" />
            <p className="mt-2 text-sm font-semibold text-[#1A0D2E] dark:text-white">
              Drop files here or click to upload
            </p>
            <p className="mt-1 text-xs text-violet-950/60 dark:text-purple-200/60">
              Instant encrypted sync for everyone inside {session.code}
            </p>
          </div>

          {uploadStatus && (
            <div className="mt-3 space-y-1.5">
              <div className="flex items-center justify-between text-xs text-violet-950/75 dark:text-purple-100/75">
                <span className="truncate">{uploadStatus.label}</span>
                <span className="code-tabular shrink-0">{uploadStatus.pct}%</span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-violet-950/12 dark:bg-white/10">
                <motion.div
                  initial={{ width: 0 }}
                  animate={{ width: `${uploadStatus.pct}%` }}
                  className="h-full rounded-full bg-violet-600 dark:bg-purple-400"
                />
              </div>
            </div>
          )}

          {fileError && (
            <p className="mt-3 text-xs font-semibold text-rose-600 dark:text-rose-300">
              {fileError}
            </p>
          )}

          <div className="mt-4 flex-1">
            {decryptedFiles.length === 0 ? (
              <div className="glass-inset flex h-full min-h-[140px] flex-col items-center justify-center rounded-2xl p-6 text-center">
                <p className="text-sm font-semibold text-violet-950/75 dark:text-purple-100/75">
                  No files in this session yet
                </p>
                <p className="mt-1 text-xs text-violet-950/55 dark:text-purple-200/55">
                  Files uploaded here stay invisible to every other code.
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-violet-900/10 rounded-2xl border border-violet-900/10 bg-white/45 dark:divide-purple-200/10 dark:border-purple-200/12 dark:bg-black/25">
                {decryptedFiles.map((file) => (
                  <li
                    key={file.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <FileIcon className="h-4.5 w-4.5 shrink-0 text-violet-700 dark:text-purple-300" />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-[#1A0D2E] dark:text-white">
                          {file.name}
                        </p>
                        <p className="code-tabular text-xs text-violet-950/60 dark:text-purple-200/60">
                          {formatBytes(file.size)} &middot; {new Date(file.uploadedAt).toLocaleTimeString()}
                        </p>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleDownloadFile(file)}
                        disabled={downloadingId === file.id}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-violet-900/15 bg-white/80 px-3 text-xs font-semibold text-violet-950 transition-colors hover:bg-white disabled:opacity-50 dark:border-purple-200/20 dark:bg-white/10 dark:text-white dark:hover:bg-white/18 whitespace-nowrap"
                      >
                        <Download className="h-3.5 w-3.5" />
                        {downloadingId === file.id ? 'Decrypting...' : 'Download'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setFileToDelete(file)}
                        aria-label={`Delete ${file.name}`}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-violet-900/55 transition-colors hover:bg-rose-500/15 hover:text-rose-600 dark:text-purple-200/55 dark:hover:text-rose-300"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </div>

      <ConfirmModal
        open={Boolean(fileToDelete)}
        title="Delete this file?"
        description={
          fileToDelete
            ? `Permanently delete "${fileToDelete.name}" (${formatBytes(fileToDelete.size)}) from session ${session.code}?`
            : ''
        }
        confirmLabel="Delete file"
        isBusy={isMutating}
        onConfirm={handleConfirmDeleteFile}
        onCancel={() => setFileToDelete(null)}
      />

      <ConfirmModal
        open={confirmShredOpen}
        title="Shred entire session?"
        description={`This permanently deletes session ${session.code} along with all shared text and ${decryptedFiles.length} encrypted ${decryptedFiles.length === 1 ? 'file' : 'files'}. Nobody with this code will be able to access it again.`}
        confirmLabel="Shred session"
        isBusy={isMutating}
        onConfirm={handleConfirmShredSession}
        onCancel={() => setConfirmShredOpen(false)}
      />
    </div>
  );
}
