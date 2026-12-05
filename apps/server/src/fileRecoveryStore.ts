import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { RoomRecoverySnapshot, RoomRecoveryStore } from '@card-platform/match-engine';

const SNAPSHOT_SUFFIX = '.json';

function isMissing(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
}

/**
 * Durable recovery store that keeps one JSON snapshot per room.
 *
 * Writes go to a temporary file and are renamed into place so a crash never
 * leaves a partially written snapshot. This adapter is intended for local and
 * single-node deployments; production can supply a database-backed
 * `RoomRecoveryStore` without changing `RoomService`.
 */
export class FileRoomRecoveryStore implements RoomRecoveryStore {
  constructor(private readonly directory: string) {}

  async save(snapshot: RoomRecoverySnapshot): Promise<void> {
    await mkdir(this.directory, { recursive: true });
    const path = this.pathFor(snapshot.room.room.roomId);
    const temporary = `${path}.${randomUUID()}.tmp`;
    await writeFile(temporary, `${JSON.stringify(snapshot)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    await rename(temporary, path);
  }

  async loadAll(): Promise<readonly RoomRecoverySnapshot[]> {
    let entries;
    try {
      entries = await readdir(this.directory, { withFileTypes: true });
    } catch (error) {
      if (isMissing(error)) return [];
      throw error;
    }
    const snapshots: RoomRecoverySnapshot[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(SNAPSHOT_SUFFIX)) continue;
      const raw = await readFile(join(this.directory, entry.name), 'utf8');
      snapshots.push(JSON.parse(raw) as RoomRecoverySnapshot);
    }
    return snapshots;
  }

  private pathFor(roomId: string): string {
    return join(this.directory, `${encodeURIComponent(roomId)}${SNAPSHOT_SUFFIX}`);
  }
}
