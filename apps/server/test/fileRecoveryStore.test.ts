import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  PROTOCOL_VERSION,
  RoomService,
  type ClientRequest,
} from '@card-platform/match-engine';
import { FileRoomRecoveryStore } from '../src';

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'card-platform-recovery-'));
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

function createRoomRequest(): ClientRequest {
  return {
    protocolVersion: PROTOCOL_VERSION,
    requestId: 'create-1',
    type: 'CreateRoom',
    payload: { roomCode: 'ABC123', displayName: 'Owner' },
  };
}

describe('FileRoomRecoveryStore', () => {
  it('persists room snapshots and reloads them after a restart', async () => {
    const store = new FileRoomRecoveryStore(directory);
    const service = new RoomService({ now: () => 1_000, recoveryStore: store });
    const created = await service.handle('p1', createRoomRequest());
    if (created.type !== 'RoomSnapshot') throw new Error('Expected a RoomSnapshot');
    const roomId = created.room.roomId;

    const loaded = await store.loadAll();
    expect(loaded).toHaveLength(1);
    expect(loaded[0]?.room.room.roomId).toBe(roomId);

    const restarted = new RoomService({ now: () => 1_000, recoveryStore: store });
    expect(await restarted.loadPersistedRooms()).toBe(1);
    expect(restarted.room(roomId)).toEqual(service.room(roomId));

    const files = await readdir(directory);
    expect(files).toEqual([`${encodeURIComponent(roomId)}.json`]);
  });

  it('returns an empty set when the directory does not exist yet', async () => {
    const store = new FileRoomRecoveryStore(join(directory, 'missing'));
    expect(await store.loadAll()).toEqual([]);
  });

  it('surfaces corrupt stored snapshots instead of silently skipping them', async () => {
    await writeFile(join(directory, 'broken.json'), '{not json', 'utf8');
    const store = new FileRoomRecoveryStore(directory);
    await expect(store.loadAll()).rejects.toThrow();
  });
});
