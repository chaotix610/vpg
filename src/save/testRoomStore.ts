import { FIGHTER_IDS, type FighterId } from "@/sim/testRoom";
import { readJson, writeJson } from "./storage";

/** Who was last in the Test Room, so a page reload while programming brings the same two back. */

export const TEST_ROOM_KEY = "vpg-test-room";

export interface FighterChoice {
  wrestlerId: string;
  /** Index into the wrestler's costumes. */
  costume: number;
  /** HD Character Editor parts, or the classic Character Editor's. */
  hd: boolean;
}

export type FighterChoices = Record<FighterId, FighterChoice>;

function isChoice(value: unknown): value is FighterChoice {
  const choice = value as Partial<FighterChoice> | null;
  return (
    typeof choice === "object" && choice !== null &&
    typeof choice.wrestlerId === "string" &&
    Number.isInteger(choice.costume) && choice.costume! >= 0 &&
    typeof choice.hd === "boolean"
  );
}

/** The saved choices, with `fallback` for a fighter whose save is unreadable or whose wrestler is gone. */
export function loadFighterChoices(fallback: FighterChoices, exists: (wrestlerId: string) => boolean): FighterChoices {
  const saved = readJson(TEST_ROOM_KEY) as Partial<Record<FighterId, unknown>> | null;
  const choices = { ...fallback };
  for (const id of FIGHTER_IDS) {
    const choice = saved?.[id];
    if (isChoice(choice) && exists(choice.wrestlerId)) {
      choices[id] = { wrestlerId: choice.wrestlerId, costume: choice.costume, hd: choice.hd };
    }
  }
  return choices;
}

export function saveFighterChoices(choices: FighterChoices): void {
  writeJson(TEST_ROOM_KEY, choices);
}
