// The scouting drone: launched from the vehicle's roof while it stands still, flown by the
// driver to look at the way ahead, and back home to the roof by itself when sent, at the end
// of its range, or before its battery runs out. The ground, trees, rocks and buildings stop it:
// it slides along them, and flying home it climbs over what is in the way.
// Should the battery run out all the same (the vehicle drove away while it came home), it
// glides down where it is and lies there, intact, until the driver (or another driver) picks
// it up; after half an hour of play without it a new one comes, flat.

export interface P3 {
  x: number;
  y: number;
  z: number;
}

/** The driver's controls for the drone, each −1..1. */
export interface DroneControls {
  /** Forward (+) and back (−). */
  forward: number;
  /** Turning left (+) and right (−). */
  turn: number;
  /** Sideways, left (+) and right (−), still facing the same way. */
  strafe?: number;
  /** Up (+) and down (−). */
  climb: number;
}

export const DRONE = {
  /** Metres from the vehicle, level, that it may fly. */
  range: 1000,
  /** Seconds of flight on a full battery. */
  battery: 120,
  /** Seconds to charge a flat battery again on the roof, driving or not: slower than it flies. */
  charge: 300,
  /** Seconds of battery needed to launch (10%): below it a flight risks a crash. */
  launchAt: 12,
  /** Fastest it flies, metres a second. */
  speed: 16,
  /** Climbing and sinking, metres a second. */
  climb: 6,
  /** Turning, radians a second. */
  turn: 1.6,
  /** How quickly it takes up the speed asked for, metres a second per second. */
  accel: 10,
  /** Closest to the ground it comes, and highest above it, metres. */
  floor: 1.5,
  ceiling: 150,
  /** Speed going home, metres a second (36 km/h): a vehicle driving away faster leaves it behind. */
  homeSpeed: 10,
  /** Fastest over the ground it can go at all, metres a second (65 km/h), as when catching a roof. */
  top: 18,
  /** Coming home, it takes up the vehicle's speed between these distances (none further out), metres. */
  matchNear: 20,
  matchFar: 60,
  /** Height above the roof it flies home at, at least, metres. */
  homeHeight: 20,
  /** Sinking onto the roof at the end, metres a second. */
  landing: 2.5,
  /** Battery kept back on the way home, seconds. */
  reserve: 15,
  /** Warning this far before a limit: metres of range, seconds of battery. */
  warnRange: 150,
  warnBattery: 30,
  /** The vehicle must be slower than this (m/s) to launch. */
  still: 1,
  /** Sinking with a flat battery, metres a second. */
  fall: 3.5,
  /** Metres from the roof (level) within which a downed drone can be picked up. */
  reach: 10,
  /** Seconds of play without it before a new one comes. */
  replace: 30 * 60,
} as const;

/**
 * Something solid near the drone: an upright cylinder (a trunk, a tree's crown, a rock) from
 * `bottom` to `top`, or a box turned `yaw` about the vertical (a building, a fence, a pylon).
 */
export type Obstacle =
  | { kind: 'post'; x: number; z: number; r: number; bottom: number; top: number }
  | { kind: 'box'; x: number; y: number; z: number; hx: number; hy: number; hz: number; yaw: number };

/** How far the rotor tips reach from the middle, metres. */
export const DRONE_RADIUS = 0.5;

/**
 * How far `p` must move to be clear of `o`, the shortest way out (sideways or up over it,
 * never down into the ground), or null when it is clear already.
 */
export function pushOut(p: P3, o: Obstacle, radius = DRONE_RADIUS): P3 | null {
  if (o.kind === 'post') {
    if (p.y < o.bottom - radius || p.y > o.top + radius) return null;
    const dx = p.x - o.x, dz = p.z - o.z;
    const d = Math.hypot(dx, dz);
    const side = o.r + radius - d;
    if (side <= 0) return null;
    const up = o.top + radius - p.y;
    if (up < side) return { x: 0, y: up, z: 0 };
    // Dead centre: out along +x, any way will do.
    return d > 1e-6 ? { x: (dx / d) * side, y: 0, z: (dz / d) * side } : { x: side, y: 0, z: 0 };
  }
  const c = Math.cos(o.yaw), s = Math.sin(o.yaw);
  const wx = p.x - o.x, wz = p.z - o.z;
  // Into the box's own frame (three.js turns +x towards −z for a positive yaw).
  const lx = wx * c - wz * s, lz = wx * s + wz * c, ly = p.y - o.y;
  const ox = o.hx + radius - Math.abs(lx), oz = o.hz + radius - Math.abs(lz), oy = o.hy + radius - ly;
  if (ox <= 0 || oz <= 0 || oy <= 0 || ly < -o.hy - radius) return null;
  if (oy <= ox && oy <= oz) return { x: 0, y: oy, z: 0 };
  const mx = ox < oz ? Math.sign(lx || 1) * ox : 0, mz = ox < oz ? 0 : Math.sign(lz || 1) * oz;
  return { x: mx * c + mz * s, y: 0, z: -mx * s + mz * c };
}

