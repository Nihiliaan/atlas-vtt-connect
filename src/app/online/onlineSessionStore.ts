import { createStore, type StoreApi } from 'zustand/vanilla';
import type { TokenControl } from './control/TokenControl';
import type { TokenPermission } from './control/tokenPermissions';
import type { SessionPlayer } from './GmSession';
import type { JoinIdentity } from './sharing/people/IdentityDesk';
import type { TabKey } from './split/tabKey';

export interface TokenPermissionGrantHost {
  grantPermission(viewId: string, tokenId: string, playerId: string, perm: TokenPermission, granted: boolean): void;
  grantAllPermissions(viewId: string, tokenId: string, playerId: string, granted: boolean): void;
}

export interface OnlineSessionState {
  status: 'idle' | 'starting' | 'hosting' | 'error';
  peerId: string | null;
  joinUrl: string | null;
  players: SessionPlayer[];
  error: string | null;
  /** Who may move which token while hosting; null otherwise. The token menu reads it. */
  tokenControl: TokenControl | null;
  /** Host controller for granting/revoking orthogonal permissions with lock/key rotation. */
  tokenControlHost: TokenPermissionGrantHost | null;
  /** Who each waiting Obsidian player is, by player id, once their device proof checked. */
  requests: Record<string, JoinIdentity>;
  /** Split party (spec 4): `on` while hosting on an Atlas with scene tabs, `unsupported` otherwise (D12). */
  split: 'on' | 'unsupported';
  /** Who is assigned to which tab, by player id; a player not listed follows the presented scene. */
  assignments: Readonly<Record<string, TabKey>>;
  assignedCount: number;
  /** The scenes in use, the presented one counted (at most `SPLIT_LIMITS.scenesInUse`). */
  scenesInUse: number;
}

const INITIAL_STATE: OnlineSessionState = {
  status: 'idle', peerId: null, joinUrl: null, players: [], error: null, tokenControl: null, tokenControlHost: null, requests: {},
  split: 'unsupported', assignments: {}, assignedCount: 0, scenesInUse: 0,
};

/** The online session as the GM's UI sees it, written by `OnlineSessionService`. */
export const onlineSessionStore: StoreApi<OnlineSessionState> = createStore<OnlineSessionState>(() => INITIAL_STATE);

export function resetOnlineSessionStore(): void {
  onlineSessionStore.setState(INITIAL_STATE);
}
