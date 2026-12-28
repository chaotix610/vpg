# Scripts

`npm run validate:data` checks every JSON file under `data/` against its declared schema and verifies runtime asset references. Run this after editing domain JSON; the production build runs it automatically.

`node scripts/convert-creator-roster.mjs` was the one-off conversion of the extracted Character Creator roster in `local/roster/extracted/` into `data/creator/` and `data/roster/`. Running it again overwrites those files, including any labels or order edited since. It also lists the move names it could not match to one move id in ignored `local/roster/unmatched-moves.json`. After setting `"choose"` on entries there, `node scripts/convert-creator-roster.mjs --moves` fills those empty move slots in the existing wrestler files and changes nothing else. See the Character Creator section of `docs/HANDOFF.md`.

Blender scripts and the `vpg_glb_tools.py` add-on live in `scripts/blender/`. Run conversion commands from the repository root. They require Blender's Python environment.

```sh
blender --background --factory-startup --python scripts/blender/convert_n64_to_vpg.py -- [FILE.glb ...]
blender --background --factory-startup --python scripts/blender/convert_quaternius_to_vpg.py
blender --background --factory-startup --python scripts/blender/replace_hands.py -- [FILE.glb ...]
blender --background --factory-startup --python scripts/blender/build_hd_creator_parts.py [-- --jobs N --only PATTERN ...]
```

```sh
node --experimental-strip-types --no-warnings scripts/add-breast-bones.mjs FILE.glb [--out OUT.glb]
```

`add-breast-bones.mjs` puts a female character that is already on VPG Rig 2.0 on the female rig: it adds `breast_l` and `breast_r` and their skin weights, and changes nothing else in the file (Node 22.6 or later). See the Female Rig section of `docs/animations/VPG-RIG.md`. The Quaternius conversion writes `superhero-female.glb` without these bones, so run this on it afterwards.

```sh
python3 scripts/convert-autorig-to-vpg.py SOURCE.glb OUT.glb
```

`convert-autorig-to-vpg.py` (Python 3 with numpy) converts the generic female bodies, which come on an Auto-Rig Pro export rig in an A-pose, to VPG Rig 2.0. It wrote `generic/base-characters/vpg-female-01.glb` and `vpg-female-02.glb` from `generic-female-01.glb` and `generic-female-02.glb`; both then went through `add-breast-bones.mjs`. The script's docstring describes the method.

```sh
python3 scripts/convert-hd-characters-to-vpg.py --dir local/characters/HD_Characters --out-dir public/assets/characters/models/HD_Characters
```

`convert-hd-characters-to-vpg.py` (Python 3 with numpy) converts the Yukes-rigged `HD_Characters` GLBs to game scale and VPG Rig 2.0 (71 joints), stripping FBX2glTF unlit/emissive artifacts and compacting shared primitive buffers. Run `add-breast-bones.mjs` on `Stephanie_McMahon.glb` afterwards to put her on the 73-bone female rig.

`build-hd-character-faces.py` (Python 3 with numpy and Pillow) warps frontal renders of the 9 `HD_Characters` heads onto the `128x256` HD Character Creator face UV layout, builds 12-shade skin recolour masks and calibrated palettes in `public/assets/characters/creator/custom/faces/`, and updates `data/creator/parts/faces.json` and `data/creator/part-folders.json` (with `--write-catalog`).

```sh
python3 scripts/convert-autorig-to-vpg.py SOURCE.glb OUT.glb --clip "Clip Name" [--face]
```

With `--clip` it converts the animation in the source to an ordinary 71-bone VPG clip at 30 frames a second. `--face` also turns the clip so that the hips start facing +Z. Keys on the breast bones are left out, because the game moves those itself. These three came from it:

| Source in `public/assets/characters/models/` | Clip in `public/assets/animations/` | Name |
| --- | --- | --- |
| `generic-female-01-pole-spin-animation.glb` | `moves/taunts/standing/pole-spin.glb` (`--face`) | Pole Spin |
| `generic-female-01-standing-animation.glb` | `shared/standing/stances/standing-female-01.glb` | Standing, female 1 |
| `generic-female-01-snap-kick-animation.glb` | `moves/standing/strikes/snap-kick.glb` | Snap Kick |

