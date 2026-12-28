# Wrestler Creator

Wrestler Creator is a static, browser-based character creator and 3D previewer. It combines prebuilt body, head, hair, mascot, and accessory meshes with runtime texture compositing. The current data set includes custom 2009 and 2010 parts, roster characters from SvR 2008, 2009, and 2010, and three mascot suits.

This is a proof of concept, not a server application. There is no package install, build step, database, or mesh-generation pipeline in the repository. Babylon.js loads GLB payloads that are stored inside JavaScript files, and `app.js` supplies the application logic.

## Run it

Serve this directory with any static file server. For example:

```sh
cd /home/Development/character-creator
python3 -m http.server 8000
```

Then open `http://localhost:8000/`.

`index.html` can also be opened directly because the data files are plain scripts rather than fetched JSON, but a local server is recommended. An internet connection is required for the Babylon.js 9.40.0 and Babylon.js loaders 9.40.0 scripts loaded from cdnjs. All character data is local.

## Repository map

| Path | Purpose |
| --- | --- |
| `index.html` | Page structure, preview canvas, creator panel, controls, and script includes. |
| `style.css` | Responsive stage and creator-panel styling. |
| `rig.js` | VPG Rig 2.0: bone template, source-bone mapping, re-skinning, and the female rig. Has no Babylon or page dependency, so it also runs in Node. |
| `VPG-RIG.md` | Specification of the rig. |
| `app.js` | State, asset loading, texture compositing, scene setup, posing, UI, persistence, and GLB export. |
| `data/catalog.js` | Assigns `CC.catalog`: kit categories, options, hair, clothing variants, accessories, and roster metadata. |
| `data/m/*.js` | Custom-kit mesh payloads. Each file calls `CC.asset(id, base64GLB)`. |
| `data/r/*.js` | Roster mesh payloads in the same `CC.asset` wrapper. |
| `data/tex09.js` | Assigns the 2009 texture map through `CC.textures('09', ...)`; values are base64 PNGs. |
| `data/tex10.js` | Assigns the 2010 texture map through `CC.textures('10', ...)`; values are base64 PNGs. |
| `data/thumbs.js` | Assigns `CC.thumbs`, a map from asset/roster IDs to base64 WebP preview images. |

The current tree contains 357 custom mesh scripts in `data/m/` and 204 roster mesh scripts in `data/r/`. The roster directory contains 102 `_B` files and 102 `_H` files.

## End-to-end data flow

```text
index.html
  -> Babylon.js and app.js
  -> start() loads catalog.js, thumbs.js, and tex10.js
  -> state describes the selected body, head, layers, colors, and accessories
  -> plan() chooses the required mesh IDs
  -> loadKit() and loadBytes() load the relevant plain-script data files
  -> CC.asset() decodes base64 into a Uint8Array
  -> Babylon LoadAssetContainerAsync() loads each GLB
  -> paint() reads material names and calls recipe() and compose()
  -> composed textures become Babylon RawTextures
  -> VPG.parse() reads each GLB's joints and geometry, and adds normals
  -> VPG.assemble() puts all pieces on one VPG skeleton
  -> fitRig() shows the result and applies the pose
  -> preview, PNG capture, JSON save, or GLB export
```

`start()` initially loads the 2010 texture kit. The 2009 texture kit is loaded on demand by `loadKit('09')`. Script promises, decoded asset bytes, decoded texture pixels, and loaded scene pieces are cached so repeated changes do not reload everything.

## Application state

`newState()` creates the default custom character. The important state fields are:

