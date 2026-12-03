import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import RAPIER from '@dimforge/rapier3d-compat';
import { beforeAll, describe, expect, it } from 'vitest';
import type { VehicleDef } from '@spar/shared';
import { GROUP_GROUND, GROUP_OBSTACLE, groups, VehicleSim, type GroundProbe, type VehicleInput } from './sim';

const load = (name: string) => JSON.parse(readFileSync(join(import.meta.dirname, `../../../defs/vehicles/${name}.json`), 'utf8')) as VehicleDef;
const DT = 1 / 60;
const idle: VehicleInput = { throttle: 0, brake: 0, steer: 0, handbrake: false };

beforeAll(() => RAPIER.init());

/** A world with a big flat slab tilted `slope` degrees, rising towards -z (the way a vehicle placed at heading 0 faces). */
function setup(
  name: string,
  opts: { slope?: number; ground?: (x: number, z: number) => string; soft?: (x: number, z: number) => number; water?: (x: number, z: number) => number; wet?: number; ice?: number; snow?: number; rough?: number } = {},
) {
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = DT;
  const tilt = ((opts.slope ?? 0) * Math.PI) / 360;
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(400, 1, 400)
      .setTranslation(0, -Math.cos(tilt * 2), -Math.sin(tilt * 2))
      .setRotation({ x: Math.sin(tilt), y: 0, z: 0, w: Math.cos(tilt) })
      .setCollisionGroups(groups(GROUP_GROUND, 0xffff)),
  );
  const holes: { x: number; z: number }[] = [];
  const probe: GroundProbe = {
    groundAt: opts.ground ?? (() => 'gravel'),
    wetness: () => opts.wet ?? 0,
    softness: opts.soft ?? (() => 0),
    waterDepth: opts.water ?? (() => 0),
    iceAt: (x, z) => (holes.some((h) => Math.hypot(x - h.x, z - h.z) < 3.5) ? 0 : (opts.ice ?? 0)),
    breakIce: (x, z) => void holes.push({ x, z }),
    snowAt: () => opts.snow ?? 0,
    roughness: () => opts.rough ?? 0,
  };
  const car = new VehicleSim(RAPIER, world, load(name), probe);
  car.place(0, 0.05, 0, 0);
  const run = (seconds: number, input: Partial<VehicleInput> = {}) => {
    for (let s = 0; s < Math.round(seconds / DT); s++) {
      car.step({ ...idle, ...input }, DT);
      world.step();
    }
  };
  const tiltOf = () => {
    const r = car.body.rotation();
    // Angle between the body's up axis and the world's.
    return Math.acos(Math.min(1, 1 - 2 * (r.x * r.x + r.z * r.z)));
  };
  return { world, car, run, tiltOf, holes };
}

