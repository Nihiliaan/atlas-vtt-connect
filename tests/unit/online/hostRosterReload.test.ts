/**
 * A reload of Obsidian or Atlas, replayed at the service level: hosting stops (the binding goes away), the roster
 * keeps its players and their tokens, the next hosting starts under the same host id, brings them back as
 * disconnected ones, and a join with the saved key takes the old place without asking. A deliberate stop instead
 * announces the end and clears the resume mark.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { tokenControlPart } from '../../../src/app/online/atlas/toolParts';
import { localHostRosterStore, loadHostRoster, resumeTableId, type HostRosterStore } from '../../../src/app/online/hostRoster';
import { OnlineSessionService, type Deps } from '../../../src/app/online/OnlineSessionService';
import { onlineSessionStore, resetOnlineSessionStore } from '../../../src/app/online/onlineSessionStore';
import { webIdentityCrypto, type TableIdentity } from '../../../src/app/online/sharing/identity/identityCrypto';
import { memoryKeyValueStore } from '../../../src/app/online/sharing/identity/deviceKeys';
import { stableHostId } from '../../../src/app/online/transport/peerOptions';
import { PeopleBook } from '../../../src/app/online/sharing/people/PeopleBook';
import { decodeControl, encodeControl, type ControlMessage } from '../../../src/app/online/protocol';
import { MemoryNetwork } from '../../fake/MemoryTransport';
import { createInMemoryApp } from '../../mocks/inMemoryVault';
import { memorySettings } from '../connect/memorySettings';
import { partyState } from './controlFixtures';
import { presenter, sceneView, type Presenter } from './presentedFixtures';
import { PATHS } from './sharing/sharingPathsFixture';

const app = { workspace: { on: () => ({}), offref: () => {} }, vault: { getName: () => 'My Vault', getAbstractFileByPath: () => null, on: () => ({}), offref: () => {} } } as never;
const settings = memorySettings();
const playerViewSettings = {
  getLocalPlayerViewSettings: () => ({ showGrid: true, showTokenNameplates: false, showWidgets: true, showInitiative: true }),
  onChange: () => () => {},
};

let table: TableIdentity;
beforeAll(async () => {
  const keys = await webIdentityCrypto.generate();
  table = { id: await webIdentityCrypto.keyId(keys.publicKey), keys };
});

afterEach(() => { resetOnlineSessionStore(); vi.useRealTimers(); });

/** One hosting over a fresh network, under the stable host id a real createPeerHost would take from the table. */
async function hosted(roster: HostRosterStore, presented: Presenter) {
  const network = new MemoryNetwork();
  let hostId = '';
  const notices: Array<(allow: boolean) => void> = [];
  const deps: Deps = {
    table: async () => table,
    people: PeopleBook.forApp(createInMemoryApp().app, PATHS),
    createHost: async (_options, wantedId) => { hostId = wantedId ?? 'gm-fallback'; return network.host(hostId); },
    hostRoster: roster,
    tokenControl: tokenControlPart(presented.extension.tokens),
    presented, views: presented.extension.views, playerViewSettings,
    showRequest: (_player, answer) => { notices.push(answer); return { hide: () => {} }; },
  };
  const svc = new OnlineSessionService(app, settings, deps);
  await svc.start();
  return { svc, network, notices, hostId: () => hostId };
}

/** A presented scene with a token on it, so the session has token control to hand out. */
function presentedWithToken(): Presenter {
  const presented = presenter();
  const { view, tavern } = sceneView(presented, partyState(), { mapSize: { width: 2000, height: 1500 } });
  presented.present(view, tavern);
  return presented;
}

