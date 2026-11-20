import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { controlWorld, type ControlWorld } from './controlFixtures';
import { HUB_PATHS, onHubPath } from './hubPath';

async function withHero(w: ControlWorld) {
  w.present();
  const a = await w.join('A');
  w.control.set('hero', a.playerId, true);
  return a;
}

describe.each(HUB_PATHS)('token drags on the GM side, $atlas', ({ tabs }) => {
  onHubPath(tabs);
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('follows a drag live: the start takes the token, moves carry it, and the drop ends through drag, all one undo step', async () => {
    const w = controlWorld();
    const a = await withHero(w);
    a.drag('hero', 200, 160, 'start');
    a.drag('hero', 260, 180, 'move');
    a.drag('hero', 300, 200, 'move');
    expect(w.token('hero')).toMatchObject({ x: 300, y: 200 });
    expect(a.refusals()).toEqual([]);
    const phases = w.presented.atlas.tokens.dragCalls.map((call) => call.phase);
    expect(phases).toEqual(['start', 'move', 'move']);
    // The drop arrives as `token-move`, and ends through `drag`, never as a fresh move.
    a.move('hero', 320, 210);
    expect(w.presented.atlas.tokens.dragCalls.at(-1)).toMatchObject({ phase: 'end', x: 320, y: 210 });
    expect(w.undoSteps()).toBe(1);
    expect(a.refusals()).toEqual([]);
    await w.tick();
    expect(a.session.scene?.tokens.hero).toMatchObject({ x: 320, y: 210 });
    w.finish();
  });

  it('a cancelled drag puts the token back where it was taken from and commits nothing', async () => {
    const w = controlWorld();
    const a = await withHero(w);
    const steps = w.undoSteps();
    a.drag('hero', 300, 200, 'start');
    a.drag('hero', 340, 220, 'move');
    a.drag('hero', 0, 0, 'cancel');
    expect(w.token('hero')).toMatchObject({ x: 140, y: 140 });
    expect(w.undoSteps()).toBe(steps);
    expect(a.refusals()).toEqual([]);
    w.finish();
  });

  it('refuses a drag of a token the player does not control, and one for another scene', async () => {
    const w = controlWorld();
    const a = await withHero(w);
    a.drag('ally', 300, 200, 'start');
    a.drag('hero', 300, 200, 'start', 'an-older-scene');
    expect(a.refusals()).toEqual(['ally', 'hero']);
    expect(w.presented.atlas.tokens.dragCalls).toEqual([]);
    w.finish();
  });

  it('a move of a token no drag follows lands as a fresh move, as before', async () => {
    const w = controlWorld();
    const a = await withHero(w);
    a.move('hero', 300, 150);
    expect(w.token('hero')).toMatchObject({ x: 315, y: 175 });
    expect(w.presented.atlas.tokens.dragCalls).toEqual([]);
    w.finish();
  });

  it('more than 40 drag messages from one player in a second are ignored', async () => {
    const w = controlWorld();
    const a = await withHero(w);
    for (let i = 0; i < 45; i++) a.drag('hero', 200 + i, 160, 'move');
    expect(w.presented.atlas.tokens.dragCalls.length).toBeLessThanOrEqual(41);
    w.finish();
  });
});