describe.each(['tgb11', 'tgb13', 'ltb4'])('%s', (name) => {
  it('is set down on a steep slope tilted to it, every wheel on the ground', () => {
    const slope = 25;
    const { car, run, tiltOf } = setup(name, { slope });
    const groundAt = (_x: number, z: number): number => -Math.tan((slope * Math.PI) / 180) * z;
    expect(car.setDownOn(0, 0, 0, groundAt)).toBe(true);
    expect(Math.abs(tiltOf() - (slope * Math.PI) / 180)).toBeLessThan(0.02);
    // Nose up the hill: its forward axis (local +z) points upwards.
    const r = car.body.rotation();
    expect(2 * (r.y * r.z - r.w * r.x)).toBeGreaterThan(0.3);
    run(2, { handbrake: true });
    expect(car.wheels.every((w) => w.contact)).toBe(true);
    expect(Math.abs(tiltOf() - (slope * Math.PI) / 180)).toBeLessThan(0.05);
  });

  it('knows a rock where it would be set down', () => {
    const { world, car } = setup(name);
    world.createCollider(RAPIER.ColliderDesc.cuboid(0.6, 0.6, 0.6).setTranslation(0, 0.5, 0).setCollisionGroups(groups(GROUP_OBSTACLE, 0xffff)));
    world.step();
    const flat = (): number => 0;
    expect(car.fitsAt(0, 0, 0, flat)).toBe(false);
    expect(car.fitsAt(20, 0, 0, flat)).toBe(true);
  });

  it('settles on its wheels at the height the definition says', () => {
    const { car, run, tiltOf } = setup(name);
    run(3);
    const p = car.body.translation();
    expect(Math.abs(p.y)).toBeLessThan(0.04);
    expect(tiltOf()).toBeLessThan(0.03);
    expect(car.wheels.length).toBe(car.def.axles.length * 2);
    expect(car.wheels.every((w) => w.contact)).toBe(true);
    const carried = car.wheels.reduce((sum, w) => sum + w.load, 0);
    expect(carried / (car.def.chassis.mass * 9.81)).toBeCloseTo(1, 1);
    // Standing still with nobody on the pedals, it stays put.
    expect(car.holding).toBe(true);
    expect(Math.hypot(p.x, p.z)).toBeLessThan(0.05);
  });

  it('accelerates through the gears, then brakes to a stop', () => {
    const { car, run } = setup(name);
    run(1);
    run(10, { throttle: 1 });
    expect(car.speed * 3.6).toBeGreaterThan(45);
    expect(car.speed * 3.6).toBeLessThan(110);
    expect(car.drivetrain.gear).toBeGreaterThanOrEqual(3);
    expect(car.body.translation().z).toBeLessThan(-60); // heading 0 is north, towards -z
    // From there it should stop within a few seconds; holding the pedal on would then reverse.
    let seconds = 0;
    while (car.speed > 0.5 && seconds < 8) {
      run(0.1, { brake: 1 });
      seconds += 0.1;
    }
    expect(seconds).toBeGreaterThan(1);
    expect(seconds).toBeLessThan(5);
  });

  it('steers left and right without tipping over', () => {
    for (const steer of [1, -1]) {
      const { car, run, tiltOf } = setup(name);
      run(1);
      run(3, { throttle: 0.6 });
      run(3, { throttle: 0.4, steer });
      const r = car.body.rotation();
      const yaw = Math.atan2(2 * (r.w * r.y + r.x * r.z), 1 - 2 * (r.y * r.y + r.x * r.x));
      // Placed with yaw 180°; steering left turns it further, right turns it back.
      const turned = Math.atan2(Math.sin(yaw - Math.PI), Math.cos(yaw - Math.PI));
      expect(Math.sign(turned)).toBe(steer);
      expect(Math.abs(turned)).toBeGreaterThan(0.5);
      expect(tiltOf()).toBeLessThan(0.25);
      // Left of north is west: -x.
      expect(Math.sign(car.body.translation().x)).toBe(-steer);
    }
  });

  it('reverses when the brake is held from a standstill, and goes forward again', () => {
    const { car, run } = setup(name);
    run(1);
    run(3, { brake: 1 });
    expect(car.drivetrain.gear).toBe(-1);
    expect(car.speed).toBeLessThan(-1.5);
    expect(car.body.translation().z).toBeGreaterThan(1);
    run(5, { throttle: 1 });
    expect(car.drivetrain.gear).toBeGreaterThan(0);
    expect(car.speed).toBeGreaterThan(1.5);
  });

  it('climbs a 25° hill on gravel but spins on a slippery one', () => {
    const climb = (ground: string) => {
      const { car, run } = setup(name, { slope: 25, ground: () => ground });
      car.toggleRange();
      run(1.5);
      const start = car.body.translation().y;
      run(6, { throttle: 1 });
      return { gained: car.body.translation().y - start, car };
    };
    const gravel = climb('gravel');
    expect(gravel.car.drivetrain.range).toBe('low');
    expect(gravel.gained).toBeGreaterThan(3);
    const slick = climb('water');
    expect(slick.gained).toBeLessThan(0.5);
    expect(slick.car.wheels.some((w) => w.spin > 0.2)).toBe(true);
  });

  it('holds on a hill with the handbrake, and with nobody on the pedals', () => {
    const { car, run } = setup(name, { slope: 15 });
    run(2, { handbrake: true });
    const a = car.body.translation();
    run(4);
    const b = car.body.translation();
    expect(Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z)).toBeLessThan(0.3);
  });
});

describe('differential locks', () => {
  /** Left wheels on something slippery, right wheels on asphalt, up a hill too steep for the slippery side's grip alone. */
  const splitGrip = (locked: boolean) => {
    const { car, run } = setup('tgb11', { slope: 20, ground: (x) => (x < 0 ? 'water' : 'asphalt') });
    if (locked) car.def.axles.forEach((_, a) => car.toggleLock(a));
    car.toggleRange();
    run(1.5);
    const start = car.body.translation().y;
    run(5, { throttle: 1 });
    return car.body.translation().y - start;
  };

  it('get the vehicle up where open differentials leave it spinning', () => {
    const open = splitGrip(false);
    const locked = splitGrip(true);
    expect(open).toBeLessThan(0.5);
    expect(locked).toBeGreaterThan(1.5);
  });
});

