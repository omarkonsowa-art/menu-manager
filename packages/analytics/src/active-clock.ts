import { RULES_V1 } from "./rules";

/**
 * Engaged-time clock. Time counts only while the page is visible and the last input was at most
 * `idleMs` ago; idle time after that is never credited, even retroactively. Coming back to a
 * visible page counts as input (the guest just switched back to the menu).
 * Pure: the caller passes timestamps, so it is testable without a browser.
 */
export class ActiveClock {
  private visible: boolean;
  private lastInput: number;
  private creditedUntil: number;
  private pending = 0;

  constructor(now: number, visible = true, private readonly idleMs: number = RULES_V1.idleMs) {
    this.visible = visible;
    this.lastInput = now;
    this.creditedUntil = now;
  }

  /** Credit time up to `now`, without changing state. */
  private settle(now: number) {
    if (!this.visible) {
      this.creditedUntil = now;
      return;
    }
    const end = Math.min(now, this.lastInput + this.idleMs);
    if (end > this.creditedUntil) this.pending += end - this.creditedUntil;
    this.creditedUntil = Math.max(this.creditedUntil, now);
  }

  input(now: number) {
    this.settle(now);
    this.lastInput = now;
  }

  setVisible(visible: boolean, now: number) {
    this.settle(now);
    if (visible && !this.visible) this.lastInput = now;
    this.visible = visible;
  }

  /** Engaged milliseconds accumulated since the last take(). */
  take(now: number): number {
    this.settle(now);
    const ms = Math.round(this.pending);
    this.pending = 0;
    return ms;
  }

  /** Whether the guest counts as active right now. */
  isActive(now: number): boolean {
    return this.visible && now - this.lastInput <= this.idleMs;
  }
}
