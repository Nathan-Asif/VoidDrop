export interface SessionFileEntry {
  id: string;
  metaCipherB64: string;
  metaIv: string;
  contentIv: string;
  plainSize: number;
  encryptedSize: number;
  uploadedAt: string;
}

export interface DecryptedSessionFile {
  id: string;
  name: string;
  size: number;
  type: string;
  encryptedSize: number;
  contentIv: string;
  uploadedAt: string;
}

export interface SessionSummary {
  id: string;
  salt: string;
  createdAt: string;
  expiresAt: string;
  textIv: string | null;
  textPlainSize: number;
  textUpdatedAt: string | null;
  textVersion: number;
  usedBytes: number;
  files: SessionFileEntry[];
}

export interface ServerHealth {
  ok: boolean;
  allocatedStorageGb: number;
  allocatedStorageBytes: number;
  usedStorageBytes: number;
  maxSingleFileMb: number;
  maxFilesPerSession: number;
}

export interface ToastNotice {
  id: string;
  message: string;
  tone: 'info' | 'success' | 'error';
}