describe('soft ground', () => {
  const bog = { ground: () => 'bog', soft: () => 1 };

  it('stays on top of firm ground', () => {
    const { car, run } = setup('tgb11');
    run(1);
    run(4, { throttle: 0.5 });
    expect(Math.max(...car.wheels.map((w) => w.sink))).toBe(0);
  });

  it('settles into a bog and crawls through it in low range', () => {
    const { car, run } = setup('tgb11', bog);
    car.toggleRange();
    car.def.axles.forEach((_, a) => car.toggleLock(a));
    run(1);
    run(12, { throttle: 0.35 });
    const sink = Math.max(...car.wheels.map((w) => w.sink));
    expect(sink).toBeGreaterThan(0.08);
    expect(sink).toBeLessThan(0.25);
    expect(car.body.translation().z).toBeLessThan(-8);
  });

  it('sinks by ground pressure: the light 4×4 and the 6×6 float, the heavy pickup goes deeper', () => {
    const settled = (name: string) => {
      const { car, run } = setup(name, bog);
      car.toggleRange();
      run(1);
      run(6, { throttle: 0.25 });
      const sinks = car.wheels.map((w) => w.sink);
      return sinks.reduce((a, b) => a + b, 0) / sinks.length / car.def.wheels.radius;
    };
    const light = settled('ltb4'), six = settled('tgb13'), base = settled('tgb11'), heavy = settled('elpickup');
    expect(light).toBeLessThan(base * 0.95);
    expect(six).toBeLessThan(base * 0.9);
    expect(heavy).toBeGreaterThan(base * 1.1);
  });

  it('digs itself in when the wheels are spun in the rain, and crawls out with the locks in', () => {
    const { car, run } = setup('tgb11', { ...bog, wet: 1 });
    run(1);
    run(8, { throttle: 1 });
    // With open differentials the wheels with the least weight spin, and dig far deeper than rolling settles them.
    expect(Math.max(...car.wheels.map((w) => w.sink))).toBeGreaterThan(0.22);
    // Dug in, it goes nowhere on open differentials.
    let z = car.body.translation().z;
    run(4, { throttle: 1 });
    expect(Math.abs(car.body.translation().z - z)).toBeLessThan(0.5);
    // In low range with the differentials locked all four wheels pull, and it crawls out.
    car.toggleRange();
    car.def.axles.forEach((_, a) => car.toggleLock(a));
    z = car.body.translation().z;
    run(10, { throttle: 1 });
    expect(car.body.translation().z).toBeLessThan(z - 2);
  });
});

describe('water', () => {
  /** Water from 6 m ahead, deepening by a metre every 4 m to `deepest`. */
  const ford = (deepest: number) => (_x: number, z: number) => Math.max(0, Math.min(deepest, (-z - 6) * 0.25));

  it('fords shallow water, slowed by it, and comes out the other side', () => {
    // 0.5 m deep from 8 m to 30 m ahead, with sloping banks.
    const across = (_x: number, z: number) => Math.max(0, Math.min(0.5, (-z - 6) * 0.25, (34 - -z) * 0.25));
    const { car, run } = setup('tgb11', { water: across });
    run(1);
    let deepest = 0, lowest = 0, slowest = Infinity;
    for (let s = 0; s < 14 * 60 && car.body.translation().z > -45; s++) {
      run(1 / 60, { throttle: 0.6 });
      deepest = Math.max(deepest, car.wading);
      lowest = Math.min(lowest, car.body.translation().y);
      if (car.wading > 0.45) slowest = Math.min(slowest, car.speed);
    }
    expect(car.drowned).toBe(false);
    expect(deepest).toBeGreaterThan(0.45);
    // Down on the bed, half a metre below the surface.
    expect(lowest).toBeLessThan(-0.4);
    expect(car.body.translation().z).toBeLessThan(-45);
    // Out again, back up on dry ground.
    run(2, { throttle: 0.3 });
    expect(car.wading).toBe(0);
    expect(Math.abs(car.body.translation().y)).toBeLessThan(0.1);
    expect(slowest).toBeLessThan(8);
  });

  it('drowns its engine in water deeper than it can wade, and starts again on dry land', () => {
    const { car, run } = setup('tgb11', { water: ford(1.4) });
    run(1);
    run(10, { throttle: 0.6 });
    expect(car.drowned).toBe(true);
    expect(car.drivetrain.rpm).toBe(0);
    // Pulled out (put on dry ground), it dries and goes again.
    car.place(0, 0.05, 30, 0);
    car.drowned = true;
    run(DRY_SECONDS);
    expect(car.drowned).toBe(false);
  });
});