/** How the charge shows on the drone button and the dash: red, yellow or green. */
export type ChargeLevel = 'low' | 'charging' | 'full';

/** The battery's charge as a whole percentage (rounded down) and its colour. */
export function chargeOf(battery: number): { pct: number; level: ChargeLevel } {
  const pct = Math.floor((Math.max(0, battery) / DRONE.battery) * 100);
  return { pct, level: battery < DRONE.launchAt ? 'low' : battery >= DRONE.battery ? 'full' : 'charging' };
}

/**
 * docked on the roof; flying by hand; home flying back by itself; falling with a flat battery;
 * down lying where it fell; carried by another driver bringing it back; away down in another
 * region.
 */
export type DroneState = 'docked' | 'flying' | 'home' | 'falling' | 'down' | 'carried' | 'away';
/** Why it is flying home. */
export type HomeReason = 'sent' | 'range' | 'battery';

/** Distance as it is said: tens of metres, else kilometres. */
const say = (m: number): string => (m < 995 ? `${Math.max(10, Math.round(m / 10) * 10)} m` : `${(m / 1000).toFixed(1)} km`);

const TAU = Math.PI * 2;
const wrap = (a: number): number => ((((a + Math.PI) % TAU) + TAU) % TAU) - Math.PI;
const approach = (from: number, to: number, step: number): number => from + Math.max(-step, Math.min(step, to - from));

export class Drone {
  state: DroneState = 'docked';
  reason: HomeReason | null = null;
  /** Where it is, metres. */
  readonly p: P3 = { x: 0, y: 0, z: 0 };
  /** Velocity, metres a second. */
  readonly v: P3 = { x: 0, y: 0, z: 0 };
  /** Facing, radians: 0 along +z, positive turning towards +x (left). */
  yaw = 0;
  /** Seconds of flight left. */
  battery: number = DRONE.battery;
  /** Seconds since launch during which it rises clear of the roof by itself. */
  private rising = 0;
  /** Seconds left of climbing after running into something on the way home. */
  private bumped = 0;
  /** Where the roof was last step, and how fast it moves: flying home it catches a moving vehicle. */
  private lastRoof: P3 | null = null;
  private readonly roofV: P3 = { x: 0, y: 0, z: 0 };
  /** Seconds of play since it was lost (fell), for the new one after DRONE.replace. */
  lostFor = 0;
  /** Down, carried or away: the region it lies in, and who carries it. */
  region: string | null = null;
  carrier: string | null = null;

  /** In the air, by hand or by itself. */
  get out(): boolean {
    return this.state === 'flying' || this.state === 'home' || this.state === 'falling';
  }

  /** Not on the roof and not flying: fallen and waiting to be picked up or brought back. */
  get lost(): boolean {
    return this.state === 'falling' || this.state === 'down' || this.state === 'carried' || this.state === 'away';
  }

  /** Flown by the driver (rather than docked or flying home by itself while they drive on). */
  get flown(): boolean {
    return this.state === 'flying';
  }

  /** Level distance to the roof, metres. */
  distance(roof: P3): number {
    return Math.hypot(this.p.x - roof.x, this.p.z - roof.z);
  }

  /** Seconds of battery the trip home from here takes, with the reserve. */
  needed(roof: P3): number {
    return this.distance(roof) / DRONE.homeSpeed + Math.abs(this.p.y - roof.y) / DRONE.climb + DRONE.reserve;
  }

  /** Close to the end of its range or battery: the driver is warned. */
  warning(roof: P3): 'range' | 'battery' | null {
    if (this.state !== 'flying' && this.state !== 'home') return null;
    if (this.battery < this.needed(roof) + DRONE.warnBattery) return 'battery';
    if (this.distance(roof) > DRONE.range - DRONE.warnRange) return 'range';
    return null;
  }

