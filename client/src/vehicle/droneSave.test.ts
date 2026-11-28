import { describe, expect, it } from 'vitest';
import { Drone, DRONE } from './drone';
import { droneSaved, restoreDrone } from './droneSave';

describe('drone kept across a reload', () => {
  it('charges for the time away, on the roof', () => {
    const d = new Drone();
    d.battery = 60;
    const saved = droneSaved(d, 1000);
    const back = new Drone();
    // Five minutes away: a third of the battery.
    restoreDrone(back, saved, 1000 + 300_000, 'here');
    expect(back.state).toBe('docked');
    expect(back.battery).toBeCloseTo(60 + (300 * DRONE.battery) / DRONE.charge, 6);
    restoreDrone(back, saved, 1000 + 3_600_000, 'here');
    expect(back.battery).toBe(DRONE.battery);
  });

  it('lies where it fell, in its region, still counting towards a new one', () => {
    const d = new Drone();
    d.lieAt({ x: 10, y: 20, z: 30 }, 1, 'valadalen');
    d.battery = 0;
    d.lostFor = 600;
    const saved = JSON.parse(JSON.stringify(droneSaved(d, 0)));
    const here = new Drone();
    restoreDrone(here, saved, 10_000_000, 'valadalen');
    expect(here.state).toBe('down');
    expect(here.p).toEqual({ x: 10, y: 20, z: 30 });
    expect(here.lostFor).toBe(600);
    expect(here.battery).toBe(0);
    const elsewhere = new Drone();
    restoreDrone(elsewhere, saved, 0, 'are');
    expect(elsewhere.state).toBe('away');
  });

  it('flying at the reload, it is back on the roof', () => {
    const d = new Drone();
    d.key({ x: 0, y: 0, z: 0 }, 0, 0);
    const back = new Drone();
    restoreDrone(back, droneSaved(d, 0), 0, 'here');
    expect(back.state).toBe('docked');
  });
});