| Field | Meaning |
| --- | --- |
| `name` | Display name and the basis for downloaded filenames. Saved/imported names are limited to 28 characters. |
| `body.src` | `10` or `09` for a custom kit, a roster ID such as `2010_Cena`, or `mk1`, `mk2`, `mk3` for mascot suits. |
| `body.size` | `ms`, `mm`, `ml`, or `mx`: Lean, Medium, Large, or Super heavy. The 2009 kit exposes only `ms`, `mm`, and `ml`. |
| `body.jacket`, `body.pants` | Keys selecting jacket and pants mesh variants. An empty string means no separate jacket or pants mesh. |
| `body.jtex`, `body.ptex` | Texture variants within the selected jacket or pants mesh. |
| `body.jcolor`, `body.pcolor` | Optional jacket and pants colors; `null` keeps the original texture color. |
| `body.layers` | Map of body category key to `{ id, color }`, such as `trunks`, `top`, `elbow`, or `tatfront`. |
| `head.src` | `10` or `09` for a custom head, or a roster ID. Mascot suits cannot be used as a head source. |
| `head.hair` | Hair ID from the selected kit, or an empty string for bald. |
| `head.special` | Special 2010 head ID such as `e41`, or an empty string. |
| `head.layers` | Map of head category key to `{ id, color }`, such as `face`, `eye`, `paint`, or `mask`. |
| `skin` | Global skin-tone color, or `null` for the original skin texture. |
| `hairColor` | Global hair, eyebrow, and facial-hair color. |
| `inkOver` | `false` places body ink under clothing; `true` places it over clothing. |
| `acc` | Array of `{ kit, id, color }` accessory selections. |
| `height`, `bulk` | Vertical and horizontal/width scale factors. The UI ranges from 0.8 to 1.2. |

A roster selection initially has only `{ src: rosterId, layers: {} }` for its body and head. Its own look is fixed; the UI offers a button to start a custom body or head instead. Custom body and custom head sources can be mixed, and the loader calculates neck offsets to align them.

The seven head-layer keys are `face`, `eye`, `lip`, `paint`, `brow`, `beard`, and `mask`. `layerOf()` stores those in `state.head.layers`; all other category keys are stored in `state.body.layers`. In particular, `mask` is a head layer even though its catalog group is labeled `gear`.

## Catalog and available parts

`data/catalog.js` assigns this top-level structure:

```text
CC.catalog = {
  kits: { '09': { ... }, '10': { ... } },
  roster: [ ... ]
}
```

Each kit record contains:

| Field | Purpose |
| --- | --- |
| `cats` | The 23 selectable texture categories. Each category has a `key`, `label`, `group`, `options`, and optionally `required`, `dye`, or `skin`. |
| `skin` | Maps body size keys to the base skin-texture prefix used by `recipe()`. |
| `hair` | Hair entries with an `id` and, where applicable, a `face` texture name. The UI filters out the blank entry and adds its own Bald choice. |
| `hairMesh` | Hair IDs that need a separate attached hair mesh. It is empty for 2010 and lists the 2009 hair meshes. |
| `special` | Special 2010 head IDs. |
| `acc` | Accessory IDs available in the Extras tab. |
| `jackets`, `pants` | Maps from mesh variant keys to available texture variant keys. |
| `bodies` | Inventory metadata present in the data file. The current `app.js` does not read this field; `plan()` is the authoritative mesh selector. |

The category `group` and per-category `skin` fields are descriptive metadata. The current UI hardcodes its category lists and uses the kit-level `skin` map for body textures. Likewise, `dye: 'hair'` is present on eyebrow and facial-hair categories, but the color-picker condition only special-cases `dye: 'main'`; those layers receive their color from the global `hairColor` in `recipe()`.

### Texture categories

The counts below are catalog options, not separate mesh counts. Most options are texture-only choices applied to an existing body or head mesh.

