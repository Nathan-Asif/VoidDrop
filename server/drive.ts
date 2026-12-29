const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const VAULT_FOLDER_NAME = 'Void Drop Vault';
const DRIVE_ID_PATTERN = /^[a-zA-Z0-9_-]{8,128}$/;

export class DriveApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export function isValidDriveId(id: string): boolean {
  return DRIVE_ID_PATTERN.test(id);
}

let cachedHeadlessToken: { token: string; expiresAt: number } | null = null;

export function isHeadlessDriveConfigured(): boolean {
  return Boolean(
    process.env.GOOGLE_CLIENT_ID?.trim() &&
      process.env.GOOGLE_CLIENT_SECRET?.trim() &&
      process.env.GOOGLE_DRIVE_REFRESH_TOKEN?.trim()
  );
}

export async function getHeadlessDriveAccessToken(): Promise<string | null> {
  if (!isHeadlessDriveConfigured()) {
    return null;
  }
  const now = Date.now();
  if (cachedHeadlessToken && cachedHeadlessToken.expiresAt - 60_000 > now) {
    return cachedHeadlessToken.token;
  }

  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID!.trim(),
    client_secret: process.env.GOOGLE_CLIENT_SECRET!.trim(),
    refresh_token: process.env.GOOGLE_DRIVE_REFRESH_TOKEN!.trim(),
    grant_type: 'refresh_token',
  });

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
  });

  if (!res.ok) {
    cachedHeadlessToken = null;
    throw new DriveApiError('Failed to refresh server Google Drive credentials.', 502);
  }

  const data = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!data.access_token) {
    throw new DriveApiError('Google did not return an access token.', 502);
  }

  cachedHeadlessToken = {
    token: data.access_token,
    expiresAt: now + (data.expires_in ?? 3500) * 1000,
  };
  return data.access_token;
}

async function driveFetch(url: string, accessToken: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${accessToken}`);
  const res = await fetch(url, { ...init, headers });

  if (res.status === 401) {
    cachedHeadlessToken = null;
    throw new DriveApiError('Google Drive server session expired.', 401);
  }
  if (res.status === 403) {
    throw new DriveApiError('Access denied by Google Drive permissions.', 403);
  }
  return res;
}

export async function ensureVaultFolder(accessToken: string): Promise<string> {
  const envFolderId = process.env.GOOGLE_DRIVE_FOLDER_ID?.trim();
  if (envFolderId && isValidDriveId(envFolderId)) {
    const checkRes = await driveFetch(
      `${DRIVE_API}/files/${encodeURIComponent(envFolderId)}?fields=id,mimeType,trashed`,
      accessToken
    );
    if (checkRes.ok) {
      const folder = (await checkRes.json()) as {
        id: string;
        mimeType?: string;
        trashed?: boolean;
      };
      if (folder.mimeType === 'application/vnd.google-apps.folder' && !folder.trashed) {
        return folder.id;
      }
    }
  }

  const query = encodeURIComponent(
    `name = '${VAULT_FOLDER_NAME}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false and appProperties has { key='voidDropFolder' and value='true' }`
  );
  const searchRes = await driveFetch(
    `${DRIVE_API}/files?q=${query}&fields=files(id)&pageSize=5`,
    accessToken
  );

  if (searchRes.ok) {
    const data = (await searchRes.json()) as { files?: Array<{ id: string }> };
    if (data.files && data.files.length > 0) {
      return data.files[0].id;
    }
  }

  const createRes = await driveFetch(`${DRIVE_API}/files?fields=id`, accessToken, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: VAULT_FOLDER_NAME,
      mimeType: 'application/vnd.google-apps.folder',
      description: 'Encrypted isolated session storage managed exclusively by Void Drop.',
      appProperties: {
        voidDropFolder: 'true',
      },
    }),
  });

  if (!createRes.ok) {
    throw new DriveApiError('Could not create Void Drop Vault folder in Google Drive.', createRes.status);
  }

  const created = (await createRes.json()) as { id: string };
  return created.id;
}

