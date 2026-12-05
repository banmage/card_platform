import type { RoomRecoverySnapshot } from './service';

/**
 * Durable storage boundary for recovered rooms.
 *
 * Production deployments can implement this over PostgreSQL or an object
 * store; the in-memory implementation is for tests and single-process use.
 * `loadAll` must return every snapshot written by `save` until it is replaced.
 */
export interface RoomRecoveryStore {
  save(snapshot: RoomRecoverySnapshot): void | Promise<void>;
  loadAll(): readonly RoomRecoverySnapshot[] | Promise<readonly RoomRecoverySnapshot[]>;
}

/** Process-local store used by tests and recovery-aware embeddings. */
export class MemoryRoomRecoveryStore implements RoomRecoveryStore {
  private readonly snapshots = new Map<string, RoomRecoverySnapshot>();

  save(snapshot: RoomRecoverySnapshot): void {
    this.snapshots.set(snapshot.room.room.roomId, structuredClone(snapshot));
  }

  loadAll(): readonly RoomRecoverySnapshot[] {
    return [...this.snapshots.values()].map((snapshot) => structuredClone(snapshot));
  }

  delete(roomId: string): void {
    this.snapshots.delete(roomId);
  }

  get size(): number {
    return this.snapshots.size;
  }
}