const DRY_SECONDS = 4;

describe('forest floor', () => {
  it('holds a vehicle back, the more the faster it goes, and rocks it over its bumps', () => {
    const drive = (ground: string, rough: number) => {
      const { car, run } = setup('lc200', { ground: () => ground, rough });
      run(1);
      run(2, { throttle: 1 });
      // Rolling from side to side (not the pitch of changing gear), at much the same speed on each.
      let rocking = 0;
      for (let s = 0; s < 180; s++) {
        run(DT, { throttle: 1 });
        rocking += car.body.angvel().z ** 2 / 180;
      }
      run(15, { throttle: 1 });
      return { speed: car.speed, rocking: Math.sqrt(rocking) };
    };
    const road = drive('dirt', 0), floor = drive('forest', 0), rough = drive('forest', 0.06);
    // Harder to roll on than a dirt road, and its bumps hold it back much more at speed.
    expect(floor.speed).toBeLessThan(road.speed * 0.95);
    expect(rough.speed).toBeLessThan(road.speed * 0.6);
    expect(rough.speed).toBeGreaterThan(8);
    // It rocks over them.
    expect(rough.rocking).toBeGreaterThan(road.rocking * 3);
  });

  it('is held back by undergrowth, more the thicker it is', () => {
    const drive = (undergrowth: number) => {
      const { car, run } = setup('tgb11', { ground: () => 'grass' });
      car.undergrowth = undergrowth;
      run(1);
      run(10, { throttle: 1 });
      return car.speed;
    };
    const open = drive(0), heath = drive(1000), thicket = drive(5000);
    expect(heath).toBeLessThan(open * 0.95);
    expect(thicket).toBeLessThan(heath * 0.8);
    // Thick as it is, the vehicle still gets through.
    expect(thicket).toBeGreaterThan(3);
  });
});

describe('lake ice', () => {
  /** A lake 1.4 m deep from 6 m ahead, its bed level with the ground: ice, if any, is the ground. */
  const lake = { water: (_x: number, z: number) => (-z > 6 ? 1.4 : 0), ground: (_x: number, z: number) => (-z > 6 ? 'water' : 'gravel') };

  it('drives across thick ice without getting wet, but it is slippery', () => {
    const { car, run, holes } = setup('tgb11', { ...lake, ice: 0.5 });
    run(1);
    run(6, { throttle: 0.6 });
    expect(car.body.translation().z).toBeLessThan(-15);
    expect(holes.length).toBe(0);
    expect(car.wading).toBe(0);
    expect(car.wheels.every((w) => w.ground === 'ice')).toBe(true);
    // Braking from speed on ice takes far longer than on gravel.
    const stopping = (opts: object) => {
      const s = setup('tgb11', opts);
      s.run(1);
      s.run(8, { throttle: 0.5 });
      const from = s.car.body.translation().z, speed = s.car.speed;
      for (let t = 0; t < 10 && s.car.speed > 0.3; t += 0.05) s.run(0.05, { brake: 1 });
      return { distance: Math.abs(s.car.body.translation().z - from), speed };
    };
    const onIce = stopping({ ground: () => 'ice' });
    const onGravel = stopping({});
    expect(onIce.distance / onIce.speed ** 2).toBeGreaterThan((onGravel.distance / onGravel.speed ** 2) * 2);
  });

  it('breaks through thin ice into the water below', () => {
    const { car, run, holes } = setup('tgb11', { ...lake, ice: 0.1 });
    run(1);
    run(8, { throttle: 0.6 });
    expect(holes.length).toBeGreaterThan(0);
    expect(car.wading).toBeGreaterThan(0.6);
    expect(car.drowned).toBe(true);
  });

  it('carries a light vehicle where a heavy one goes through', () => {
    const cross = (name: string) => {
      const { car, run, holes } = setup(name, { ...lake, ice: 0.16 });
      run(1);
      run(6, { throttle: 0.5 });
      return { broke: holes.length > 0, wet: car.wading > 0.3, needed: car.iceNeeded };
    };
    const light = cross('ltb4'), heavy = cross('tgb11');
    expect(light.needed).toBeLessThan(0.16);
    expect(heavy.needed).toBeGreaterThan(0.16);
    expect(light.broke || light.wet).toBe(false);
    expect(heavy.broke && heavy.wet).toBe(true);
  });
});

