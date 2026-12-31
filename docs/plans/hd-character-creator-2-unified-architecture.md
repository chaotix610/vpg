# HD Character Creator 2 — Unified Base Mesh, Pure-Slider Metrics & Modular Parts Plan

> **Status:** Phase 0, Phase 1 (`f93e7dde`), Phase 1.5 (75-slider pure metrics engine & 17-category UI), Phase 2 (4-wrestler pilot baseline), back-of-head/neck texture polish (`647ee307`), Undertaker exact head morph prototype (`3b275c40`), and **Phase 2.5 — Step 1 (`base_head.glb` high-density topology upgrade, Option A)** complete. **Next up: Phase 2.5 — Step 2 (10-character exact head/face fits & proportion locking) → 47-slider & 28-slider calibration.**  
> **Unified Base Mesh:** Quaternius-derived watertight anatomy (`base_body.glb` 9,682 tris + `base_head.glb` 3,843 post-export skin verts / 3,656 welded, 7,174 total skin tris / 5,600 Island 0 face tris + separate 3D `UnifiedEyes` 420 verts & `UnifiedTeeth` 104 verts, open loops `[30, 32, 32, 48]`, `0` inverted normals; 71-bone Male / 73-bone Female VPG Rig 2.0, 5 individually skinned fingers/hand, `0.0000 mm` welded neck collar)

---

## 1. Core Product Goals

1. **Original-GLB Visual Quality:** Every assembled wrestler (e.g., Jeff Hardy, Undertaker, Hornswoggle, Eve) must look solid, cleanly proportioned, and recognizable — with **zero** holes in bodies, **zero** shoulder/armpit tears, **zero** lumpy/deformed heads, and **zero** missing tops/backs of heads.
2. **Pure-Slider CAW Parity (`-100` to `+100`, `0` Centered):**
   - Both **Unified Base (Male)** and **Unified Base (Female)** sit at **`0`** on every adjustable slider metric.
   - All existing roster characters are recreated purely using the **75 slider metrics** (fit automatically against their original GLBs and tuned until exact) plus their baked hairless face textures and modular parts — so every roster superstar is 100% inspectable, editable, and reproducible by the player in Creator 2 with no hidden per-wrestler residual sculpts.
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

## 2. Editor Organization & Metrics Specification (17 Categories, 75 Pure Sliders)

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
4. **Face** (`40` sliders + options & color pickers)
   1. **Face Shape** — Size, Height, Width, Depth (4 sliders)
   2. **Eyes**
      1. **Shape** — Size, Height, Width, Y-Axis, X-Axis, Depth, Angle (7 sliders; moves eyelids & 3D eyeballs in lockstep)
      2. **Type** (Select from options — iris/sclera styles)
      3. **Color** (Color Picker — iris-only tint)
      4. **Eyelashes** — Type (options) + Color (Color Picker)
      5. **Eyebrows** — Type (options) + Color (Color Picker) *(base head skins are eyebrow-free with a default removable/dyeable `Natural` brow layer)*
      6. **Makeup** (Select from options — eye shadow, liner, blush overlays)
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
- **Unified Base Bald Head** (`public/assets/characters/creator2/unified/base_head.glb`): Watertight round bald skull (`3,843` post-export skin verts / `3,656` welded, `7,174` total skin tris / `5,600` Island 0 face tris, `[30, 32, 32, 48]` open loops) + separate 3D `UnifiedEyes` (`420` verts) & `UnifiedTeeth` (`104` verts), exact 30-vertex (`31` post-export index pairs) `0.0000 mm` welded neck collar, SvR 2010–styled bald male face texture (`base_head_skin.png`).

### 3.2 Pure-Slider Morph Basis & Skeleton Sync (Phase 1.5)
- **Body Basis (`morphs/sliders/body_sliders.json` + bone segment scaling):**
  - Height/length sliders move both mesh vertices and VPG Rig 2.0 bone head positions along bone axes, re-grounding feet strictly to `Z = 0` and carrying the head collar offset cleanly so `data-collar-gap-mm` remains `0.0000`.
  - Width/depth sliders use smooth anatomically isolated basis deltas (`base + femaleDelta + sum((slider_i / 100) * basis_i)`), with `Chest` swapping cleanly to `Breasts` on Female.
  - `Muscle Definition` blends body diffuse shading & normal-map strength (`soft` ↔ `base` ↔ `ripped`) in `creator2UnifiedTexture.ts`.