| Key | UI label | Group | 2010 options | 2009 options | Selection behavior |
| --- | --- | --- | ---: | ---: | --- |
| `face` | Face shape | Head | 15 | 4 | Required; skin-tinted |
| `eye` | Eyes | Head | 13 | 12 | Required |
| `lip` | Lips | Head | 8 | 5 | Optional; skin-tinted |
| `paint` | Face paint | Head | 61 | 46 | Optional; per-layer main color |
| `brow` | Eyebrows | Head | 20 | 15 | Optional; uses hair color |
| `beard` | Facial hair | Head | 31 | 29 | Optional; uses hair color |
| `mask` | Mask | Head | 24 | 23 | Optional; per-layer main color |
| `trunks` | Trunks | Outfit | 26 | 24 | Required; per-layer main color |
| `top` | Top | Outfit | 165 | 137 | Optional; per-layer main color |
| `sleeves` | Sleeves | Outfit | 25 | 23 | Optional; per-layer main color |
| `legs` | Leggings | Outfit | 25 | 23 | Optional; per-layer main color |
| `strap` | Straps & ties | Gear | 16 | 9 | Optional; per-layer main color |
| `elbow` | Elbow pads | Gear | 11 | 11 | Optional; per-layer main color |
| `wrist` | Forearms | Gear | 17 | 17 | Optional; per-layer main color |
| `glove` | Gloves | Gear | 13 | 13 | Optional; per-layer main color |
| `belt` | Belt | Gear | 14 | 13 | Optional; per-layer main color |
| `knee` | Knee pads | Gear | 6 | 6 | Optional; per-layer main color |
| `boot` | Boots | Gear | 12 | 10 | Optional; per-layer main color |
| `tatfront` | Chest graphic | Ink | 33 | 12 | Optional; per-layer main color |
| `tatback` | Back graphic | Ink | 32 | 11 | Optional; per-layer main color |
| `tatarm` | Arm graphic | Ink | 13 | 11 | Optional; per-layer main color |
| `tatleg` | Leg graphic | Ink | 12 | 11 | Optional; per-layer main color |
| `tattrunk` | Trunks graphic | Ink | 29 | 11 | Optional; per-layer main color |

Each option has an `id` and a `tex` object. The keys in `tex` correspond to the part portion of a material slot, and the values are names in the appropriate `CC.tex[kit]` map. For example, a 2010 face option can contain:

```json
{
  "id": "01_01",
  "tex": { "face1": "h01_01_face1" }
}
```

Some options have several texture keys for left/right arms, legs, or other material regions. `catBlock()` builds the option grid and writes the selected ID and optional color into the appropriate layer map. Required categories use their first option when no explicit selection is present. When a layer is selected, a category with `dye: 'main'` gets a per-layer color picker; hair categories use the global hair color, and skin categories use the global skin tone.

The UI category lists are explicitly assembled by the `PAGES` functions in `app.js`:

- Head: `face`, `eye`, `brow`, `lip`, `beard`, `paint`, `mask`.
- Ring attire: `trunks`, `top`, `sleeves`, `legs`.
- Gear: `elbow`, `wrist`, `glove`, `belt`, `knee`, `boot`, `strap`.
- Ink: `tatfront`, `tatback`, `tatarm`, `tatleg`, `tattrunk`.

### Hair, special heads, and accessories

| Kit | Hair choices | How hair geometry is loaded | Special heads | Accessories |
| --- | --- | --- | --- | --- |
| `10` | 37 named choices plus Bald | Hair is included in the selected head GLB; `hairMesh` is empty. | `e41`, `e42`, `e43`, `e44`, labeled Pumpkin, Bear, Panda, Tiger | 40 IDs, loaded as `data/m/10_<id>.js` |
| `09` | 23 named choices plus Bald | A separate `data/m/09_<hair>.js` mesh is attached to the head. | None | 28 IDs, loaded as `data/m/09_<id>.js` |

The 2010 special head IDs are also present as mesh files. The mascot source picker maps `mk1` (Bear) to `e42`, `mk2` (Panda) to `e43`, and `mk3` (Tiger) to `e44`; the Head tab also exposes the Pumpkin head `e41`.

### Roster

`CC.catalog.roster` currently contains 102 entries:

| Year | Count | ID prefix | Mesh location |
| --- | ---: | --- | --- |
| 2008 | 28 | `2008_` | `data/r/<id>_B.js` and `data/r/<id>_H.js` |
| 2009 | 34 | `2009_` | `data/r/<id>_B.js` and `data/r/<id>_H.js` |
| 2010 | 40 | `2010_` | `data/r/<id>_B.js` and `data/r/<id>_H.js` |

