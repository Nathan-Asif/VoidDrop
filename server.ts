import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  DriveApiError,
  deleteSessionBlobFromDrive,
  downloadSessionBlobFromDrive,
  getHeadlessDriveAccessToken,
  isHeadlessDriveConfigured,
  uploadSessionBlobToDrive,
} from './server/drive.ts';

interface SessionFileRecord {
  id: string;
  metaCipherB64: string;
  metaIv: string;
  contentIv: string;
  plainSize: number;
  encryptedSize: number;
  uploadedAt: string;
  driveFileId: string | null;
}

interface SessionRecord {
  id: string;
  lookupHash: string;
  salt: string;
  createdAt: string;
  expiresAt: string;
  textBlobId: string | null;
  textDriveFileId: string | null;
  textIv: string | null;
  textPlainSize: number;
  textEncryptedSize: number;
  textUpdatedAt: string | null;
  textVersion: number;
  files: SessionFileRecord[];
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

// Configurable global storage allocation constant from .env (default: 100 GB)
const envStorageGb = Number(process.env.VOID_DROP_MAX_STORAGE_GB ?? 100);
const ALLOCATED_STORAGE_GB =
  Number.isFinite(envStorageGb) && envStorageGb > 0 ? envStorageGb : 100;
const ALLOCATED_STORAGE_BYTES = ALLOCATED_STORAGE_GB * 1024 * 1024 * 1024;
const MAX_SINGLE_FILE_BYTES = 50 * 1024 * 1024;
const MAX_FILES_PER_SESSION = 50;

const LOOKUP_SECRET =
  process.env.VOID_DROP_LOOKUP_SECRET?.trim() || crypto.randomBytes(32).toString('hex');

const VAULT_BASE_DIR = process.env.VERCEL
  ? path.resolve('/tmp', 'void-drop-sessions')
  : path.resolve(process.cwd(), '.void-vault');
const INDEX_FILE = path.resolve(VAULT_BASE_DIR, 'sessions-index.json');
const UUID_BLOB_PATTERN = /^[a-f0-9-]{36}\.vdenc$/;
const HEX64_PATTERN = /^[a-f0-9]{64}$/;

function ensureVaultDir(): void {
  if (!fs.existsSync(VAULT_BASE_DIR)) {
    fs.mkdirSync(VAULT_BASE_DIR, { recursive: true, mode: 0o700 });
  }
}

function resolveBlobPath(blobId: string): string {
  const safeName = `${blobId}.vdenc`;
  if (!UUID_BLOB_PATTERN.test(safeName)) {
    throw new Error('Invalid encrypted blob identifier.');
  }
  const resolved = path.resolve(VAULT_BASE_DIR, safeName);
  if (!resolved.startsWith(VAULT_BASE_DIR + path.sep)) {
    throw new Error('Blocked unsafe blob path.');
  }
  return resolved;
}

function removeLocalBlob(blobId: string | null): void {
  if (!blobId) return;
  try {
    const filePath = resolveBlobPath(blobId);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // Already removed
  }
}

function loadSessions(): Map<string, SessionRecord> {
  ensureVaultDir();
  const map = new Map<string, SessionRecord>();
  try {
    if (!fs.existsSync(INDEX_FILE)) return map;
    const raw = fs.readFileSync(INDEX_FILE, 'utf8');
    const parsed = JSON.parse(raw) as SessionRecord[];
    if (Array.isArray(parsed)) {
      for (const s of parsed) {
        if (s && s.id && HEX64_PATTERN.test(s.lookupHash) && Array.isArray(s.files)) {
          map.set(s.lookupHash, s);
        }
      }
    }
  } catch {
    return new Map<string, SessionRecord>();
  }
  return map;
}

const sessions = loadSessions();

function persistSessions(): void {
  ensureVaultDir();
  const tmpFile = path.resolve(VAULT_BASE_DIR, `sessions.${process.pid}.tmp`);
  if (!tmpFile.startsWith(VAULT_BASE_DIR + path.sep)) return;
  fs.writeFileSync(tmpFile, JSON.stringify(Array.from(sessions.values())), {
    encoding: 'utf8',
    mode: 0o600,
  });
  fs.renameSync(tmpFile, INDEX_FILE);
}

function hashLookupToken(lookupToken: string): string {
  return crypto.createHmac('sha256', LOOKUP_SECRET).update(lookupToken).digest('hex');
}

function getSessionUsedBytes(s: SessionRecord): number {
  return s.textEncryptedSize + s.files.reduce((sum, f) => sum + f.encryptedSize, 0);
}

function getTotalAllocatedUsedBytes(): number {
  let total = 0;
  for (const s of sessions.values()) {
    total += getSessionUsedBytes(s);
  }
  return total;
}

async function cleanupSessionDriveBlobs(s: SessionRecord): Promise<void> {
  if (!isHeadlessDriveConfigured()) return;
  try {
    const token = await getHeadlessDriveAccessToken();
    if (!token) return;
    if (s.textDriveFileId) {
      await deleteSessionBlobFromDrive(token, s.textDriveFileId, s.lookupHash).catch(
        () => undefined
      );
    }
    for (const f of s.files) {
      if (f.driveFileId) {
        await deleteSessionBlobFromDrive(token, f.driveFileId, s.lookupHash).catch(
          () => undefined
        );
      }
    }
  } catch {
    // Ignore transient Drive cleanup errors
  }
}

function destroyLocalSession(lookupHash: string, s: SessionRecord): void {
  removeLocalBlob(s.textBlobId);
  for (const f of s.files) {
    removeLocalBlob(f.id);
  }
  sessions.delete(lookupHash);
}

function sweepExpiredSessions(): number {
  const now = Date.now();
  let removed = 0;
  for (const [hash, s] of sessions.entries()) {
    if (Date.parse(s.expiresAt) <= now) {
      void cleanupSessionDriveBlobs(s);
      destroyLocalSession(hash, s);
      removed += 1;
    }
  }
  if (removed > 0) {
    persistSessions();
  }
  return removed;
}

const sweepTimer = setInterval(sweepExpiredSessions, 60_000);
sweepTimer.unref();

// Per-IP rate limiter protecting session lookup endpoints from guessing attacks
const rateBuckets = new Map<string, { count: number; resetAt: number }>();
function checkRateLimit(req: Request, res: Response, next: NextFunction): void {
  const ip = req.ip || 'unknown';
  const now = Date.now();
  let bucket = rateBuckets.get(ip);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + 60_000 };
    rateBuckets.set(ip, bucket);
  }
  bucket.count += 1;
  if (rateBuckets.size > 8000) {
    for (const [k, v] of rateBuckets.entries()) {
      if (v.resetAt <= now) rateBuckets.delete(k);
    }
  }
  if (bucket.count > 180) {
    res.status(429).json({ error: 'Too many requests. Please slow down and try again.' });
    return;
  }
  next();
}

