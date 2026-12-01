/**
 * Web join page wrapper around Atlas's native React `TableLogPanel` and `LogState`.
 * Keeps `DiceToastView` for closed-panel roll cards and 3D dice triggers (`onOwnRoll`).
 */
import { useSyncExternalStore, type ComponentType, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { LogState, TableLogPanel, type LogActions } from '../../atlas-vtt-ext/src/app/online/tableLog/index.ts';
import '../../atlas-vtt-ext/src/app/online/tableLog/styles/table-log.scss';
import { ownRolls, PlayerDiceLog, type PlayerDiceLogOptions } from '../src/app/online/page/diceLogModel';
import { toolIconUrl } from '../src/app/online/page/toolIcons';
import { toLogPlayerId } from '../src/app/online/tools/logPlayerId';
import type { DiceLogEntry } from '../src/app/online/tools/toolMessages';
import { DiceToastView } from './diceToastView.mts';
import { iconElement } from './icons.mts';

export interface WebTableLogOptions {
  host: HTMLElement;
  toggleButton: HTMLButtonElement;
  toast: HTMLElement;
  playerId: () => string | null;
  playerName: () => string;
  canSend: () => boolean;
  sendAction: (action: Record<string, unknown>) => void;
  onOwnRoll?: PlayerDiceLogOptions['onOwnRoll'];
}

const NativeTableLogPanel = TableLogPanel as unknown as ComponentType<Record<string, unknown>>;

function PanelHost({
  state,
  actions,
  self,
  canSend,
  speakerName,
  open,
  onClose,
}: {
  state: LogState;
  actions: LogActions;
  self: string | null;
  canSend: boolean;
  speakerName: string;
  open: boolean;
  onClose: () => void;
}): ReactElement | null {
  const { unread } = useSyncExternalStore(state.subscribe, state.snapshot);
  void unread;
  if (!open) return null;
  return (
    <NativeTableLogPanel
      state={state}
      actions={actions}
      self={self}
      moderator={false}
      canSend={canSend}
      offlineText="Waiting for the GM..."
      speakers={[{ key: 'self', name: speakerName, kind: 'self', portrait: null }]}
      variant="floating"
      onClose={onClose}
    />
  );
}

export class WebTableLogView {
  readonly state: LogState;
  readonly log: PlayerDiceLog;
  private readonly root: Root;
  private readonly cards: DiceToastView;
  private readonly listeners = new AbortController();
  private open = false;
  private carded: string | null = null;

  constructor(private readonly options: WebTableLogOptions) {
    this.state = new LogState(() => {
      const id = options.playerId();
      return id ? toLogPlayerId(id) : null;
    });
    this.cards = new DiceToastView(options.toast);
    this.log = new PlayerDiceLog({
      onChange: () => this.renderToast(),
      ...(options.onOwnRoll ? { onOwnRoll: options.onOwnRoll } : {}),
    });
    options.toggleButton.replaceChildren(iconElement(toolIconUrl('dices')));
    options.toggleButton.addEventListener('click', () => this.setOpen(!this.open), { signal: this.listeners.signal });
    this.root = createRoot(options.host);
    this.renderPanel();
  }

  receiveTableLog(payload: unknown): void {
    this.state.receive(payload as Parameters<LogState['receive']>[0]);
  }

  receiveDiceLog(entries: readonly DiceLogEntry[], replay: boolean): void {
    this.log.receive(entries, replay);
    if (!replay) {
      for (const entry of ownRolls(entries)) void entry;
    }
  }

  setOpen(open: boolean): void {
    if (this.open === open) return;
    this.open = open;
    this.options.host.hidden = !open;
    this.options.toggleButton.setAttribute('aria-expanded', String(open));
    this.state.setOpen(open);
    this.log.setOpen(open);
    if (open) this.cards.clear();
    this.renderPanel();
  }

  update(): void {
    this.renderPanel();
  }

  dispose(): void {
    this.listeners.abort();
    this.log.dispose();
    this.cards.dispose();
    this.root.unmount();
  }

  private renderToast(): void {
    const toast = this.log.toast;
    if (!toast || this.open) {
      this.cards.clear();
      return;
    }
    if (toast.id !== this.carded) {
      this.carded = toast.id;
      this.cards.show(toast);
    }
  }

  private renderPanel(): void {
    const { sendAction } = this.options;
    const actions: LogActions = {
      say: (draft) => sendAction({ t: 'chat', ...draft }),
      roll: (draft) => sendAction({ t: 'log-roll', ...draft }),
      edit: (id, text) => sendAction({ t: 'chat-edit', id, text }),
      remove: (id) => sendAction({ t: 'chat-delete', id }),
      react: (id, emoji, on) => sendAction({ t: 'react', id, emoji, on }),
    };
    const rawId = this.options.playerId();
    this.root.render(
      <PanelHost
        state={this.state}
        actions={actions}
        self={rawId ? toLogPlayerId(rawId) : null}
        canSend={this.options.canSend()}
        speakerName={this.options.playerName()}
        open={this.open}
        onClose={() => this.setOpen(false)}
      />,
    );
  }
}
