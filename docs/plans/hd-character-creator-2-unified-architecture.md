# HD Character Creator 2 — Unified Base Mesh, Pure-Slider Metrics & Modular Parts Plan

> **Status:** Phase 0 & Phase 1 complete (`f93e7dde`); Phase 1.5 pure-slider & 17-category architecture locked; ready to execute Phase 1.5 → Phase 2 (4-wrestler pilot)  
> **Unified Base Mesh:** Quaternius-derived watertight anatomy (`base_body.glb` 9,682 tris + `base_head.glb` 3,852 tris with separate 3D eyes & teeth = 13,534 tris total, 71-bone Male / 73-bone Female VPG Rig 2.0, 5 individually skinned fingers/hand, `0.0000 mm` welded neck collar)

---

## 1. Core Product Goals

1. **Original-GLB Visual Quality:** Every assembled wrestler (e.g., Jeff Hardy, Undertaker, Hornswoggle, Eve) must look solid, cleanly proportioned, and recognizable — with **zero** holes in bodies, **zero** shoulder/armpit tears, **zero** lumpy/deformed heads, and **zero** missing tops/backs of heads.
2. **Pure-Slider CAW Parity (`-100` to `+100`, `0` Centered):**
   - Both **Unified Base (Male)** and **Unified Base (Female)** sit at **`0`** on every adjustable slider metric.
   - All existing roster characters are recreated purely using the **68 slider metrics** (fit automatically against their original GLBs and tuned until exact) plus their baked hairless face textures and modular parts — so every roster superstar is 100% inspectable, editable, and reproducible by the player in Creator 2 with no hidden per-wrestler residual sculpts.
3. **Strictly ONE Roster Entry Per Character (Newest Only):**
   - Each character appears **once** (their newest version only — e.g., one Undertaker, one Jeff Hardy, one John Cena, one Triple H).
   - No `"2 ATTIRES" / "3 ATTIRES"` multi-version switcher and no whole-body `roster-outfit` overlays.
   - Older versions (2008 / 2009) are **never** kept as alternate bodies or skin textures. Only their **individual clothing items** are harvested as standalone modular items usable by *any* wrestler.
4. **True Mix-and-Match Modular Architecture:**
   - **Any face / head shape / hairstyle / bald head** works seamlessly on **any body build** with a **0.0000 mm welded neck seam** and complete round skull.
   - **Zero hair or facial hair on face/head textures:** Head hair, bangs, sideburns, buzzcuts, and facial hair are stripped from every face texture and separated into standalone layers/meshes.
   - **Tattoos separated into Tattoo layers:** Wrestler tattoos are standalone transparent PNG layers on the Unified Body UV while underlying skin stays clean and skin-tone-changeable.
   - **Clothing split cleanly into Texture Layers vs 3D Meshes (Zero Triangle-Culling Hacks):**
     - *Skin-tight garments* (trunks, tights, singlets, athletic tops/bras, shirts/tanks, arm sleeves, wrist tape, pads) → transparent **body-UV texture layers**.
     - *Bulky / sculpted 3D garments & props* (cargo pants, jorts, boots, gloves, jackets, hats, masks, hair, entrance attire, entrance props) → standalone **clothing-only 3D meshes** (zero skin meshes/textures) that conform automatically to all body/head sliders and VPG Rig 2.0 animations.

---

## 2. Editor Organization & Metrics Specification (17 Categories, 68 Pure Sliders)

All numeric sliders use **`-100` to `+100`** with **`0` in the middle** on Base Male and Base Female.

### Complete Category & Metric Tree

