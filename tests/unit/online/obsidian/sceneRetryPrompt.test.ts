import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SceneRetryPrompt } from '../../../../src/app/online/obsidian/sceneRetryPrompt';

describe('SceneRetryPrompt', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = '';
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('counts down and triggers automatic retry at zero', async () => {
    const onRetry = vi.fn();
    const prompt = new SceneRetryPrompt(onRetry, undefined, 3);
    prompt.schedule();

    await vi.advanceTimersByTimeAsync(2000);
    expect(onRetry).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1000);
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('triggers retry immediately when the retry button is clicked and stops the timer', async () => {
    const onRetry = vi.fn();
    const prompt = new SceneRetryPrompt(onRetry, undefined, 3);
    const notices: DocumentFragment[] = [];
    const orig = (await import('obsidian')).Notice;
    expect(orig).toBeDefined();

    // Access the created Notice fragment via prototype spy or DOM if rendered;
    // in the Vitest obsidian mock, Notice stores message or ignores it, so we verify button behaviour via ensureNotice.
    prompt.schedule();
    const fragment = (prompt as unknown as { textEl: HTMLElement }).textEl.parentElement!;
    const retryBtn = Array.from(fragment.querySelectorAll('button')).find((b) => b.textContent === '立即重连');
    expect(retryBtn).toBeDefined();
    retryBtn!.click();
    expect(onRetry).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(5000);
    expect(onRetry).toHaveBeenCalledOnce();
    void notices;
  });

  it('cancels auto-reconnection when the cancel button is clicked', async () => {
    const onRetry = vi.fn();
    const onCancel = vi.fn();
    const prompt = new SceneRetryPrompt(onRetry, onCancel, 3);
    prompt.schedule();

    const fragment = (prompt as unknown as { textEl: HTMLElement }).textEl.parentElement!;
    const cancelBtn = Array.from(fragment.querySelectorAll('button')).find((b) => b.textContent === '取消重连');
    expect(cancelBtn).toBeDefined();
    cancelBtn!.click();

    expect(onCancel).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(5000);
    expect(onRetry).not.toHaveBeenCalled();
  });
});
