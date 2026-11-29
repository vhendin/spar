import { describe, expect, it } from 'vitest';
import { decodeSeen, encodeSeen } from '@spar/shared';
import { changes, reconcile } from './account';

class Store {
  constructor(readonly data: Record<string, string> = {}) {}
  getItem(key: string): string | null {
    return this.data[key] ?? null;
  }
  setItem(key: string, value: string): void {
    this.data[key] = value;
  }
  removeItem(key: string): void {
    delete this.data[key];
  }
  get length(): number {
    return Object.keys(this.data).length;
  }
  key(index: number): string | null {
    return Object.keys(this.data)[index] ?? null;
  }
}

const entry = (at: number) => ({ region: 'r', destination: 'Hut', vehicle: 'v', date: '1 Jan', season: 'winter', seconds: 1, metres: 1, at });

describe('account', () => {
  it('on the first login, sends what this browser has kept', () => {
    const store = new Store({ 'spar.name': 'Anna', 'spar.settings': '{}', 'spar.token': 'tab' });
    const { send, sent } = reconcile(store, {});
    expect(send).toEqual({ 'spar.name': 'Anna', 'spar.settings': '{}' });
    expect(changes(store, sent)).toEqual(send);
  });

  it('on another device, takes what the account keeps and merges the logbooks', () => {
    const store = new Store({ 'spar.name': 'Old name', 'spar.logbook': JSON.stringify([entry(2)]) });
    const kept = { 'spar.name': 'Anna', 'spar.color': '#aa3322', 'spar.logbook': JSON.stringify([entry(1)]) };
    const { send, sent } = reconcile(store, kept);
    expect(store.data['spar.name']).toBe('Anna');
    expect(store.data['spar.color']).toBe('#aa3322');
    expect(JSON.parse(store.data['spar.logbook']!)).toEqual([entry(1), entry(2)]);
    expect(Object.keys(send)).toEqual(['spar.logbook']);
    // Later changes in the browser are found; removing one says so.
    store.setItem('spar.name', 'Anna B');
    delete store.data['spar.color'];
    expect(changes(store, { ...sent, ...send })).toEqual({ 'spar.name': 'Anna B', 'spar.color': null });
  });

  it('merges what has been seen of a region, and finds keys for new regions', () => {
    const here = new Uint8Array(256), there = new Uint8Array(256);
    here[1] = 1;
    there[2] = 1;
    const store = new Store({ 'spar.seen.valadalen': encodeSeen(here, 256), 'spar.seen.are': encodeSeen(here, 256) });
    const { send, sent } = reconcile(store, { 'spar.seen.valadalen': encodeSeen(there, 256) });
    const both = decodeSeen(store.data['spar.seen.valadalen'], 256)!;
    expect([both[1], both[2]]).toEqual([1, 1]);
    expect(Object.keys(send).sort()).toEqual(['spar.seen.are', 'spar.seen.valadalen']);
    store.setItem('spar.seen.jarvso', encodeSeen(here, 256));
    expect(Object.keys(changes(store, { ...sent, ...send }))).toEqual(['spar.seen.jarvso']);
  });

  it('having started over here, forgets the progress the account keeps', () => {
    const store = new Store({ 'spar.name': 'Anna', 'spar.since': '2000' });
    const kept = { 'spar.name': 'Anna', 'spar.since': '1000', 'spar.logbook': JSON.stringify([entry(1)]), 'spar.seen.are': 'x', 'spar.color': '#aa3322' };
    const { send, sent } = reconcile(store, kept);
    expect(send).toEqual({ 'spar.since': '2000', 'spar.logbook': null, 'spar.seen.are': null });
    expect(store.data['spar.logbook']).toBeUndefined();
    expect(store.data['spar.color']).toBe('#aa3322');
    expect(sent['spar.logbook']).toBeUndefined();
  });

  it('started over elsewhere, forgets the progress this browser has', () => {
    const store = new Store({ 'spar.logbook': JSON.stringify([entry(2)]), 'spar.seen.are': 'x', 'spar.drone': '{}', 'spar.settings': '{}' });
    const kept = { 'spar.since': '1000', 'spar.logbook': JSON.stringify([entry(3)]) };
    const { send } = reconcile(store, kept);
    expect(JSON.parse(store.data['spar.logbook']!)).toEqual([entry(3)]);
    expect(store.data['spar.seen.are']).toBeUndefined();
    expect(store.data['spar.drone']).toBeUndefined();
    expect(store.data['spar.since']).toBe('1000');
    expect(send).toEqual({ 'spar.settings': '{}' });
  });
});