  /** Why it cannot launch now, or null when it can. */
  cannotLaunch(speed: number): string | null {
    if (this.state !== 'docked') return null;
    if (Math.abs(speed) > DRONE.still) return 'Stop the vehicle to launch the drone';
    if (this.battery < DRONE.launchAt) {
      const wait = ((DRONE.launchAt - this.battery) * DRONE.charge) / DRONE.battery;
      // Rounded down, so it never says 10% while still refusing.
      const pct = (n: number): number => Math.floor((n / DRONE.battery) * 100);
      return `The drone is charging: ${pct(this.battery)}%, it flies from ${pct(DRONE.launchAt)}% · ready in ${wait < 60 ? `${Math.ceil(wait)} s` : `${Math.ceil(wait / 60)} min`}`;
    }
    return null;
  }

  /**
   * The drone key: launches it from `roof` facing `yaw`, sends it home, or takes it back from
   * flying home when it was only sent there. A message when nothing happens, else null.
   */
  key(roof: P3, yaw: number, speed: number): string | null {
    if (this.lost) return this.pickUp(roof, speed);
    if (this.state === 'docked') {
      const why = this.cannotLaunch(speed);
      if (why) return why;
      this.state = 'flying';
      this.reason = null;
      Object.assign(this.p, roof);
      Object.assign(this.v, { x: 0, y: 0, z: 0 });
      this.yaw = yaw;
      this.rising = 0;
      this.bumped = 0;
      return null;
    }
    if (this.state === 'flying') {
      this.goHome('sent');
      return null;
    }
    if (this.reason === 'sent') {
      if (Math.abs(speed) > DRONE.still) return 'Stop the vehicle to take the drone back';
      this.state = 'flying';
      this.reason = null;
      return null;
    }
    return this.reason === 'battery' ? 'The battery is low: the drone is coming home' : 'Out of range: the drone is coming home';
  }

  /**
   * The drone key while it is lost: picks it up when the vehicle stands still within reach,
   * else says where it is. Null when picked up.
   */
  pickUp(roof: P3, speed: number): string | null {
    const minutes = Math.max(1, Math.ceil((DRONE.replace - this.lostFor) / 60));
    const later = `a new one comes in ${minutes} min`;
    if (this.state === 'falling') return 'The drone is out of charge: it is coming down';
    if (this.state === 'carried') return 'Another driver is bringing your drone back';
    if (this.state === 'away') return `Your drone is down in another region · ${later}`;
    const d = this.distance(roof);
    if (d > DRONE.reach || Math.abs(this.p.y - roof.y) > 6) return `Your drone is down ${say(d)} away: drive to it to pick it up · ${later}`;
    if (Math.abs(speed) > DRONE.still) return 'Stop the vehicle to pick up the drone';
    this.recover(0);
    return null;
  }

  /** Back on the roof after being lost: picked up, brought back, or a new one. */
  recover(battery: number): void {
    this.dock();
    this.battery = battery;
    this.lostFor = 0;
    this.region = null;
    this.carrier = null;
  }

  /** Picked up by another driver, `by`, who brings it back. */
  carriedBy(by: string): boolean {
    if (this.state !== 'down') return false;
    this.state = 'carried';
    this.carrier = by;
    return true;
  }

  /** Lying at `p` in `region` (kept from before a reload). */
  lieAt(p: P3, yaw: number, region: string): void {
    this.dock();
    this.state = 'down';
    Object.assign(this.p, p);
    this.yaw = yaw;
    this.region = region;
  }

  /**
   * The driver is now in `region`: a drone lost elsewhere is away, one lost here lies where it
   * fell. Carried and still falling it stays as it is.
   */
  enter(region: string): void {
    if (this.state === 'down' && this.region !== region) this.state = 'away';
    else if (this.state === 'away' && this.region === region) this.state = 'down';
  }

  /** Put away at once, wherever it is: a new vehicle, a jump to the start. */
  dock(): void {
    this.state = 'docked';
    this.reason = null;
    this.lastRoof = null;
    Object.assign(this.roofV, { x: 0, y: 0, z: 0 });
    Object.assign(this.v, { x: 0, y: 0, z: 0 });
  }

  private goHome(reason: HomeReason): void {
    this.state = 'home';
    this.reason = reason;
  }

