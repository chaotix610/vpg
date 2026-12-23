# VPG handoff

The package and page are named VPG (`vpg` in package metadata). This reorganization preserves the existing animation viewer and menu/control workflow, and adds the arena viewer and editor ported from VirtualProGrappler-V2. The Git remote and checkout directory are managed separately from package naming.

## Where things live

| Location | Responsibility |
| --- | --- |
| `src/main.ts`, `src/app/` | Entry, startup hydration, Vue root, menu and scene flow |
| `src/core/` | Future fixed-timestep loop, events, seeded RNG, math, logging |
| `src/sim/{hfsm,combat,movement,match,ai}/` | Future pure game logic, with no DOM or Babylon imports |
| `src/input/` | Controller bindings and device mapping; future input buffer |
| `src/render/viewer/` | Babylon scene, camera, rig retargeting, animation playback |
| `src/render/arena/` | Arena building (ring, steps, stage pieces, ceiling, light cards, textures) and the orbiting arena scene |
| `src/audio/` | Menu cues, layered music, audio preferences |
| `src/content/` | Catalog access, runtime asset resolution, animation file lists, arena/stage/texture-slot catalogs and draft rules |
| `src/save/` | Browser JSON repository (preferences, saved arenas, editor draft), IndexedDB store for imported images; future migrations and backups |
| `src/ui/` | Vue screens, loading state, shared presentation styles |
| `data/` | Schema-validated domain JSON by feature |
| `schemas/` | Canonical JSON Schemas, draft 2020-12 |
| `public/assets/` | Runtime animations, character models/textures, environments, audio, UI |
| `local/` | Ignored authoring sources, reference CSVs, roster, placeholders, conversion inputs |
| `tests/unit/` | Node tests mirroring source modules; `sim/` reserved for headless gameplay tests |
| `tests/fixtures/` | Small synthetic test data |
| `tests/e2e/` | Playwright persistence checks and pending combat smoke |
| `scripts/` | Data validation and Blender conversion/batch processing |
| `tools/` | Vite plugins only |

## Moved material

- `src/viewer/` → `src/render/viewer/`; catalog loading moved to `src/content/animationLibrary.ts`, bookmark detection to `src/app/viewerHash.ts`.
- `src/data/` → `src/content/` and `src/input/`; `src/game/VirtualController.ts` → `src/input/VirtualController.ts`.
- `src/ui/App.vue` and `MainMenu.vue` → `src/app/`. Reusable screens remain in `src/ui/`.
- `data/schemas/` → `schemas/`; all JSON schema references are relative to the content file.
- Runtime `assets/` → `public/assets/`; menu music is now `public/assets/audio/music/`.
- Blender files → `local/blender/`; conversion inputs and source glTFs → `local/characters/`. These files remain on disk and are ignored by Git.
- `tools/blender/` → `scripts/blender/`; `vite/asset-manifest.ts` → `tools/asset-manifest.ts`.
- `VPG-RIG.md` → `docs/animations/VPG-RIG.md`; the two standalone background experiments → `docs/ui/prototypes/`.

## Arena viewer and editor

Settings → Arena Viewer and Arena Editor are ported from VirtualProGrappler-V2 (`src/ui/ArenaViewer.vue`, `src/ui/ArenaEditor.vue`). Both load on demand, like the animation viewer, so Babylon stays out of the menu chunk.

