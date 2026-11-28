import { describe, expect, it } from 'vitest';
import { chargeOf, Drone, DRONE, DRONE_RADIUS, pushOut, reconReach, type DroneControls, type Obstacle } from './drone';

const roof = { x: 100, y: 52.5, z: 200 };
const flat = (): number => 50;
const none: DroneControls = { forward: 0, turn: 0, climb: 0 };
const ahead: DroneControls = { forward: 1, turn: 0, climb: 0 };

function fly(d: Drone, seconds: number, c: DroneControls, ground = flat): void {
  for (let t = 0; t < seconds; t += 1 / 60) d.step(1 / 60, c, roof, ground);
}

describe('scouting drone', () => {
  it('launches only from a vehicle standing still, and with charge', () => {
    const d = new Drone();
    expect(d.key(roof, 0, 5)).toMatch(/Stop/);
    expect(d.out).toBe(false);
    d.battery = 4;
    expect(d.key(roof, 0, 0)).toBe('The drone is charging: 3%, it flies from 10% · ready in 20 s');
    d.battery = DRONE.launchAt - 0.5;
    expect(d.key(roof, 0, 0)).toBe('The drone is charging: 9%, it flies from 10% · ready in 2 s');
    d.battery = DRONE.battery;
    expect(d.key(roof, 0, 0.2)).toBeNull();
    expect(d.state).toBe('flying');
  });

  it('shows its charge red below 10 %, yellow while charging, green when full', () => {
    expect(chargeOf(DRONE.launchAt - 0.1)).toEqual({ pct: 9, level: 'low' });
    expect(chargeOf(DRONE.launchAt)).toEqual({ pct: 10, level: 'charging' });
    expect(chargeOf(DRONE.battery - 0.01)).toEqual({ pct: 99, level: 'charging' });
    expect(chargeOf(DRONE.battery)).toEqual({ pct: 100, level: 'full' });
  });

  it('rises clear of the roof by itself, then flies where it faces', () => {
    const d = new Drone();
    d.key(roof, 0, 0);
    fly(d, 1.2, none);
    expect(d.p.y).toBeGreaterThan(roof.y + 1.5);
    fly(d, 5, ahead);
    // Facing +z, so it went that way.
    expect(d.p.z - roof.z).toBeGreaterThan(50);
    expect(Math.abs(d.p.x - roof.x)).toBeLessThan(0.01);
  });

  it('turns left with a positive turn, towards +x', () => {
    const d = new Drone();
    d.key(roof, 0, 0);
    fly(d, 0.5, { forward: 0, turn: 1, climb: 0 });
    expect(d.yaw).toBeGreaterThan(0.5);
  });

  it('slides sideways without turning, and no faster on a diagonal', () => {
    const d = new Drone();
    d.key(roof, 0, 0);
    fly(d, 1.5, none);
    // Facing +z, left is +x (a positive turn heads that way too).
    fly(d, 5, { forward: 0, turn: 0, strafe: 1, climb: 0 });
    expect(d.yaw).toBe(0);
    expect(d.p.x - roof.x).toBeGreaterThan(50);
    expect(Math.hypot(d.v.x, d.v.z)).toBeCloseTo(DRONE.speed, 1);
    fly(d, 5, { forward: 1, turn: 0, strafe: -1, climb: 0 });
    expect(Math.hypot(d.v.x, d.v.z)).toBeCloseTo(DRONE.speed, 1);
    expect(d.v.x).toBeLessThan(0);
  });

  it('keeps above the ground and under the ceiling', () => {
    const d = new Drone();
    d.key(roof, 0, 0);
    fly(d, 1.5, none);
    fly(d, 10, { forward: 0, turn: 0, climb: -1 });
    expect(d.p.y).toBeCloseTo(50 + DRONE.floor, 5);
    fly(d, 40, { forward: 0, turn: 0, climb: 1 });
    expect(d.p.y).toBeCloseTo(50 + DRONE.ceiling, 5);
    // A hill rising under it lifts it.
    fly(d, 0.1, none, () => 300);
    expect(d.p.y).toBeGreaterThanOrEqual(300 + DRONE.floor);
  });

  it('has no range of its own: far out it flies on while the battery allows', () => {
    const d = new Drone();
    d.key(roof, 0, 0);
    d.battery = 10 * DRONE.battery;
    fly(d, 90, ahead);
    expect(d.state).toBe('flying');
    expect(d.distance(roof)).toBeGreaterThan(1200);
  });

  it('warns before the battery calls it home', () => {
    const d = new Drone();
    d.key(roof, 0, 0);
    fly(d, 1.5, none);
    expect(d.warning(roof)).toBeNull();
    d.p.z = roof.z + 100;
    d.battery = d.needed(roof) + 10;
    expect(d.warning(roof)).toBe('battery');
  });

  it('goes on recon from the map, driving or not: out, once round the spot, and home', () => {
    const d = new Drone();
    const spot = { x: roof.x + 300, z: roof.z, name: 'Marked spot' };
    // Moving is no matter for a recon.
    expect(d.recon(roof, 0, spot)).toBeNull();
    expect(d.state).toBe('recon');
    expect(d.out).toBe(true);
    expect(d.flown).toBe(false);
    let closest = Infinity, highest = 0;
    for (let i = 0; i < 60 * 60 && d.state === 'recon'; i++) {
      d.step(1 / 60, none, roof, flat);
      closest = Math.min(closest, Math.hypot(d.p.x - spot.x, d.p.z - spot.z));
      highest = Math.max(highest, d.p.y - 50);
    }
    expect(d.state).toBe('home');
    expect(d.reason).toBe('recon');
    expect(d.circled).toBeGreaterThanOrEqual(Math.PI * 2);
    expect(closest).toBeLessThan(DRONE.circle + 3);
    expect(closest).toBeGreaterThan(DRONE.circle - 5);
    expect(highest).toBeGreaterThan(DRONE.reconHeight - 3);
    expect(d.cutShort).toBe(false);
    for (let i = 0; i < 60 * 120 && d.out; i++) d.step(1 / 60, none, roof, flat);
    expect(d.state).toBe('docked');
    expect(d.battery).toBeGreaterThan(DRONE.reserve * 0.5);
  });

  it('is sent only within the reach its charge gives', () => {
    const d = new Drone();
    const full = reconReach(DRONE.battery);
    expect(full).toBeGreaterThan(400);
    expect(full).toBeLessThan(550);
    expect(reconReach(DRONE.battery / 2)).toBeLessThan(full / 2);
    expect(reconReach(0)).toBe(0);
    expect(d.recon(roof, 0, { x: roof.x + full + 10, z: roof.z, name: 'x' })).toMatch(/^Too far for the drone: at 100% it reaches/);
    d.battery = DRONE.launchAt - 1;
    expect(d.recon(roof, 0, { x: roof.x + 10, z: roof.z, name: 'x' })).toMatch(/charging/);
    d.battery = DRONE.battery;
    d.key(roof, 0, 0);
    expect(d.recon(roof, 0, { x: roof.x + 10, z: roof.z, name: 'x' })).toMatch(/already out/);
  });

  it('a full recon to the edge of its reach comes home with charge to spare', () => {
    const d = new Drone();
    const spot = { x: roof.x, z: roof.z + reconReach(DRONE.battery) - 5, name: 'x' };
    expect(d.recon(roof, 0, spot)).toBeNull();
    for (let i = 0; i < 60 * 200 && d.out; i++) d.step(1 / 60, none, roof, flat);
    expect(d.state).toBe('docked');
    expect(d.cutShort).toBe(false);
  });

  it('cuts a recon short when the vehicle drives off and the way home grows, and comes on home', () => {
    const d = new Drone();
    const car = { ...roof };
    expect(d.recon(car, 0, { x: roof.x, z: roof.z + 350, name: 'x' })).toBeNull();
    // Driving away from the spot at 8 m/s.
    for (let i = 0; i < 60 * 60 && d.state === 'recon'; i++) {
      car.z -= 8 / 60;
      d.step(1 / 60, none, car, flat);
    }
    expect(d.state).toBe('home');
    expect(d.reason).toBe('battery');
    expect(d.cutShort).toBe(true);
    expect(d.cannotMakeIt(car)).toBe(false);
    // Driving on away, it can no longer make it back.
    for (let i = 0; i < 60 * 30 && !d.cannotMakeIt(car); i++) {
      car.z -= 14 / 60;
      d.step(1 / 60, none, car, flat);
    }
    expect(d.cannotMakeIt(car)).toBe(true);
  });

  it('can be taken over on recon, but only stopped', () => {
    const d = new Drone();
    d.recon(roof, 0, { x: roof.x + 200, z: roof.z, name: 'x' });
    fly(d, 5, none);
    expect(d.key(roof, 0, 8)).toBe('Stop the vehicle to take over the drone');
    expect(d.state).toBe('recon');
    expect(d.key(roof, 0, 0)).toBeNull();
    expect(d.state).toBe('flying');
    expect(d.target).toBeNull();
    // Flying home from the recon, too.
    const e = new Drone();
    e.recon(roof, 0, { x: roof.x + 60, z: roof.z, name: 'x' });
    for (let i = 0; i < 60 * 60 && e.state === 'recon'; i++) e.step(1 / 60, none, roof, flat);
    expect(e.onRecon).toBe(true);
    expect(e.key(roof, 0, 0)).toBeNull();
    expect(e.state).toBe('flying');
  });

  it('comes home before the battery runs out, with some to spare', () => {
    const d = new Drone();
    d.key(roof, 0, 0);
    d.battery = 60;
    // Circling far out until the battery calls it home.
    fly(d, 30, ahead);
    for (let i = 0; i < 60 * 60 && d.state === 'flying'; i++) d.step(1 / 60, { forward: 1, turn: 0.3, climb: 0 }, roof, flat);
    expect(d.state).toBe('home');
    expect(d.reason).toBe('battery');
    for (let i = 0; i < 60 * 120 && d.out; i++) d.step(1 / 60, none, roof, flat);
    expect(d.state).toBe('docked');
    expect(d.battery).toBeGreaterThan(0);
  });

  it('sent home it can be taken back, and charges on the roof', () => {
    const d = new Drone();
    d.key(roof, 0, 0);
    fly(d, 10, ahead);
    d.key(roof, 0, 0);
    expect(d.state).toBe('home');
    expect(d.key(roof, 0, 0)).toBeNull();
    expect(d.state).toBe('flying');
    d.key(roof, 0, 0);
    for (let i = 0; i < 60 * 60 && d.out; i++) d.step(1 / 60, none, roof, flat);
    expect(d.state).toBe('docked');
    const left = d.battery;
    expect(left).toBeLessThan(DRONE.battery);
    fly(d, 1, none);
    // Slower than it flies: a second on the roof gives back a third of a second of flight.
    expect(d.battery - left).toBeCloseTo(DRONE.battery / DRONE.charge, 1);
    expect(DRONE.charge).toBeGreaterThan(DRONE.battery);
  });

  it('is pushed out of a trunk sideways, or up over a low one', () => {
    const trunk: Obstacle = { kind: 'post', x: 0, z: 0, r: 0.3, bottom: 0, top: 20 };
    expect(pushOut({ x: 2, y: 5, z: 0 }, trunk)).toBeNull();
    const out = pushOut({ x: 0.5, y: 5, z: 0 }, trunk)!;
    expect(out.x).toBeCloseTo(0.3 + DRONE_RADIUS - 0.5, 6);
    expect(out.y).toBe(0);
    expect(pushOut({ x: 0, y: 20.2, z: 0.2 }, trunk)!.y).toBeCloseTo(20 + DRONE_RADIUS - 20.2, 6);
  });

  it('is pushed out of a turned building the shortest way', () => {
    // A long house turned a quarter: its long side runs along x in the world.
    const house: Obstacle = { kind: 'box', x: 0, y: 3, z: 0, hx: 2, hy: 3, hz: 6, yaw: Math.PI / 2 };
    expect(pushOut({ x: 0, y: 3, z: 3 }, house)).toBeNull();
    const out = pushOut({ x: 4, y: 3, z: 1.5 }, house)!;
    expect(out.z).toBeCloseTo(2 + DRONE_RADIUS - 1.5, 6);
    expect(Math.abs(out.x)).toBeLessThan(1e-9);
    expect(pushOut({ x: 0, y: 6.2, z: 0 }, house)!.y).toBeCloseTo(6 + DRONE_RADIUS - 6.2, 6);
  });

  it('stops against a trunk in its way, and climbs over it going home', () => {
    const trunk: Obstacle = { kind: 'post', x: roof.x, z: roof.z + 30, r: 0.3, bottom: 49, top: 75 };
    const solids = (): Obstacle[] => [trunk];
    const d = new Drone();
    d.key(roof, 0, 0);
    for (let t = 0; t < 1.5; t += 1 / 60) d.step(1 / 60, none, roof, flat, solids);
    for (let t = 0; t < 8; t += 1 / 60) d.step(1 / 60, ahead, roof, flat, solids);
    expect(d.p.z).toBeLessThan(trunk.z - 0.3 - DRONE_RADIUS + 0.01);
    // Out beyond it, then home: back over the trunk to the roof.
    d.p.z = roof.z + 60;
    d.p.y = 55;
    d.key(roof, 0, 0);
    for (let i = 0; i < 60 * 120 && d.out; i++) d.step(1 / 60, none, roof, flat, solids);
    expect(d.state).toBe('docked');
  });

  it('sent home, catches the vehicle driving on and lands on its roof', () => {
    const d = new Drone();
    d.key(roof, 0, 0);
    fly(d, 10, ahead);
    d.key(roof, 0, 0);
    expect(d.flown).toBe(false);
    expect(d.out).toBe(true);
    // The vehicle drives off along +x at 5 m/s, slower than it flies home.
    const moving = { ...roof };
    for (let i = 0; i < 60 * 120 && d.out; i++) {
      moving.x += 5 / 60;
      d.step(1 / 60, none, moving, flat);
    }
    expect(d.state).toBe('docked');
    expect(d.battery).toBeGreaterThan(0);
  });

  it('is left behind by a vehicle driving away faster than it flies, and comes down', () => {
    const d = new Drone();
    d.key(roof, 0, 0);
    fly(d, 10, ahead);
    d.key(roof, 0, 0);
    // It flew out along +z; the vehicle drives off the other way at 20 m/s (72 km/h).
    const moving = { ...roof };
    let closest = Infinity;
    for (let i = 0; i < 60 * 200 && d.out; i++) {
      moving.z -= 20 / 60;
      d.step(1 / 60, none, moving, flat);
      if (i > 60 * 5) closest = Math.min(closest, d.distance(moving));
      expect(Math.hypot(d.v.x, d.v.z)).toBeLessThanOrEqual(DRONE.top + 1e-6);
    }
    expect(d.state).toBe('down');
    expect(closest).toBeGreaterThan(100);
  });

  it('is taken back from flying home only with the vehicle stopped', () => {
    const d = new Drone();
    d.key(roof, 0, 0);
    fly(d, 3, ahead);
    d.key(roof, 0, 0);
    expect(d.key(roof, 0, 5)).toMatch(/Stop/);
    expect(d.state).toBe('home');
    expect(d.key(roof, 0, 0)).toBeNull();
    expect(d.flown).toBe(true);
  });

  it('with a flat battery it glides down and lies there, intact', () => {
    const d = new Drone();
    d.key(roof, 0, 0);
    fly(d, 3, ahead);
    d.battery = 0.5;
    fly(d, 1, ahead);
    expect(d.state).toBe('falling');
    expect(d.out).toBe(true);
    expect(d.lost).toBe(true);
    fly(d, 30, ahead);
    expect(d.state).toBe('down');
    expect(d.out).toBe(false);
    expect(d.p.y).toBeCloseTo(50.08, 2);
    // Lying there it does not charge, and the roof driving off leaves it.
    const at = { ...d.p };
    d.step(1, none, { x: 0, y: 50, z: 0 }, flat);
    expect(d.p).toEqual(at);
    expect(d.battery).toBe(0);
  });

  it('is picked up within reach of a vehicle standing still, flat', () => {
    const d = new Drone();
    d.lieAt({ x: 400, y: 50.08, z: 200 }, 0, 'here');
    expect(d.key(roof, 0, 0)).toMatch(/^Your drone is down 300 m away: drive to it to pick it up · a new one comes in 30 min$/);
    const near = { x: 405, y: 52.5, z: 200 };
    expect(d.key(near, 0, 3)).toMatch(/Stop/);
    expect(d.key(near, 0, 0)).toBeNull();
    expect(d.state).toBe('docked');
    expect(d.battery).toBe(0);
    expect(d.key(near, 0, 0)).toMatch(/charging: 0%/);
  });

  it('waits in its own region and is away elsewhere', () => {
    const d = new Drone();
    d.lieAt({ x: 1, y: 2, z: 3 }, 0, 'valadalen');
    d.enter('are');
    expect(d.state).toBe('away');
    expect(d.key(roof, 0, 0)).toMatch(/another region/);
    d.enter('valadalen');
    expect(d.state).toBe('down');
  });

  it('another driver can bring it back, only while it lies there', () => {
    const d = new Drone();
    expect(d.carriedBy('b')).toBe(false);
    d.lieAt({ x: 1, y: 2, z: 3 }, 0, 'here');
    expect(d.carriedBy('b')).toBe(true);
    expect(d.carriedBy('c')).toBe(false);
    expect(d.carrier).toBe('b');
    expect(d.key(roof, 0, 0)).toMatch(/bringing your drone back/);
    d.recover(0);
    expect(d.state).toBe('docked');
    expect(d.carrier).toBeNull();
  });

  it('after half an hour of play lost, a new one comes, flat', () => {
    const d = new Drone();
    d.lieAt({ x: 1, y: 2, z: 3 }, 0, 'here');
    d.enter('elsewhere');
    for (let i = 0; i < 29; i++) d.step(60, none, roof, flat);
    expect(d.replaced()).toBe(false);
    d.step(61, none, roof, flat);
    expect(d.replaced()).toBe(true);
    expect(d.state).toBe('docked');
    expect(d.battery).toBe(0);
  });
});