describe('snow', () => {
  it('drives easily on a thin layer, gripping less than on gravel', () => {
    const { car, run } = setup('tgb11', { snow: 0.12 });
    run(1);
    run(8, { throttle: 0.6 });
    expect(car.wheels.every((w) => w.ground === 'snow')).toBe(true);
    expect(car.body.translation().z).toBeLessThan(-40);
    expect(Math.max(...car.wheels.map((w) => w.sink))).toBeLessThan(0.08);
  });

  it('slows down the deeper it is, and on a slope deep snow takes low range and the locks', () => {
    const drive = (snow: number, slope: number, crawl: boolean) => {
      const { car, run } = setup('tgb11', { snow, slope });
      if (crawl) {
        car.toggleRange();
        car.def.axles.forEach((_, a) => car.toggleLock(a));
      }
      run(1);
      run(10, { throttle: 1 });
      return { gone: -car.body.translation().z, sink: Math.max(...car.wheels.map((w) => w.sink)) };
    };
    // On the flat it goes in any depth, more slowly the deeper.
    const shallow = drive(0.3, 0, false), deep = drive(0.75, 0, false), deeper = drive(1.2, 0, false);
    expect(deeper.gone).toBeGreaterThan(20);
    expect(deeper.gone).toBeLessThan(deep.gone);
    expect(deep.gone).toBeLessThan(shallow.gone);
    expect(deep.sink).toBeGreaterThan(0.06);
    expect(deep.sink).toBeLessThan(0.15);
    // A 10° slope in deep snow: low range with the locks in climbs it.
    expect(drive(1.2, 10, true).gone).toBeGreaterThan(8);
  });

  it('lies on thick lake ice, which then grips better than bare ice', () => {
    const lake = { water: () => 1.4, ground: () => 'water', ice: 0.5 };
    const onSnow = setup('tgb11', { ...lake, snow: 0.1 });
    onSnow.run(1);
    expect(onSnow.car.wheels.every((w) => w.ground === 'snow')).toBe(true);
    expect(onSnow.car.wading).toBe(0);
    const bare = setup('tgb11', lake);
    bare.run(1);
    expect(bare.car.wheels.every((w) => w.ground === 'ice')).toBe(true);
    expect(onSnow.car.wheels[0]!.grip).toBeGreaterThan(bare.car.wheels[0]!.grip);
  });
});

describe('throttle on a key', () => {
  const drive = (ground: string, digital: boolean) => {
    const { car, run } = setup('tgb11', { ground: () => ground });
    run(1);
    let spin = 0;
    const steps = 6 * 60;
    for (let s = 0; s < steps; s++) {
      run(1 / 60, { throttle: 1, digital });
      spin += Math.max(...car.wheels.map((w) => w.spin)) / steps;
    }
    return { speed: car.speed, spin };
  };

  it('comes in at once on firm ground', () => {
    const key = drive('gravel', true), pedal = drive('gravel', false);
    expect(key.speed).toBeGreaterThan(pedal.speed * 0.95);
  });

  it('is eased in and feathered on ice, so the tyres spin far less', () => {
    const key = drive('ice', true), pedal = drive('ice', false);
    expect(key.spin).toBeLessThan(pedal.spin * 0.5);
    expect(key.speed).toBeGreaterThan(pedal.speed * 0.8);
    expect(key.speed).toBeGreaterThan(3);
  });
});