- **Data.** Bundled arenas are `data/environments/arenas/<id>.json` (the filename is the id). Each selectable floor, barricade and arena bowl has a definition in `data/environments/arena-parts/<id>.json` with `id`, `displayName`, `kind` and its internal `glb` path. `data/environments/stages.json` lists named stages and the part ids that fit each one; the first in each list is the default. Arenas and editor saves use these ids, and the editor shows the authored display names. The three catalogs have JSON Schemas, and `validate:data` also checks part kinds and stage compatibility. The editable texture slots and colour keys are the registry in `src/content/textureSlots.ts`; a material not listed there cannot be changed from the editor.
- **Assets.** Models and textures live under `public/assets/environments/arenas/shared/`, except the ring's own models and textures, which live in `public/assets/environments/ring/`. Player saves keep the paths they were written with, so when a folder they can reference moves, add it to `MOVED_FOLDERS` in `src/content/assetPaths.ts`. `tools/asset-manifest.ts` indexes environment GLBs alongside the non-GLB files, and `resolveModel` loads them from `VITE_ASSET_BASE` when it is set, like the animation viewer's models.
- **Player arenas.** Saved in localStorage under `vpg-arenas` and validated on load by `src/content/arenaValidation.ts` (an arena that no longer validates is skipped with a console warning). At startup, existing saved arenas automatically migrate old piece GLB paths to named ids and write the updated references back to storage. This preserves other arena settings and any skipped records; if storage is unavailable, the arenas still load with ids in memory and migration retries on the next startup. All new saves also normalize piece references to ids. The unfinished editor draft is parked under `vpg-arena-draft` on every change and restored on the next visit, including drafts using old paths. Bundled arenas are cloned under a new id before editing.
- **Imported images.** PNG/JPEG files are decoded, re-encoded within V2's limits (2048 px per side, 4 MiB each, 64 images / 64 MiB in total) and stored in the `vpg-images` IndexedDB database, keyed by the SHA-256 of the stored bytes. Arenas name them as `user-image:<sha256>`. With no image-management screen yet, images that no saved arena or draft uses are deleted when an arena is saved or deleted, or a draft is discarded.

Differences from V2: there is no multi-save workspace, `.vpg` backup or Save Data screen, so player arenas exist only in this browser; the dev-server endpoint V2 kept for writing bundled arena files (unused by its UI) was not ported; the editor adds a two-press Delete for saved arenas; and the arena scene drops the meshes of a load that a newer load superseded, rather than leaving them in the scene.

## Character Creator catalog and roster

Settings → Character Editor builds wrestlers from the creator's engine data in `public/assets/characters/creator/` (`manifest.json`, `palettes.json`, meshes and textures, all extracted and not hand-edited). Everything meant for editing is JSON under `data/`, checked by `npm run validate:data`:

