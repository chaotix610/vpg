# Creator Parts

Run `npm run dev`, open the game at localhost, and choose **Settings → Creator Parts**. The sidebar follows the Character Editor's Appearance categories. **All** shows the entire category, including hidden parts. The table supports search by id or label, inline renaming, and moving checked rows to a folder. When you delete a folder, choose where to move its parts.

Each folder becomes a tab in the game's Appearance picker. **Body → Build** starts with Male for Build 0–12, Female for Build 13–21 and Sculpted for the HD bodies. Head and Face start with one folder each. Hair styles and front hair share sidebar folders and appear in their respective game pickers.

Items with an `hd` key (the "Sculpted" folders of Build, Head, Hair and Facial hair) are the HD Character Editor's sculpted bodies, heads, hairstyles and beard. They can be renamed, moved, reordered and hidden here; their shape comes from `scripts/blender/build_sculpted_bodies.py` and `scripts/build-sculpted-heads.py`, and the preview shows the original part they stand in for.

## Add, clone, or replace a part

- **Add part** starts from a compatible renderer template for the part type. This supplies fit, slot layout, and the base appearance. The new part gets its own saved id.
- **Clone part** copies the selected row's settings and asset references into a new part. Changes to either row's overrides apply to wrestlers using that row.
- Open a row's **Mesh** or **Textures** panel and choose an asset slot. Parts with multiple body-frame or slot variants can have individual overrides. If several slots use the same base asset, the editor can apply the override to all of them.

A mesh import takes a self-contained GLB with a named node containing one indexed triangle mesh and UVs. Match the modular template's coordinate system and origin. Select **GLB uses normalized UVs** for a mesh authored in 0–1 texture coordinates. Props use normalized UVs and attach at the right hand when selected as the wrestler's Favourite Weapon.

## Recolour an imported texture

Use **Use the template's recolour mapping** when the artwork aligns with the original and matches its HD dimensions. This uses the template's indexed mask and palette. For new regions, supply an artwork PNG, a same-size grayscale mask PNG, and a palette. Use black or transparency for pixels that keep the artwork. Each other grayscale value is an index into the palette.

This palette maps mask values 1 and 2 to independent costume swatches. The source colour is the artwork shade represented by that index. For costume swatches, 0 selects the darker end of the ramp and 15 selects the lighter end. Skin and hair entries use the template palette's index.

```json
{
  "1": { "channel": "colour1", "shade": 8, "source": "#777777" },
  "2": { "channel": "colour2", "shade": 8, "source": "#b0b0b0" }
}
```

The editor shows the available channels for the selected part. Use **Generate entries from mask** to seed a palette from the artwork, then adjust its channels and shades. Existing skin and hair swatches work on their respective channels. For attire, **Drawn** preserves the original artwork for the selected channel.

Click **Use mesh** or **Use texture** to apply the asset to your draft, then **Preview on wrestler** to check the slot and the relevant swatches. **Save changes** validates the catalog and writes edits to `data/creator/parts/` and `data/creator/part-folders.json`. It saves uploaded art in `public/assets/characters/creator/custom/`. Commit the catalog and its referenced uploads together to ship the changes to players.
