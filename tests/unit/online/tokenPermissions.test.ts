import { describe, expect, it, vi } from 'vitest';
import { TokenControl } from '../../../src/app/online/control/TokenControl';
import { TokenControlHost } from '../../../src/app/online/control/TokenControlHost';
import {
  createTokenLock,
  derivePermissionKey,
  rotateLockEpoch,
  verifyPermissionKey,
  type TokenPermissionLock,
} from '../../../src/app/online/control/tokenLock';
import {
  ALL_CAPABILITIES,
  NO_CAPABILITIES,
  decodeCapabilitiesMask,
  encodeCapabilitiesMask,
} from '../../../src/app/online/control/tokenPermissions';

describe('4-axis orthogonal token permissions', () => {
  it('encodes and decodes each orthogonal capability bit independently', () => {
    expect(encodeCapabilitiesMask(NO_CAPABILITIES)).toBe(0);
    expect(encodeCapabilitiesMask(ALL_CAPABILITIES)).toBe(0b1111);
    expect(decodeCapabilitiesMask(0b0101)).toEqual({
      sight: true,
      inspect: false,
      edit: true,
      move: false,
    });
    expect(decodeCapabilitiesMask(0b0010)).toEqual({
      sight: false,
      inspect: true,
      edit: false,
      move: false,
    });
  });

  it('derives deterministic keys and invalidates old keys on epoch rotation', () => {
    const lock = createTokenLock();
    const moveKey1 = derivePermissionKey(lock, 'tok-1', 'move');
    const sightKey1 = derivePermissionKey(lock, 'tok-1', 'sight');
    expect(verifyPermissionKey(lock, 'tok-1', 'move', moveKey1)).toBe(true);
    expect(verifyPermissionKey(lock, 'tok-1', 'sight', sightKey1)).toBe(true);
    expect(verifyPermissionKey(lock, 'tok-1', 'move', sightKey1)).toBe(false);

    const rotated = rotateLockEpoch(lock, 'move');
    expect(verifyPermissionKey(rotated, 'tok-1', 'move', moveKey1)).toBe(false);
    // Other orthogonal permissions keep their keys when only `move` is rotated.
    expect(verifyPermissionKey(rotated, 'tok-1', 'sight', sightKey1)).toBe(true);
  });

  it('tracks orthogonal permissions per player in TokenControl without implicit inheritance', () => {
    const control = new TokenControl();
    control.setPermission('tok-1', 'p1', 'sight', true);
    control.setPermission('tok-1', 'p1', 'edit', true);

    expect(control.capabilitiesOf('p1', 'tok-1')).toEqual({
      sight: true,
      inspect: false,
      edit: true,
      move: false,
    });
    expect(control.sightTokensOf('p1')).toEqual(['tok-1']);
    expect(control.inspectTokensOf('p1')).toEqual([]);
    expect(control.editTokensOf('p1')).toEqual(['tok-1']);
    expect(control.tokensOf('p1')).toEqual([]);
    expect(control.permissionsOf('p1')).toEqual({ 'tok-1': 0b0101 });
  });

  it('issues keys on grant, rotates lock on revoke, and restores via token-claim', () => {
    const sent: Array<{ playerId: string; message: unknown }> = [];
    const handlers = new Set<{ onMessage?: (player: { playerId: string }, msg: unknown) => void }>();
    let storedLock: TokenPermissionLock | undefined;
    const patchToken = vi.fn(() => true);

    const host = new TokenControlHost({
      session: {
        use: (h: { onMessage?: (player: { playerId: string }, msg: unknown) => void }) => {
          handlers.add(h);
          return () => handlers.delete(h);
        },
        send: (playerId: string, message: unknown) => { sent.push({ playerId, message }); },
        getPlayers: () => [
          { playerId: 'p1', name: 'Alice', status: 'admitted' },
          { playerId: 'p2', name: 'Bob', status: 'admitted' },
        ],
      } as never,
      projection: {
        slotOf: () => ({ tab: { viewId: 'view-1', tabId: 'tab-1' }, sceneId: 'scene-1' }),
        shownSlot: () => null,
        shownSnapshot: () => ({
          objects: {
            tokens: {
              'tok-1': { id: 'tok-1', kind: 'character', x: 100, y: 100, imagePath: 'a.png', lock: storedLock },
            },
          },
        }),
        audience: () => ['p1', 'p2'],
        splitActive: () => false,
        onSlotChange: () => () => {},
        watchLive: () => () => {},
      } as never,
      tokens: {
        move: vi.fn(),
        drag: vi.fn(),
        setLock: (_viewId, _tokenId, lock) => { storedLock = lock; return true; },
        patchToken,
      },
      readTokenLock: () => storedLock ?? null,
    });
    host.start();

    // Grant `move` to both p1 and p2.
    host.grantPermission('view-1', 'tok-1', 'p1', 'move', true);
    host.grantPermission('view-1', 'tok-1', 'p2', 'move', true);
    expect(storedLock).toBeDefined();
    const p1KeyMsg = sent.find((s) => s.playerId === 'p1' && (s.message as { type: string }).type === 'token-keys');
    const p2KeyMsg = sent.find((s) => s.playerId === 'p2' && (s.message as { type: string }).type === 'token-keys');
    const p1MoveKey = (p1KeyMsg!.message as { keys: Array<{ key: string }> }).keys[0]!.key;
    const p2MoveKey = (p2KeyMsg!.message as { keys: Array<{ key: string }> }).keys[0]!.key;
    expect(p1MoveKey).toBe(p2MoveKey);

    // Revoke `move` from p1 -> rotates epoch and re-issues new key to p2.
    host.grantPermission('view-1', 'tok-1', 'p1', 'move', false);
    expect(storedLock!.epochs.move).toBe(2);
    const p2Rotated = sent.findLast((s) => s.playerId === 'p2' && (s.message as { type: string }).type === 'token-keys');
    const p2NewKey = (p2Rotated!.message as { keys: Array<{ key: string }> }).keys[0]!.key;
    expect(p2NewKey).not.toBe(p1MoveKey);

    // Simulate p1 trying to claim old key vs p2 claiming rotated key.
    host.control.setCapabilities('tok-1', 'p2', NO_CAPABILITIES);
    for (const h of handlers) {
      h.onMessage?.({ playerId: 'p1' }, { v: 1, type: 'token-claim', keys: [{ tokenId: 'tok-1', perm: 'move', key: p1MoveKey }] });
      h.onMessage?.({ playerId: 'p2' }, { v: 1, type: 'token-claim', keys: [{ tokenId: 'tok-1', perm: 'move', key: p2NewKey }] });
    }
    expect(host.control.hasPermission('p1', 'tok-1', 'move')).toBe(false);
    expect(host.control.hasPermission('p2', 'tok-1', 'move')).toBe(true);

    // Simulate token-edit check.
    for (const h of handlers) {
      h.onMessage?.({ playerId: 'p1' }, { v: 1, type: 'token-edit', sceneId: 'scene-1', tokenId: 'tok-1', changes: { conditions: ['poisoned'] } });
    }
    expect(patchToken).not.toHaveBeenCalled();
    host.grantPermission('view-1', 'tok-1', 'p1', 'edit', true);
    for (const h of handlers) {
      h.onMessage?.({ playerId: 'p1' }, { v: 1, type: 'token-edit', sceneId: 'scene-1', tokenId: 'tok-1', changes: { conditions: ['poisoned'] } });
    }
    expect(patchToken).toHaveBeenCalledWith('view-1', 'tok-1', { conditions: ['poisoned'] });
  });
});