1. **Body** (`28` sliders)
   1. **Height** — Slider (`-100` ≈ 4'4" / Hornswoggle scale, `0` = base male/female, `+100` ≈ 7'2" / Great Khali scale)
   2. **Shape**
      1. **Muscle Definition** — Slider (texture/normal blend: `-100` soft/smooth ↔ `0` athletic base ↔ `+100` shredded/ripped)
      2. **Neck** — Height, Width, Depth (3 sliders; synced identically across body & head collar for `0.0000 mm` seam)
      3. **Chest** *(labeled **Breasts** on Female base)* — Height, Width, Depth (3 sliders; drives pectoral volume on Male and breast volume + `breast_l`/`breast_r` joints on Female)
      4. **Shoulders** — Height, Width, Depth (3 sliders)
      5. **Abdomen** — Height, Width, Depth (3 sliders; wide range so `+100` covers Big Show / Mark Henry heavyweight bellies)
      6. **Waist** — Width, Depth (2 sliders)
      7. **Arms** — Height, Width, Depth (3 sliders)
      8. **Hands** — Height, Width, Depth (3 sliders)
      9. **Legs** — Height, Width, Depth (3 sliders)
      10. **Feet** — Height, Width, Depth (3 sliders; keeps soles strictly grounded at `Z = 0`)
2. **Head** (`7` sliders)
   1. **Head Shape** — Height, Width, Depth (3 sliders)
   2. **Forehead Shape** — Size, Height, Width, Depth (4 sliders)
3. **Hair**
   1. **Hairstyle** (3D hair mesh options)
   2. **Front Hairstyle** (separate 3D bangs/fringe meshes or hairline overlays)
   3. **Color** (Color Picker)
4. **Face** (`33` sliders + options & color pickers)
   1. **Face Shape** — Size, Height, Width, Depth (4 sliders)
   2. **Eyes**
      1. **Type** (Select from options — iris/sclera styles)
      2. **Color** (Color Picker — iris-only tint)
      3. **Eyelashes** — Type (options) + Color (Color Picker)
      4. **Eyebrows** — Type (options) + Color (Color Picker) *(base head skins will be eyebrow-free with a default removable/dyeable `Natural` brow layer)*
      5. **Makeup** (Select from options — eye shadow, liner, blush overlays)
      *(Optional candidate during Phase 1.5 if pilot likeness needs it: Eyes Shape — Size, Height, Width, Y-Axis, X-Axis, Depth, Angle.)*
   3. **Nose -> Shape** — Size, Height, Width, Length, Nostril Height, Nostril Width, Depth, Angle (8 sliders)
   4. **Cheeks -> Shape** — Size, X-Axis, Y-Axis, Depth (4 sliders)
   5. **Mouth**
      1. **Shape** — Height, Thickness, Width, Depth, Upper Lip, Lower Lip, Angle (7 sliders)
      2. **Color** (Color Picker — independent lip-mask tint)
   6. **Jaw -> Shape** — Height, Width, Depth, Outline, Upper Line, Thickness (6 sliders)
   7. **Ears** — Size, Angle 1, Angle 2, Angle 3 (4 sliders)
5. **Facial Hair** — Select from options (+ color)
6. **Masks/Facepaint** — Select from options (2D facepaint layers + 3D mask meshes)
7. **Hats/Caps** — Select from options (head-bone attached 3D meshes)
8. **Lower Body Attire** — Skin-tight layers (trunks, tights) & 3D meshes (pants, shorts, skirts)
9. **Upper Body Attire** — Skin-tight layers (singlets, bras, tops) & 3D meshes (shirts, jackets, vests)
10. **Tattoo** — Select from options (multi-region transparent body/neck layers)
11. **Gloves** — Select from options
12. **Wrist Band** — Select from options
13. **Elbow Pad** — Select from options
14. **Knee Pad** — Select from options
15. **Feet** — Select from options (boots, shoes, kickpads)
16. **Entrance Attire** — Select from options (coats, robes, hoodies; toggled with Ring vs. Entrance preview)
17. **Entrance Props** — Select from options (belts, guitars, bats, chairs, staffs; bone-attached rigid meshes)

---

## 3. Technical Architecture

### 3.1 Unified Base Body & Bald Head (Phase 1 — Completed)
- **Unified Base Body** (`public/assets/characters/creator2/unified/base_body.glb`): Watertight 9,682-tri body skinned to 71-bone VPG Rig 2.0 (5-finger hands, 5-toe feet), 512×512 non-overlapping UV map, SvR 2010 Triple H–styled upright 3D-projected male skin (`base_body_skin.png`), default plain black classic short trunks (`trunks_black_classic.png`).
- **Unified Base Female** (`morphs/body/female_base.json`, `morphs/head/female_base.json`): Exact same topology with `0` flipped triangles, region-separated normal-aligned fit from `superhero-female.glb`, 73-bone female rig (`breast_l`/`breast_r`), `VPG-FEMALE-01`–styled smooth skin (`base_body_skin_female.png`, `base_head_skin_female.png`), and default dark charcoal 2-piece athletic outfit (`female_base_attire.png`).
- **Unified Base Bald Head** (`public/assets/characters/creator2/unified/base_head.glb`): Watertight round bald skull (`1,573` skin verts) + separate 3D `UnifiedEyes` & `UnifiedTeeth`, exact 30-vertex `0.0000 mm` welded neck collar, SvR 2010–styled bald male face texture (`base_head_skin.png`).

### 3.2 Pure-Slider Morph Basis & Skeleton Sync (Phase 1.5)
- **Body Basis (`morphs/sliders/body_sliders.json` + bone segment scaling):**
  - Height/length sliders move both mesh vertices and VPG Rig 2.0 bone head positions along bone axes, re-grounding feet strictly to `Z = 0` and carrying the head collar offset cleanly so `data-collar-gap-mm` remains `0.0000`.
  - Width/depth sliders use smooth anatomically isolated basis deltas (`base + femaleDelta + sum((slider_i / 100) * basis_i)`), with `Chest` swapping cleanly to `Breasts` on Female.
  - `Muscle Definition` blends body diffuse shading & normal-map strength (`soft` ↔ `base` ↔ `ripped`) in `creator2UnifiedTexture.ts`.
- **Head/Face Basis (`morphs/sliders/head_sliders.json`):**
  - 40 clean, symmetric, anatomically isolated vertex-delta basis vectors authored directly on `UnifiedHead`'s 1,573 skin vertices in Blender (plus eye/teeth follow offsets and zero collar drift), evaluating in < 1 ms at runtime.
- **Garment & Hair Auto-Conform:** All attached 3D hair, hats, masks, clothing meshes, and entrance attire deform through the exact same active body/head slider displacement field and bone layout so every garment fits every body/head extreme without clipping.

### 3.3 Automated "GLB → Pure Sliders" Fitter (`scripts/blender/fit_wrestler_sliders.py`)
- Takes any existing roster wrestler GLB (e.g., Jeff Hardy, Undertaker, Hornswoggle, Eve, Triple H), aligns it to VPG Rig 2.0, and runs bounded least-squares / coordinate optimization over all 68 slider basis vectors (`[-100 .. +100]`) to minimize 3D surface error on both body and head.
- Outputs a compact JSON preset (`roster_presets/<id>.json`) containing `sex`, all 68 slider values, colors (`skin`, `eyes`, `hair`, `mouth`, `brows`, `lashes`, `facialHair`), and equipped modular part IDs — plus side-by-side Original GLB vs. Recreated Pure-Slider renders for verification.

### 3.4 Clean Face Textures, Overlays & Modular Parts (Phase 1.5 → Phase 2)
- **Head Texture Stack (`creator2UnifiedTexture.ts`):** Base skin (eyebrow-free) → Baked wrestler face skin (`faces/<id>.png`) → Lip color mask (`mouthColor`) → Eyebrows (`type` + `color`) → Eyelashes (`type` + `color`) → Makeup → Facepaint → Hairline / Front Hairline → Facial Hair.
- **Body Texture Stack (`creator2UnifiedTexture.ts`):** Base skin (modulated by `Muscle Definition` + `skinColor`) → Tattoos (multi-region) → Skin-tight clothing layers (Lower, Upper, Gloves, Wrist Band, Elbow Pad, Knee Pad, Feet).
- **3D Meshes & Props (`manifest.json`):** Skinned meshes for Hair, Front Hairstyle, 3D Facial Hair, 3D Masks, Hats/Caps, Lower/Upper 3D Attire, Boots/Gloves/Pads, Entrance Attire, plus rigid bone-attached Entrance Props.

---

## 4. Phased Rollout & Approval Checkpoints

### Phase 0 — Baseline Reset *(Complete)*
- Reverted `cc4a81a0`, removed `"2 ATTIRES" / "3 ATTIRES"` switcher and `roster-outfit` overlays.

### Phase 1 — Unified Base Meshes & Skins *(Complete — `f93e7dde`)*
- Built `base_body.glb`, `base_head.glb`, Male & Female morphs (`0` flipped tris, `0.0000 mm` collar gap), SvR 2010 Male body/head skins + short plain black Triple H trunks, `VPG-FEMALE-01` Female body/head skins + `superhero-female.glb` 2-piece default attire.

### Phase 1.5 — 68-Slider Pure Metrics Basis, Auto-Fitter & 17-Category UI (**Checkpoint 1.5 — User Sign-Off**)
1. Author all 68 body/head/face slider basis deltas in Blender (`-100 .. +100`, `0` centered on Male & Female), verify `0` flipped triangles & `0.0000 mm` collar lock at every `-100` / `+100` extreme.
2. Build `scripts/blender/fit_wrestler_sliders.py` (automated GLB → 68-slider optimizer + side-by-side renderer).
3. Author eyebrow-free base head skins + default `Natural` eyebrow layer, `Soft` / `Ripped` muscle-definition maps, starter eye/lash/brow/makeup/lip-mask assets.
4. Upgrade runtime engine (`creator2Morph.ts`, `creator2Unified.ts`, `creator2UnifiedTexture.ts`, `manifest.json`) and refactor `HdCharacterCreator2.vue` into the full 17-category hierarchical menu with centered `-100 .. 0 .. +100` sliders, auto-framing cameras, and Ring vs. Entrance preview toggle.
5. **STOP at Checkpoint 1.5:** User tests the 17-category menu and 68 live sliders on Male & Female bases on `main`.

### Phase 2 — 4-Wrestler Pilot Recreated via Pure Sliders (**Checkpoint 2 — User Sign-Off**)
Prove the full pure-slider + modular-parts pipeline on 4 deliberately diverse stress-test wrestlers:
1. **Jeff Hardy** (2010 + harvested 2009/2008 clothing): Lean athletic slider fit, baggy cargo pants (3D), boots (3D), arm sleeves/wristbands, long 3D hair, clean hairless face, separated arm/back tattoos.
2. **Undertaker** (2010 + harvested 2009/2008 clothing): Tall heavy slider fit, sculpted pure-slider head, clean hairless face, separated goatee/mustache, separated arm/neck tattoos, long 3D hair + bald check, 2010/2009/2008 singlets/tights/boots/gloves/pads + entrance coat/hat.
3. **Hornswoggle** (2010): Extreme short stature (`Height ≈ -95`) & head-to-body slider stress test, complete round bald head, separated 3D hair, separated leprechaun hat (`Hats/Caps`), individual clothing items.
4. **Eve** (2010): Female 73-bone rig + `Breasts` & feminine slider fit, complete round bald skull, clean hairless face with zero painted bangs, separated 3D hair, makeup/lashes/brows, individual clothing items.

- **STOP at Checkpoint 2:** Side-by-side inspection (Original 2010 GLB vs. Pure-Slider Unified Recreation), bald/clean-shaven/tattoo toggles, cross-wrestler clothing swaps, and live slider editing on all 4 pilot wrestlers.

### Phase 3 — Scale-Out to Remaining 58 Wrestlers
- Batch-run `fit_wrestler_sliders.py`, face/tattoo/clothing extraction, and modular part harvesting across the remaining 58 unique characters (newest version only) + harvested 2008/2009 clothing items.
- Full verification (`npm run validate:data`, `npm run typecheck`, `npm test`, Vite bundle check with `copyPublicDir: false`, Playwright visual verification).

---

## 5. Multi-Agent Coordination Plan (Phase 1.5 → Phase 3)

> **Constraint:** Interactive Blender MCP (`port 9876`) hosts a single Blender GUI session (one owner at a time; never call `read_factory_settings` in live MCP). Headless `/opt/blender/blender -b --factory-startup` scripts run cleanly in parallel without touching the user's open Blender window.

| Phase / Workstream | Recommended Agent | Concrete Deliverables | Parallelism |
| --- | --- | --- | --- |
| **1.5A — 68-Slider Morph Basis & GLB Auto-Fitter** | **Antigravity (Coordinator)** + headless `/opt/blender/blender` + **`Sculta`** | Author `body_sliders.json` & `head_sliders.json` on exact `UnifiedBody`/`UnifiedHead` topology, verify 0 flipped tris & `0.0000 mm` collar lock at every extreme, build `scripts/blender/fit_wrestler_sliders.py`. | Parallel with 1.5B & 1.5C |
| **1.5B — Eyebrow-Free Heads, Muscle Maps & Starter Face Overlays** | **Nano Banana (`image-generator` subagents)** + Antigravity 3D projection | Eyebrow-free male/female base heads, default `Natural` + starter Eyebrow/Eyelash/Eye/Makeup layers, lip color mask, `Soft` & `Ripped` muscle-definition detail maps. | Parallel (4–6 `image-generator` calls at once) |
| **1.5C — Pure-Slider Engine, Manifest Schema & 17-Category UI** | **Claude (Orca worker)** in isolated worktree | Upgrade `creator2Morph.ts`, `creator2Unified.ts`, `creator2UnifiedTexture.ts`, `creator2Types.ts`, `manifest.json` schema; build full 17-category hierarchical menu in `HdCharacterCreator2.vue` (`-100..0..+100` sliders, auto-framing cameras, Ring vs. Entrance preview, full garment conformation). | Parallel with 1.5A & 1.5B |
| **1.5D — Independent QA, Slider Stress Tests & Visual Sheets** | **Codex (Orca worker)** + **`Sculta`** + **Playwright** | Unit tests covering all 68 sliders at `-100 / 0 / +100` on Male & Female (`0.0000 mm` collar gap, grounded feet `Z=0`, 0 NaNs/flipped normals, garment fit, GLB export round-trip) + Playwright visual contact sheets across categories and extremes. | Gates Checkpoint 1.5 |
| **2A — 4-Wrestler Pilot Asset & Slider Fitting** | **Antigravity** + headless Blender + **Nano Banana** (4 parallel subagents) | Run `fit_wrestler_sliders.py` on Jeff Hardy, Undertaker, Hornswoggle, Eve; bake 2010 faces & strip hair/facial hair via 4 parallel Nano Banana subagents; extract standalone hair, hats, clothing meshes, skin-tight layers, tattoos, and entrance attire/props. | Parallel across all 4 wrestlers |
| **2B — Pilot Presets & Catalog Wiring** | **Claude (Orca worker)** | Wire `roster_presets/<id>.json` loader (loading a roster wrestler populates all 68 sliders + modular parts), update `manifest.json` & `data/creator2/parts-catalog.json`. | Parallel with 2A assets |
| **2C — Pilot Side-by-Side QA** | **Codex (Orca worker)** + **`Sculta`** + **Playwright** | Automated side-by-side renders (Original 2010 GLB vs. Pure-Slider Unified Recreation), mesh gate (`NM=0`, `0.0000 mm` collar, zero skin in clothing), cross-wrestler clothing swaps, and all 4 repo gates. | Gates Checkpoint 2 |
| **3 — 58-Wrestler Scale-Out** | **Headless Blender batch scripts** + **Nano Banana batches** + **Claude / Codex** QA | Reproducible batch runs of `fit_wrestler_sliders.py`, Cycles baking, Nano Banana face cleanup, and automated Sculta/Playwright regression sweeps across all 58 wrestlers. | Batched parallel workers |