  /**
   * `roof` where it lands, live; `groundAt` the terrain height or null where unknown;
   * `solids` what stands within a few metres of a point.
   */
  /** Turns it by `by` radians (positive left): the mouse looking round while it flies. */
  look(by: number): void {
    if (this.state === 'flying') this.yaw = wrap(this.yaw + by);
  }

  step(dt: number, c: DroneControls, roof: P3, groundAt: (x: number, z: number) => number | null, solids: (x: number, z: number) => readonly Obstacle[] = () => []): void {
    if (this.state === 'docked') {
      this.charge(dt);
      Object.assign(this.p, roof);
      return;
    }
    if (this.lost) this.lostFor += dt;
    if (this.state === 'down') {
      // Lying on the ground, which may only now be known.
      const g = groundAt(this.p.x, this.p.z);
      if (g !== null) this.p.y = g + 0.08;
    }
    if (this.state !== 'flying' && this.state !== 'home' && this.state !== 'falling') return;
    this.battery = Math.max(0, this.battery - dt);
    // Flat in the air: it glides down where it is (landing on the roof it still makes it).
    if (this.battery <= 0 && this.state !== 'falling' && !(this.state === 'home' && this.distance(roof) < 1)) {
      this.state = 'falling';
      this.lostFor = 0;
    }
    // How the roof moves, kept to sensible speeds (a jump elsewhere docks it anyway).
    const cap = (x: number): number => Math.max(-40, Math.min(40, x));
    if (this.lastRoof && dt > 0) {
      this.roofV.x = cap((roof.x - this.lastRoof.x) / dt);
      this.roofV.y = cap((roof.y - this.lastRoof.y) / dt);
      this.roofV.z = cap((roof.z - this.lastRoof.z) / dt);
    }
    this.lastRoof = { ...roof };
    const ground = groundAt(this.p.x, this.p.z) ?? this.p.y - DRONE.floor;
    let want: P3;
    if (this.state === 'falling') {
      // What way it was going dies away; it sinks, a little quicker than landing.
      want = { x: 0, y: -DRONE.fall, z: 0 };
    } else if (this.state === 'flying') {
      this.rising += dt;
      this.yaw = wrap(this.yaw + c.turn * DRONE.turn * dt);
      // Ahead and sideways together no faster than either alone.
      let f = Math.max(-1, Math.min(1, c.forward));
      let side = Math.max(-1, Math.min(1, c.strafe ?? 0));
      const both = Math.hypot(f, side);
      if (both > 1) {
        f /= both;
        side /= both;
      }
      f *= DRONE.speed;
      side *= DRONE.speed;
      const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
      // Clear of the roof first, whatever the driver asks.
      const climb = this.rising < 1.2 ? Math.max(c.climb, 0.6) : c.climb;
      // Left of the facing is (cos, −sin).
      want = { x: sin * f + cos * side, y: Math.max(-1, Math.min(1, climb)) * DRONE.climb, z: cos * f - sin * side };
    } else want = this.homeward(roof, ground, dt);
    const k = DRONE.accel * dt * (this.state === 'falling' ? 0.3 : 1);
    this.v.x = approach(this.v.x, want.x, k);
    this.v.y = approach(this.v.y, want.y, k);
    this.v.z = approach(this.v.z, want.z, k);
    const was = { ...this.p };
    this.p.x += this.v.x * dt;
    this.p.y += this.v.y * dt;
    this.p.z += this.v.z * dt;
    this.bumped = Math.max(0, this.bumped - dt);
    // Trees and buildings: flying into one it stops against it and slides along. One it was
    // already inside (launched under a crown) it leaves freely, and coming down onto the roof
    // nothing counts: the vehicle stands there, so there is room.
    // Falling, it drops through to the ground, where it can be found.
    const landingSoon = (this.state === 'home' && this.distance(roof) < 2.5) || this.state === 'falling';
    for (const o of landingSoon ? [] : solids(this.p.x, this.p.z)) {
      const out = pushOut(this.p, o);
      if (!out || pushOut(was, o)) continue;
      this.p.x += out.x;
      this.p.y += out.y;
      this.p.z += out.z;
      const n = Math.hypot(out.x, out.y, out.z);
      const into = (this.v.x * out.x + this.v.y * out.y + this.v.z * out.z) / n;
      if (into < 0) {
        this.v.x -= (into * out.x) / n;
        this.v.y -= (into * out.y) / n;
        this.v.z -= (into * out.z) / n;
      }
      this.bumped = 1;
    }
    // Never into the ground, never out of sight above it.
    const below = groundAt(this.p.x, this.p.z) ?? ground;
    const landing = this.state === 'home' && this.distance(roof) < 1;
    if (this.state === 'falling') {
      if (this.p.y <= below + 0.08) {
        this.p.y = below + 0.08;
        Object.assign(this.v, { x: 0, y: 0, z: 0 });
        this.state = 'down';
        this.reason = null;
      }
      return;
    }
    if (!landing && this.p.y < below + DRONE.floor) {
      this.p.y = below + DRONE.floor;
      this.v.y = Math.max(0, this.v.y);
    }
    if (this.p.y > below + DRONE.ceiling) {
      this.p.y = below + DRONE.ceiling;
      this.v.y = Math.min(0, this.v.y);
    }
    if (this.state === 'flying') {
      if (this.distance(roof) > DRONE.range) this.goHome('range');
      else if (this.battery <= this.needed(roof)) this.goHome('battery');
    } else if (landing && Math.abs(this.p.y - roof.y) < 0.12) this.dock();
  }