function getIsolatedSession(lookupToken: string): {
  lookupHash: string;
  session: SessionRecord;
} | null {
  if (!HEX64_PATTERN.test(lookupToken)) return null;
  const lookupHash = hashLookupToken(lookupToken);
  const s = sessions.get(lookupHash);
  if (!s) return null;
  if (Date.parse(s.expiresAt) <= Date.now()) {
    void cleanupSessionDriveBlobs(s);
    destroyLocalSession(lookupHash, s);
    persistSessions();
    return null;
  }
  return { lookupHash, session: s };
}

function serializeSessionSummary(s: SessionRecord) {
  return {
    id: s.id,
    salt: s.salt,
    createdAt: s.createdAt,
    expiresAt: s.expiresAt,
    textIv: s.textIv,
    textPlainSize: s.textPlainSize,
    textUpdatedAt: s.textUpdatedAt,
    textVersion: s.textVersion,
    usedBytes: getSessionUsedBytes(s),
    files: s.files.map((f) => ({
      id: f.id,
      metaCipherB64: f.metaCipherB64,
      metaIv: f.metaIv,
      contentIv: f.contentIv,
      plainSize: f.plainSize,
      encryptedSize: f.encryptedSize,
      uploadedAt: f.uploadedAt,
    })),
  };
}

