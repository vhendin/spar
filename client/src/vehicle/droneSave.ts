// The drone kept across a reload: its charge, which goes on charging while the game is shut
// (it sits on the roof), and, when it came down, where it lies and for how long it has been lost.
// In the browser only.

import { DRONE, type Drone } from './drone';

const KEY = 'spar.drone';

export interface DroneSaved {
  /** Seconds of flight in the battery. */
  battery: number;
  /** When it was saved, ms since 1970. */
  at: number;
  /** Lying where it came down (also when it was falling or being brought back at the save). */
  down?: { region: string; x: number; y: number; z: number; yaw: number; lostFor: number };
}

/** What to keep of `drone` now. In the air it counts as on the roof; carried, as lying where it fell. */
export function droneSaved(drone: Drone, now: number): DroneSaved {
  const out: DroneSaved = { battery: Math.round(drone.battery * 10) / 10, at: now };
  if (drone.lost && drone.region) {
    const p = drone.p;
    out.down = { region: drone.region, x: p.x, y: p.y, z: p.z, yaw: drone.yaw, lostFor: Math.round(drone.lostFor) };
  }
  return out;
}

/** Puts `saved` back into `drone`: on the roof charged for the time away, or lying where it was. */
export function restoreDrone(drone: Drone, saved: DroneSaved, now: number, region: string): void {
  const battery = Math.max(0, Math.min(DRONE.battery, Number(saved.battery) || 0));
  const d = saved.down;
  if (d && typeof d.region === 'string' && [d.x, d.y, d.z, d.yaw, d.lostFor].every(Number.isFinite)) {
    drone.lieAt({ x: d.x, y: d.y, z: d.z }, d.yaw, d.region);
    drone.battery = battery;
    drone.lostFor = d.lostFor;
    drone.enter(region);
    return;
  }
  drone.dock();
  drone.battery = battery;
  drone.charge(Math.max(0, (now - saved.at) / 1000));
}

export function loadDrone(): DroneSaved | null {
  try {
    const raw = localStorage.getItem(KEY);
    const v = raw ? (JSON.parse(raw) as DroneSaved) : null;
    return v && typeof v === 'object' && Number.isFinite(v.at) ? v : null;
  } catch {
    return null;
  }
}

export function storeDrone(saved: DroneSaved): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(saved));
  } catch {
    // Not kept: a reload starts it full.
  }
}