- **Head/Face Basis (`morphs/sliders/head_sliders.json`):**
  - 47 clean, symmetric, anatomically isolated vertex-delta basis vectors authored directly on `UnifiedHead`'s `3,843` post-export skin vertices (with smooth midline fades on `w_eye`, `w_chk`, `w_gonial`, and `w_upper_jaw`, eye/teeth follow offsets, `0` flipped tris, and zero collar drift), evaluating in < 1 ms at runtime.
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

### Phase 1.5 — 75-Slider Pure Metrics Basis, Auto-Fitter & 17-Category UI *(Baseline Complete)*
1. Authored all 75 body/head/face slider basis deltas in Blender (`-100 .. +100`, `0` centered on Male & Female), verified `0` flipped triangles & `0.0000 mm` collar lock at extremes.
2. Built `scripts/blender/fit_wrestler_sliders.py` (automated GLB → slider optimizer).
3. Authored eyebrow-free base head skins + default `Natural` eyebrow layer, `Soft` / `Ripped` muscle-definition maps, starter eye/lash/brow/makeup/lip-mask assets, and polished Male/Female back-of-head & neck textures (`647ee307`).
4. Upgraded runtime engine (`creator2Morph.ts`, `creator2Unified.ts`, `creator2UnifiedTexture.ts`, `manifest.json`) and refactored `HdCharacterCreator2.vue` into the full 17-category hierarchical menu with centered `-100 .. 0 .. +100` sliders, auto-framing cameras, and Ring vs. Entrance preview toggle.

### Phase 2 — 4-Wrestler Pilot Baseline *(Baseline Complete)*
Proved the unified pipeline end-to-end on 4 diverse pilot wrestlers (`2010_Jeff`, `2010_Taker`, `2010_Hornswoggle`, `2010_Eve`) with `0.0000 mm` collar gap, `0.0000 mm` ground offset, modular swaps, and harvested 2008/2009 garments.

Visual Clay/Wireframe inspection against `Undertaker-highpoly.glb` revealed a concrete polygon-density bottleneck in `base_head.glb` that prevents Shrinkwrap and current head/face sliders from matching SvR high-poly facial anatomy closely enough:
- Current `base_head.glb` total: `1,458` welded verts / `2,884` tris (`1,573` raw UV-split verts). Removing the neck (`242` verts / `406` tris) leaves `1,264` verts / `2,478` tris — of which `392` tris are the top/back cranium and **`208` tris** are hidden closed interior cavities (`70` eye sockets + `138` mouth cavity).
- **Apples-to-apples visible face shell:** `base_head.glb` has **`1,050` verts / `1,882` tris** (`2.45 tris/cm²`) vs. `Undertaker-highpoly.glb` **`2,055` verts / `3,952` tris** (`3.45 tris/cm²`, **2.10×** tris) and `jeff-hardy-highpoly.glb` **`2,990` verts / `4,288` tris**.
- **Where the density gap lives:** Eyes/Eyelids (**4.01×**: `232` vs `930` tris), Mouth/Lips (**2.97×**: `256` vs `760` tris), Brow/Forehead (**2.63×**: `226` vs `595` tris), Nose/Nostrils (`1.53×`: `468` vs `714` tris), Cheeks/Jaw/Chin (`1.56×`: `508` vs `794` tris).

---

### Phase 2.5 — High-Density Topology Upgrade & 10-Character Slider Calibration (**Active Plan — Step 2 Next**)

Before scaling out to the full roster, upgrade base topology where needed and calibrate the facial and body sliders against **10 exact 1:1 Clay/Wireframe ground-truth character fits**.

#### Step 1 — Upgrade `base_head.glb` Topology *(Complete — Option A Locked)*
Upgraded via idempotent headless Blender script `scripts/blender/upgrade_base_head_topology.py` (with `build_creator2_slider_basis.py --head-only`):
1. **Clean open loops + preserved lip-tuck:** Deleted the `102` deep hidden cavity tris (`70` deep mouth-cavity `m_r0` + `32` eye-socket back-cap fan `eye_r0`) while keeping the `48`-tri (`24`-quad) inward lip-tuck ring so closed lips stay smooth and completely hide `UnifiedTeeth`. Resulting open loops: `[30, 32, 32, 48]`.
2. **High-density quad-dominant face (1-level curvature-aware Hermite/Coons subdivision):** Upgraded `UnifiedHead` to **`3,843` post-export skin verts (`3,656` welded), `7,174` total skin tris (`5,600` Island 0 face tris + `192` inner-lip-tuck tris)** — zone tris: `brow_forehead: 546`, `cheeks_jaw_chin: 1,080`, `cranium_back_top: 1,168`, `ears: 170`, `eyes: 1,208`, `mouth: 1,146`, `neck: 304`, `nose: 1,552`. Cleared stale imported custom split normals (`0` inverted vertex normals, `min_dot = 0.1044`) and enforced `0.00000 mm` bilateral X-symmetry.
3. **Preserved 512×512 UV layout:** All existing face skins, brows, lashes, makeup, facial hair, hairlines, lip masks, and neck tattoos align cleanly with zero rebaking.
4. **Neck handling — Option A (Locked):** Runtime neck column and `31` `neckCollar.headVertexIndices` (`0.000000 mm` Male and JSON-rounded Female collar gap) remain intact. Detach neck *strictly inside Blender* during Shrinkwrap/sculpting in Step 2, then re-weld to the collar ring on export.
5. **Morph & slider transfer verified:** Transferred `morphs/head/female_base.json` (`3,843` verts, `0` flipped tris), `morphs/head/undertaker_exact.json` (`4,367` verts, `0` flipped tris), and rebuilt all `47` head/face sliders (`morphs/sliders/head_sliders.json/.bin`, `0` flipped tris with smooth midline fades on `w_eye`, `w_chk`, `w_gonial`, `w_upper_jaw`). Visually verified clean in Clay Lit, Wireframe, and Lit views (`male`, `female`, `2010_Taker`, `2010_Jeff`).

