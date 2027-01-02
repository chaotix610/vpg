# HD Character Creator 2 — Unified Base Mesh, Pure-Slider Metrics & Modular Parts Plan

> **Status** — Creator 2 offers 13 dressed presets and 15 neutral calibration pairs. All ten [high-poly targets](#high-poly-targets) have fitted head and body morphs and an editable slider reconstruction. Five provisional roster fits remain. The published slider profiles stay frozen for existing saves.
>
> **Next** — [Phase 3A, customizable attire](#phase-3a--customizable-attire-in-progress). Save steps S1, S2 and S3 (Save to Game) are built. The 2048 body canvas and garment records come next, then Tights. **Taking over? Go to [Start here](#start-here).**
>
> **Unified Base Mesh:** Quaternius-derived watertight anatomy (`base_body.glb` 9,682 tris + `base_head.glb` 3,843 post-export skin verts / 3,656 welded, 7,174 total skin tris / 5,600 Island 0 face tris + separate 3D `UnifiedEyes` 420 verts & `UnifiedTeeth` 104 verts, open loops `[30, 32, 32, 48]`, `0` inverted normals; 71-bone Male / 73-bone Female VPG Rig 2.0, 5 individually skinned fingers/hand, `0.0000 mm` welded neck collar)

---

## 1. Core Product Goals

1. **Original-GLB Visual Quality:** Every assembled wrestler (e.g., Jeff Hardy, Undertaker, Eve) must look solid, cleanly proportioned, and recognizable — with **zero** holes in bodies, **zero** shoulder/armpit tears, **zero** lumpy/deformed heads, and **zero** missing tops/backs of heads.
2. **Pure-Slider CAW Parity (`-100` to `+100`, `0` Centered):**
   - Both **Unified Base (Male)** and **Unified Base (Female)** sit at **`0`** on every adjustable slider metric.
   - The final roster should be reproducible purely using the **75 slider metrics** (fit automatically against their original GLBs and tuned until exact) plus their baked hairless face textures and modular parts — so every roster superstar is 100% inspectable, editable, and reproducible by the player in Creator 2 with no hidden per-wrestler residual sculpts.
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
   1. **Height** — Slider (`-100` ≈ 4'4", `0` = base male/female, `+100` ≈ 7'2" / Great Khali scale)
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
8. **Lower Body Attire** — Skin-tight layers (trunks, tights) & 3D meshes (pants, shorts, skirts). *Planned:* customizable **Tights** (length, colour, graphics; Phase 3A)
9. **Upper Body Attire** — Skin-tight layers (singlets, bras, tops) & 3D meshes (shirts, jackets, vests). *Planned:* customizable tops and shirts (Phase 3A)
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

### 3.3 Planned Automated "GLB → Pure Sliders" Fitter (`scripts/blender/fit_wrestler_sliders.py`)
- Takes any existing roster wrestler GLB (e.g., Jeff Hardy, Undertaker, Eve, Triple H), aligns it to VPG Rig 2.0, and runs bounded least-squares / coordinate optimization over the 74 geometric slider channels (`[-100 .. +100]`) to minimize 3D surface error on both body and head.
- Outputs a compact JSON preset (`roster_presets/<id>.json`) containing `sex`, all 75 slider values, colors (`skin`, `eyes`, `hair`, `mouth`, `brows`, `lashes`, `facialHair`), and equipped modular part IDs — plus side-by-side Original GLB vs. Recreated Pure-Slider renders for verification.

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

### Phase 2 — Original Pilot Baseline *(Baseline Complete)*
The three remaining Phase 2 pilots (`2010_Jeff`, `2010_Taker`, `2010_Eve`) exercise the unified pipeline with `0.0000 mm` collar gap, `0.0000 mm` ground offset, modular swaps, and harvested 2008/2009 garments.

Visual Clay/Wireframe inspection against `Undertaker-highpoly.glb` revealed a concrete polygon-density bottleneck in `base_head.glb` that prevents Shrinkwrap and current head/face sliders from matching SvR high-poly facial anatomy closely enough:
- Before the Phase 2.5 upgrade, `base_head.glb` had `1,458` welded verts / `2,884` tris (`1,573` raw UV-split verts). Removing the neck (`242` verts / `406` tris) leaves `1,264` verts / `2,478` tris — of which `392` tris are the top/back cranium and **`208` tris** are hidden closed interior cavities (`70` eye sockets + `138` mouth cavity).
- **Apples-to-apples visible face shell:** `base_head.glb` has **`1,050` verts / `1,882` tris** (`2.45 tris/cm²`) vs. `Undertaker-highpoly.glb` **`2,055` verts / `3,952` tris** (`3.45 tris/cm²`, **2.10×** tris) and `jeff-hardy-highpoly.glb` **`2,990` verts / `4,288` tris**.
- **Where the density gap lives:** Eyes/Eyelids (**4.01×**: `232` vs `930` tris), Mouth/Lips (**2.97×**: `256` vs `760` tris), Brow/Forehead (**2.63×**: `226` vs `595` tris), Nose/Nostrils (`1.53×`: `468` vs `714` tris), Cheeks/Jaw/Chin (`1.56×`: `508` vs `794` tris).

---

### Phase 2.5 — High-density topology and slider calibration

Before scaling out to the full roster, upgrade base topology where needed and calibrate the facial and body sliders against **10 exact 1:1 Clay/Wireframe ground-truth character fits**.

#### Step 1 — Upgrade `base_head.glb` Topology *(Complete — Option A Locked)*
Upgraded via idempotent headless Blender script `scripts/blender/upgrade_base_head_topology.py` (with `build_creator2_slider_basis.py --head-only`):
1. **Clean open loops + preserved lip-tuck:** Deleted the `102` deep hidden cavity tris (`70` deep mouth-cavity `m_r0` + `32` eye-socket back-cap fan `eye_r0`) while keeping the `48`-tri (`24`-quad) inward lip-tuck ring so closed lips stay smooth and completely hide `UnifiedTeeth`. Resulting open loops: `[30, 32, 32, 48]`.
2. **High-density quad-dominant face (1-level curvature-aware Hermite/Coons subdivision):** Upgraded `UnifiedHead` to **`3,843` post-export skin verts (`3,656` welded), `7,174` total skin tris (`5,600` Island 0 face tris + `192` inner-lip-tuck tris)** — zone tris: `brow_forehead: 546`, `cheeks_jaw_chin: 1,080`, `cranium_back_top: 1,168`, `ears: 170`, `eyes: 1,208`, `mouth: 1,146`, `neck: 304`, `nose: 1,552`. Cleared stale imported custom split normals (`0` inverted vertex normals, `min_dot = 0.1044`) and enforced `0.00000 mm` bilateral X-symmetry.
3. **Preserved 512×512 UV layout:** All existing face skins, brows, lashes, makeup, facial hair, hairlines, lip masks, and neck tattoos align cleanly with zero rebaking.
4. **Neck handling — Option A (Locked):** Runtime neck column and `31` `neckCollar.headVertexIndices` (`0.000000 mm` Male and JSON-rounded Female collar gap) remain intact. Detach neck *strictly inside Blender* during Shrinkwrap/sculpting in Step 2, then re-weld to the collar ring on export.
5. **Morph & slider transfer verified:** Transferred `morphs/head/female_base.json` (`3,843` verts, `0` flipped tris), `morphs/head/undertaker_exact.json` (`4,367` verts, `0` flipped tris), and rebuilt all `47` head/face sliders (`morphs/sliders/head_sliders.json/.bin`, `0` flipped tris with smooth midline fades on `w_eye`, `w_chk`, `w_gonial`, `w_upper_jaw`). Visually verified clean in Clay Lit, Wireframe, and Lit views (`male`, `female`, `2010_Taker`, `2010_Jeff`).

#### Step 2 — Head and body fits

##### High-poly targets

Each `*-highpoly.glb` in `public/assets/characters/models/` supplies one exact reference on the shared topology. The [registry](../../scripts/blender/creator2_highpoly_targets.py) names the source nodes used for each fit. Adding an unmapped file or losing a registered source fails the rebuild. Keep old morph IDs installed for saves. A new fit replaces the active calibration pair for the same roster ID.

Open `?preset=2010_HHH&fit=reference&view=texlit` and change `reference` to `sliders` to compare the dressed versions. This replaces all geometric controls at once and preserves Muscle Definition, complexion, face, hair and attire. Omit `fit` to load the ordinary preset. For bare geometry use `?calibration=2010_HHH&view=claylit` and switch between **Reference** and **Sliders Only**.

The two **surface** columns give mean distances in millimetres from selected fitted vertices to the source surface. The **Refined** and **Highpoly** columns give mean distances (`head / face / body` in mm) between corresponding skin vertices on the slider reconstruction and the fitted reference after a common depth alignment. The vertex sets and distance measures differ. The word *exact* identifies the reference morph pair. A common topology cannot reproduce every source triangle.

| Wrestler | ID | Source | Face surface | Body surface | Refined head / face / body | Highpoly head / face / body |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| Undertaker | `2010_Taker` | `Undertaker-highpoly.glb` | 0.141 | 0.814 | 2.34 / 1.44 / 6.52 | 1.35 / 0.63 / 3.10 |
| Jeff Hardy | `2010_Jeff` | `jeff-hardy-highpoly.glb` | 0.412 | 0.561 | 2.33 / 1.25 / 5.03 | 1.55 / 0.79 / 2.61 |
| Edge | `2010_Edge` | `edge-highpoly.glb` | 1.268 | 6.588 | 3.73 / 2.65 / 6.86 | 3.11 / 2.19 / 5.13 |
| Triple H | `2010_HHH` | `hhh-highpoly.glb` | 0.088 | 12.118 | 3.69 / 2.81 / 7.76 | 1.43 / 0.87 / 2.96 |
| Stephanie McMahon | `2010_Stephanie` | `stephanie-mcmahon-highpoly.glb` | 0.986 | 1.645 | 4.61 / 3.07 / 9.39 | 1.77 / 0.84 / 1.60 |
| Chris Jericho | `2010_Jericho` | `chris-jericho-highpoly.glb` | 1.038 | 0.933 | 3.98 / 2.19 / 7.03 | 1.70 / 0.77 / 2.54 |
| Christian | `2010_Christian` | `christian-highpoly.glb` | 0.669 | 3.679 | 5.20 / 3.77 / 7.85 | 1.94 / 1.08 / 3.47 |
| Matt Hardy | `2010_Matt` | `matt-hardy-highpoly.glb` | 0.054 | 0.479 | 4.18 / 2.56 / 5.80 | 3.44 / 2.48 / 3.79 |
| JBL | `2009_JBL` | `jbl-highpoly.glb` | 0.133 | 7.098 | 4.47 / 3.06 / 7.88 | 1.73 / 0.90 / 2.71 |
| Goldberg | `goldberg` | `goldberg-highpoly.glb` | 0.622 | 6.712 | 5.00 / 2.82 / 14.52 | 1.65 / 0.83 / 2.57 |

All ten pairs have zero inverted triangles and 0.0000 mm collar and floor gaps. The [individual reports](../../scripts/blender/exact_head_fits/) distinguish measured eyelid rims from fitted ones on painted sockets. Exact fitting now includes real skull-cap meshes (`HHH_head_Top`, `Christian_head_Material1`, `Matt_Hardy_head_Top`, `JBL_atama2`, `Chris_Jericho_head_hair_back`) with stitched face/scalp seams and upper-forehead smoothing on JBL, drops the ear-wide upper-head dome ellipsoid on newer targets, rejects boundary edges and per-side pad gaps, fixes Christian’s interior-mouth `subnasale`, and applies `fit_lip_surface()` only on open-mouth or deep-mouth-pocket targets (`edge`, `chris_jericho`, `stephanie_mcmahon`). The body scores include gaps under pads, which explains Triple H’s 12.118 mm mean (samples outside pad bounds average 1.906 mm; JBL 1.046 mm, Goldberg 1.340 mm, Christian 1.419 mm, Edge 1.791 mm, Chris Jericho 0.559 mm). Stephanie’s source wears a suit, so its torso measurements include fabric. Some high-poly meshes subdivide the existing roster geometry and retain its missing surfaces.

Run the following commands from the repository root with the shipped controls frozen. The first two anchors have [separate texture and gear commands](#rebuilding-the-first-two-anchors).

```bash
export OPENBLAS_NUM_THREADS=1
blender_script() {
  /opt/blender/blender -b --factory-startup --python-exit-code 1 -P "scripts/blender/$1.py" -- "${@:2}"
}
blender_script sculpt_exact_body_and_head_blender
python3 scripts/blender/calibrate_creator2_sliders.py
blender_script build_creator2_phase3
blender_script build_goldberg
blender_script audit_creator2_body
python3 scripts/blender/calibrate_creator2_sliders.py --check
```

The joint solver accepts `--only triple_h,edge` after the script name in the helper above. The wardrobe builder takes roster IDs such as `--only 2010_HHH,2010_Edge`. The [slider report](../../scripts/blender/slider_calibration.json) covers all 15 targets. All 15 calibration reconstructions and all 9 Phase 3 dressed presets now use the `"highpoly"` slider profile (`manifest.highpolySliders`, `morphs/sliders/{body,head}_highpoly.{json,bin}`), which holds out Edge, Matt Hardy and Shawn Michaels (`HIGHPOLY_HOLDOUT`, 3 holdout, 12 training) while keeping the four legacy profiles (`sliders`, `calibratedSliders`, `refinedSliders`, `proportionSliders`) frozen. The earlier refined benchmark held out Edge, Shawn Michaels, Kelly Kelly, Chris Jericho, Christian, Matt Hardy, JBL and Goldberg (7 production holdouts).

The `"highpoly"` reconstruction beats `"refined"` on all ten high-poly targets and all training targets (with `0.013 mm` smoothing margin on the low-poly `2010_Shawn` roster holdout) with `0` flips across all 296 endpoints and all 15 reconstructions (`0.0000 mm` collar gap and ground offset), using topological metric-uniform Gaussian smoothing (`spatial_smooth`), midline width damping, and nostril-base total-field smoothing so `Sliders Clay` renders cleanly under the nose and philtrum. Across all 15 targets, mean error drops from `3.19 → 1.65 mm` on heads, `2.07 → 0.96 mm` on faces, and `7.06 → 2.86 mm` on bodies (3-target holdout: `3.08 → 2.63 mm` head, `2.06 → 1.83 mm` face, `5.89 → 4.52 mm` body). See [Phase 3B](#phase-3b--sliders-and-pins-that-reach-high-poly-likeness-planned) for the remaining control work.

##### Original ten-character brief

Build exact 1:1 Clay & Wireframe ground-truth head fits (plus head-to-body proportion locks) across **10 geometrically diverse characters (7 Male + 3 Female)** using `scripts/blender/sculpt_exact_body_and_head_blender.py`, exporting each character's exact vertex-delta dataset from the upgraded `base_head.glb`:
- **First 3 Anchors (high-touch — harden the Blender pipeline across extremes):**
  1. **Undertaker** (`Undertaker-highpoly.glb` — in repo): Exact Clay & Wireframe face/head match + lock head-to-body proportions against `Undertaker-highpoly.glb`.
  2. **Jeff Hardy** (`jeff-hardy-highpoly.glb` — in repo): Exact Clay & Wireframe face/head match + lock head-to-body proportions against `jeff-hardy-highpoly.glb`.
  3. **3rd Extreme Contrast Anchor** (first Female or extreme shape such as Big Show / Great Khali): Stress-test landmark detection, open eye/mouth loops, Shrinkwrap, and untangling across radically different skull proportions.
- **Remaining 7 Calibration Characters (semi-automated batch + targeted tweaks):**
  - Run the tuned Blender pipeline across the remaining 7 high-poly targets, inspect Clay/Wireframe side-by-sides, and hand-tweak only unusual features.
  - **Target 10-character geometric spread:**
    - *Males (7):* (1) Undertaker (tall/long/heavy brow), (2) Jeff Hardy (lean/narrower midface), (3) Lean frame with pronounced jaw (Edge), (4) Super-heavyweight/round (e.g. Big Show / Mark Henry / Umaga), (5) Extreme brow/jaw/height (e.g. Great Khali / Triple H), (6) Older/weathered/gaunt (e.g. Vince McMahon / Ric Flair / Shawn Michaels), (7) Broader nose/fuller lips (e.g. MVP / Shelton Benjamin / R-Truth / Batista).
    - *Females (3):* (8) Standard/glamorous female (e.g. Eve Torres / Kelly Kelly), (9) Athletic/stronger-jawed female (e.g. Beth Phoenix / Victoria), (10) Distinct eye/cheek/nose female (e.g. Mickie James / Melina / Gail Kim).
- **Per-character quality bar:** Exact Clay & Wireframe silhouette match, `0` flipped tris, `0.0000 mm` collar weld, and verified head-to-body proportion match against the reference GLB.

##### Part A results

The first two pilots use paired body and head morphs while the slider calibration dataset is being assembled. Commit `81719242` introduced the joint solve. The subsequent visual pass lowered the upper lids, seated the eyeballs behind them and refined the brows and hairlines. The numbers below describe those polished fits.

| Preset | Morph ID for both parts | Fitted crown | Head height, fitted / reference | Face mean / p95 | Body and neck mean / p95 |
| --- | --- | ---: | ---: | ---: | ---: |
| Undertaker · `2010_Taker` | `undertaker_exact` | 1.88735 m | 254.8 / 257.2 mm | 0.141 / 0.757 mm | 0.814 / 1.854 mm |
| Jeff Hardy · `2010_Jeff` | `jeff_hardy_exact` | 1.87523 m | 264.4 / 275.3 mm | 0.412 / 1.030 mm | 0.561 / 1.478 mm |

- The solver joins 8,483 physical vertices, including 30 shared collar points, before splitting them back into GLB order. The body morph includes joint offsets from the reference rig with torso, neck and arm cross-section corrections. The head includes the matching neck and head offsets, eyes and teeth. The preset keeps Muscle Definition and clears the previous proportion sliders.
- Both fits have zero flipped triangles in the body and head, a 0.0000 mm collar gap and a 0.0000 mm ground offset. These checks measure mesh integrity. The distance columns measure selected samples against the reference surfaces. Undertaker's largest body deviation is 47.241 mm near the armpit. Jeff's loose trousers receive a weak fit constraint and have a separate mean distance of 20.764 mm.
- The source meshes omit parts of the scalp and obscure anatomy under clothing. The solver extends a rounded cap beneath the hair, mirrors the bare arm under Undertaker's elbow pad and preserves the base hands and feet beneath gloves and boots. Tight clothing provides a proxy surface for the torso.
- In `scripts/blender/exact_head_fits/*_head_delta_analysis.json`, `eyelids` measures the distance to the adjusted lid targets (means 0.070 and 0.051 mm). `eyelidsFromScan` measures the distance to the original rims (0.770 and 1.533 mm). The additional hooding increased the face means from 0.106 and 0.352 mm. Keep that distinction when calibrating sliders.
- The removable gear includes Jeff's front hair, necklace and earrings, plus Undertaker's fingerless gloves, left elbow pad and fitted boots. The hat and coat appear only in entrance preview. The coat follows the rig, with more weight on the shins below the knees. The editor stance was checked from multiple angles. Other poses may need further fitting. Sleeve overlap at the shoulder, glove cut edges and Jeff's earlobe can still show small artifacts in close-up.

##### Rebuilding the first two anchors

Run from the repository root in a separate background Blender process. The scripts share intermediate maps in `/tmp/hp_rebake`. Use the order below to recreate the inputs from the two high-poly GLBs, including the eye map and body bakes on a clean machine. The detached head solver supplies feature correspondences internally. Calling it on its own would replace a matched head with a stationary collar.

```bash
blender_script() {
  /opt/blender/blender -b --factory-startup --python-exit-code 1 --python "scripts/blender/$1.py" -- "${@:2}"
}
blender_script sculpt_exact_body_and_head_blender --only undertaker,jeff_hardy
blender_script project_highpoly_heads --render-views
python3 scripts/blender/project_highpoly_heads.py --project-views
python3 scripts/blender/finalize_highpoly_textures.py --faces-only
blender_script rebake_highpoly_assets --body-only
python3 scripts/blender/finalize_highpoly_textures.py --layers-only
blender_script upgrade_realistic_eyes --bake-eye-map
python3 scripts/blender/upgrade_realistic_eyes.py --paint-eyes --hooded-only
blender_script build_highpoly_hair_and_gear --hair-only
blender_script build_highpoly_hair_and_gear --boots-only
blender_script build_highpoly_accessories
```

For a quick head iteration, rerun the joint solve, the three projection and face commands, the hair rebuild and the accessories. The orthographic projection uses front and ±55° views of the source, together with floating-point position and normal maps of the evaluated head. Hair and accessories are inverse-warped into neutral mesh space so they can follow the selected morph at runtime.

**Part A verification.** The unit and browser suites passed with 592 Vitest tests and 31 Playwright tests, with four and one skipped respectively. Data validation, typechecking and a Vite bundle check with `copyPublicDir: false` passed. The browser suite used three workers and zero retries. The separate Animation Viewer Back to Menu test can log a Babylon.js `bindSamplers` rejection during teardown despite passing. Both Creator 2 presets were also checked in 24 editor captures covering ring, entrance, face, clay and rotated views, with no console or page errors.

##### Part B — Reviewing the calibration roster

Open **Select Wrestler → Calibration**. This list shows all fifteen shapes in the same base attire, without a fitted hairstyle or identity-specific face texture. Choose a row, then Appearance → Face → Face Sculpt to edit it. **All Wrestlers** returns to the ordinary catalog. A calibration fit never replaces a dressed preset. Use `&legacy=1` with a roster address to compare the original SvR version.

Use `?calibration=2010_HHH&view=claylit&cam=face` to inspect a fit by ID. Compare it with `?roster=2010_HHH&legacy=1&view=claylit&cam=face`. The URL also accepts a name such as `?calibration=big_show`. A neutral fit starts with paired morphs at full strength and all 75 sliders at zero. `manifest.calibrationRoster` records the ID, label, sex, morph and source type. Older manifests omit this optional list.

**Historical roster benchmark.** The following table records the original eight provisional pairs built from `creator2/r/2010_*_{B,H}.js`. Edge, Triple H and Stephanie now use the high-poly pairs above. The original morph files remain available to saved characters.

| Target | ID | Source face triangles | Fitted crown (mm) | Mean face distance (mm) | Mean body distance (mm) |
| --- | --- | ---: | ---: | ---: | ---: |
| Edge | `2010_Edge` | 282 | 1848.7 | 2.029 | 5.097 |
| Big Show | `2010_Bigshow` | 312 | 1843.8 | 2.173 | 8.747 |
| Triple H | `2010_HHH` | 294 | 1861.2 | 2.355 | 5.529 |
| Shawn Michaels | `2010_Shawn` | 321 | 1875.5 | 1.918 | 7.385 |
| Shelton Benjamin | `2010_Benjamin` | 302 | 1883.3 | 2.187 | 6.043 |
| Eve | `2010_Eve` | 250 | 1841.3 | 1.606 | 5.908 |
| Stephanie McMahon | `2010_Stephanie` | 239 | 1829.4 | 1.491 | 6.370 |
| Kelly Kelly | `2010_KellyKelly` | 258 | 1844.8 | 1.183 | 5.462 |

Rebuild all eight pairs and their measurement reports from the repository root with

```bash
OPENBLAS_NUM_THREADS=1 /opt/blender/blender -b --factory-startup --python-exit-code 1 --python scripts/blender/fit_calibration_roster.py
```

The script reads the original source units, rest pivots, body sections and facial landmarks. It fits one welded base across both parts, smooths the displacement field, seats the eyeballs inside the lids and checks triangle orientation, collar and floor after Float32 conversion. Each body includes joint deltas. Female fits also move the two breast pivots. The inputs are independent of the slider basis that Steps 3 and 4 will evaluate.

The means above are one-way closest-surface distances for 1,158 frontal and 2,147 body samples per fit. The face mask excludes the eye and lip openings. The body mask excludes hands and feet but can still see clothing or holes. Worst body distances reach about 69 mm. Stephanie's eye height is estimated from the nose because the face lacks paired socket openings. The crown is completed above cut scalp surfaces. Height and span are those of the grounded source models in the project's units, independent of real-world billed heights. See `scripts/blender/exact_head_fits/*_calibration_analysis.json` for sample counts, percentiles, maxima and proportions. Replace provisional references with higher-detail sources as available before claiming the Phase 2.5 accuracy target.

##### Face Sculpt

**Appearance → Head or Face → Face Sculpt** opens a still view of the assembled unified mesh. Select Skull, Forehead, Eyes, Cheeks, Nose, Mouth, Jaw, Ears or Neck. Drag a pin in Front or ¾ view, drag horizontally in Profile for depth, or scroll on a pin for depth. Shift slows a drag. The region sliders and extra controls expose the same underlying values. Hide pins and hair for inspection. Original temporarily shows the starting face. Undo reverses one gesture, Reset restores the region, Reset All restores the starting sculpt, and Cancel discards this session. Apply keeps the shape for the normal save workflow.

In **Eyes**, choose **Lid Opening** to drag width horizontally and opening height vertically. In Profile the horizontal axis still adjusts socket depth. **Eye Position** returns to spacing and height. The two modes have separate slider values and share the mirror and undo controls.

The existing slider value is the midpoint of the left and right settings. For eyes, cheeks, mouth, jaw and ears, `unified.asymmetry` stores only nonzero half-differences. Mirror starts on and moves both sides together. Turning it back on preserves existing differences. The middle of the face blends across a 30 mm strip. Both eyes follow their own side. Loading an older save yields an empty map. The tool uses the same 75 base controls and preserves the fitted identity morphs. Photo capture and additional skin layers are outside this prototype.

##### Body Sculpt

Use **Appearance → Body → Body Sculpt** or the **Body Sculpt** button above the preview on any unified character. The editor holds the character in the rest pose. The 18 pins are attached to the assembled skin. When several project to the same spot the controls spread apart and short lines mark the original anchors. Profile looks slightly down the extended arm to separate the shoulder, elbow and hand. **3D Gear** temporarily hides mesh attachments. Painted clothing remains visible.

| Region | Front or ¾ horizontal | Vertical | Profile horizontal or wheel |
| --- | --- | --- | --- |
| Neck, shoulders, chest, abdomen | Width | Height | Depth |
| Waist | Width | Overall height | Depth |
| Arms | Length | Girth | Depth |
| Hands | Length | Thickness | Palm width |
| Legs | Width | Length of both legs | Depth |
| Feet | Width | Height | Heel-to-toe length |

Shift provides fine motion. Mirroring starts on. Turn it off to edit shoulders, arms, hands, leg width or depth and feet independently. Body sides blend across a 110 mm centre strip. Paired joints and hand sockets follow their own side, and the head follows the moved collar. Leg length carries the pelvis, so both legs share that setting. Neck settings are shared with Face Sculpt. Muscle Definition stays in Body → Shape because it changes the skin texture and normal strength.

One drag makes one undo step. Reset restores the region's starting values on both sides. Reset All restores the 27 geometry values from entry. Original, Apply and Cancel follow Face Sculpt's workflow. Apply keeps the changes in the editor. Use Save Wrestler to keep a reusable copy.

**Original calibration and sculpt verification.** Blender reproduced all 20 morph files and ten fit reports. None of the ten neutral fits had inverted triangles. All 30 full-body, face and wireframe captures reported a 0.0000 mm collar gap and ground offset with no console or page errors. The full run passed 618 Vitest tests (4 skipped) and 41 Playwright tests (1 skipped, 3 workers, no retries). Data validation, typechecking and a Vite bundle check with `copyPublicDir: false` passed. The separate Animation Viewer teardown warning described above still appeared.

#### Step 3 — Facial and head slider calibration

**Review in Creator 2.** Open Select Wrestler → Calibration. Switch between **Reference** and **Sliders Only** while viewing a row. Both show a still, front-facing rest pose. Use Face or Full, rotate the model and check Clay Lit, Wire or Lit. Selecting a row opens the current version for editing. The mode also works by URL, for example `?calibration=2010_Shawn&fit=sliders&cam=face&view=claylit`. Omit `fit=sliders` to open the paired reference.

**What is fitted.** The reference uses its paired head and body morphs. A reconstruction starts from the neutral male or female base, clears both identity morphs, and applies the 47 head/face and 27 geometric body values in `calibrationRoster[].reconstruction.sliders`. The normal female base supplies its geometry and two extra pivots. No character-specific correction mesh or residual is loaded. Muscle Definition starts at zero.

New bases, all 15 calibration rows, and all nine Phase 3 dressed presets now use `unified.sliderProfile = "highpoly"` and `manifest.highpolySliders` (`morphs/sliders/{body,head}_highpoly.{json,bin}`), trained with 12 training targets and 3 holdouts (`2010_Edge`, `2010_Matt`, `2010_Shawn`). The four legacy profiles stay frozen for existing saves: `"refined"` (`manifest.refinedSliders`), `"proportions"` (`manifest.proportionSliders`), `"calibrated"` (`manifest.calibratedSliders`), and the original `"sliders"` (`manifest.sliders`). Only the requested profile is downloaded.

**Method.** All subjects already have vertex correspondence. The solver fits the positive and negative sides of each bounded control jointly across the head and body. It carries the head from the moving collar, accounts for neck reach, and weights the crown, fingertips and collar to preserve proportions. It removes one shared Z translation per comparison to account for the original models' differing depth origins. There is no separate head registration, rotation, rescaling or height adjustment.

The published endpoints were trained on eight subjects. Seven of them remain in the current comparison set. The solver alternates signed, bounded least squares for the values with local ridge regression on each control's displacement field. It smooths the corrections on the welded graph, mirrors them, locks the head ring, and tests the quantized endpoints on both bases. The female chest fields train separately. Body changes settle first, then head refinement continues on the fixed body basis. A final local affine fit smooths overlapping masks above the brows and across the torso. Eye position and scale follow the socket and visible lids. Teeth follow the lip opening. Joints follow local changes in their skin. For combined shapes the signed-area constraints adjust slider values before export.

Four additional passes fit local corrections around the eye sockets, lower jaw, shoulder caps, chest and upper arms. The female torso and legs learn separate corrections to preserve waist, hip and leg proportions. The solver weights both visible eyelid rims and adds a penalty for the vertical gap and depth difference between the central upper and lower lids. This separates aperture from socket placement. Each update is mirrored, smoothed, bounded to its region and checked again after quantization. No endpoint moves the head ring independently of the body.

**Historical comparison.** The following tables record the ten-character benchmark before the expanded high-poly pass. That benchmark held out Shawn Michaels, Kelly Kelly and Edge. The [current comparison](#high-poly-targets) uses the same frozen controls and the updated references.

**Results in millimetres.** Each pair compares the first calibrated profile with the refined profile. The means cover all 3,843 head skin vertices or all 5,604 body vertices, including UV duplicates. Eyes and teeth are separate primitives. Crown and span are signed slider-minus-reference differences after refinement. The targets here are the paired fits from Step 2. These measurements differ from the source-surface distances in that step.

| Character | Split | Head before → after | Body before → after | Crown | Arm span |
| --- | --- | ---: | ---: | ---: | ---: |
| Undertaker | Training | 2.36 → 2.34 | 7.21 → 6.52 | +0.91 | -0.56 |
| Jeff Hardy | Training | 2.51 → 2.33 | 5.46 → 5.03 | +3.01 | -0.12 |
| Edge | Holdout | 1.38 → 1.37 | 4.89 → 4.69 | +0.12 | +0.00 |
| Big Show | Training | 2.52 → 2.14 | 5.39 → 4.54 | -0.28 | +0.52 |
| Triple H | Training | 1.32 → 1.21 | 5.44 → 4.66 | -0.19 | +0.06 |
| Shawn Michaels | Holdout | 1.39 → 1.33 | 5.08 → 5.00 | -0.73 | -0.91 |
| Shelton Benjamin | Training | 1.85 → 1.75 | 5.28 → 4.78 | +2.14 | -0.06 |
| Eve | Training | 1.94 → 1.63 | 7.87 → 4.29 | -0.61 | +0.27 |
| Stephanie McMahon | Training | 1.61 → 1.48 | 6.89 → 3.71 | +6.62 | -2.60 |
| Kelly Kelly | Holdout | 1.60 → 1.45 | 9.56 → 8.60 | -0.86 | +6.61 |

Across all ten, mean head error fell from 1.85 to 1.70 mm and body error from 6.31 to 5.18 mm. The frontal subset improved from 1.19 to 1.07 mm. Holdout means fell from 1.46 to 1.39 mm on heads and 6.51 to 6.10 mm on bodies. Each subject improved on both whole-part means. The original Phase 1.5 basis measured 3.96 mm on heads and 15.07 mm on bodies. In the [full report](../../scripts/blender/slider_calibration.json), `baseline` is the original, `previous` is the first calibration and `calibrated` is the refined benchmark result.

| Area | Subjects | Previous mean (mm) | Refined mean (mm) |
| --- | ---: | ---: | ---: |
| Visible eyelid rims | 10 | 2.02 | 1.34 |
| Central opening height error | 10 | 0.93 | 0.37 |
| Jaw | 10 | 1.86 | 1.46 |
| Shoulders | 10 | 10.58 | 7.14 |
| Female waist | 3 | 11.16 | 4.86 |
| Female hips | 3 | 9.63 | 4.56 |
| Female legs | 3 | 11.72 | 5.67 |
| Female whole body | 3 | 8.11 | 5.53 |

The rim measure covers 32 visible vertices per eye. The opening measure is the absolute error in the mean vertical separation of the central lids on the positive-X side of the symmetric head. The other regions use fixed masks on the neutral topology in `Skin.regions()`. A region's mean can improve even when some individual vertices move farther from their targets.

#### Step 4 — Body topology, proportions and 28 controls

**Density audit.** [The Blender audit](../../scripts/blender/audit_creator2_body.py) assigns each reference triangle to the nearest fitted zone. It estimates lost detail at triangle centres by comparing the directly projected centre to interpolated corner projections along the reference normal. Samples with a corner or centre over 12 mm from the reference, or with inconsistent normals, are excluded. [The ten-zone results](../../scripts/blender/body_density_audit.json) include counts and coverage. The 566 upper-arm triangles compare with 1,413 and 1,552 in the references. Median centre discrepancies were 0.92 and 0.83 mm there. The chest and shoulders measured 0.77 and 0.79 mm. All sampled zones had medians below 1 mm, although some 95th percentiles exceed 3 mm. Jeff's loose trouser legs left no reliable shin samples and only 22 thigh samples. His lower legs need a better source to judge skin detail.

The audit did not establish a need to change the 9,682-triangle body for this pass. Retaining the topology preserves all ten targets, UVs, attachments and welds. Watch the shoulder, arm and hip silhouettes in close-up. All 27 geometry controls are available in Body Sculpt and use the shared fit above. The 28th control, Muscle Definition, affects skin and normal strength only. Compare `?calibration=2010_Eve&fit=sliders&view=texlit&sliders=muscleDefinition:100` with values 0 and -100. The same check applies to `2010_Taker`.

**Reproduce from the repository root.** Use Blender for the density audit and Python with NumPy for the solver. By default the solver reads all published profiles, re-solves the active targets and updates the manifest and report. Run it after rebuilding any source fits. The `--check` option compares those outputs without writing them. Use `--retrain` only to intentionally replace shared refined and proportions endpoints. That changes saved shapes and requires rebuilding the dressed pilots.

```bash
/opt/blender/blender -b --factory-startup --python-exit-code 1 -P scripts/blender/audit_creator2_body.py
OPENBLAS_NUM_THREADS=1 python3 scripts/blender/calibrate_creator2_sliders.py
OPENBLAS_NUM_THREADS=1 python3 scripts/blender/calibrate_creator2_sliders.py --check
npx vitest run tests/unit/content/creator2UnifiedAssets.test.ts tests/unit/content/creator2Sculpt.test.ts
npm run test:e2e -- tests/e2e/persistence/creator2Calibration.spec.ts tests/e2e/persistence/creator2Sculpt.spec.ts
```

**Verification.** The generator reproduced the four refined basis files, manifest and report byte for byte. The TypeScript tests compared assembled meshes with the reported errors for all three slider profiles. All ten reconstructions and the 296 individual positive and negative endpoints across the two bases passed the orientation, seam and grounding checks. A separate check of one-sided and opposite-endpoint body edits found no inversions in 112 cases per profile. These tests do not cover every possible combination of controls.

All 86 calibration captures reported 0.0000 mm for the collar gap and ground offset with no console or page errors. The full run passed 49 Playwright tests (one skipped) and 637 Vitest tests (four skipped), data validation, typechecking and a temporary Vite bundle check with `copyPublicDir: false`. The browser tests include direct eyelid editing, mirrored and one-sided body changes, profile depth, undo, discard, save and reload.

#### Kelly Kelly — body proportions

Open `?calibration=2010_KellyKelly&fit=sliders&view=texlit` and switch between **Reference** and **Sliders Only**. The reference is still the provisional 2010 fit. These numbers measure the reconstruction against that mesh. The character’s original dimensions in real life are unknown.

| Kelly Kelly | Refined mean (mm) | Proportions mean (mm) |
| --- | ---: | ---: |
| Whole body | 8.60 | 3.05 |
| Shoulders | 13.28 | 4.49 |
| Chest | 17.85 | 3.33 |
| Waist | 9.79 | 0.91 |
| Hips | 7.28 | 1.17 |
| Legs | 9.55 | 3.46 |

The 95th percentile fell from 18.56 to 11.14 mm. The maximum fell from 33.19 to 19.11 mm. All 74 values and the assembled head vertices are unchanged. A small change in the common Z registration affects the reported head residual.

During retraining, `calibrate_creator2_sliders.py` uses all three female references to update the body endpoints together. Six passes distribute residuals within anatomical masks, mirror and smooth them, and fade them out near the collar and soles. The solver tests every changed endpoint and the three combinations after quantization. If a triangle would fold, the solver backs off the correction around that triangle and its mirror. The new `manifest.proportionSliders` pairs `body_proportions.json` with `head_refined.json`.

Only Kelly’s reconstruction opts into the proportions profile. The report includes diagnostic results for Eve and Stephanie. Eve’s leg error increased in the trial, and Stephanie’s suited target fits the refined profile better overall. Kelly’s result on the proportions profile is a training measurement.

#### Goldberg — standalone dressed preset

Open `?preset=goldberg&view=texlit` or choose Goldberg in Select Wrestler. The preset uses the 71-bone male rig, paired head and body morphs, a bald face, removable goatee, independent body skin and left arm ink, black trunks, gloves, elbow pads, knee pads and boots. Body Skin is selectable under Appearance → Body. The preset has no SvR pieces or year and stays out of legacy pickers. Its id is valid on an imported or saved unified wrestler only when both sources match an installed preset.

The active pair is `goldberg_rigged_exact`, fitted to `public/assets/characters/models/goldberg-highpoly.glb` in its own rigged rest frame. Keep `goldberg_exact` from the older unrigged source for saved wrestlers. After the joint fit, rebuild the gear and textures with

```sh
/opt/blender/blender -b --factory-startup --python-exit-code 1 -P scripts/blender/build_goldberg.py
```

The wardrobe builder uses the named GLB meshes for the head, torso, arm tattoo, trunks, boots and pads. It rebuilds the closed gloves around articulated fingers and lines the gaps under the pads with fitted skin.

The [rigged fit report](../../scripts/blender/exact_head_fits/goldberg_rigged_head_delta_analysis.json) puts the crown at 1.87266 m against the source’s 1.873 m. The measured face mean is 0.622 mm over 2,491 samples. The 6.712 mm mean over 2,775 body and neck samples includes missing skin beneath gear (`1.340 mm` over 2,219 samples outside pad bounds).

**Historical verification for Kelly and unrigged Goldberg.** The calibration rebuild matched byte for byte and the proportions profile passed 112 separate one-sided and opposite-endpoint checks. Creator 2’s GLB exports reopened in headless Blender with complete vertex weights and embedded textures. Kelly’s export had 73 bones, two meshes and four textures. Goldberg’s had 71 bones, six meshes and eight textures. The boot check measures the lowest point of the fitted soles separately from the body. The full suites passed 645 Vitest tests (four skipped) and 50 Playwright tests (one skipped, no retries). Data validation, typechecking and the temporary Vite bundle check with `copyPublicDir: false` passed.

**Checkpoint 2.5.** Keep reviewing the faces, shoulders, torsos and limbs in Clay Lit and Lit. The neutral attire and common skin isolate geometry. Retain the paired references and replace provisional targets when higher-density models become available. Goldberg is separate from training.

### Phase 3A — Customizable Attire *(In Progress)*

Players design their own attire instead of only picking finished pieces. **Tights** come first, then tops and shirts with the same tools. **Decided:** this phase comes before the remaining 49 conversions, so simple trunks and tights can use the new garments where they match the source.

#### What the player can do

**Lower Body Attire → Tights**

| Control | Behaviour |
| --- | --- |
| Length | One continuous slider, 0 to 100, with shortcut buttons: Brief (Goldberg, Steve Austin, Triple H), Mid-Thigh, Knee, Calf, Full. The short end has a high-cut leg opening, not a straight line across the thigh. |
| Colour | Colour picker for the main fabric |
| Trim | Waistband, side stripes and leg cuffs. Each can be turned on or off and has its own colour and width. Cuffs follow the Length slider. |
| Graphics | A list of added images. Add, reorder, duplicate, hide or delete each one. |

**Each graphic**

| Control | Behaviour |
| --- | --- |
| Add Image | File chooser for PNG, JPEG and SVG, or reuse an image already imported |
| Position | Drag it on the 3D model, across the front, back, hips and either leg |
| Size and Rotation | Handles on the model and sliders in the panel |
| Opacity | 0 to 100% |
| Other Leg | Optionally place a copy on the opposite leg. Lettering stays readable unless Flip is on. |
| Fill Colour (SVG) | One colour for the whole image, or a swatch for each colour found in the file. Original restores the file's colours. |

**Upper Body Attire** uses the same Colour and Graphics tools, plus the shape controls that suit each garment.

| Type | Garments | Shape controls |
| --- | --- | --- |
| Skin-tight (painted) | Tank, racerback, T-shirt, long sleeve, crop top, sports top, singlet, one-shoulder singlet | Sleeve length, hem height, neckline |
| Loose (3D mesh) | T-shirt, cut-off shirt, long-sleeve shirt, sleeveless vest | Sleeve and hem variants where the mesh allows |

A singlet covers the hips too, so it replaces Tights, or is worn above long ones.

#### What the current code means for the design

- **Resolution.** The body texture is 512×512, about 2.6 pixels per cm on the legs and torso. A 20 cm logo would be about 52 pixels wide. At 2048×2048 it is about 208. Customized bodies need the larger canvas, with existing 512 layers scaled up smoothly.
- **Seams.** The torso and each leg are separate UV islands that meet at the hips and along the inner and centre lines. Moving a picture in texture space would cut or jump at those edges. Graphics must be projected onto the 3D surface and then baked into the texture.
- **Left and right.** The legs have their own UV space, so each can carry different art without mirrored lettering.
- **Image storage.** `src/save/imageStore.ts` imports, resizes and stores PNG and JPEG files, but not SVG. The library is shared, and an image named by any save cannot be deleted. See [Saving, sharing and `.vpg` files](#saving-sharing-and-vpg-files).

#### Technical approach

1. **Garment records.** Add `unified.garments`: an id, template, shape values, colour, trim and ordered graphics. Existing `layers` and `meshes` stay as they are, and older saves read an empty list. Wearing Tights takes off other lower-body attire.
2. **Length from a map.** Each skin-tight template has an authored 2048 map giving every point its place along the garment, from the brief cut to the ankle. Matching maps place the waistband, side stripes and cuffs. The length slider moves a soft cut-off through that map, so every length comes from one asset. Sleeves, hems and necklines use the same method.
3. **Graphics on the surface.** A graphic stores a triangle and a point within it on the shared base body, plus size in cm, rotation and opacity. Every wrestler shares that topology, so placement survives body sliders and works on both bases. Projection uses the neutral rest pose, stops at surfaces facing away, and is clipped to the garment. Pixels are padded past UV edges to hide seams.
4. **SVG.** Keep a cleaned copy of the source and rasterize it at the size needed, so it stays sharp. Strip scripts, event handlers and external references, and render it only as an image. Gradients and embedded bitmaps keep their own colours in per-colour mode.
5. **Editing.** Reuse Body Sculpt's still T-pose, undo, Apply and Cancel. Show a light preview while dragging and bake on release. Keep keyboard and controller equivalents for every drag.
6. **Loose shirts.** These are new meshes with room in their UVs for art. They follow the body like existing garments, and the same graphic tools target the shirt's surface.
7. **Sharing.** GLB export includes the baked result. A `.vpg` file carries a wrestler together with its images, because a browser image id means nothing on another computer.

#### Saving, sharing and `.vpg` files

**Decided.** One Save button with two destinations, one shared image library, and `.vpg` files for sharing and backup.

| | Local dev server (`npm run dev`) | Online version |
| --- | --- | --- |
| Wrestlers and arenas | The project's `data/` folder | The player's browser save |
| Graphics | The project's textures folder | The player's image library |
| Result | Part of the game once committed and published | Private to that player |

- **Save to Game** is the default on the local dev server, with a visible switch to **Save to My Saves**. Other builds only offer the player's saves. Graphics are written to the project when the wrestler is saved, not when they are imported. The writing follows `tools/creator-parts.ts`: local requests only, checked first, then all files or none.
- **Image library.** One library serves wrestlers and arenas. Nothing is deleted automatically. A screen shows where each image is used, refuses to delete one in use, and deletes others only when asked. If an image is missing, its graphic keeps its settings and offers a replacement.
- **One save slot** for now. Records keep a save id so more slots can follow.
- **Recovery.** Unfinished Creator 2 work is offered again after a reload.

**The `.vpg` file** is a ZIP. It builds on the finished code and tests in VirtualProGrappler-V2 (`src/data/save/archive.ts`, `tests/save/`) and keeps its folders, which decide how each file is used.

```text
save.json                      format version, kind and list of contents
data/settings/controls/        controller setups, P1 to P4
data/settings/audio.json
data/environments/arenas/      saved arenas
data/characters/wrestlers/     saved wrestlers
data/images/library.json       image names and details
assets/images/                 PNG, JPEG and SVG
state/                         progress and unlocks, later
```

- A **backup** holds the whole save. A **pack** holds only what the player picks, plus the images it needs.
- Opening a file lists its contents with checkboxes. A name clash offers Keep Both, Replace or Skip. Controller setups apply only when ticked. On the local dev server the destination can be the game itself, which is how player content can be accepted.
- Files hold data and images, never code. V2's limits and checks on names, sizes and hashes stay, and a failed import changes nothing.
- V2 needs these changes: packs, SVG, and Creator 2 wrestlers. Old V2 files open here for arenas and images, and for controller setups if the two versions' bindings match. V2 wrestlers use another format and are listed as unsupported.

**Save work, in order**

| Step | Deliverable | Status |
| --- | --- | --- |
| **S1** | Permanent wrestler ids, questions before replacing or renaming, and unreadable saves kept | Built |
| **S2** | One browser database for wrestlers, arenas, drafts and images, existing saves moved across safely, an Image Library screen, and recovery of unfinished work. Part of 3A.0. | Built |
| **S3** | Save to Game on the local dev server | Built |
| **S4** | `.vpg` packs and backups with a Save Data screen. Can follow Tights. | Planned |

#### Build order

| Step | Deliverable | Done when |
| --- | --- | --- |
| **3A.0 Foundation** | 2048 body canvas, garment records, and save steps S2 and S3 | Existing presets look the same, and old saves load |
| **3A.1 Tights** | Length, colour and trim (waistband, side stripes, cuffs) on male and female bases | The cut is clean at every length, with no gap at the hips, on the smallest and largest bodies |
| **3A.2 Graphics** | PNG and JPEG import, drag, size, rotation, opacity, order, other leg | Art crosses the hip and side seams unbroken, and survives save, reload and export |
| **3A.3 SVG** | Import, cleaning, whole-image and per-colour fill | Recoloured art stays sharp, and a file with scripts or outside links is made safe |
| **3A.4 Skin-tight tops** | The painted garments above, with sleeve, hem and neckline controls | Each works with Tights on both bases |
| **3A.5 Loose shirts** | The 3D garments above with the same graphic tools | No body shows through in the rest pose, at slider extremes or in sampled animations |

Review each step in the creator before starting the next. **Checkpoint 3A** recreates Goldberg's, Steve Austin's and Triple H's trunks, one full-length pair with leg art, and one shirt with a chest logo.

**Tests.** Unit tests cover length maps, projection across seams, SVG cleaning and colours, old saves and image clean-up. Browser tests cover choosing a file, dragging, undo, saving and reloading.

#### Start here

**S1, S2 and S3 (Save to Game) are built.** Work in this order, and stop for the user's review after each item:

1. ~~**S3, Save to Game**~~ *(Built — verified with 708 Vitest tests, 65 Playwright tests including temp-root zero-reload / restart / bundle round-trip, `validate:data`, `typecheck`, and `copyPublicDir: false` Vite bundle check.)*
2. **2048 body canvas and garment records** (the rest of 3A.0) — **Next**
3. **3A.1, Tights**

Items marked *Proposed* are recommendations the user has not confirmed.

##### 1. Save to Game (S3)

Today `onSave()` in `HdCharacterCreator2.vue` and `save()` in `ArenaEditor.vue` write only to the browser database. Creator 2 also downloads a JSON file on every save. No project folder holds player-made Creator 2 wrestlers.

| What | Where it goes |
| --- | --- |
| Creator 2 wrestler | `data/creator2/characters/<id>.json`, holding the same `Creator2State` as a browser save |
| Arena | `data/environments/arenas/<id>.json`, as written by `draftToJson()` |
| Graphics | `public/assets/textures/custom/<sha256>.png` or `.jpg`. |

- **Do not write wrestlers to `roster_presets/`.** Blender scripts generate those files and edit the unified `manifest.json` that lists them. The preset format also differs from a save.
- **Keep image references as they are.** *Proposed:* a saved file still says `user-image:<sha256>`. `acquireImageUrls()` looks in the project's folder first, then the player's library. One reference then works in both places, and arena slots need no new folder rule.
- **Server side.** Add a serve-only Vite plugin beside `tools/creator2-parts.ts`, using the same localhost, origin and revision checks. Use `tools/creator-parts.ts` for writing several files with rollback. Recheck each image's bytes, size and hash on the server, and accept only ids that are safe filenames. Let the plugin take its root folder as an option.
- **Client side.** Offer Save to Game only when the endpoint answers, not because the address is localhost: `vite preview` is also local and has no endpoint. Remember the player's choice between the two destinations.
- **Identity.** Saved entries need to record whether they came from the game or the browser. The rename and clash questions in `planCreator2Save()` must cover both. An online player who edits a game wrestler or arena gets their own copy.
- **Shipped arenas can be overwritten.** On the local dev server, Save to Game may replace an arena that came with the game. Today the editor copies a bundled arena under a new id before editing, so it needs a way to keep the original id. Ask Replace or Save as Copy, like the other name clashes.
- **Loading.** Builds bundle `data/creator2/characters/*.json`. The dev server should read a fresh list from the endpoint when the screen opens, as Creator Parts does.

**Traps**

- `tools/asset-manifest.ts` reloads the whole page when a file is added under `public/assets/`, and a new arena file changes the `import.meta.glob` in `src/content/arenas.ts`. Either can throw the player out of the editor in the middle of a save. Leave these writes out of both, refresh the lists directly, and prove it in a browser test.
- `npm run validate:data` must learn the new folder: a schema for the wrestlers, and a check that every `user-image:` reference in `data/` has its file.
- Tests must never write into the real project folders. Use a temporary root, or a mocked route in Playwright.

**Done when** a wrestler and an arena with an imported image save to the project, survive a restart of the dev server, and appear in a bundle opened in a browser with no saved data. A failed write leaves no partial files, a file changed on disk is not overwritten silently, and the page does not reload during a save.

##### 2. 2048 body canvas and garment records

| Change | Where |
| --- | --- |
| Canvas size and stacking | `composeUnifiedLayers()` and `UNIFIED_CANVAS` in `src/content/creator2UnifiedTexture.ts` |
| Choosing the size, and painting | `paintUnifiedPiece()` and `repaintBody()` in `src/render/character/Creator2Stage.ts` |
| `garments` field | `Creator2UnifiedState`, `newUnifiedState()`, `normalizeUnifiedState()` and `switchUnifiedSex()` in `src/content/creator2Unified.ts` |
| Garments in presets | `parseUnifiedRosterPreset()` and `unifiedStateFromPreset()` in the same file |
| Drawing order | `planUnifiedLayers()`. Garments sort with painted clothing of the same category and respect `inkOver` for tattoos. |

- **Use 2048 only when a garment is worn.** Everyone else keeps 512, so the existing presets cannot change.
- **Scaling is currently nearest-pixel.** Old layers need smooth scaling at 2048, blended with premultiplied alpha so cut-out edges do not gain a fringe.
- **Cost.** 2048 has 16 times the pixels, and stacking is a per-pixel JavaScript loop that also runs while Muscle Definition is dragged. Cache the unchanged layers below and above the garment, or use a lower resolution while dragging. Measure before choosing.
- **Fields are listed by hand.** `normalizeUnifiedState()` drops any field it does not name. Add `garments` there first, with a save and reload test. Older builds will drop garments if they re-save such a wrestler.

*Proposed* record, kept small so graphics and tops can extend it:

```ts
interface UnifiedGarment {
  id: string;                          // unique within this wrestler
  template: string;                    // "tights"
  shape: { length: number };           // 0 to 100
  color: string;
  trim: Partial<Record<"waistband" | "stripes" | "cuffs", { color: string; width: number }>>;
  graphics: UnifiedGraphic[];          // empty until 3A.2
}
```

**Done when** the 12 presets and both bases draw exactly as before, old saves load, and a plain test garment survives save, reload and GLB export at 2048.

##### 3. Tights (3A.1)

- **Author the maps** with a headless Blender script from `base_body.glb`. They hold length, waistband, side stripe and cuff positions. Record the command here.
- **Menu.** Lower Body Attire is the `ring_attire` case in `HdCharacterCreator2.vue`; its categories are in `src/content/creator2Menu.ts`.
- **Women's default attire is one picture.** `female_base_attire` holds the top and the briefs, and is filed under `ring_attire`. Taking it off for Tights would leave her without a top. Split off a top-only layer under `upper_body` first, and keep the original id working for old saves.
- **`ring_attire` is broader than bottoms.** It also holds Big Show's singlet, Eve's dress and the belt and strap pickers. Choose by garment what Tights replaces, not by clearing the category.

##### Checks for every item

Run `npm run validate:data`, `npm run typecheck`, `npm test`, `npm run test:e2e` and a bundle with `copyPublicDir: false` into a temporary folder. Playwright at 4 or 5 workers is steadier than 8, because software rendering is slow to load the large models. Update the status tables here and in [HANDOFF.md](../HANDOFF.md) as each item lands.

##### Decided by the user (2027-01-01)

- Save to Game may overwrite arenas that shipped with the game.
- Save keeps downloading a JSON file each time for now. Revisit it when `.vpg` export exists.
- High-poly characters must be reproducible from sliders and pins alone. See [Phase 3B](#phase-3b--sliders-and-pins-that-reach-high-poly-likeness-planned).
- Saved graphics go in `public/assets/textures/custom/`, and wrestlers in `data/creator2/characters/`.

**Still waiting:** a visual review of the eight Phase 3 pilots.

#### Open choices

- **Fabric finish.** Matte, shiny or leather looks would need more than a colour texture.
- **Other gear.** Boots, knee pads and entrance attire could take the same graphics later.

### Phase 3B — Sliders and Pins That Reach High-Poly Likeness *(Planned)*

**Decided (2027-01-01).** High-poly characters must be reproducible from the sliders and draggable pins alone, with no hidden per-character morph. The controls will change to make that possible. *Proposed order:* after Phase 3A and before the remaining 49 conversions, so those wrestlers are fitted once to the final controls.

**Where it stands.** Jeff Hardy, Undertaker and Goldberg still load an exact head morph and body morph, with their sliders near zero. The other ten dressed presets use sliders only. The refined profile averages the needs of several references, so it smooths away what makes one face or body distinctive.

**Work, in order**

1. **Measure the gap.** The [high-poly table](#high-poly-targets) records the symmetric slider results, including Goldberg. Fit the left and right differences next and review the remaining errors by region. Keep the exact morphs as targets.
2. **Add the missing controls.** Use those maps to choose new sliders and wider ranges, and to split existing sliders that move too much at once. Every shape must be a general control that any player can use. A slider that only blends in one wrestler's exact shape does not count.
3. **Extend the pins.** Face Sculpt and Body Sculpt (`src/content/creator2Sculpt.ts`, `src/ui/useCreator2Sculpt.ts`) need finer pins for the new controls, for example in an Advanced view so the simple one stays usable. Every pin still drives named slider values, so undo, mirror, controller input and saves keep working.
4. **Refit and compare.** Rebuild the three presets without their morphs and review each beside its original in Clay Lit and Lit. Then refit the eight pilots and Eve if the new controls improve them.

**Rules**

- Publish the new controls as a **new slider profile**. The original, calibrated, refined and proportions profiles stay frozen, and old saves keep their shape. Keep the exact morph files while any save can name them.
- The slider count will pass 75. `src/content/creator2Sliders.ts`, the menu, the Blender fitting scripts and the tests all assume today's list, so find those uses before adding to it.
- At every extreme, keep zero inverted triangles, a 0.0000 mm collar gap and feet on the floor. Check garments, hair and attire graphics at the new extremes too.
- Hold some characters out of training, to show the controls work for faces they were not made from.

**Checkpoint 3B.** Jeff, Undertaker and Goldberg open with no head or body morph, and the user accepts each likeness beside the original. Agree the error limits per region with the user after step 1.

### Phase 3 — Scale-Out to Remaining Wrestlers

#### Pilot batch

Six of the eight pilots use the registered high-poly GLBs. Shawn Michaels and Big Show use their paired `creator2/r/` bundles. Stephanie McMahon is an additional dressed high-poly conversion. Select a wrestler in **All Wrestlers** or open `?preset=2010_HHH&view=texlit`. Compare with `?roster=2010_HHH&legacy=1&view=texlit`. Twelve of 61 SvR wrestlers now have unified presets. Goldberg is a separate thirteenth preset.

| Wrestler | Preset ID | Main ring gear |
| --- | --- | --- |
| Triple H | `2010_HHH` | Trunks, tape, knee pads, elbow pads and boots |
| Shawn Michaels | `2010_Shawn` | Pants, tape and boots |
| Big Show | `2010_Bigshow` | One-shoulder singlet, knee pads, elbow pads and boots |
| Chris Jericho | `2010_Jericho` | Trunks, wristbands, knee pads and boots |
| Christian | `2010_Christian` | Tights, wristbands, elbow pads and boots |
| Edge | `2010_Edge` | Tights, wristbands, elbow pads and boots |
| Matt Hardy | `2010_Matt` | Pants, tape, elbow pads and boots |
| JBL | `2009_JBL` | Trunks, knee pads and boots |

The builder reads each paired target from the current calibration roster and checks the solution against the manifest. All nine dressed presets store 74 geometric values plus Muscle Definition on the `"highpoly"` basis. They load without identity morphs by default. The [fit report](../../scripts/blender/phase3_pilot_fits.json) includes region residuals (`0` flips across all nine). Stephanie’s jacket, pants, boots, natural eyelashes and hair are separate parts.

The builder transfers the original art by triangle UV coordinates with rest-space cheek normalization, tuned skin and hair hexes (Stephanie `#ce977b` / `#725a46`, Christian `#c8936a` / `#8c7250`, Jericho `#987f4e`, JBL `#523924`, Edge `#cc9578` / `#9c794a`, Triple H `#947247`), mesh-distance open V-neck masking against `body_chest2` on Stephanie’s jacket, exact `mouth_center` alignment with an exterior face cavity filter and tight slit guard (preserving painted lips and chins), rest-space hairline heights with softened blond transition on Jericho, multi-tile relative hair luminance normalization with JBL alpha lift (`1.65x`, cutoff `0.16`) and relaxed short-hair silhouette preservation, and relative-R beard and tattoo extraction with per-wrestler beard colors. It separates the face, hairline, facial hair, tattoo and clothing layers, binds the source hair to the fitted scalp and clips boots and pads from the shared body. Hair and gear can be removed or swapped. Check the hair roots and bends in the pads on new poses. This batch covers ring attire. Entrance outfits and alternate-year gear remain separate work.

Run from the repository root after the calibration solve. Append `-- --only 2010_HHH,2009_JBL` to rebuild a subset.

```bash
OPENBLAS_NUM_THREADS=1 /opt/blender/blender -b --factory-startup --python-exit-code 1 -P scripts/blender/build_creator2_phase3.py
npx vitest run tests/unit/content/creator2UnifiedAssets.test.ts tests/unit/content/creator2UnifiedPresets.test.ts
npm run test:e2e -- tests/e2e/persistence/creator2Presets.spec.ts
```

Jeff Hardy’s removable front hair follows the fitted skull more closely at the temples and crown. The crown rises about 6.0 mm above the scalp, compared with 20.9 mm previously and 5.5 mm on the high-poly reference. The original long hair and the head fit are unchanged. To rebuild only that layer, run `/opt/blender/blender -b --factory-startup --python-exit-code 1 -P scripts/blender/build_highpoly_accessories.py -- --only front_hair`.

Finish Phases 3A and 3B and review the eight conversions before expanding to the remaining 49 SvR wrestlers. For each batch run data validation, typechecking, Vitest, the Vite bundle check with `copyPublicDir: false` and Playwright.

---

## 5. Multi-Agent Coordination Plan (Phase 1.5 → Phase 3)

> **Constraint:** Interactive Blender MCP (`port 9876`) hosts a single Blender GUI session (one owner at a time; never call `read_factory_settings` in live MCP). Headless `/opt/blender/blender -b --factory-startup` scripts run cleanly in parallel without touching the user's open Blender window.

| Phase / Workstream | Recommended Agent | Concrete Deliverables | Parallelism |
| --- | --- | --- | --- |
| **1.5A — 68-Slider Morph Basis & GLB Auto-Fitter** | **Antigravity (Coordinator)** + headless `/opt/blender/blender` + **`Sculta`** | Author `body_sliders.json` & `head_sliders.json` on exact `UnifiedBody`/`UnifiedHead` topology, verify 0 flipped tris & `0.0000 mm` collar lock at every extreme, build `scripts/blender/fit_wrestler_sliders.py`. | Parallel with 1.5B & 1.5C |
| **1.5B — Eyebrow-Free Heads, Muscle Maps & Starter Face Overlays** | **Nano Banana (`image-generator` subagents)** + Antigravity 3D projection | Eyebrow-free male/female base heads, default `Natural` + starter Eyebrow/Eyelash/Eye/Makeup layers, lip color mask, `Soft` & `Ripped` muscle-definition detail maps. | Parallel (4–6 `image-generator` calls at once) |
| **1.5C — Pure-Slider Engine, Manifest Schema & 17-Category UI** | **Claude (Orca worker)** in isolated worktree | Upgrade `creator2Morph.ts`, `creator2Unified.ts`, `creator2UnifiedTexture.ts`, `creator2Types.ts`, `manifest.json` schema; build full 17-category hierarchical menu in `HdCharacterCreator2.vue` (`-100..0..+100` sliders, auto-framing cameras, Ring vs. Entrance preview, full garment conformation). | Parallel with 1.5A & 1.5B |
| **1.5D — Independent QA, Slider Stress Tests & Visual Sheets** | **Codex (Orca worker)** + **`Sculta`** + **Playwright** | Unit tests covering all 75 sliders at `-100 / 0 / +100` on Male & Female (`0.0000 mm` collar gap, grounded feet `Z=0`, 0 NaNs/flipped normals, garment fit, GLB export round-trip) + Playwright visual contact sheets across categories and extremes. | Gates Checkpoint 1.5 |
| **2A — Original pilot assets** | Headless Blender | Fit the original pilot shapes and extract modular hair, clothing, ink and entrance gear. | Per wrestler |
| **2B — Pilot Presets & Catalog Wiring** | **Claude (Orca worker)** | Wire `roster_presets/<id>.json` loader (loading a roster wrestler populates all 75 sliders + modular parts), update `manifest.json` & `data/creator2/parts-catalog.json`. | Parallel with 2A assets |
| **2C — Pilot Side-by-Side QA** | **Codex (Orca worker)** + **`Sculta`** + **Playwright** | Automated side-by-side renders (Original 2010 GLB vs. Pure-Slider Unified Recreation), mesh gate (`NM=0`, `0.0000 mm` collar, zero skin in clothing), cross-wrestler clothing swaps, and all 4 repo gates. | Gates Checkpoint 2 |
| **3A — Customizable attire** | One agent for the shared texture, state and editor work; headless Blender for length maps and shirt meshes | Steps 3A.0 to 3A.5, each reviewed in the creator. | Map and mesh authoring can run beside editor work after 3A.0 |
| **3B — High-poly sliders and pins** | Headless Blender for fitting and new slider shapes; one agent for the sliders, pins and menu | Steps 1 to 4 of Phase 3B, with Jeff, Undertaker and Goldberg rebuilt without morphs. | Measuring can run beside Phase 3A |
| **3 — Roster expansion** | Headless Blender and Playwright | Extend `build_creator2_phase3.py` with source selections and garment masks for each batch. Verify both the geometry and the dressed renders. | 8 in pilot, 49 remaining |