describe('electric pickup', () => {
  it('pulls hard from standstill with no gear changes', () => {
    const { car, run } = setup('elpickup', { ground: () => 'asphalt' });
    run(1);
    expect(car.drivetrain.rpm).toBeLessThan(50); // no idle: the motor stands with the wheels
    let t = 0;
    while (car.speed < 100 / 3.6 && t < 10) {
      run(0.1, { throttle: 1 });
      t += 0.1;
    }
    expect(t).toBeGreaterThan(3.5);
    expect(t).toBeLessThan(5.5);
    expect(car.drivetrain.gear).toBe(1);
    // On towards its governed 180 km/h (reaching it would run off the end of the slab).
    run(10 - t, { throttle: 1 });
    expect(car.speed * 3.6).toBeGreaterThan(140);
    expect(car.speed * 3.6).toBeLessThan(181);
  });

  it('regenerates when the pedal comes up, down to a crawl', () => {
    const { car, run } = setup('elpickup', { ground: () => 'asphalt' });
    run(1);
    run(3, { throttle: 1 });
    const before = car.speed;
    run(1);
    // About 0.15 g of regeneration, far more than an engine's braking.
    expect(before - car.speed).toBeGreaterThan(1);
    expect(before - car.speed).toBeLessThan(2.5);
  });

  it('turns the rear wheels against the front at low speed, and has no low range', () => {
    const { car, run } = setup('elpickup');
    run(1);
    run(1, { steer: 1, throttle: 0.2 });
    expect(car.wheels[0]!.steer).toBeGreaterThan(0.2);
    expect(car.wheels[2]!.steer).toBeLessThan(0);
    expect(car.wheels[2]!.steer / car.wheels[0]!.steer).toBeCloseTo(-10 / 30, 1);
    car.toggleRange();
    expect(car.drivetrain.range).toBe('high');
  });

  it('turns the rear wheels a few degrees with the front at high speed, and straight in between', () => {
    const rear = (kmh: number): { front: number; rear: number } => {
      const { car, run } = setup('elpickup', { ground: () => 'asphalt' });
      run(1);
      while (car.speed < kmh / 3.6) run(0.05, { throttle: 1 });
      run(0.5, { steer: 1, throttle: 0.5 });
      return { front: car.wheels[0]!.steer, rear: car.wheels[2]!.steer };
    };
    const mid = rear(60), fast = rear(100);
    expect(Math.abs(mid.rear)).toBeLessThan(0.3 * Math.PI / 180);
    expect(fast.front).toBeGreaterThan(0);
    expect(fast.rear).toBeGreaterThan(2 * Math.PI / 180);
    expect(fast.rear).toBeLessThanOrEqual(3 * Math.PI / 180 + 1e-9);
  });

  it('raises and lowers its body on air suspension, coming down by itself at speed', () => {
    const { car, run } = setup('elpickup', { ground: () => 'asphalt' });
    run(2);
    const normal = car.body.translation().y;
    car.rideKey();
    car.rideKey();
    expect(car.ride).toBe(3); // extract
    run(5);
    expect(car.body.translation().y - normal).toBeCloseTo(0.14, 1);
    expect(car.clearance).toBeCloseTo(0.44, 2);
    // Down to road height, 5 cm under normal.
    car.rideKey(true);
    car.rideKey(true);
    car.rideKey(true);
    car.rideKey(true); // already the lowest
    expect(car.ride).toBe(0);
    run(6);
    expect(car.body.translation().y - normal).toBeCloseTo(-0.05, 1);
    // Back at extract and driving off: past 15 km/h it drops to high, past 50 to normal.
    car.rideKey(); car.rideKey(); car.rideKey();
    run(4);
    const seen = new Set<number>();
    while (car.speed < 60 / 3.6) {
      run(0.1, { throttle: 0.4 });
      seen.add(car.ride);
    }
    expect(seen.has(2)).toBe(true);
    expect(car.ride).toBe(1);
    // Too fast to choose high again.
    car.rideKey();
    expect(car.ride).toBe(1);
  });

  it('carries its ride height to another browser', () => {
    const a = setup('elpickup');
    a.car.rideKey();
    a.run(2);
    const b = setup('elpickup');
    b.car.load(a.car.save(1));
    expect(b.car.ride).toBe(2);
    expect(b.car.lift).toBeCloseTo(a.car.lift, 5);
  });
});

describe('handing a vehicle between browsers', () => {
  it('carries on in another world from what it saved', () => {
    const a = setup('tgb11');
    a.run(1);
    a.run(4, { throttle: 1, steer: 0.3 });
    const saved = a.car.save(3);
    const b = setup('tgb11');
    b.car.load(saved);
    expect(b.car.body.translation()).toEqual(a.car.body.translation());
    expect(b.car.speed).toBe(0); // worked out on the next step
    b.run(DT);
    expect(b.car.speed).toBeCloseTo(a.car.speed, 0);
    expect(b.car.drivetrain.gear).toBe(a.car.drivetrain.gear);
    expect(saved.jump).toBe(3);
    // Both go on the same way.
    a.run(1, { throttle: 1, steer: 0.3 });
    b.run(1 - DT, { throttle: 1, steer: 0.3 });
    const pa = a.car.body.translation(), pb = b.car.body.translation();
    expect(Math.hypot(pa.x - pb.x, pa.z - pb.z)).toBeLessThan(0.3);
  });

  it('follows what another browser says, then runs again as a body with its own weight', () => {
    const { car, world, run } = setup('tgb11');
    run(1);
    const pose = {
      p: [5, 0.2, -3], q: [0, 0, 0, 1], wheels: car.wheels.map(() => [0.1, 0.4, 0.05, 0.5, 0, 0, 0]), ground: car.wheels.map(() => 'mud'),
      engine: { rpm: 1500, gear: 2, low: true, shifting: false, pedal: 0.6, drowned: false }, wading: 0, speed: 3,
    };
    for (let i = 0; i < 10; i++) {
      car.follow(pose, DT);
      world.step();
    }
    expect(car.following).toBe(true);
    expect(car.body.translation().x).toBeCloseTo(5);
    expect(car.drivetrain.gear).toBe(2);
    expect(car.drivetrain.range).toBe('low');
    expect(car.wheels[0]!.ground).toBe('mud');
    expect(car.wheels[0]!.sink).toBeCloseTo(0.05);
    car.load(car.save(0));
    expect(car.following).toBe(false);
    expect(car.body.mass()).toBeCloseTo(car.def.chassis.mass, 0);
    run(2);
    // Back on its wheels on the ground, held by its own weight.
    expect(Math.abs(car.body.translation().y)).toBeLessThan(0.05);
  });
});