function decodeBase64UrlJson<T>(raw: unknown): T | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    return JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as T;
  } catch {
    return null;
  }
}

function handleError(res: Response, err: unknown, fallback: string): void {
  if (err instanceof DriveApiError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  res.status(500).json({ error: err instanceof Error ? err.message : fallback });
}

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

app.get('/api/health', (_req, res) => {
  sweepExpiredSessions();
  res.json({
    ok: true,
    allocatedStorageGb: ALLOCATED_STORAGE_GB,
    allocatedStorageBytes: ALLOCATED_STORAGE_BYTES,
    usedStorageBytes: getTotalAllocatedUsedBytes(),
    maxSingleFileMb: 50,
    maxFilesPerSession: MAX_FILES_PER_SESSION,
  });
});

// Create a brand new isolated encrypted session
app.post('/api/sessions', express.json({ limit: '16kb' }), (req, res) => {
  sweepExpiredSessions();
  const body = (req.body || {}) as {
    lookupToken?: string;
    salt?: string;
    expiresInSeconds?: number;
  };

  if (!body.lookupToken || !HEX64_PATTERN.test(body.lookupToken)) {
    res.status(400).json({ error: 'Invalid session token.' });
    return;
  }
  if (!body.salt || typeof body.salt !== 'string' || body.salt.length < 16 || body.salt.length > 128) {
    res.status(400).json({ error: 'Invalid encryption salt.' });
    return;
  }
  const expiresInSeconds = Math.floor(Number(body.expiresInSeconds ?? 86400));
  if (!Number.isFinite(expiresInSeconds) || expiresInSeconds < 60 || expiresInSeconds > 604_800) {
    res.status(400).json({ error: 'Expiry must be between 1 minute and 7 days.' });
    return;
  }

  const lookupHash = hashLookupToken(body.lookupToken);
  if (sessions.has(lookupHash)) {
    res.status(409).json({ error: 'That access code is already active. Please try another code.' });
    return;
  }

  const now = new Date();
  const session: SessionRecord = {
    id: crypto.randomUUID(),
    lookupHash,
    salt: body.salt,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + expiresInSeconds * 1000).toISOString(),
    textBlobId: null,
    textDriveFileId: null,
    textIv: null,
    textPlainSize: 0,
    textEncryptedSize: 0,
    textUpdatedAt: null,
    textVersion: 0,
    files: [],
  };

  sessions.set(lookupHash, session);
  persistSessions();

  res.status(201).json(serializeSessionSummary(session));
});

// Get ONLY the isolated session matching the provided lookupToken
app.get('/api/sessions/:lookupToken', checkRateLimit, (req, res) => {
  const found = getIsolatedSession(req.params.lookupToken);
  if (!found) {
    res.status(404).json({ error: 'No active session matches that code. Check the code or start a new session.' });
    return;
  }
  res.setHeader('Cache-Control', 'no-store');
  res.json(serializeSessionSummary(found.session));
});

// Update session expiry duration
app.patch('/api/sessions/:lookupToken/expiry', checkRateLimit, express.json({ limit: '8kb' }), (req, res) => {
  const found = getIsolatedSession(req.params.lookupToken);
  if (!found) {
    res.status(404).json({ error: 'Session not found or expired.' });
    return;
  }
  const seconds = Math.floor(Number((req.body as { expiresInSeconds?: number })?.expiresInSeconds));
  if (!Number.isFinite(seconds) || seconds < 60 || seconds > 604_800) {
    res.status(400).json({ error: 'Expiry must be between 1 minute and 7 days.' });
    return;
  }
  found.session.expiresAt = new Date(Date.now() + seconds * 1000).toISOString();
  persistSessions();
  res.json(serializeSessionSummary(found.session));
});

