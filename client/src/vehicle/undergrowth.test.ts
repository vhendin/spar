import { describe, expect, it } from 'vitest';
import { Undergrowth, type UndergrowthSource } from './undergrowth';
import type { VehicleSim } from './sim';

/** A vehicle 4 m long and 2 m wide, its middle at the origin, facing `heading` (0 is +z) at `speed`. */
function vehicle(speed: number, heading = 0): VehicleSim {
  return {
    speed,
    wheels: [{ contact: true }],
    body: { translation: () => ({ x: 0, y: 0, z: 0 }), rotation: () => ({ x: 0, y: Math.sin(heading / 2), z: 0, w: Math.cos(heading / 2) }) },
    def: { chassis: { box: { size: [2, 1.5, 4], center: [0, 1, 0] } } },
  } as unknown as VehicleSim;
}

/** Plants of 1 m with a drag of 1000 N per metre, where given. */
const plants = (...at: [number, number][]): UndergrowthSource => ({
  forEachUndergrowth: (x, z, radius, visit) => {
    for (const [px, pz] of at) if (Math.hypot(px - x, pz - z) <= radius) visit(1000, px, pz, 1);
  },
});
const none = (): number => 0;

describe('undergrowth', () => {
  it('holds back by the plants just in front, not those under, beside or behind', () => {
    expect(Undergrowth.count(vehicle(5), plants([0, 2.5], [0.8, 2.9]), none, none)).toBeCloseTo(2000);
    expect(Undergrowth.count(vehicle(5), plants([0, 0], [0, -2.5], [2, 2.5], [0, 4]), none, none)).toBe(0);
  });

  it('turns with the vehicle, and pushes with the rear when reversing', () => {
    expect(Undergrowth.count(vehicle(5, Math.PI / 2), plants([2.5, 0]), none, none)).toBeCloseTo(1000);
    expect(Undergrowth.count(vehicle(-2), plants([0, -2.5]), none, none)).toBeCloseTo(1000);
    expect(Undergrowth.count(vehicle(-2), plants([0, 2.5]), none, none)).toBe(0);
  });

  it('holds back less where flattened, not under snow, and not standing still', () => {
    const ahead = plants([0, 2.5]);
    expect(Undergrowth.count(vehicle(5), ahead, () => 0.75, none)).toBeCloseTo(250);
    expect(Undergrowth.count(vehicle(5), ahead, none, () => 0.5)).toBeCloseTo(500);
    expect(Undergrowth.count(vehicle(5), ahead, none, () => 1.2)).toBe(0);
    expect(Undergrowth.count(vehicle(0), ahead, none, none)).toBe(0);
  });
});