Each roster record has an `id`, `year`, `name`, and `neck` position. The nine women also have `female: true`, which puts their body on the 73-bone female rig. Roster thumbnails come from `CC.thumbs[id]`; they are not mesh assets.

## Mesh storage and loading

### The assets are JavaScript-wrapped GLBs

There are no standalone `.glb`, `.gltf`, `.obj`, or modeling-source files in this repository. A mesh file has this form:

```js
CC.asset("10_mm_B", "<base64-encoded GLB bytes>");
```

`CC.asset()` in `app.js` decodes the base64 string with `atob()` and stores the resulting `Uint8Array` in `CC.bytes[id]`. `loadBytes(id)` then loads the appropriate script:

```text
ID starts with 20 -> data/r/<id>.js
any other ID      -> data/m/<id>.js
```

The loaded bytes are passed to:

```js
BABYLON.LoadAssetContainerAsync(CC.bytes[id], scene, {
  pluginExtension: '.glb',
  name: id
})
```

The custom GLBs in the current data set contain geometry and materials, with skeletons on the rigged body and head pieces, but no embedded images. Their textures come from `tex09.js` or `tex10.js`. Every roster GLB contains embedded images/textures, and roster materials are left as authored rather than sent through the custom texture compositor.

The app does not create the character geometry procedurally. It creates the preview shadow disc, calculates missing mesh normals, re-skins the pieces to the VPG rig, composites textures, and writes a new GLB during export; the body and head geometry itself comes from these prebuilt payloads.

### Custom mesh IDs

`plan()` in `app.js` constructs the IDs. Angle brackets below are placeholders, not literal filename characters.

| Piece | ID and resulting file |
| --- | --- |
| Custom body | `<kit>_<size><suffix>_B`, loaded from `data/m/<id>.js`. `<suffix>` is empty, `_j<jacket>`, `_p<pants>`, or `_j<jacket>p<pants>`. Examples: `10_mm_B`, `10_mm_j01_B`, `10_mm_p01_B`, `10_mm_j01p01_B`. |
| Mascot body | `10_mk1_B`, `10_mk2_B`, or `10_mk3_B`, loaded from `data/m/`. |
| 2010 base head | `10_mm_H` or `10_ml_H`, loaded from `data/m/`. |
| 2010 hair head | `10_<hair>_<headSize>_H`, such as `10_a01_mm_H` or `10_e31_ml_H`; `<headSize>` is `mm` or `ml`. |
| 2010 special hair/head | `10_e19` for the special `e19` hair choice; `10_e41` through `10_e44` for special heads. |
| 2009 base head | `09_mm_H` or `09_ml_H`, loaded from `data/m/`. |
| 2009 separate hair | `09_<hair>`, such as `09_h001`, loaded from `data/m/` and marked as an attached piece. |
| Accessory | `<kit>_<accessoryId>`, such as `10_e01` or `09_e001`, loaded from `data/m/` and marked as attached. |
| Roster body | `<rosterId>_B`, loaded from `data/r/`. |
| Roster head | `<rosterId>_H`, loaded from `data/r/`. |

The head size is chosen from the body size by this rule in `plan()`:

```text
custom body size ml or mx -> head size ml
any other body source or size -> head size mm
```

Thus a custom `ms` or `mx` body uses an `mm` or `ml` head mesh as appropriate; it does not require a separate head mesh for every body size. Jacket and pants suffixes select body geometry, while `jtex` and `ptex` select the texture variant inside that geometry.

### Current inventory caveats

The files in `data/m/` are a superset of what the current planner requests. A reachability check of `plan()` finds 303 normally reachable custom-kit IDs, all with corresponding files, plus 54 additional files that the normal UI does not request:

- Five 2009 files with legacy or otherwise unselected sizes: `09_m_B`, `09_mt_B`, `09_m_H`, `09_mt_H`, and `09_ms_H`.
- Forty-five 2009 head files whose IDs include jacket or pants suffixes. The current 2009 planner requests only `09_mm_H` or `09_ml_H`, plus a separate hair mesh when needed.
- Four 2010 `p04` head files: `10_ms_p04_H`, `10_mm_p04_H`, `10_ml_p04_H`, and `10_mx_p04_H`.

These are still valid GLB payloads; they are simply not selected by the current `plan()` rules.

There is also an import edge case: `valid()` does not revalidate `body.size` against the selected kit. The UI offers only sizes in the kit's `skin` map and resets the size when changing source, but a hand-edited or imported 2009 state with `size: 'mx'` can make `plan()` request missing `09_mx...` body files and fail to load them.

### Material naming contract

Custom-kit materials use this name format:

```text
<class>:<part>|<defaultTextureName>|<wrap>
```

Examples found in the custom GLBs:

```text
b:body1|b01_01_body1|RC
h:face1|h01_01_face1|CC
j:body1|j01_01_body1|CC
p:pants1|p01_01_pants1|CC
o:a01_hair1|a01_hair1|RC
o:e01_1|e01_1|CC
```

The classes are:

| Class | Meaning |
| --- | --- |
| `h` | Head material. |
| `b` | Body material. |
| `j` | Jacket material. |
| `p` | Pants material. |
| `k` | Mascot-suit material. |
| `o` | Other material, including hair, special heads, and accessories. |

`part` is used to look up the correct entry in a catalog option's `tex` object. `defaultTextureName` is a key in `CC.tex[kit]` and is the fallback texture. The two wrap characters select texture addressing: `C` means clamp, `R` means repeat, and `M` means mirror. `paint()` applies these settings to the generated Babylon texture.

Roster material names do not use this contract. Since roster pieces have no `kit` property, `paint()` returns without repainting them and their embedded textures remain intact.

## Texture compositing

### Recipes

`recipe(kit, slot, def, piece)` turns one material and the current state into an ordered list of layers:

```text
[textureName, color, kind]
```

Layers are composited bottom first. The class portion of the material slot controls the recipe:

| Class | Recipe behavior |
| --- | --- |
| `h` | Handles face, eyes, lips, face paint, eyebrows, facial hair, masks, and the hairline texture. Other head materials, such as teeth, retain their default texture. Required face/eye selections fall back to the first catalog option. |
| `b` | Starts with the size-appropriate skin texture, then adds ink and the selected top, sleeves, legs, straps, elbow, wrist, glove, knee, and boot layers. Trunk materials use the trunks, trunks-ink, and belt recipe instead. |
| `j` | Replaces the default jacket texture variant with `body.jtex`, applies `body.jcolor`, and can add front/back ink when ink is over clothing. |
| `p` | Replaces the default pants texture variant with `body.ptex`, applies `body.pcolor`, and adds a selected belt overlay when appropriate. |
| `k` | Uses the mascot material's default texture with the body jacket color. |
| `o` | Uses the default hair, special-head, or accessory texture. Accessory color comes from the accessory state; hair uses `hairColor`; special-head materials can retain their original color. |

### Pixels, color, and alpha

`px(kit, name)` obtains a base64 PNG from `CC.tex[kit]`, decodes it into an image, draws it to a canvas, and caches the resulting `ImageData`.

`compose(kit, slot, def, piece)` then:

1. Resolves the recipe and loads each named texture, falling back to the material default when necessary.
2. Applies `tintSkin()` for skin layers. This scales RGB channels relative to the reference skin color `[196, 132, 109]`.
3. Applies `dye()` for hair and main-color layers. It uses HSV-style hue, saturation, and value calculations and a dominant-hue histogram to preserve shading while blending toward the requested color. Hair mode recolors non-transparent pixels; main mode selects a dominant color band.
4. Alpha-composites each layer over the previous result, scaling coordinates if layer dimensions differ.
5. Chooses `OPAQUE`, `MASK`, or `BLEND` alpha behavior from the resulting alpha channel.