describe('landing', () => {
  it('catches a drop on its struts without the body hitting the ground', () => {
    for (const name of ['lc200', 'tgb11', 'ltb4']) {
      const { car, run } = setup(name);
      run(1);
      // Lifted 0.8 m and let go: it lands at 4 m/s, as off a small jump.
      const p = car.body.translation();
      const rest = p.y;
      car.body.setTranslation({ x: p.x, y: p.y + 0.8, z: p.z }, true);
      let lowest = Infinity;
      for (let s = 0; s < 120; s++) {
        run(1 / 60);
        lowest = Math.min(lowest, car.body.translation().y);
      }
      // Standing, the underside is the ground clearance up; it must stay clear of the ground.
      expect(rest - lowest, name).toBeLessThan(car.def.chassis.groundClearance - 0.02);
    }
  });
});

describe('edges of ground at speed', () => {
  /** Runs at a bank rising `height` m over 1.2 m, at full throttle from 40 km/h; how slow it got crossing, and how far it went. */
  function bank(name: string, height: number, glance: boolean) {
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    world.timestep = DT;
    const ground = groups(GROUP_GROUND, 0xffff);
    world.createCollider(RAPIER.ColliderDesc.cuboid(400, 1, 400).setTranslation(0, -1, 0).setCollisionGroups(ground));
    const h = height;
    world.createCollider(RAPIER.ColliderDesc.convexHull(new Float32Array([-400, 0, 0, 400, 0, 0, -400, h, -1.2, 400, h, -1.2, -400, 0, -400, 400, 0, -400, -400, h, -400, 400, h, -400]))!.setCollisionGroups(ground));
    const car = new VehicleSim(RAPIER, world, load(name), { groundAt: () => 'gravel', wetness: () => 0, softness: () => 0, waterDepth: () => 0 });
    car.place(0, 0.05, 25, 0);
    car.body.setLinvel({ x: 0, y: 0, z: -40 / 3.6 }, true);
    let slowest = Infinity;
    for (let s = 0; s < 60 * 8; s++) {
      car.step({ ...idle, throttle: 1 }, DT);
      if (glance) car.beforeWorldStep();
      world.step();
      if (glance) car.afterWorldStep();
      const z = car.body.translation().z;
      if (z < 2 && z > -6) slowest = Math.min(slowest, Math.hypot(car.body.linvel().x, car.body.linvel().z) * 3.6);
    }
    return { slowest, z: car.body.translation().z, glanced: car.glanced, upright: car.upright };
  }

  it('rides up over a steep bank the body hits instead of stopping dead', () => {
    const plain = bank('tgb11', 1.4, false);
    const glancing = bank('tgb11', 1.4, true);
    expect(plain.slowest).toBeLessThan(2);
    expect(glancing.glanced).toBeGreaterThan(0);
    expect(glancing.slowest).toBeGreaterThan(10);
    // Over the top, down on its wheels again and driving on.
    expect(glancing.z).toBeLessThan(-20);
    expect(glancing.upright).toBeGreaterThan(0.95);
  });

  it('still stops at a wall of ground', () => {
    expect(bank('tgb11', 2.5, true).z).toBeGreaterThan(-4);
  });
});