- **Part lists.** `data/creator/parts/<list>.json` holds one option list each. Items have a permanent `id`, a display `label`, a renderer `pack`, and an optional `subcategory` from `data/creator/part-folders.json`. Each engine value has one built-in item. Custom parts share the compatible pack of their template and have their own id and per-slot asset overrides. File order is picker order within a folder, and `"hidden": true` keeps the item available to wrestlers that already use it. `frame` records engine fit for builds, head shapes and hair styles. Lists that offer None have `"none": true`. [Creator Parts workflow](ui/creator-parts.md)
- **Colours.** `data/creator/colours.json` names the skin, hair and costume colours; costume colour `drawn` keeps the texture's own colours.
- **Costume layout.** `data/creator/costume-layout.json` maps each costume key in a wrestler file (`ringAttire`, `leftKneePad`…) to the manifest field it sets and the list or colours it uses. It changes only when the engine does.
- **Menus.** `data/creator/menus.json` lays out the APPEARANCE screen: the left and right columns of categories top to bottom, each with its label, camera, optional gap above and entrance preview, and the rows it edits with their on-screen names. Every manifest look field belongs to exactly one category. The editor adds HEIGHT to `body` and the weapon rows to `weapons_props`, so those two ids must stay. Moving a category or a row is a JSON edit; D-Pad moves between columns follow the on-screen rows. The Character Options, Parameters and Moves menus and the fighting style names are still in `src/content/characterMenus.ts`.
- **Roster.** `data/roster/roster.json` lists the bundled wrestlers in roster order and names the `template` copied by Create New Wrestler. Each wrestler is `data/roster/wrestlers/<id>.json` (the filename is the id): name, height in inches and weight in pounds (or a class such as `short` or `heavy`), style, attributes, partner and rival ids, up to four costumes naming parts by id (a part left out is None), and `moves`.
- **Moves.** A wrestler's `moves` maps a moveset slot number (1–291, as `docs/COMBAT.md` numbers them) to a move id in `data/combat/MOVES.json`; the validator checks every id exists. It cannot yet check that a move suits its slot, because `data/combat/MOVE-SLOTS.json` names slots without numbers. The editor has no moveset screen yet (its MOVES screen previews animation clips). It keeps a wrestler's moves through browser saves and DOWNLOAD and COPY JSON; PASTE JSON takes only profile and look.
- **Unmatched moves.** The extracted movesets name moves the way the original game did, and some names fit several move ids or none. Those slots were left empty and listed in ignored `local/roster/unmatched-moves.json`, keyed `"<name> @ <slot>"`, with the slot's category, candidate ids and the wrestlers affected (106 entries covering 1,079 slots; 30 have no candidate). To fill them, set an entry's `"choose"` to a move id (from `candidates` or anywhere in `MOVES.json`) and run `node scripts/convert-creator-roster.mjs --moves`. That fills only empty slots in the existing wrestler files and leaves the rest of each file alone, then rewrites the list without the entries it used. A `choose` that is not a move id is reported and kept for correction.
- **Runtime.** `src/content/creatorData.ts` bundles these files into a chunk loaded by the editor and viewer. On the localhost dev server, both screens fetch the catalog snapshot when opened. `src/content/creatorCatalog.ts` converts between roster ids and the renderer's numeric `WrestlerDocument`. `CharacterLookBook` reads folders, order, labels and asset overrides from the catalog.
- **Preview view.** `CharacterViewControls.vue` sits on the preview canvas of both character editors: ARMATURE and MESH show or hide each on its own, and TEXTURE / CLAY / WIREFRAME (`MESH_VIEWS` in `src/ui/meshViews.ts`) choose how `VpgCharacterRig.setAppearance()` draws the mesh. The VPG RIG OVERLAY and MESH VIEW rows on FIGHTING STYLE set the same state for controllers; the overlay row also chooses between the body bones and all 71. The view lasts until the editor closes and does not affect exports.
- **Editor JSON.** DOWNLOAD JSON and COPY JSON write the roster file format, so a wrestler built in the editor can be dropped into `data/roster/wrestlers/` and added to `roster.json`. PASTE JSON accepts that format or the older full documents.
- **Browser saves.** `vpg-characters` stores version 1 `WrestlerDocument`s. Custom selections add `partId` alongside the engine value. Older numeric selections continue to resolve to the corresponding built-in part.
- **Conversion.** `scripts/convert-creator-roster.mjs` wrote these files once from the extracted roster, now kept in ignored `local/roster/extracted/`. Re-running it overwrites any labels and order edited since. With `local/roster/extracted/` present, `VPG_CHECK_CONVERSION=1 npx vitest run tests/unit/content/creatorCatalog.test.ts` checks that every converted wrestler draws exactly as the original and keeps its named moves in their slots. It is opt-in because ordinary edits to wrestler files are meant to differ from the originals. Seven partner and rival names that are not on the roster were dropped in the conversion; the originals keep them.

## HD Character Editor

Settings → HD Character Editor is the Character Editor (`src/ui/CharacterEditor.vue` with its `hd` prop) dressing the same wrestlers, recipes and composed 4x slot tiles onto high-detail parts built from the Quaternius base male (`public/assets/characters/models/quarternius/base-characters/superhero-male.glb`): five fingers, sculpted bare feet with five toes, and smooth bodies, heads and attire in the size and outline of the original parts. It sits beside the classic editor, which it is meant to replace later. Both share the `vpg-characters` saves, so a wrestler edited in one opens in the other.