`python3 scripts/build-sculpted-heads.py` (Python 3 with numpy and Pillow) writes the HD Character Editor's sculpted women's heads, and the hairstyles and beard that fit those and the ten original head shapes, to `public/assets/characters/creator/sculpted/`. It reads `superhero-female.glb`, `vpg-female-01.glb`, `vpg-female-02.glb`, the Quaternius hairstyles and the HD body parts, so rerun it after changing any of those. The script's docstring describes the method.

`build_sculpted_bodies.py` writes the HD Character Editor's additional women's bodies (`sculpted/bodies.json` and `sculpted/body-*.glb`) from the same three female models and the HD parts of the default women's build. Rerun it after changing any of those. It imports `build_hd_creator_parts.py`, and its docstring describes the method.

`build_hd_male_bodies.py` writes the HD Character Editor's male body shape variants (`sculpted/body-hd-{edge,hhh,chris-jericho,undertaker}.glb` and the `"variants"` map in `sculpted/bodies.json`) by smoothly conforming the high-poly HD body sets (`set-00`, `set-01`, `set-02`) to the torso and limb proportions of `Edge.glb` (Skinny 1), `HHH.glb` (Medium 1), `Chris_Jericho.glb` (Medium 2), and `Undertaker.glb` (Thick 2) on the 71-bone VPG Rig 2.0.

`build_hd_medium1_textures.py` bakes `HHH.glb`'s bare torso, arm, and thigh textures onto Medium 1 (`build-02`)'s 4× HD UV tiles in `public/assets/characters/creator/custom/bodies/medium-1-*.png` (with 16-shade skin-recolour masks) and attaches them to `build-02` in `data/creator/parts/builds.json`.

`python3 scripts/turn-limb-pictures.py` (Python 3 with numpy) corrects the extracted creator meshes in `public/assets/characters/creator/meshes/`, whose lower legs and bare forearms showed their pictures half a turn off. Run it after extracting the meshes again, then rebuild the HD parts. Running it again changes nothing.

`python3 scripts/build-hat-fits.py` (Python 3 with numpy) gives every hat of the classic Character Creator heads and faces of both sexes: it writes `public/assets/characters/creator/meshes/hats/hat-*-refit.glb` and enters them in `manifest.json`. Then rebuild their HD versions with `build_hd_creator_parts.py -- --only hats/`. Running it again changes nothing. The script's docstring describes the method.

`build_hd_creator_parts.py` writes the HD Character Editor's parts (`public/assets/characters/creator/meshes-hd/` and `hd-models.json`) from the Quaternius base male and the classic creator meshes. It calls `node --experimental-strip-types scripts/export-vpg-rig-layout.mjs` (Node 22.6 or later) for the default VPG Rig 2.0 layout; pass `-- --layout FILE.json` to use a saved copy instead. A full run replaces every HD part and removes stale ones; `--only` rebuilds the matching files and rewrites the index, and `--jobs N` shares the files between N Blender processes. See the HD Character Editor section of `docs/HANDOFF.md`.

N64 conversion defaults to input GLBs in `local/characters/conversion-jobs/` and exports to `public/assets/characters/models/`. Quaternius conversion reads `local/characters/quarternius/` and exports under `public/assets/characters/models/quarternius/`. Both use the runtime mannequin template. Hand replacement uses the runtime `aki-man.glb` donor and rewrites explicit targets unless `--out` is supplied. Existing outputs may be overwritten, as described in each script's usage text.

Blender source files are preserved under ignored `local/blender/`, including the former model-directory source at `local/blender/characters/aki-man.blend`. Keep No Mercy reference CSVs in `local/references/`, roster files in `local/roster/`, and experimental placeholder files in `local/placeholders/`. None are build inputs. Commit only the intended runtime exports and authored domain data.