describe('crawl control', () => {
  const crawlAt = (level: number, slope = 0) => {
    const { car, run } = setup('lc200', { slope });
    run(1);
    car.toggleRange();
    for (let i = 0; i < level; i++) car.crawlKey();
    run(8);
    // The average speed over the next few seconds, from the distance gone.
    const z0 = car.body.translation().z;
    run(4);
    return { car, run, kmh: ((z0 - car.body.translation().z) / 4) * 3.6 };
  };

  it('works only in low range, steps through its speeds and then off', () => {
    const { car } = setup('lc200');
    car.crawlKey();
    expect(car.crawl).toBe(0);
    car.toggleRange();
    for (let i = 1; i <= 5; i++) {
      car.crawlKey();
      expect(car.crawl).toBe(i);
    }
    car.crawlKey();
    expect(car.crawl).toBe(0);
    car.crawlKey();
    car.toggleRange();
    expect(car.crawl).toBe(0);
    const plain = setup('tgb11').car;
    plain.toggleRange();
    plain.crawlKey();
    expect(plain.crawl).toBe(0);
  });

  it('holds its speeds on the flat, up a hill and down one with nobody on the pedals', () => {
    for (const slope of [0, 15, -15]) {
      const slow = crawlAt(1, slope), fast = crawlAt(5, slope);
      expect(slow.kmh).toBeCloseTo(1, 0);
      expect(fast.kmh).toBeGreaterThan(4.5);
      expect(fast.kmh).toBeLessThan(5.5);
      expect(slow.car.crawling).toBe(true);
    }
  });

  it('lets a pressed pedal take over, and crawls backwards once the brake has put it in reverse', () => {
    const { car, run } = crawlAt(2);
    run(0.3, { brake: 1 });
    expect(car.crawling).toBe(false);
    expect(car.speed * 3.6).toBeLessThan(1);
    // A tap only pauses it, even though it nearly stopped: it does not go into reverse.
    expect(car.drivetrain.gear).toBe(1);
    run(6);
    expect(car.speed * 3.6).toBeCloseTo(2, 0);
    // Held on a second at a standstill the brake pedal selects reverse; let go, it crawls back.
    run(2, { brake: 1 });
    expect(car.drivetrain.gear).toBe(-1);
    run(8);
    expect(car.speed * 3.6).toBeCloseTo(-2, 0);
  });
});

describe('handbrake', () => {
  /** Up to about 50 km/h on gravel, then a second of steering, with or without the handbrake. */
  const turn = (name: string, handbrake: boolean) => {
    const { car, run } = setup(name);
    for (let t = 0; t < 12 && car.speed < 50 / 3.6; t += 0.1) run(0.1, { throttle: 1 });
    const from = car.speed;
    run(1, { steer: 1, handbrake });
    const v = car.body.linvel(), r = car.body.rotation();
    // Angle between where the body points and where it goes: the slide.
    const fx = 2 * (r.x * r.z + r.w * r.y), fz = 1 - 2 * (r.x * r.x + r.y * r.y);
    const slip = Math.acos(Math.min(1, Math.abs(fx * v.x + fz * v.z) / Math.hypot(fx, fz) / Math.hypot(v.x, v.z)));
    return { from, speed: car.speed, slip: (slip * 180) / Math.PI, rear: car.wheels.slice(-2).map((w) => w.skid) };
  };

  it.each(['lc200', 'tgb11', 'ltb4'])('%s swings its tail out at speed', (name) => {
    const plain = turn(name, false);
    const pulled = turn(name, true);
    expect(plain.from).toBeGreaterThan(45 / 3.6);
    expect(pulled.slip).toBeGreaterThan(plain.slip + 10);
    expect(pulled.speed).toBeLessThan(plain.speed);
    expect(pulled.rear.every((s) => s > 0.9)).toBe(true);
  });

  /** From about 50 km/h on gravel, full lock for 1.2 s with the handbrake on for the first `pull` seconds: the most the heading turns in 2 s, degrees. */
  const tap = (name: string, pull: number) => {
    const { car, run } = setup(name);
    for (let t = 0; t < 12 && car.speed < 50 / 3.6; t += 0.1) run(0.1, { throttle: 1 });
    const heading = () => {
      const r = car.body.rotation();
      return Math.atan2(2 * (r.x * r.z + r.w * r.y), 1 - 2 * (r.x * r.x + r.y * r.y));
    };
    const from = heading();
    let most = 0;
    for (let s = 0; s < 120; s++) {
      run(DT, { steer: s < 72 ? 1 : 0, handbrake: s * DT < pull });
      const d = heading() - from;
      most = Math.max(most, Math.abs(Math.atan2(Math.sin(d), Math.cos(d))));
    }
    return (most * 180) / Math.PI;
  };

  it.each(['lc200', 'tgb11', 'ltb4'])('%s turns a little further for a tap, and round for a longer pull', (name) => {
    const plain = tap(name, 0);
    expect(tap(name, 0.1)).toBeLessThan(plain + 10);
    expect(tap(name, 0.3)).toBeLessThan(plain + 35);
    expect(tap(name, 0.5)).toBeGreaterThan(plain + 30);
  });
});
