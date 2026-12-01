import { Notice } from 'obsidian';

const DEFAULT_RETRY_SECONDS = 3;

/**
 * Persistent Notice shown when Atlas's remote view cannot open: displays a countdown to
 * automatic retry and lets the player retry immediately or cancel auto-reconnection.
 */
export class SceneRetryPrompt {
  private notice: Notice | null = null;
  private timer: number | null = null;
  private textEl: HTMLElement | null = null;
  private remaining = 0;

  constructor(
    private readonly onRetry: () => void,
    private readonly onCancel?: () => void,
    private readonly delaySeconds = DEFAULT_RETRY_SECONDS,
  ) {}

  schedule(): void {
    this.stopTimer();
    this.remaining = Math.max(1, Math.round(this.delaySeconds));
    this.ensureNotice();
    this.updateText();
    this.timer = window.setInterval(() => {
      this.remaining -= 1;
      if (this.remaining <= 0) {
        this.clear();
        this.onRetry();
        return;
      }
      this.updateText();
    }, 1000);
  }

  clear(): void {
    this.stopTimer();
    this.notice?.hide();
    this.notice = null;
    this.textEl = null;
  }

  private stopTimer(): void {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
  }

  private updateText(): void {
    if (this.textEl) this.textEl.textContent = `无法打开在线场景视图，${this.remaining} 秒后自动重连…`;
  }

  private ensureNotice(): void {
    if (this.notice && this.textEl) return;
    const fragment = createFragment();
    const wrap = fragment.createDiv({ cls: 'atlas-connect-retry-notice' });
    this.textEl = wrap.createDiv();
    const actions = wrap.createDiv({ cls: 'atlas-connect-retry-actions' });

    const retryBtn = actions.createEl('button', { type: 'button', cls: 'mod-cta', text: '立即重连' });
    retryBtn.addEventListener('click', () => {
      this.clear();
      this.onRetry();
    });

    const cancelBtn = actions.createEl('button', { type: 'button', text: '取消重连' });
    cancelBtn.addEventListener('click', () => {
      this.clear();
      this.onCancel?.();
    });
    this.notice = new Notice(fragment, 0);
  }
}
