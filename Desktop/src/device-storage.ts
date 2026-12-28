export const deviceStorageAreas = ['app', 'runtime', 'sessions', 'plugins', 'workspaces', 'worktrees', 'workers', 'runtime-cache', 'updates', 'other'] as const;
export const storageLocations = ['app', 'profile', 'local-plugins', 'installed', 'markets', 'sessions', 'workspaces', 'worktrees'] as const;
export type StorageLocation = typeof storageLocations[number];
export type StorageLocations = Partial<Record<StorageLocation, { path: string; available: boolean; custom?: boolean }>>;
export const deviceStorageCleanupIds = ['image-previews', 'browser-personal', 'browser-agent', 'crash-logs'] as const;
export const deviceStorageFolderIds = [
  'app', 'runtime', 'sessions', 'workspaces', 'worktrees', 'runtime-cache', 'updates', 'image-previews', 'crash-logs',
] as const;

export type DeviceStorageAreaId = typeof deviceStorageAreas[number];
export type DeviceStorageCleanupId = typeof deviceStorageCleanupIds[number];
export type DeviceStorageFolderId = typeof deviceStorageFolderIds[number];
export type DeviceStorageFolderResult = 'opened' | 'unavailable' | 'failed';

export type DeviceStorageMeasure = { bytes: number | null; limited: boolean };

export type DeviceStorageSnapshot = {
  scannedAt: number;
  areas: Record<DeviceStorageAreaId, DeviceStorageMeasure>;
  cleanups: Record<DeviceStorageCleanupId, DeviceStorageMeasure>;
  folders: DeviceStorageFolderId[];
};

export type DeviceStorageCleanupResult = {
  status: 'cleared' | 'partial' | 'failed';
  removedBytes: number | null;
  remaining: DeviceStorageMeasure;
};
