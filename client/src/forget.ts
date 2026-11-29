// Starting over (Settings, Start over): everything driven, seen and found is forgotten. Asked
// for, the page loads again and forgets it before anything reads storage, so nothing still
// running puts it back on the way out. The time of it is kept with the account, so the
// account and the driver's other browsers forget theirs too (account.ts).

import { SINCE_KEY } from '@spar/shared';
import { dropProgress } from './account';

/** Set for the next load of this tab. */
const ASKED_KEY = 'spar.forget';
/** This tab's trips, destinations and the place to put the vehicle back after a rebuild. */
const TAB_KEYS = ['spar.trip', 'spar.trip.shared', 'spar.destination', 'spar.sharedReached', 'spar.resume'];

/** Forgets everything at the next load, which comes at once. */
export function startOver(): void {
  try {
    sessionStorage.setItem(ASKED_KEY, '1');
  } catch {
    // Without session storage nothing is carried over the reload: forget it now instead.
    forgetNow();
  }
  location.reload();
}

function forgetNow(): void {
  try {
    dropProgress(localStorage);
    localStorage.setItem(SINCE_KEY, String(Date.now()));
  } catch {
    // Storage refused: there is nothing kept to forget.
  }
}

/** On loading, before anything reads storage: forgets it all if starting over was asked for. */
export function forgetIfAsked(): void {
  try {
    if (sessionStorage.getItem(ASKED_KEY) !== '1') return;
    sessionStorage.removeItem(ASKED_KEY);
    for (const key of TAB_KEYS) sessionStorage.removeItem(key);
  } catch {
    return;
  }
  forgetNow();
}
