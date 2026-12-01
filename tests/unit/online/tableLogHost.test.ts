import { describe, expect, it, vi } from 'vitest';
import { decodeControl, encodeControl, PLAYER_MESSAGE_TYPES } from '../../../src/app/online/protocol';
import { TableLogHost } from '../../../src/app/online/tools/TableLogHost';
import { toLogPlayerId } from '../../../src/app/online/tools/logPlayerId';
import type { ExtTableLogApi, ExtTableLogHost, ExtTableLogHostPorts } from '../../../src/connect/tableLogTypes';
import type { SessionPlayer } from '../../../src/app/online/GmSession';

function fakeApi(): { api: ExtTableLogApi; lastPorts: () => ExtTableLogHostPorts | null; hostMock: ExtTableLogHost } {
  let ports: ExtTableLogHostPorts | null = null;
  const hostMock: ExtTableLogHost = {
    welcome: vi.fn(),
    joined: vi.fn(),
    left: vi.fn(),
    rolled: vi.fn(() => true),
    requestOf: vi.fn(() => ({ formula: '1d20+4', label: 'Dex Save' })),
    say: vi.fn(async () => null),
    edit: vi.fn(() => null),
    remove: vi.fn(),
    react: vi.fn(),
    clear: vi.fn(),
    resend: vi.fn(),
    receive: vi.fn(() => true),
    entries: vi.fn(() => []),
    people: vi.fn(() => []),
    saved: vi.fn(() => ({})),
    listen: vi.fn(() => () => undefined),
    dispose: vi.fn(),
  };
  const api: ExtTableLogApi = {
    createHost: (p) => {
      ports = p;
      return hostMock;
    },
    createClientState: () => ({
      subscribe: () => () => undefined,
      snapshot: () => ({ entries: [], unread: 0, refusal: null, people: [] }),
      setOpen: vi.fn(),
      receive: vi.fn(),
      replace: vi.fn(),
      setPeople: vi.fn(),
      choices: () => ({ rollMode: 'public', speaker: null, whisperTo: null }),
    }),
    mountView: vi.fn(() => null),
    toSharedRoll: (r) => r,
    quietRoll: vi.fn(() => ({ id: 'r1', total: 15 })),
  };
  return { api, lastPorts: () => ports, hostMock };
}

describe('TableLog protocol & TableLogHost', () => {
  it('encodes and decodes table-log and table-log-action control messages', () => {
    expect(PLAYER_MESSAGE_TYPES.has('table-log-action')).toBe(true);
    const gmMsg = decodeControl(encodeControl({ v: 1, type: 'table-log', payload: { t: 'log', entries: [] } }));
    expect(gmMsg.kind).toBe('message');
    const playerMsg = decodeControl(encodeControl({ v: 1, type: 'table-log-action', action: { t: 'chat', text: 'hi' } }));
    expect(playerMsg.kind).toBe('message');
  });

  it('forwards admitted players, player chat, and validated roll requests', () => {
    const { api, hostMock } = fakeApi();
    const sent: Array<{ to: string; msg: unknown }> = [];
    const rollFor = vi.fn(() => true);
    const alice = { playerId: 'p1', name: 'Alice', status: 'admitted' } as unknown as SessionPlayer;

    const logHost = new TableLogHost({
      api,
      session: {
        use: () => () => undefined,
        send: (to: string, msg: unknown) => sent.push({ to, msg }),
        getPlayers: () => [alice],
      } as never,
      projection: { slotOf: () => null, shownSlot: () => null },
      activeViewId: () => 'v1',
      rollFor,
    });

    logHost.start();
    const p1LogId = toLogPlayerId('p1');
    expect(p1LogId).toMatch(/^[a-z2-7]{20}$/);
    expect(hostMock.welcome).toHaveBeenCalledWith([{ id: p1LogId, name: 'Alice' }]);

    logHost.onMessage(alice, { v: 1, type: 'table-log-action', action: { t: 'chat', text: 'Hello' } });
    expect(hostMock.receive).toHaveBeenCalledWith(p1LogId, { t: 'chat', text: 'Hello' });

    // A request button roll uses the GM-verified formula from host.requestOf, not the client's raw formula.
    logHost.onMessage(alice, {
      v: 1,
      type: 'table-log-action',
      action: { t: 'log-roll', formula: '99d99', request: { id: 'm1', index: 0 } },
    });
    expect(hostMock.requestOf).toHaveBeenCalledWith(p1LogId, { id: 'm1', index: 0 });
    expect(rollFor).toHaveBeenCalledWith(alice, '1d20+4', { abilityName: 'Dex Save' });
  });
});
