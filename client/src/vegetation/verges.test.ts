import { describe, expect, it } from 'vitest';
import type { Roadside } from '@spar/shared';
import { vergeAt, vergeIndex, vergeOf } from './verges';

const roadside: Roadside = {
  verges: { roads: { tertiary: 5 }, tracks: { track: 1.5 }, paths: { path: 0.4 } },
  other: 1,
  young: 2,
  youngHeight: 4,
};

describe('verges', () => {
  it('finds the verge of each kind of way, links with their road', () => {
    expect(vergeOf(roadside, 'tertiary')).toBe(5);
    expect(vergeOf(roadside, 'tertiary_link')).toBe(5);
    expect(vergeOf(roadside, 'path')).toBe(0.4);
    expect(vergeOf(roadside, 'steps')).toBe(1);
  });

  it('keeps the verge clear and the strip beyond it young, measured from the edge', () => {
    // A 6 m wide road along z = 100, from x = 0 to 400.
    const ix = vergeIndex([{ kind: 'tertiary', width: 6, points: [[0, 100], [400, 100]] }], roadside, 1024);
    expect(vergeAt(ix, 200, 100)).toBe(2);
    expect(vergeAt(ix, 200, 100 + 3 + 4.9)).toBe(2);
    expect(vergeAt(ix, 200, 100 - 3 - 5.1)).toBe(1);
    expect(vergeAt(ix, 200, 100 + 3 + 9.9)).toBe(1);
    expect(vergeAt(ix, 200, 100 + 3 + 10.1)).toBe(0);
    // Round the end of the road, not along its line on and on.
    expect(vergeAt(ix, 420, 100)).toBe(0);
    expect(vergeAt(ix, 400 + 3 + 4, 100)).toBe(2);
  });

  it('lets a path have trees close by, and none kept back when its verge is 0', () => {
    const ix = vergeIndex([{ kind: 'path', width: 1, points: [[0, 50], [100, 50]] }], roadside, 1024);
    expect(vergeAt(ix, 50, 50 + 0.5 + 0.3)).toBe(2);
    expect(vergeAt(ix, 50, 50 + 0.5 + 1)).toBe(0);
    const none = vergeIndex([{ kind: 'path', width: 1, points: [[0, 50], [100, 50]] }], { ...roadside, verges: { ...roadside.verges, paths: { path: 0 } } }, 1024);
    expect(vergeAt(none, 50, 50.6)).toBe(0);
  });
});