`paint()` creates a nearest-sampled Babylon `RawTexture`, applies the material's wrap and alpha settings, and saves the composed image in `p.images` for the exporter. If `state.skin` or a layer color is `null`, the corresponding original color is retained.

## Assembly, attachment, and posing

`build()` performs the scene assembly after `plan()` has produced a list of piece descriptors:

1. Load the required texture kits, then load the required mesh scripts in parallel.
2. Load each GLB into an asset container, reusing an existing container when the same piece is still selected.
3. Paint custom materials and check a build token so a stale asynchronous build is discarded.
4. `takeParts()` keeps the loaded meshes and materials, discards the game skeleton, and calls `VPG.parse()` for the piece's joints and geometry. The source game models do not provide usable normals, so `parse()` averages face normals at matching positions.
5. Calculate each piece's offset. A head is moved by the difference between the body neck and head neck positions. Custom kits and mascot suits use `NECK = [0, 16.738, 0]`; roster entries use their catalog `neck` value. Hair and accessories are placed at the head joint.
6. `fitRig()` calls `VPG.assemble()`, builds one Babylon skeleton from the result, gives every mesh its new geometry and weights, and applies the pose. It runs again while a proportion slider moves.
7. Apply the selected shading view.

### VPG Rig 2.0

The source files use two different game skeletons (2009/2010 and 2008). `rig.js` converts them in memory; the files in `data/` are unchanged. Whatever parts are combined, the wrestler ends up on one skeleton with the bone names, order, parents, and rest rotations in `VPG-RIG.md`: 71 bones, or 73 on the female rig.

- **Mapping.** `NAMES` lists the VPG bone for every source bone. Facial bones join `Head`. The 2008 rig's fourth spine bone joins `spine_03`. The 2009/2010 rigs have no equivalent of `spine_02`, so that bone is placed in proportion and carries no weights.
- **Joint positions.** Bones sit on the wrestler's own joints. Bones the games do not have (separate fingers, leaves, IK and socket helpers) are placed from the template, scaled to the hand or foot. The games model the four fingers as one block, which follows the `middle` bones.
- **Size.** Units are metres. Each body is scaled so its hips are at the template's height (0.9321 m) with its soles at Y = 0, which keeps feet planted when VPG clips play. Width is built into the geometry and joints. The remaining size difference, including Height, is one uniform scale on `Armature`. It is 1 for 2009/2010 bodies at 100% height.
- **Attached pieces.** Hair and accessories are skinned fully to `Head`, so every mesh shares the same skin.
- **Female rig.** `addBreasts()` uses the method and settings of `add-breast-bones.mjs` in the VPG repository. It changes the weights of the body piece only.

The scene is a right-handed Babylon scene with an arc-rotate camera, a transparent clear color, lights, and a generated shadow disc. `frame()` adjusts the camera for full-body, close-up, pose, and character-height changes.

### Poses and shading

`POSES` defines Stand, Guard, Victory, and T-pose by VPG bone name. `applyPose()` converts the requested rotations to quaternions about world axes, mirrors them for the right side, and combines them with each bone's rest rotation.

The shading menu has five preview modes:

| Mode | Behavior |
| --- | --- |
| Textured | Texture colors without stage lighting. |
| Textured + lighting | Textures with the stage lights. |
| Wireframe | Wireframe material. |
| Clay | Clay material with camera-facing fill lighting. |
| Clay + lighting | Clay material with the stage lights. |

These are preview-only material substitutions. Export always uses textured materials; custom pieces use the composed textures, while roster pieces retain their embedded textures.

## Creator UI

`TABS` and `PAGES` in `app.js` build the controls:

