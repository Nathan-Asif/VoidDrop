import { encodeMetaHeader } from './crypto';
import type { ServerHealth, SessionSummary } from './types';

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function parseError(res: Response, fallback: string): Promise<ApiError> {
  try {
    const data = (await res.json()) as { error?: string };
    return new ApiError(data.error || fallback, res.status);
  } catch {
    return new ApiError(fallback, res.status);
  }
}

export async function fetchServerHealth(): Promise<ServerHealth> {
  const res = await fetch('/api/health', { cache: 'no-store' });
  if (!res.ok) throw await parseError(res, 'Could not connect to Void Drop.');
  return (await res.json()) as ServerHealth;
}

export async function createSessionApi(params: {
  lookupToken: string;
  salt: string;
  expiresInSeconds: number;
}): Promise<SessionSummary> {
  const res = await fetch('/api/sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  if (!res.ok) throw await parseError(res, 'Could not create session.');
  return (await res.json()) as SessionSummary;
}

export async function fetchSessionApi(lookupToken: string): Promise<SessionSummary> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(lookupToken)}`, {
    cache: 'no-store',
  });
  if (!res.ok) throw await parseError(res, 'No active session matches that code.');
  return (await res.json()) as SessionSummary;
}

export async function updateSessionExpiryApi(
  lookupToken: string,
  expiresInSeconds: number
): Promise<SessionSummary> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(lookupToken)}/expiry`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ expiresInSeconds }),
  });
  if (!res.ok) throw await parseError(res, 'Could not update session expiry.');
  return (await res.json()) as SessionSummary;
}

export async function saveSessionTextApi(
  lookupToken: string,
  cipher: Uint8Array,
  ivB64: string,
  plainSize: number
): Promise<SessionSummary> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(lookupToken)}/text`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-Text-Meta': encodeMetaHeader({ iv: ivB64, plainSize }),
    },
    body: cipher as unknown as BodyInit,
  });
  if (!res.ok) throw await parseError(res, 'Could not save encrypted text.');
  return (await res.json()) as SessionSummary;
}

export async function fetchSessionTextApi(
  lookupToken: string
): Promise<{ cipher: ArrayBuffer; ivB64: string; version: number } | null> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(lookupToken)}/text`, {
    cache: 'no-store',
  });
  if (res.status === 204) return null;
  if (!res.ok) throw await parseError(res, 'Could not load encrypted text.');
  const cipher = await res.arrayBuffer();
  return {
    cipher,
    ivB64: res.headers.get('X-Text-Iv') || '',
    version: Number(res.headers.get('X-Text-Version') || 0),
  };
}

export async function uploadSessionFileApi(
  lookupToken: string,
  cipher: Uint8Array,
  meta: {
    metaCipherB64: string;
    metaIv: string;
    contentIv: string;
    plainSize: number;
  }
): Promise<SessionSummary> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(lookupToken)}/files`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-File-Meta': encodeMetaHeader(meta),
    },
    body: cipher as unknown as BodyInit,
  });
  if (!res.ok) throw await parseError(res, 'Could not upload encrypted file.');
  return (await res.json()) as SessionSummary;
}

export async function downloadSessionFileApi(
  lookupToken: string,
  fileId: string
): Promise<{ cipher: ArrayBuffer; contentIv: string }> {
  const res = await fetch(
    `/api/sessions/${encodeURIComponent(lookupToken)}/files/${encodeURIComponent(fileId)}`,
    { cache: 'no-store' }
  );
  if (!res.ok) throw await parseError(res, 'Could not download encrypted file.');
  return {
    cipher: await res.arrayBuffer(),
    contentIv: res.headers.get('X-Content-Iv') || '',
  };
}

export async function deleteSessionFileApi(
  lookupToken: string,
  fileId: string
): Promise<SessionSummary> {
  const res = await fetch(
    `/api/sessions/${encodeURIComponent(lookupToken)}/files/${encodeURIComponent(fileId)}`,
    { method: 'DELETE' }
  );
  if (!res.ok) throw await parseError(res, 'Could not delete file.');
  return (await res.json()) as SessionSummary;
}

export async function shredSessionApi(lookupToken: string): Promise<void> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(lookupToken)}`, {
    method: 'DELETE',
  });
  if (!res.ok) throw await parseError(res, 'Could not shred session.');
}