// Save/update encrypted shared text pad for this isolated session
app.put(
  '/api/sessions/:lookupToken/text',
  checkRateLimit,
  express.raw({ type: 'application/octet-stream', limit: '5mb' }),
  async (req, res) => {
    try {
      sweepExpiredSessions();
      const found = getIsolatedSession(req.params.lookupToken);
      if (!found) {
        res.status(404).json({ error: 'Session not found or expired.' });
        return;
      }

      const meta = decodeBase64UrlJson<{ iv?: string; plainSize?: number }>(req.headers['x-text-meta']);
      const payload = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);

      if (!meta || !meta.iv || typeof meta.iv !== 'string' || meta.iv.length < 12 || meta.iv.length > 64) {
        res.status(400).json({ error: 'Invalid text encryption metadata.' });
        return;
      }

      const projectedUsed =
        getTotalAllocatedUsedBytes() - found.session.textEncryptedSize + payload.length;
      if (projectedUsed > ALLOCATED_STORAGE_BYTES) {
        res.status(507).json({
          error: `Void Drop ${ALLOCATED_STORAGE_GB} GB storage allocation is full. Wait for expired sessions to clear or shred old files.`,
        });
        return;
      }

      const prevBlobId = found.session.textBlobId;
      const prevDriveId = found.session.textDriveFileId;
      const nextBlobId = payload.length > 0 ? crypto.randomUUID() : null;
      let nextDriveId: string | null = null;

      if (payload.length > 0 && nextBlobId) {
        if (isHeadlessDriveConfigured()) {
          try {
            const hToken = await getHeadlessDriveAccessToken();
            if (hToken) {
              nextDriveId = await uploadSessionBlobToDrive(hToken, payload, {
                sessionHash: found.lookupHash,
                itemId: nextBlobId,
                itemType: 'text',
                expiresAt: found.session.expiresAt,
              });
            }
          } catch {
            // Fall back to local encrypted blob storage if Drive write transiently fails
          }
        }
        if (!nextDriveId) {
          ensureVaultDir();
          fs.writeFileSync(resolveBlobPath(nextBlobId), payload, { mode: 0o600 });
        }
      }

      removeLocalBlob(prevBlobId);
      if (prevDriveId && isHeadlessDriveConfigured()) {
        const hToken = await getHeadlessDriveAccessToken().catch(() => null);
        if (hToken) {
          await deleteSessionBlobFromDrive(hToken, prevDriveId, found.lookupHash).catch(
            () => undefined
          );
        }
      }

      found.session.textBlobId = nextBlobId;
      found.session.textDriveFileId = nextDriveId;
      found.session.textIv = meta.iv;
      found.session.textPlainSize = Math.max(0, Math.floor(Number(meta.plainSize ?? 0)));
      found.session.textEncryptedSize = payload.length;
      found.session.textUpdatedAt = new Date().toISOString();
      found.session.textVersion += 1;
      persistSessions();

      res.json(serializeSessionSummary(found.session));
    } catch (err) {
      handleError(res, err, 'Could not save encrypted text.');
    }
  }
);

// Fetch encrypted text ciphertext blob for this isolated session
app.get('/api/sessions/:lookupToken/text', checkRateLimit, async (req, res) => {
  try {
    const found = getIsolatedSession(req.params.lookupToken);
    if (!found) {
      res.status(404).json({ error: 'Session not found or expired.' });
      return;
    }

    const s = found.session;
    if (!s.textBlobId || !s.textIv || s.textEncryptedSize === 0) {
      res.status(204).end();
      return;
    }

    let payload: Buffer | null = null;
    if (s.textDriveFileId && isHeadlessDriveConfigured()) {
      const hToken = await getHeadlessDriveAccessToken();
      if (hToken) {
        payload = await downloadSessionBlobFromDrive(hToken, s.textDriveFileId, found.lookupHash);
      }
    } else {
      const p = resolveBlobPath(s.textBlobId);
      if (fs.existsSync(p)) {
        payload = fs.readFileSync(p);
      }
    }

    if (!payload) {
      res.status(204).end();
      return;
    }

    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Length', String(payload.length));
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Text-Iv', s.textIv);
    res.setHeader('X-Text-Version', String(s.textVersion));
    res.send(payload);
  } catch (err) {
    handleError(res, err, 'Could not load encrypted text.');
  }
});