| Tab | Main function | What it does |
| --- | --- | --- |
| Roster | `PAGES.roster` | Shows saved characters, search, New, Open file, and the roster thumbnail grid. |
| Head | `PAGES.head` | Selects head source, skin and hair colors, hair, special heads, and head layers. |
| Body | `PAGES.body` | Selects body source, physique, skin tone, height, and width. |
| Outfit | `PAGES.outfit` | Selects jacket/pants mesh variants, their textures and colors, and ring attire. |
| Gear | `PAGES.gear` | Selects straps, pads, gloves, belts, and boots. |
| Ink | `PAGES.ink` | Selects tattoos/logos and whether they sit on skin or over clothes. |
| Extras | `PAGES.extras` | Adds, removes, and recolors hats, masks, glasses, and other accessories. |

The stage controls select pose, full-body or face camera, and shading mode. The footer provides Randomize, Save, Picture, and Export GLB. Randomize builds a new character from the 2010 catalog rather than randomizing a roster mesh.

## Saving, opening, and capturing

Persistence uses `localStorage` through the `store` helper:

- `wc.current` stores the current state and is updated by `persist()`.
- `wc.mine` stores the saved-character array shown in the Roster tab.

Save (`saveMine()`) inserts or replaces a saved entry by name in `wc.mine` and also downloads the state as `<slug>.json`. Open file reads a `.json` file and passes it through `valid()` before loading it. `valid()` checks source IDs, limits the name length, filters accessories to known catalog entries, and ensures the layer objects exist.

Picture renders the current scene and downloads the canvas as `<slug>.png`. The filename slug replaces characters outside `\w` and `-` with underscores.

## GLB export

`exportGlb()` is a custom glTF 2.0 writer, not a Babylon scene serializer. It writes the same `VPG.assemble()` result that the preview shows:

```text
Armature            (uniform scale, only when it is not 1)
├─ <piece id>       (one skinned mesh per body, head, hair, and accessory)
└─ root             (the VPG skeleton)
```

1. It writes the 71 or 73 bones in joint order and one skin, `VPG_Rig_2_0`, which all meshes share.
2. It writes each piece's positions, normals, UVs, vertex colors, joints, and weights. Every primitive has its own buffer views.
3. For each custom painted material, it converts the composed image to a PNG with a canvas, embeds that PNG, and connects it as the material's `baseColorTexture`. Alpha mode comes from the composed result, and sampler wrapping comes from the original material's wrap flags.
4. Roster materials retain their original embedded textures. All materials keep the source files' `KHR_materials_unlit` flag.
5. It writes the GLB header, JSON chunk, and binary chunk, then downloads `<slug>.glb`.

The file is always in the rest pose (T-pose), whatever pose the preview shows, and contains no animation. The character name is the scene name.

## Adding or replacing assets

To add a texture-only option, add its PNG base64 value to the appropriate `data/tex09.js` or `data/tex10.js` map and add an option with the correct `tex` mapping to `data/catalog.js`. No new mesh is needed unless the option changes geometry.

To add a mesh:

1. Create a GLB with the required geometry, material names, and a skeleton for rigged parts. The bones must use one of the source naming styles in `NAMES` in `rig.js`; the rest pose must be the T-pose, with the mesh node at the origin.
2. Base64-encode the GLB and wrap it as `CC.asset('<id>', '<base64>')` in `data/m/<id>.js` for a custom part or `data/r/<id>.js` for a roster part. The ID must match the filename and the ID produced by `plan()`.
3. For custom parts, keep the `class:part|defaultTexture|wrap` material contract and provide the referenced textures in the kit texture map.
4. For roster parts, add the roster record and its `neck` (and `female` if needed), plus `_B` and `_H` files. Add a thumbnail to `CC.thumbs` if it should appear in the roster grid.
5. If the new geometry needs a new variant not produced by the current `plan()` rules, update `plan()` as well.

## Console and automation hooks

The app exposes `window.CC` for debugging and automation. In addition to the data loaders, it exposes getters for `state`, `pieces`, `rig` (the `VPG.assemble()` result), and `bones` (the preview's bone nodes by name), and methods including `set()`, `pickRoster()`, `randomize()`, `newState()`, `customBody()`, `customHead()`, `compose()`, `exportGlb()`, `setView()`, and `setShading()`. `CC.ready` is the startup promise, and `CC.idle()` returns the current build promise.