describe('a reload of the hosting plugin', () => {
  it('brings the roster back: the link keeps its id, the players come back disconnected, and a join with the saved key takes the old place without asking', async () => {
    vi.useFakeTimers();
    const values = memoryKeyValueStore();
    const roster = localHostRosterStore(values);

    // Hosting #1: a player joins, is allowed, and is given a token.
    const first = await hosted(roster, presentedWithToken());
    expect(first.hostId()).toBe(stableHostId(table.id));
    const link = await first.network.client().connect(first.hostId());
    const received: ControlMessage[] = [];
    link.onMessage((_channel, data) => { const decoded = decodeControl(data); if (decoded.kind === 'message') received.push(decoded.message); });
    link.send('control', encodeControl({ v: 1, type: 'join', name: 'Anna', playerKey: 'k-anna', client: { kind: 'web', version: '1' } }));
    expect(first.notices).toHaveLength(1);
    first.notices[0]!(true);
    const { players, tokenControl } = onlineSessionStore.getState();
    const playerId = players[0]!.playerId;
    tokenControl!.set('hero', playerId, true);
    await vi.advanceTimersByTimeAsync(2_500);
    expect(loadHostRoster(values, table.id)?.players).toHaveLength(1);
    expect(loadHostRoster(values, table.id)?.tokens).toEqual([{ playerId, tokenIds: ['hero'] }]);

    // The binding goes away (an Atlas reload): no goodbye, the roster and the resume mark stay.
    first.svc.stop();
    expect(received.some((message) => message.type === 'bye')).toBe(false);
    expect(loadHostRoster(values, table.id)?.players).toHaveLength(1);
    expect(resumeTableId(values)).toBe(table.id);

    // Hosting #2 (the reload's auto-resume): same host id, the player is back as disconnected, tokens restored.
    const second = await hosted(roster, presentedWithToken());
    expect(second.hostId()).toBe(stableHostId(table.id));
    expect(onlineSessionStore.getState().players).toMatchObject([{ name: 'Anna', status: 'gone' }]);

    // The player rejoins with the saved key: no join request, the old place (its id) and its tokens.
    const link2 = await second.network.client().connect(second.hostId());
    const received2: ControlMessage[] = [];
    link2.onMessage((_channel, data) => { const decoded = decodeControl(data); if (decoded.kind === 'message') received2.push(decoded.message); });
    link2.send('control', encodeControl({ v: 1, type: 'join', name: 'Anna', playerKey: 'k-anna', client: { kind: 'web', version: '1' } }));
    expect(second.notices).toHaveLength(0);
    expect(onlineSessionStore.getState().players).toMatchObject([{ playerId, status: 'admitted', name: 'Anna' }]);
    expect(received2.find((message) => message.type === 'admitted')).toMatchObject({ type: 'admitted', playerId });
    expect(received2.filter((message) => message.type === 'token-control').at(-1)).toEqual({ v: 1, type: 'token-control', tokenIds: ['hero'] });
    second.svc.stop();
  });

  it('a deliberate stop announces the end and clears the resume mark (the roster stays)', async () => {
    vi.useFakeTimers();
    const values = memoryKeyValueStore();
    const roster = localHostRosterStore(values);
    const only = await hosted(roster, presentedWithToken());
    const link = await only.network.client().connect(only.hostId());
    const received: ControlMessage[] = [];
    link.onMessage((_channel, data) => { const decoded = decodeControl(data); if (decoded.kind === 'message') received.push(decoded.message); });
    link.send('control', encodeControl({ v: 1, type: 'join', name: 'Anna', playerKey: 'k-anna', client: { kind: 'web', version: '1' } }));
    only.notices[0]!(true);
    expect(onlineSessionStore.getState().players).toMatchObject([{ name: 'Anna', status: 'admitted' }]);
    expect(resumeTableId(values)).toBe(table.id);

    only.svc.stop({ forget: true });
    expect(received.at(-1)).toMatchObject({ type: 'bye', reason: 'ended' });
    expect(resumeTableId(values)).toBeNull();
    // The players stay saved: the next deliberate hosting lets them back without asking.
    await vi.advanceTimersByTimeAsync(2_500);
    expect(loadHostRoster(values, table.id)?.players).toHaveLength(1);
  });
});
