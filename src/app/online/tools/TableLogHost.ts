/**
 * GM-side unified `TableLog` host over Connect's P2P `GmSession`, reusing Atlas's native `TableLog`
 * arbitration & filtering engine (`tableLog.createHost`) and native `TableLogMount` UI (`tableLog.mountView`).
 */
import type { Disposer, ViewId } from '@atlas-vtt/api-types';
import type {
  ExtLogActions, ExtLogState, ExtSpeakerOption, ExtTableLogApi, ExtTableLogHost,
} from '../../../connect/tableLogTypes';
import type { SessionHandler, SessionPlayer } from '../GmSession';
import type { ControlMessage } from '../protocol';
import type { SceneSession } from '../scene/sceneContracts';
import { admitted } from '../scene/slotAudience';
import type { SlotProjection } from '../scene/slotViews';
import type { DiceLogSinkInfo, SheetRollExtras } from './DiceHost';
import { toLogPlayerId } from './logPlayerId';

export interface TableLogHostOptions {
  readonly api: ExtTableLogApi;
  readonly session: SceneSession;
  readonly projection: Pick<SlotProjection, 'slotOf' | 'shownSlot'>;
  readonly activeViewId: () => ViewId | null;
  readonly rollFor?: (player: SessionPlayer, formula: string, extras?: SheetRollExtras) => boolean;
  readonly rollGm?: (formula: string, mapPath: string | null, flavor?: string) => boolean;
  readonly mapPathOfView?: (viewId: ViewId) => string | null;
}

const GM_SPEAKER: readonly ExtSpeakerOption[] = [{ key: 'self', name: 'GM', kind: 'self', portrait: null }];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function privateAudience(mode: 'gm' | 'blind' | 'self', who: string): readonly string[] {
  return mode === 'self' ? [who] : ['gm'];
}

export class TableLogHost implements SessionHandler {
  private readonly host: ExtTableLogHost;
  readonly gmState: ExtLogState;
  private readonly names = new Map<string, string>();
  private readonly logToReal = new Map<string, string>();
  private stopSession: Disposer | null = null;
  private mount: { viewId: ViewId; handle: { update(): void; close(): void; dispose(): void } } | null = null;
  private started = false;

  constructor(private readonly options: TableLogHostOptions) {
    this.gmState = options.api.createClientState(() => 'gm');
    this.host = options.api.createHost({
      send: (body, to) => this.sendWire(body, to),
      nameOf: (player) => this.names.get(player) ?? null,
      changed: () => this.syncGmState(),
      rollInline: (formula) => {
        const viewId = this.options.activeViewId();
        return viewId ? this.options.api.quietRoll(viewId, formula) : null;
      },
    });
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.stopSession = this.options.session.use(this);
    const existing = this.options.session.getPlayers()
      .filter((player) => player.status === 'admitted')
      .map((player) => {
        const logId = this.registerPlayer(player.playerId, player.name);
        return { id: logId, name: player.name };
      });
    if (existing.length > 0) this.host.welcome(existing);
    this.syncGmState();
    this.syncView();
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    this.mount?.handle.dispose();
    this.mount = null;
    this.stopSession?.();
    this.stopSession = null;
    this.host.dispose();
  }

  /** Re-mounts the native `TableLogPanel` onto the GM's currently active map view when it changes. */
  syncView(): void {
    if (!this.started) return;
    const viewId = this.options.activeViewId();
    if (viewId === null) {
      this.mount?.handle.dispose();
      this.mount = null;
      return;
    }
    if (this.mount?.viewId === viewId) {
      this.mount.handle.update();
      return;
    }
    this.mount?.handle.dispose();
    this.mount = null;
    const handle = this.options.api.mountView(viewId, {
      state: this.gmState,
      actions: this.gmActions(),
      canSend: () => this.started,
      speakers: () => GM_SPEAKER,
    });
    if (handle) this.mount = { viewId, handle };
  }

  /** Records a roll produced by `DiceHost` into the unified `TableLog`. */
  takeRoll(info: DiceLogSinkInfo): void {
    if (!this.started) return;
    const shared = this.options.api.toSharedRoll(info.result);
    this.host.rolled({
      who: toLogPlayerId(info.who),
      roll: shared,
      token: info.token,
      shared: info.shared,
      ...(info.result.source?.abilityName ? { flavor: info.result.source.abilityName } : {}),
    });
  }

  onAdmitted(player: SessionPlayer): void {
    const logId = this.registerPlayer(player.playerId, player.name);
    this.host.joined({ id: logId, name: player.name });
    this.host.resend(logId);
  }

  onLeft(player: SessionPlayer): void {
    this.host.left(toLogPlayerId(player.playerId));
  }