#### Step 2 — 10-Character Exact Head/Face Fits & Proportion Locking *(Start Here Next Session — 3 + 7 Tiered Workflow)*
Build exact 1:1 Clay & Wireframe ground-truth head fits (plus head-to-body proportion locks) across **10 geometrically diverse characters (7 Male + 3 Female)** using `scripts/blender/sculpt_exact_head_blender.py`, exporting each character's exact vertex-delta dataset from the upgraded `base_head.glb`:
- **First 3 Anchors (high-touch — harden the Blender pipeline across extremes):**
  1. **Undertaker** (`Undertaker-highpoly.glb` — in repo): Exact Clay & Wireframe face/head match + lock head-to-body proportions against `Undertaker-highpoly.glb`.
  2. **Jeff Hardy** (`jeff-hardy-highpoly.glb` — in repo): Exact Clay & Wireframe face/head match + lock head-to-body proportions against `jeff-hardy-highpoly.glb`.
  3. **3rd Extreme Contrast Anchor** (first Female or extreme shape such as Hornswoggle / Big Show / Great Khali): Stress-test landmark detection, open eye/mouth loops, Shrinkwrap, and untangling across radically different skull proportions.
- **Remaining 7 Calibration Characters (semi-automated batch + targeted tweaks):**
  - Run the tuned Blender pipeline across the remaining 7 high-poly targets, inspect Clay/Wireframe side-by-sides, and hand-tweak only unusual features.
  - **Target 10-character geometric spread:**
    - *Males (7):* (1) Undertaker (tall/long/heavy brow), (2) Jeff Hardy (lean/narrower midface), (3) Short/wide extreme (e.g. Hornswoggle), (4) Super-heavyweight/round (e.g. Big Show / Mark Henry / Umaga), (5) Extreme brow/jaw/height (e.g. Great Khali / Triple H), (6) Older/weathered/gaunt (e.g. Vince McMahon / Ric Flair / Shawn Michaels), (7) Broader nose/fuller lips (e.g. MVP / Shelton Benjamin / R-Truth / Batista).
    - *Females (3):* (8) Standard/glamorous female (e.g. Eve Torres / Kelly Kelly), (9) Athletic/stronger-jawed female (e.g. Beth Phoenix / Victoria), (10) Distinct eye/cheek/nose female (e.g. Mickie James / Melina / Gail Kim).
