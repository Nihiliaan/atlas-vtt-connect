import type { AtlasApi, AtlasExtension, Disposer, ViewId } from '@atlas-vtt/api-types';

/** Client-side `LogState` exposed by `atlas-vtt-ext`'s `tableLog` capability. */
export interface ExtLogState {
  subscribe(listener: () => void): () => void;
  snapshot(): {
    readonly entries: readonly unknown[];
    readonly unread: number;
    readonly refusal: { readonly reason: string; readonly n: number } | null;
    readonly people: readonly { readonly id: string; readonly name: string }[];
  };
  setOpen(open: boolean): void;
  receive(message: unknown): void;
  replace(entries: readonly unknown[]): void;
  setPeople(people: readonly { readonly id: string; readonly name: string }[]): void;
  choices(): { readonly rollMode: string; readonly speaker: string | null; readonly whisperTo: readonly string[] | null };
}

export interface ExtSpeakerOption {
  readonly key: string;
  readonly name: string;
  readonly kind: 'self' | 'token';
  readonly portrait: { readonly src: string; readonly showRing?: boolean; readonly ringColor?: string } | null;
}

export interface ExtLogActions {
  say(draft: { text: string; reply?: string; style?: string; speaker?: string; to?: readonly string[] }): void;
  roll(draft: { formula: string; mode: string; flavor?: string; speaker?: string; request?: { id: string; index: number } }): void;
  edit(id: string, text: string): void;
  remove(id: string): void;
  react(id: string, emoji: string, on: boolean): void;
  clear?(): void;
}

export interface ExtTableLogHostPorts {
  send(body: unknown, to?: string): void;
  nameOf(player: string): string | null;
  changed(): void;
  speaker?(who: string, key: string): Promise<unknown>;
  rollInline?(formula: string): unknown;
}

export interface ExtTableLogHost {
  welcome(players: readonly { id: string; name: string }[]): void;
  joined(player: { id: string; name: string }): void;
  left(id: string): void;
  rolled(roll: {
    who: string;
    roll: unknown;
    token: string | null;
    shared: boolean;
    mode?: 'gm' | 'blind' | 'self';
    to?: readonly string[];
    flavor?: string;
    request?: { id: string; index: number; label?: string };
  }): boolean;
  requestOf(viewer: string, answer: { id: string; index: number }): { formula: string; label?: string } | null;
  say(draft: { text: string; reply?: string; style?: string; speaker?: string; to?: readonly string[] }): Promise<string | null>;
  edit(id: string, text: string): string | null;
  remove(id: string): void;
  react(id: string, emoji: string, on: boolean): void;
  clear(): void;
  resend(to?: string): void;
  receive(from: string, body: unknown): boolean;
  entries(): readonly unknown[];
  people(): readonly { readonly id: string; readonly name: string }[];
  saved(): unknown;
  listen(listener: (entry: unknown) => void): Disposer;
  dispose(): void;
}

export interface ExtTableLogApi {
  createHost(ports: ExtTableLogHostPorts, saved?: unknown): ExtTableLogHost;
  createClientState(self: () => string | null): ExtLogState;
  mountView(viewId: ViewId, options: {
    readonly state: ExtLogState;
    readonly actions: ExtLogActions;
    self?(): string | null;
    readonly moderator?: boolean;
    canSend(): boolean;
    speakers(): readonly ExtSpeakerOption[];
    opened?(): void;
  }): { update(): void; close(): void; dispose(): void } | null;
  toSharedRoll(result: unknown): unknown;
  quietRoll(viewId: ViewId, formula: string): unknown;
}

/** Returns `atlas-vtt-ext`'s `tableLog` superset API when present and well-formed, else null. */
export function tableLogApiOf(api: AtlasApi, atlas: AtlasExtension): ExtTableLogApi | null {
  if (!api.has('tableLog' as never)) return null;
  const ns = (atlas as unknown as { tableLog?: Partial<ExtTableLogApi> }).tableLog;
  if (
    typeof ns === 'object' && ns !== null
    && typeof ns.createHost === 'function'
    && typeof ns.createClientState === 'function'
    && typeof ns.mountView === 'function'
    && typeof ns.toSharedRoll === 'function'
    && typeof ns.quietRoll === 'function'
  ) {
    return ns as ExtTableLogApi;
  }
  return null;
}