- **Parts.** `public/assets/characters/creator/meshes-hd/` mirrors `meshes/` (420 GLBs, about 45 MB) and `hd-models.json` maps every manifest model id to its HD node. Each part is skinned to VPG Rig 2.0 with up to four influences, already in the T-pose, and keeps the classic part's UVs in texel units, so the classic composed tiles texture it unchanged. Both are generated: do not hand-edit them. `npm run validate:data` fails when a model has no HD part, and `tests/unit/content/hdCreatorParts.test.ts` checks coverage, slots, skinning, that the parts match the runtime's HD rig layout, that every build's torso is as wide and deep as the original's, and the shape of hands, feet and boots.
- **Building them.** `blender -b --factory-startup --python scripts/blender/build_hd_creator_parts.py` rebuilds every part in about 35 seconds, sharing the files between several Blender processes (`-- --jobs N`; `-- --only heads/neck bodies/set-01` for some files). It needs Node 22.6 or later for `scripts/export-vpg-rig-layout.mjs`, which prints the default rig layout from `src/content/vpgRig.ts`. Rerun it after changing the base male, the creator meshes or the rig layout code. The script's docstring describes the method. Everything is built in the classic parts' own space. Torso, neck and head lie on the classic surface, with its facets rounded off; hands, bare feet, arms and lower legs keep the Quaternius shape on the original's joints and take on each build's girth. The body is cut into creator slots along the original's borders (men and women each have their own body, with the same borders at knees and elbows), costume pieces keep their distance from the skin, and texels are looked up where the skin lies. Boots are the classic boots, subdivided onto a flat sole.
- **Runtime.** `VpgCharacterRig` with an `hd` index (`loadHdModelIndex()` in `characterCatalog.ts`) reads the HD GLBs with `src/content/glbReader.ts` and puts the skeleton on the HD body's own joints (`rig.heads` in `hd-models.json`, `withBoneHeads()` in `vpgRig.ts`). Boots that reach below the floor lift the whole character and shrink it (`heelScale()`), so heels make nobody taller, as in the original. Which parts meet is only known at runtime, so five things are fitted there, and GLB export includes them:
  - `hdWaist.ts` closes the ledge between a top and trousers that stand off the body by different amounts, and runs a shirt or jacket into its separate tail where it has one. `bootedLeg()` widens a lower leg to its boot's collar.
  - `hdLimbRims.ts` brings a thigh's lower rim onto the calf when the two were made for different builds (some shorts and skirts exist in a man's size only).
  - `hdThroat.ts` paints the throat. Women's faces have a smaller jaw, so they get their own throat mesh (`femaleNode` in `hd-models.json`). The classic neck tile is a pale card the classic model hides, so the throat takes the skin colours of the chest, head and face around it.
  - `hdSkinSeams.ts` evens out bare skin where separately painted parts meet, with vertex colours that fade over 7.5 cm. Prints of another hue are left alone.
  - `hdNormals.ts` shades all skinned parts as one surface, so no line shows where parts from different files meet.
- **Known gaps.** Fitting is automatic. Coats and skirts that hang over the thighs follow the legs more closely than the original's do, trouser legs and calves are slimmer than the original's, miniskirts that the classic models build out of the thighs come out as shorts with a ragged inner hem, patterned trousers streak on the inner thighs (the classic legs have no texels there), and some faces stretch at the edges of the face mask. Texture seams can show where a part's texture tile mirrors. The Animation Viewer still renders custom wrestlers with the classic parts.

## Current limits and next steps

There is no match simulation, HFSM, combat engine, fixed-timestep gameplay loop, input buffer, general save-version migration, or backup system yet. Their directories are intentional extension points. Keep simulation code deterministic and headless as it is added; see [architecture](architecture/overview.md) and [combat notes](combat/README.md).

The viewer indexes character GLBs directly inside `public/assets/characters/models/`, those in its `quarternius/base-characters/` and `generic/base-characters/` folders (`CHARACTER_FOLDERS` in `tools/asset-manifest.ts`), and animation GLBs recursively. Other nested models, such as the hairstyles, are parts and are not listed. UI and audio files are indexed separately so the menu does not preload the animation catalog.

`superhero-female.glb`, `vpg-female-01.glb` and `vpg-female-02.glb` are on the female VPG rig: the standard 71 bones plus `breast_l` and `breast_r` (see [VPG-RIG.md](animations/VPG-RIG.md)). `BreastPhysics` (`src/render/character/breastPhysics.ts`) moves them with a spring; its feel is set by `BREAST_SPRING` in that file. The Animation Viewer runs it on the clip's clock and shows a Jiggle setting (Off, Light, Normal, Strong) for characters that have the bones. The Character Creators' women are still on the 71-bone rig.

Several menu pages referenced heading artwork that was absent. Those entries now explicitly use `null`, preserving their existing text-heading fallback while allowing asset validation to reject broken file references.

`npm run build` validates content, checks TypeScript, and builds the app with its runtime assets. `npm test` runs Vitest in Node. `npm run test:e2e` starts Vite automatically unless `PLAYWRIGHT_BASE_URL` points at an already running deployment. The combat test is marked pending until there is a playable match.

An optional `VITE_ASSET_BASE` points GLB requests to a host with the same `assets/...` layout, for example `https://cdn.example/vpg/`. The normal build uses its own copied assets and does not fall back to a repository URL. UI and audio resources always follow the app's deployment base.
