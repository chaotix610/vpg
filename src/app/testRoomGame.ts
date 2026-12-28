import {
  loadCreatorCatalog,
  loadCreatorManifest,
  loadCreatorRoster,
  loadHdModelIndex,
  type HdModelIndex,
} from "@/content/characterCatalog";
import { CharacterLookBook, heightScaleFor, type CharacterManifest, type WrestlerSummary } from "@/content/characterLook";
import { FixedStep } from "@/core/fixedStep";
import type { PadState } from "@/input/PadState";
import { TestRoomScene } from "@/render/sandbox/TestRoomScene";
import type { FighterChoice } from "@/save/testRoomStore";
import { loadWrestler, rosterWithSaves } from "@/save/wrestlers";
import { UPDATES_PER_SECOND } from "@/sim/movement/standing";
import { IDLE_PAD, createTestRoom, stepTestRoom, type FighterId, type TestRoomState } from "@/sim/testRoom";

interface CreatorContent {
  manifest: CharacterManifest;
  hd: HdModelIndex;
  lookBooks: { hd: CharacterLookBook; classic: CharacterLookBook };
}

/** The Test Room as a running game: pad → rules (`src/sim/testRoom.ts`) → scene. */
export class TestRoomGame {
  private before: TestRoomState = createTestRoom();
  private now: TestRoomState = this.before;
  private readonly clock = new FixedStep(UPDATES_PER_SECOND, () => this.update());
  private readonly dressTicket: Record<FighterId, number> = { player: 0, opponent: 0 };
  private scene!: TestRoomScene;

  static async create(canvas: HTMLCanvasElement, pad: PadState): Promise<TestRoomGame> {
    const [manifest, roster, catalog, hd] = await Promise.all([
      loadCreatorManifest(),
      loadCreatorRoster(),
      loadCreatorCatalog(),
      loadHdModelIndex(),
    ]);
    const lookBooks = {
      hd: new CharacterLookBook(manifest, catalog, { hd: true }),
      classic: new CharacterLookBook(manifest, catalog),
    };
    const game = new TestRoomGame({ manifest, hd, lookBooks }, rosterWithSaves(roster.summaries), pad);
    game.scene = await TestRoomScene.create(canvas, manifest, (seconds) => game.frame(seconds));
    return game;
  }

  private constructor(
    private readonly content: CreatorContent,
    /** Everyone who can be put in the room: the roster, edited wrestlers and created ones. */
    readonly roster: readonly WrestlerSummary[],
    private readonly pad: PadState,
  ) {}

  get state(): TestRoomState {
    return this.now;
  }

  /** One game update. The opponent gets a pad too: replace IDLE_PAD to make them do something. */
  private update(): void {
    this.before = this.now;
    this.now = stepTestRoom(this.now, { player: this.pad.sample(), opponent: IDLE_PAD });
  }

  private frame(seconds: number): void {
    const part = this.clock.advance(seconds);
    this.scene?.show(this.before, this.now, part, seconds);
  }

  /** Changes who a fighter is, where they stand. Returns problems with the look, or null when a newer choice took over. */
  async choose(id: FighterId, choice: FighterChoice): Promise<string[] | null> {
    const ticket = (this.dressTicket[id] += 1);
    const doc = await loadWrestler(choice.wrestlerId);
    if (ticket !== this.dressTicket[id]) return null;
    const lookBook = choice.hd ? this.content.lookBooks.hd : this.content.lookBooks.classic;
    const costume = lookBook.normalise(doc.look.costumes[choice.costume] ?? doc.look.costumes[0]);
    const problems = await this.scene.dress(id, {
      recipe: lookBook.recipe(costume),
      heightScale: heightScaleFor(doc.profile.heightRaw ?? 13),
      hd: choice.hd ? this.content.hd : null,
    });
    if (problems) this.change(id, { speed: doc.profile.attributes?.speed ?? 2 });
    return problems;
  }

  setFacesOther(id: FighterId, facesOther: boolean): void {
    this.change(id, { facesOther });
  }

  private change(id: FighterId, values: { speed?: number; facesOther?: boolean }): void {
    this.now = { ...this.now, [id]: { ...this.now[id], ...values } };
  }

  /** Puts both fighters and the camera back where they started. */
  reset(): void {
    const start = createTestRoom();
    const keep = (id: FighterId) => ({ ...start[id], speed: this.now[id].speed, facesOther: this.now[id].facesOther });
    this.now = { player: keep("player"), opponent: keep("opponent") };
    // Without this they would be drawn gliding back.
    this.before = this.now;
    this.scene.resetCamera();
  }

  dispose(): void {
    this.scene.dispose();
  }
}