  /** Charging on the roof for `dt` seconds (or time away from the game). */
  charge(dt: number): void {
    this.battery = Math.min(DRONE.battery, this.battery + (DRONE.battery / DRONE.charge) * dt);
  }

  /** After DRONE.replace of play with it lost, a new, flat one is on the roof. True when that happened. */
  replaced(): boolean {
    if (!this.lost || this.lostFor < DRONE.replace) return false;
    this.recover(0);
    return true;
  }

  /** The velocity flying home wants: up to a safe height, across, then down onto the roof. */
  private homeward(roof: P3, ground: number, dt: number): P3 {
    // Far off it flies straight at the vehicle at its own speed, so one driving away faster
    // leaves it behind (and it may run out on the way). Close in it takes up the vehicle's way
    // too, to come down on a moving roof, but never faster than it can fly.
    const w = this.homewardStill(roof, ground, dt);
    const d = this.distance(roof);
    const match = 1 - smooth(d, DRONE.matchNear, DRONE.matchFar);
    let x = w.x + this.roofV.x * match, z = w.z + this.roofV.z * match;
    const level = Math.hypot(x, z);
    if (level > DRONE.top) {
      x *= DRONE.top / level;
      z *= DRONE.top / level;
    }
    return { x, y: w.y + (d < 1 ? this.roofV.y : 0), z };
  }

  private homewardStill(roof: P3, ground: number, dt: number): P3 {
    const dx = roof.x - this.p.x, dz = roof.z - this.p.z;
    const d = Math.hypot(dx, dz);
    // Facing the way it flies, and the vehicle's way once there.
    if (d > 2) this.yaw = approach(this.yaw, this.yaw + wrap(Math.atan2(dx, dz) - this.yaw), DRONE.turn * dt);
    if (d < 1) {
      // Over the roof: straight down, the last bit pulled in sideways.
      return { x: dx * 2, y: Math.max(-DRONE.landing, Math.min(DRONE.landing, (roof.y - this.p.y) * 2)), z: dz * 2 };
    }
    // Run into a tree or a house: up over it, edging on.
    if (this.bumped > 0) {
      const slow = Math.min(DRONE.homeSpeed, d * 0.8) * 0.25;
      return { x: (dx / d) * slow, y: DRONE.climb, z: (dz / d) * slow };
    }
    const cruise = Math.max(roof.y + DRONE.homeHeight, ground + DRONE.homeHeight);
    // Far off, up first; nearer, down towards the roof as it closes in.
    const height = d > 40 ? Math.max(this.p.y, cruise) : roof.y + Math.min(DRONE.homeHeight, d * 0.5) + 0.3;
    const up = Math.max(-DRONE.climb, Math.min(DRONE.climb, (height - this.p.y) * 1.5));
    // Slows over the last stretch so it stops above the roof.
    const speed = Math.min(DRONE.homeSpeed, d * 0.8) * (this.p.y < cruise - 5 && d > 40 ? 0.3 : 1);
    return { x: (dx / d) * speed, y: up, z: (dz / d) * speed };
  }
}

/** 0 at or below `a`, 1 at or above `b`, smooth between. */
function smooth(x: number, a: number, b: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