export async function uploadSessionBlobToDrive(
  accessToken: string,
  payload: Buffer,
  meta: {
    sessionHash: string;
    itemId: string;
    itemType: 'text' | 'file';
    expiresAt: string;
  }
): Promise<string> {
  const folderId = await ensureVaultFolder(accessToken);
  const shortId = meta.itemId.replace(/[^a-f0-9]/gi, '').slice(0, 14);
  const fileName = `vd_${meta.itemType}_${shortId}.vdenc`;
  const boundary = `void_drop_${Date.now()}_${Math.random().toString(16).slice(2)}`;

  const metadata = {
    name: fileName,
    parents: [folderId],
    mimeType: 'application/octet-stream',
    appProperties: {
      voidDropVault: 'true',
      sessionHash: meta.sessionHash,
      itemId: meta.itemId,
      itemType: meta.itemType,
      expiresAt: meta.expiresAt,
    },
  };

  const preamble = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\n` +
      `Content-Type: application/octet-stream\r\n\r\n`,
    'utf8'
  );
  const epilogue = Buffer.from(`\r\n--${boundary}--`, 'utf8');
  const body = Buffer.concat([preamble, payload, epilogue]);

  const res = await driveFetch(
    `${DRIVE_UPLOAD_API}/files?uploadType=multipart&fields=id`,
    accessToken,
    {
      method: 'POST',
      headers: {
        'Content-Type': `multipart/related; boundary=${boundary}`,
        'Content-Length': String(body.length),
      },
      body: new Uint8Array(body),
    }
  );

  if (!res.ok) {
    throw new DriveApiError('Failed to store encrypted blob in Google Drive.', res.status);
  }

  const created = (await res.json()) as { id: string };
  return created.id;
}

export async function downloadSessionBlobFromDrive(
  accessToken: string,
  fileId: string,
  expectedSessionHash: string
): Promise<Buffer> {
  if (!isValidDriveId(fileId)) {
    throw new DriveApiError('Invalid Drive blob identifier.', 400);
  }

  const metaRes = await driveFetch(
    `${DRIVE_API}/files/${encodeURIComponent(fileId)}?fields=id,trashed,appProperties`,
    accessToken
  );

  if (!metaRes.ok) {
    throw new DriveApiError('Encrypted blob not found.', 404);
  }

  const meta = (await metaRes.json()) as {
    trashed?: boolean;
    appProperties?: Record<string, string>;
  };

  // Enforce strict per-session isolation on Google Drive blobs
  if (
    meta.trashed ||
    meta.appProperties?.voidDropVault !== 'true' ||
    meta.appProperties?.sessionHash !== expectedSessionHash
  ) {
    throw new DriveApiError('Access denied: blob belongs to another isolated session.', 403);
  }

  const res = await driveFetch(
    `${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media`,
    accessToken
  );
  if (!res.ok) {
    throw new DriveApiError('Could not download encrypted blob.', res.status);
  }
  return Buffer.from(await res.arrayBuffer());
}

export async function deleteSessionBlobFromDrive(
  accessToken: string,
  fileId: string,
  expectedSessionHash: string
): Promise<void> {
  if (!isValidDriveId(fileId)) return;

  const metaRes = await driveFetch(
    `${DRIVE_API}/files/${encodeURIComponent(fileId)}?fields=id,trashed,appProperties`,
    accessToken
  );
  if (!metaRes.ok) return;

  const meta = (await metaRes.json()) as {
    trashed?: boolean;
    appProperties?: Record<string, string>;
  };

  if (
    meta.trashed ||
    meta.appProperties?.voidDropVault !== 'true' ||
    meta.appProperties?.sessionHash !== expectedSessionHash
  ) {
    throw new DriveApiError('Access denied: cannot delete blob outside this session.', 403);
  }

  await driveFetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}`, accessToken, {
    method: 'DELETE',
  }).catch(() => undefined);
}
