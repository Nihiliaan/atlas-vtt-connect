/**
 * "Controlled by" in a character token's context menu while an online session runs: every admitted player
 * gets a submenu with presets ("Full control", "Observer") and the 4 orthogonal permissions
 * (`sight`, `inspect`, `edit`, `move`), each with `keepOpen: true`. Grants and revocations go through
 * `TokenControlHost` so the token's O(1) capability lock (`TokenEntity.lock`) issues or rotates keys.
 */
import type { MenuItem, TokenMenuContext } from '@atlas-vtt/api-types';
import type { TokenControl } from '../control/TokenControl';
import { TOKEN_PERMISSIONS, type TokenPermission } from '../control/tokenPermissions';
import type { SessionPlayer } from '../GmSession';
import { onlineSessionStore, type TokenPermissionGrantHost } from '../onlineSessionStore';

export const CONTROLLED_BY_LABEL = 'Controlled by';
export const NO_PLAYERS_LABEL = 'No players connected';

const PERM_LABELS: Readonly<Record<TokenPermission, string>> = {
  sight: 'Sight',
  inspect: 'Inspect',
  edit: 'Edit',
  move: 'Move',
};

function permissionItems(
  control: TokenControl,
  grantHost: TokenPermissionGrantHost | null,
  viewId: string,
  player: SessionPlayer,
  tokenId: string,
): MenuItem[] {
  const caps = control.capabilitiesOf(player.playerId, tokenId);
  const allGranted = TOKEN_PERMISSIONS.every((perm) => caps[perm]);
  const observerGranted = caps.sight && caps.inspect && !caps.edit && !caps.move;

  const setOne = (perm: TokenPermission, next: boolean): void => {
    if (grantHost) grantHost.grantPermission(viewId, tokenId, player.playerId, perm, next);
    else control.setPermission(tokenId, player.playerId, perm, next);
  };
  const setAll = (next: boolean): void => {
    if (grantHost) grantHost.grantAllPermissions(viewId, tokenId, player.playerId, next);
    else control.set(tokenId, player.playerId, next);
  };

  return [
    {
      label: 'Full control',
      checked: allGranted,
      keepOpen: true,
      onClick: () => setAll(!allGranted),
    },
    {
      label: 'Observer (Sight + Inspect)',
      checked: observerGranted,
      keepOpen: true,
      onClick: () => {
        setOne('sight', true);
        setOne('inspect', true);
        setOne('edit', false);
        setOne('move', false);
      },
    },
    ...TOKEN_PERMISSIONS.map((perm): MenuItem => ({
      label: PERM_LABELS[perm],
      checked: caps[perm],
      keepOpen: true,
      onClick: () => setOne(perm, !caps[perm]),
    })),
  ];
}

function playerItems(
  control: TokenControl,
  grantHost: TokenPermissionGrantHost | null,
  viewId: string,
  players: readonly SessionPlayer[],
  tokenId: string,
): MenuItem[] {
  const admitted = players.filter((player) => player.status === 'admitted');
  if (admitted.length === 0) return [{ label: NO_PLAYERS_LABEL, disabled: true }];
  return admitted.map((player): MenuItem => {
    const caps = control.capabilitiesOf(player.playerId, tokenId);
    const anyGranted = TOKEN_PERMISSIONS.some((perm) => caps[perm]);
    return {
      label: player.name,
      checked: anyGranted,
      keepOpen: true,
      submenu: permissionItems(control, grantHost, viewId, player, tokenId),
    };
  });
}

/**
 * The token menu provider: the "Controlled by" submenu for a character token in a GM map view while a session is
 * hosted and can hand out tokens (no `TokenControl` means this Atlas cannot land players' moves); nothing otherwise,
 * also in a remote view (a player's, since 1.12.0).
 */
export function controlledByProvider(): (ctx: TokenMenuContext) => MenuItem[] {
  return (ctx) => {
    const { status, tokenControl, tokenControlHost, players } = onlineSessionStore.getState();
    if (ctx.isPlayerView || ctx.kind !== 'map' || ctx.tokenKind !== 'character' || status !== 'hosting' || !tokenControl) return [];
    return [{
      label: CONTROLLED_BY_LABEL,
      icon: 'users',
      submenu: playerItems(tokenControl, tokenControlHost, ctx.viewId, players, ctx.tokenId),
    }];
  };
}
