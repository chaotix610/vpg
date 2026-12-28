import { controlForBinding, type InputBinding, type PadControl } from "./controls";

/** The virtual N64 pad during one game update. Computer opponents fill in the same thing. */
export interface PadSnapshot {
  readonly held: ReadonlySet<PadControl>;
  /** Controls that went down since the previous update. */
  readonly pressed: ReadonlySet<PadControl>;
}

/**
 * Collects key, mouse and gamepad events into a snapshot for each game update.
 *
 * Presses are remembered until the next `sample()`, so a tap that starts and
 * ends between two updates still counts.
 */
export class PadState {
  /** By input rather than control: a control bound to two keys stays held until both are up. */
  private readonly down = new Map<InputBinding, PadControl>();
  private pressed = new Set<PadControl>();

  /** Returns the control the input stands for, or null when it is not bound. */
  press(binding: InputBinding): PadControl | null {
    const control = controlForBinding(binding);
    // A held key repeats its keydown event; only the first one is a press.
    if (!control || this.down.has(binding)) return control;
    this.down.set(binding, control);
    this.pressed.add(control);
    return control;
  }

  release(binding: InputBinding): void {
    this.down.delete(binding);
  }

  /** Lets go of everything, e.g. when the window loses focus and key-up events stop arriving. */
  clear(): void {
    this.down.clear();
    this.pressed.clear();
  }

  sample(): PadSnapshot {
    const snapshot = { held: new Set(this.down.values()), pressed: this.pressed };
    this.pressed = new Set();
    return snapshot;
  }
}
