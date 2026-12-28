import { stepStanding, type PadInput, type StandingState, type Vec2 } from "./movement/standing";

/**
 * Rules of the Test Room: two wrestlers in an empty square room.
 *
 * This is the place to try out gameplay. `stepTestRoom()` runs 30 times a
 * second with each wrestler's virtual pad and returns the next state. It never
 * touches the screen; `TestRoomScene` draws whatever state comes out.
 */

/** Distance from the middle of the room to each wall, in metres. */
export const ROOM_HALF_SIZE = 10;
/** Every wrestler is a circle of this size to others (docs/combat/PARAMETERS.md §6). */
export const BODY_RADIUS = 0.33;

export type FighterId = "player" | "opponent";
export const FIGHTER_IDS: readonly FighterId[] = ["player", "opponent"];

export interface FighterState extends StandingState {
  /** Speed rating, 1 to 3, from the wrestler's attributes. */
  readonly speed: number;
  /** Whether they keep turning to face the other wrestler. */
  readonly facesOther: boolean;
}

export type TestRoomState = Readonly<Record<FighterId, FighterState>>;

/** A pad that nobody touches. This is what keeps the opponent idle: pass another one to make them act. */
export const IDLE_PAD: PadInput = { held: new Set(), pressed: new Set() };

function fighter(z: number, facing: number): FighterState {
  return { position: { x: 0, z }, facing, motion: "stand", runDirection: null, speed: 2, facesOther: true };
}

/** Both wrestlers three metres apart, facing each other, with the player on the south side. */
export function createTestRoom(): TestRoomState {
  return { player: fighter(-1.5, 0), opponent: fighter(1.5, Math.PI) };
}

export function stepTestRoom(room: TestRoomState, pads: Readonly<Record<FighterId, PadInput>>): TestRoomState {
  const step = (id: FighterId, other: FighterId): FighterState => {
    const state = room[id];
    const focus = state.facesOther ? room[other].position : null;
    return { ...state, ...stepStanding(state, pads[id], focus, state.speed) };
  };
  return collide(step("player", "opponent"), step("opponent", "player"));
}

/** Pushes the two wrestlers apart and keeps them inside the walls. Bumping into either ends a run. */
function collide(player: FighterState, opponent: FighterState): TestRoomState {
  let a = insideRoom(player.position);
  let b = insideRoom(opponent.position);
  const playerHitWall = a !== player.position;
  const opponentHitWall = b !== opponent.position;

  let touched = false;
  // Repeated because a wrestler with their back to the wall cannot give way, which leaves the other to move.
  for (let i = 0; i < 6; i += 1) {
    const x = b.x - a.x;
    const z = b.z - a.z;
    const distance = Math.hypot(x, z);
    const overlap = BODY_RADIUS * 2 - distance;
    if (overlap <= 1e-6) break;
    touched = true;
    // Two wrestlers on the same spot have no direction between them: any will do.
    const away = distance > 1e-6 ? { x: x / distance, z: z / distance } : { x: 0, z: 1 };
    a = insideRoom({ x: a.x - (away.x * overlap) / 2, z: a.z - (away.z * overlap) / 2 });
    b = insideRoom({ x: b.x + (away.x * overlap) / 2, z: b.z + (away.z * overlap) / 2 });
  }

  const settle = (state: FighterState, position: Vec2, bumped: boolean): FighterState =>
    bumped && state.runDirection ? { ...state, position, runDirection: null, motion: "stand" } : { ...state, position };
  return {
    player: settle(player, a, touched || playerHitWall),
    opponent: settle(opponent, b, touched || opponentHitWall),
  };
}

/** The same object when the position was already inside. */
function insideRoom(position: Vec2): Vec2 {
  const limit = ROOM_HALF_SIZE - BODY_RADIUS;
  const x = Math.min(Math.max(position.x, -limit), limit);
  const z = Math.min(Math.max(position.z, -limit), limit);
  return x === position.x && z === position.z ? position : { x, z };
}
