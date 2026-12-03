// Undergrowth the vehicle pushes through: shrubs, juniper, reeds and tall grass hold it back
// while its front is in them. Plants already flattened (driven over before) hold back less,
// and those buried in snow not at all.

import type { VehicleSim } from './sim';

/** Where low plants that hold a vehicle back stand (see Vegetation.forEachUndergrowth). */
export interface UndergrowthSource {
  forEachUndergrowth(x: number, z: number, radius: number, visit: (drag: number, px: number, pz: number, size: number) => void): void;
}

/** Metres ahead of the front (behind the rear when reversing) whose plants are being pushed through. */
const DEPTH = 1;
/** Seconds between counts of the plants. */
const EVERY = 0.1;
/** Seconds for the drag to follow a new count about two thirds of the way. */
const EASE = 0.25;

export class Undergrowth {
  /** Newtons the plants in front hold the vehicle back with now. */
  force = 0;
  private target = 0;
  private next = 0;

  /**
   * Call every frame; counts the plants a few times a second and eases towards that. `now` in
   * seconds. `flattened` says how far the plants at a spot are pressed down (0..1), `snowAt`
   * how deep the snow lies there, metres.
   */
  update(
    now: number,
    dt: number,
    sim: VehicleSim,
    source: UndergrowthSource,
    flattened: (x: number, z: number) => number,
    snowAt: (x: number, z: number) => number,
  ): void {
    if (now >= this.next) {
      this.next = now + EVERY;
      this.target = Undergrowth.count(sim, source, flattened, snowAt);
    }
    this.force += (this.target - this.force) * Math.min(1, dt / EASE);
    sim.undergrowth = this.force;
  }

  /** Newtons the plants in the strip the vehicle is pushing into hold it back with. */
  static count(sim: VehicleSim, source: UndergrowthSource, flattened: (x: number, z: number) => number, snowAt: (x: number, z: number) => number): number {
    if (Math.abs(sim.speed) < 0.2 || !sim.wheels.some((w) => w.contact)) return 0;
    const p = sim.body.translation(), q = sim.body.rotation();
    // The body's forward axis (its own +z) in the world, flattened onto the ground.
    let fx = 2 * (q.x * q.z + q.w * q.y), fz = 1 - 2 * (q.x * q.x + q.y * q.y);
    const length = Math.hypot(fx, fz) || 1;
    fx /= length;
    fz /= length;
    const box = sim.def.chassis.box;
    const half = box.size[2]! / 2, width = box.size[0]! / 2;
    // From the front edge forwards, or from the rear edge backwards.
    const way = Math.sign(sim.speed);
    const edge = box.center[2]! + way * half;
    const mid = edge + (way * DEPTH) / 2;
    const cx = p.x + fx * mid, cz = p.z + fz * mid;
    let force = 0;
    source.forEachUndergrowth(cx, cz, Math.hypot(width, DEPTH / 2), (drag, px, pz, size) => {
      const dx = px - cx, dz = pz - cz;
      if (Math.abs(dx * fx + dz * fz) > DEPTH / 2 || Math.abs(dx * fz - dz * fx) > width) return;
      const buried = Math.min(1, snowAt(px, pz) / size);
      force += drag * size * (1 - flattened(px, pz)) * (1 - buried);
    });
    return force;
  }
}
