// Detects a double tap of a single modifier key (⌘ on macOS, Ctrl elsewhere) system-wide and
// calls a handler when it happens.
import type { Modifier } from "./spec";

/** How long the modifier may be held and still count as a tap (ms). */
const maxHold = 350;
/** The longest pause allowed between the two taps (ms). */
const maxGap = 400;

/**
 * What the OS listener reports to: the detector for the modifier being watched, or none
 * while no double tap is wanted. The listener itself is installed once and stays.
 */
let watching: { d: Detector; mod: Modifier } | undefined;

export function setWatch(d: Detector | undefined, mod: Modifier): void {
  watching = d ? { d, mod } : undefined;
}

export function current(): { d: Detector; mod: Modifier } | undefined {
  return watching;
}

/** Stops reacting to double taps. */
export function unwatch(): void {
  watching = undefined;
}

/**
 * Turns a stream of key events into "double tap" triggers. A tap is a press and release of
 * the target modifier with nothing else pressed in between, so shortcuts like Ctrl+C never
 * count. Times are in ms.
 */
export class Detector {
  private down = false;
  private dirty = false;
  private pressAt = 0;
  /** When the last tap ended; 0 when there is none pending. */
  private lastTap = 0;

  constructor(private fire: () => void) {}

  /** Records a press of the target modifier. */
  modDown(t: number): void {
    if (this.down) return; // key repeat
    this.down = true;
    this.dirty = false;
    this.pressAt = t;
  }

  /** Records a release of the target modifier. */
  modUp(t: number): void {
    if (!this.down) return;
    this.down = false;
    const isTap = !this.dirty && t - this.pressAt <= maxHold;
    let fire = false;
    if (!isTap) {
      this.lastTap = 0;
    } else if (this.lastTap !== 0 && t - this.lastTap <= maxGap) {
      this.lastTap = 0;
      fire = true;
    } else {
      this.lastTap = t;
    }
    if (fire) {
      // Never run the handler inside the hook's callback: OS hooks must return fast.
      const f = this.fire;
      setImmediate(f);
    }
  }

  /** Records any other key or modifier, which cancels a pending tap. */
  other(): void {
    this.dirty = true;
    this.lastTap = 0;
  }
}

export function newDetector(fire: () => void): Detector {
  return new Detector(fire);
}
