/**
 * Four orthogonal token permissions (`sight`, `inspect`, `edit`, `move`) and their 4-bit wire mask.
 * "Full control" is simply a UI preset that sets all four bits (`ALL_CAPABILITIES`); there is no
 * separate owner bit or implicit hierarchy between read (`inspect`) and write (`edit`).
 */
export type TokenPermission = 'sight' | 'inspect' | 'edit' | 'move';

export const TOKEN_PERMISSIONS: readonly TokenPermission[] = ['sight', 'inspect', 'edit', 'move'] as const;

export const PERMISSION_BITS: Readonly<Record<TokenPermission, number>> = Object.freeze({
  sight: 1,
  inspect: 2,
  edit: 4,
  move: 8,
});

export interface TokenCapabilities {
  readonly sight: boolean;
  readonly inspect: boolean;
  readonly edit: boolean;
  readonly move: boolean;
}

export const NO_CAPABILITIES: TokenCapabilities = Object.freeze({
  sight: false,
  inspect: false,
  edit: false,
  move: false,
});

export const ALL_CAPABILITIES: TokenCapabilities = Object.freeze({
  sight: true,
  inspect: true,
  edit: true,
  move: true,
});

export function encodeCapabilitiesMask(caps: Partial<TokenCapabilities>): number {
  let mask = 0;
  for (const perm of TOKEN_PERMISSIONS) {
    if (caps[perm]) mask |= PERMISSION_BITS[perm];
  }
  return mask;
}

export function decodeCapabilitiesMask(mask: number): TokenCapabilities {
  const safe = typeof mask === 'number' && Number.isFinite(mask) ? (mask & 0b1111) : 0;
  return {
    sight: (safe & PERMISSION_BITS.sight) !== 0,
    inspect: (safe & PERMISSION_BITS.inspect) !== 0,
    edit: (safe & PERMISSION_BITS.edit) !== 0,
    move: (safe & PERMISSION_BITS.move) !== 0,
  };
}

export function hasAnyCapability(caps: TokenCapabilities): boolean {
  return caps.sight || caps.inspect || caps.edit || caps.move;
}