// Upload encrypted file strictly inside this isolated session (enforces 100GB cap)
app.post(
  '/api/sessions/:lookupToken/files',
  checkRateLimit,
  express.raw({ type: 'application/octet-stream', limit: `${MAX_SINGLE_FILE_BYTES}b` }),
  async (req, res) => {
    try {
      sweepExpiredSessions();
      const found = getIsolatedSession(req.params.lookupToken);
      if (!found) {
        res.status(404).json({ error: 'Session not found or expired.' });
        return;
      }

      if (found.session.files.length >= MAX_FILES_PER_SESSION) {
        res.status(400).json({ error: `Each session supports up to ${MAX_FILES_PER_SESSION} files.` });
        return;
      }

      const payload = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (payload.length === 0 || payload.length > MAX_SINGLE_FILE_BYTES) {
        res.status(400).json({ error: 'File payload is empty or exceeds the 50 MB per-file limit.' });
        return;
      }

      if (getTotalAllocatedUsedBytes() + payload.length > ALLOCATED_STORAGE_BYTES) {
        res.status(507).json({
          error: `Void Drop ${ALLOCATED_STORAGE_GB} GB storage allocation is full. Wait for expired sessions to clear or shred old files.`,
        });
        return;
      }

      const meta = decodeBase64UrlJson<{
        metaCipherB64?: string;
        metaIv?: string;
        contentIv?: string;
        plainSize?: number;
      }>(req.headers['x-file-meta']);

      if (
        !meta ||
        !meta.metaCipherB64 ||
        typeof meta.metaCipherB64 !== 'string' ||
        meta.metaCipherB64.length > 4096 ||
        !meta.metaIv ||
        typeof meta.metaIv !== 'string' ||
        meta.metaIv.length < 12 ||
        !meta.contentIv ||
        typeof meta.contentIv !== 'string' ||
        meta.contentIv.length < 12
      ) {
        res.status(400).json({ error: 'Invalid encrypted file metadata.' });
        return;
      }

      const fileId = crypto.randomUUID();
      let driveFileId: string | null = null;

      if (isHeadlessDriveConfigured()) {
        try {
          const hToken = await getHeadlessDriveAccessToken();
          if (hToken) {
            driveFileId = await uploadSessionBlobToDrive(hToken, payload, {
              sessionHash: found.lookupHash,
              itemId: fileId,
              itemType: 'file',
              expiresAt: found.session.expiresAt,
            });
          }
        } catch {
          // Fall back to local encrypted blob storage
        }
      }

      if (!driveFileId) {
        ensureVaultDir();
        fs.writeFileSync(resolveBlobPath(fileId), payload, { mode: 0o600 });
      }

      const fileRecord: SessionFileRecord = {
        id: fileId,
        metaCipherB64: meta.metaCipherB64,
        metaIv: meta.metaIv,
        contentIv: meta.contentIv,
        plainSize: Math.max(0, Math.floor(Number(meta.plainSize ?? 0))),
        encryptedSize: payload.length,
        uploadedAt: new Date().toISOString(),
        driveFileId,
      };

      found.session.files.unshift(fileRecord);
      persistSessions();

      res.status(201).json(serializeSessionSummary(found.session));
    } catch (err) {
      handleError(res, err, 'Could not upload encrypted file.');
    }
  }
);