  playersChanged(players: readonly SessionPlayer[]): void {
    const active = new Set<string>();
    for (const player of players) {
      if (player.status !== 'admitted') continue;
      const logId = this.registerPlayer(player.playerId, player.name);
      active.add(logId);
    }
    for (const logId of [...this.names.keys()]) {
      if (!active.has(logId)) {
        this.names.delete(logId);
        this.logToReal.delete(logId);
        this.host.left(logId);
      }
    }
  }

  onMessage(player: SessionPlayer, message: ControlMessage): void {
    if (message.type !== 'table-log-action') return;
    const { action } = message;
    if (action.t === 'log-roll') {
      this.handlePlayerRoll(player, action);
      return;
    }
    this.host.receive(toLogPlayerId(player.playerId), action);
  }

  private registerPlayer(realId: string, name: string): string {
    const logId = toLogPlayerId(realId);
    this.names.set(logId, name);
    this.logToReal.set(logId, realId);
    return logId;
  }

  private handlePlayerRoll(player: SessionPlayer, action: Record<string, unknown>): void {
    let formula = typeof action.formula === 'string' ? action.formula.trim() : '';
    let flavor = typeof action.flavor === 'string' ? action.flavor.trim() : undefined;
    if (isRecord(action.request) && typeof action.request.id === 'string' && typeof action.request.index === 'number') {
      const req = this.host.requestOf(toLogPlayerId(player.playerId), { id: action.request.id, index: action.request.index });
      if (!req) return;
      formula = req.formula;
      if (req.label) flavor = req.label;
    }
    if (!formula) return;
    const mode = action.mode === 'gm' || action.mode === 'blind' || action.mode === 'self' ? action.mode : 'public';
    if (mode === 'public' && this.options.rollFor?.(player, formula, flavor ? { abilityName: flavor } : {})) return;
    const viewId = this.options.activeViewId();
    const quiet = viewId ? this.options.api.quietRoll(viewId, formula) : null;
    if (!quiet) {
      this.sendWire({ t: 'chat-refused', reason: 'roll' }, toLogPlayerId(player.playerId));
      return;
    }
    const logId = toLogPlayerId(player.playerId);
    const ok = this.host.rolled({
      who: logId,
      roll: quiet,
      token: null,
      shared: true,
      ...(mode !== 'public' ? { mode, to: privateAudience(mode, logId) } : {}),
      ...(flavor ? { flavor } : {}),
    });
    if (!ok) this.sendWire({ t: 'chat-refused', reason: 'roll' }, logId);
  }

  private gmActions(): ExtLogActions {
    const refused = (reason: string | null): void => {
      if (reason !== null) this.gmState.receive({ t: 'chat-refused', reason });
    };
    return {
      say: (draft) => void this.host.say(draft).then(refused),
      roll: (draft) => {
        const viewId = this.options.activeViewId();
        const mapPath = viewId && this.options.mapPathOfView ? this.options.mapPathOfView(viewId) : null;
        if (draft.mode === 'public' && this.options.rollGm) {
          const ok = this.options.rollGm(draft.formula, mapPath, draft.flavor);
          if (!ok) refused('roll');
          return;
        }
        if (!viewId) {
          refused('roll');
          return;
        }
        const quiet = this.options.api.quietRoll(viewId, draft.formula);
        if (!quiet) {
          refused('roll');
          return;
        }
        const mode = draft.mode === 'gm' || draft.mode === 'blind' || draft.mode === 'self' ? draft.mode : 'public';
        const ok = this.host.rolled({
          who: 'gm',
          roll: quiet,
          token: null,
          shared: true,
          ...(mode !== 'public' ? { mode, to: privateAudience(mode, 'gm') } : {}),
          ...(draft.flavor ? { flavor: draft.flavor } : {}),
        });
        if (!ok) refused('roll');
      },
      edit: (id, text) => refused(this.host.edit(id, text)),
      remove: (id) => this.host.remove(id),
      react: (id, emoji, on) => this.host.react(id, emoji, on),
      clear: () => this.host.clear(),
    };
  }

  private sendWire(body: unknown, to?: string): void {
    if (to === 'gm') {
      this.gmState.receive(body);
      return;
    }
    if (to !== undefined) {
      const realId = this.logToReal.get(to) ?? to;
      this.options.session.send(realId, { v: 1, type: 'table-log', payload: body });
      return;
    }
    for (const playerId of admitted(this.options.session.getPlayers())) {
      this.options.session.send(playerId, { v: 1, type: 'table-log', payload: body });
    }
  }

  private syncGmState(): void {
    this.gmState.replace(this.host.entries());
    this.gmState.setPeople(this.host.people());
  }
}