- **Per-character quality bar:** Exact Clay & Wireframe silhouette match, `0` flipped tris, `0.0000 mm` collar weld, and verified head-to-body proportion match against the reference GLB.
- **Step 2 Part A Status (COMPLETE — uncommitted for review):**
  - Pipeline hardened in `scripts/blender/fit_exact_head_morph.py` and `scripts/blender/sculpt_exact_head_blender.py` (`phi(r) = -r` SPD TPS, regex `Ha` teeth picker, `hop 3` socket-tunnel rim extraction, closed-mouth internal pocket stripping `dz=0.012 / nz=0.05` + clamped lip-slit curve tracing, ordered ring pairing, topological upper/lower `mouth_r2` split, pure-NumPy sparse-CG `(D - A)` progressive Laplacian conforming in `~0.95s`, Option-A neck detach/re-weld).
  - **Anchor #1 — Undertaker (`2010_Taker`):** `morphs/head/undertaker_exact.json` (`4,367` verts, `0` flipped tris, `dy=0.0` sealed lips, `head_h_shift*1.0`, `mean=0.182 mm`, `median=0.044 mm`, `p95=0.961 mm`, `max=4.171 mm`); body locked to `1.9256 m`, `245.8 mm` head, `7.84` heads tall, `481.0 mm` shoulders (`482.4 mm` ref), `0.322` head/shoulder ratio, `49.7 mm` front neck, `0.0000 mm` collar gap.
  - **Anchor #2 — Jeff Hardy (`2010_Jeff`):** `morphs/head/jeff_hardy_exact.json` (`4,367` verts, `0` flipped tris, `dy=0.0` sealed lips, `head_h_shift*1.0`, `mean=0.380 mm`, `median=0.320 mm`, `p95=0.938 mm`, `max=2.981 mm`), registered in `manifest.json` with legacy head/face sliders removed; body locked to `1.8805 m` (`1.8808 m` ref), `255.7 mm` head, `7.35` heads tall, `408.6 mm` shoulders, `0.409` head/shoulder ratio, `50.8 mm` front neck, `0.0000 mm` collar gap.
  - **High-Poly Visual Parity Pass (Undertaker & Jeff Hardy):** Upgraded `eyes/eye_realistic.png` + `textures/base_eyes.png` (`scripts/blender/upgrade_realistic_eyes.py`, 3D-UV-mapped upper-eyelid AO shadow, ratio `0.69`), multi-view `1024×1024` orthographic Emission head projection (`scripts/blender/project_highpoly_heads.py` — zero wrap smudges or socket-tunnel artifacts), clean modular separation (`scripts/blender/finalize_highpoly_textures.py` — textured stubble, ear-excluded hairlines with dark front roots for Jeff, softened `undertaker_arms.png`, closed singlet-to-tights waist), and 4×-upscaled `NM=0` high-poly 3D hair & gear (`scripts/blender/build_highpoly_hair_and_gear.py` — `undertaker_hair.glb` `1,568t` `MASK 0.30`, `jeff_hardy_hair.glb` `736t` `MASK 0.35`, `undertaker_boots_2010.glb` `1,056t`, `jeff_hardy_pants_2010.glb` `3,200t`, `jeff_hardy_boots_2010.glb` `704t`).
  - Height order preserved: `Hornswoggle (1.2083 m) < Eve (1.8701 m) < Jeff (1.8805 m) < Undertaker (1.9256 m)`.
  - Verified across 10 headless Blender 3-up renders, 10 live Creator 2 Playwright parity screenshots (`0.0000 mm` collar, `0.0000 mm` ground, 0 console errors), `validate:data`, `typecheck`, `157/157` creator2 unit tests, Playwright preset checks, and Vite bundle check (`copyPublicDir: false`).
  - **Pending Part B:** Supply/confirm high-poly GLB(s) (or Asset Furnace assets) for **Anchor #3** and **Characters 4–10**.

#### Step 3 — Facial & Head Slider Calibration (`47` Sliders: `7` Head + `40` Face)
1. Author/refine clean, symmetric, anatomically isolated semantic slider basis vectors on the upgraded `base_head.glb` topology.
2. Calibrate slider region masks, displacement directions, and `-100 .. +100` travel ranges against the 10 exact head vertex-delta datasets using a **train/holdout split (7–8 training characters, 2–3 held-out test characters)** by minimizing 3D Clay residuals (`ΔV_exact − ΔV_sliders`).
3. Verify in Clay view that pure sliders reconstruct both the training characters and the 2–3 unseen held-out characters accurately (retiring temporary per-wrestler `headMorph` prototypes like `undertaker_exact` once pure sliders match).

#### Step 4 — Repeat Pipeline for Bodies (`base_body.glb` & `28` Body Sliders)
1. Run the same zone-by-zone polygon-density audit on `base_body.glb` vs. the high-poly reference bodies (upgrade topology if any anatomical region is under-resolved, preserving body UVs and `0.0000 mm` collar weld).
2. Generate exact 1:1 Clay/Wireframe body fits across the **same 10 calibration characters**.
3. Calibrate all 28 body sliders (Height, Neck, Chest/Breasts, Shoulders, Abdomen, Waist, Arms, Hands, Legs, Feet) with train/holdout validation until pure sliders reproduce all 10 full-body silhouettes cleanly.
4. **STOP at Checkpoint 2.5:** User verifies pure-slider Clay & Textured parity across the 10 calibration characters (heads + bodies + head-to-body proportions) before full-roster scale-out.

### Phase 3 — Scale-Out to Remaining Wrestlers
- Batch-run the calibrated `fit_wrestler_sliders.py`, face/tattoo/clothing extraction, and modular part harvesting across the remaining unique characters (newest version only) + harvested 2008/2009 clothing items.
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