// Download encrypted file strictly verified to belong to this isolated session
app.get('/api/sessions/:lookupToken/files/:fileId', checkRateLimit, async (req, res) => {
  try {
    const found = getIsolatedSession(req.params.lookupToken);
    if (!found) {
      res.status(404).json({ error: 'Session not found or expired.' });
      return;
    }

    const fileRec = found.session.files.find((f) => f.id === req.params.fileId);
    if (!fileRec) {
      res.status(404).json({ error: 'File not found in this isolated session.' });
      return;
    }

    let payload: Buffer | null = null;
    if (fileRec.driveFileId && isHeadlessDriveConfigured()) {
      const hToken = await getHeadlessDriveAccessToken();
      if (hToken) {
        payload = await downloadSessionBlobFromDrive(hToken, fileRec.driveFileId, found.lookupHash);
      }
    } else {
      const p = resolveBlobPath(fileRec.id);
      if (fs.existsSync(p)) {
        payload = fs.readFileSync(p);
      }
    }

    if (!payload) {
      res.status(404).json({ error: 'Encrypted file payload is no longer available.' });
      return;
    }

    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Length', String(payload.length));
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Iv', fileRec.contentIv);
    res.send(payload);
  } catch (err) {
    handleError(res, err, 'Could not download encrypted file.');
  }
});

// Delete a single file strictly inside this isolated session
app.delete('/api/sessions/:lookupToken/files/:fileId', checkRateLimit, async (req, res) => {
  try {
    const found = getIsolatedSession(req.params.lookupToken);
    if (!found) {
      res.status(404).json({ error: 'Session not found or expired.' });
      return;
    }

    const idx = found.session.files.findIndex((f) => f.id === req.params.fileId);
    if (idx === -1) {
      res.status(404).json({ error: 'File not found in this isolated session.' });
      return;
    }

    const [removed] = found.session.files.splice(idx, 1);
    removeLocalBlob(removed.id);
    if (removed.driveFileId && isHeadlessDriveConfigured()) {
      const hToken = await getHeadlessDriveAccessToken().catch(() => null);
      if (hToken) {
        await deleteSessionBlobFromDrive(hToken, removed.driveFileId, found.lookupHash).catch(
          () => undefined
        );
      }
    }
    persistSessions();
    res.json(serializeSessionSummary(found.session));
  } catch (err) {
    handleError(res, err, 'Could not delete file.');
  }
});

// Shred entire isolated session and all its encrypted blobs
app.delete('/api/sessions/:lookupToken', checkRateLimit, async (req, res) => {
  try {
    const found = getIsolatedSession(req.params.lookupToken);
    if (!found) {
      res.status(404).json({ error: 'Session not found or already shredded.' });
      return;
    }

    await cleanupSessionDriveBlobs(found.session);
    destroyLocalSession(found.lookupHash, found.session);
    persistSessions();
    res.json({ deleted: true });
  } catch (err) {
    handleError(res, err, 'Could not shred session.');
  }
});

app.use('/api/*', (_req, res) => {
  res.status(404).json({ error: 'API route not found.' });
});

app.use(
  (
    err: { type?: string; status?: number; message?: string },
    _req: Request,
    res: Response,
    _next: NextFunction
  ) => {
    if (err?.type === 'entity.too.large') {
      res.status(413).json({ error: 'Encrypted payload exceeds the 50 MB per-file limit.' });
      return;
    }
    const status =
      typeof err?.status === 'number' && err.status >= 400 && err.status < 600
        ? err.status
        : 500;
    res.status(status).json({ error: err?.message || 'Unexpected server error.' });
  }
);

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT || 3000);
  app.listen(port, '0.0.0.0', () => {
    console.log(
      `Void Drop listening on http://localhost:${port} (storage cap: ${ALLOCATED_STORAGE_GB} GB)`
    );
  });
}

if (!process.env.VERCEL) {
  startServer();
}

export default app;
