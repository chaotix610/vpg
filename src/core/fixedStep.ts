/**
 * Turns uneven render frames into evenly spaced game updates.
 *
 * Game rules only ever see whole updates, so they behave the same at any frame
 * rate. `advance()` returns how far the clock is into the next update (0 to 1),
 * which the renderer uses to draw smoothly between the last two.
 */
export class FixedStep {
  private left = 0;

  constructor(
    private readonly updatesPerSecond: number,
    private readonly update: () => void,
    /** After a stall, such as a hidden tab, time beyond this many updates is dropped instead of replayed. */
    private readonly mostUpdates = 5,
  ) {}

  advance(seconds: number): number {
    this.left += Math.max(0, seconds) * this.updatesPerSecond;
    if (this.left > this.mostUpdates) this.left = this.mostUpdates;
    // The tolerance keeps rounding from turning a frame of exactly one update into none.
    while (this.left >= 1 - 1e-9) {
      this.left = Math.max(0, this.left - 1);
      this.update();
    }
    return this.left;
  }
}
