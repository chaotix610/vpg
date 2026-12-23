import type { ComposedTile, DecodedRgbaPng } from "@/content/characterLook";
import { averageTileColour, looksLikeSkin, type Rgb, type TexturedPart } from "./hdThroat";

/**
 * Colours and fits the sculpted heads and their hair (`sculpted/heads.json`).
 *
 * Every head is painted in one common skin colour and every hairstyle in grey, so the
 * wrestler's own colours only have to be multiplied in.
 */

export function hexRgb(hex: string): Rgb {
  const value = Number.parseInt(hex.slice(1), 16);
  return [value >> 16, (value >> 8) & 255, value & 255];
}

export interface HeadPaint {
  /** The wrestler's skin and hair colours. */
  readonly skin: Rgb;
  readonly hair: Rgb;
  /** What the pictures are painted in. */
  readonly paintedSkin: Rgb;
  readonly grey: number;
}

/** Colours a head by its mask (red: skin, green: hair), or a picture that is all hair without one. */
export function paintHead(picture: DecodedRgbaPng, mask: DecodedRgbaPng | null, paint: HeadPaint): Uint8ClampedArray {
  const { rgba } = picture;
  if (mask && mask.rgba.length !== rgba.length) throw new Error("a head's picture and mask differ in size");
  const out = new Uint8ClampedArray(rgba);
  const skin = paint.skin.map((value, c) => value / paint.paintedSkin[c] - 1);
  const hair = paint.hair.map((value) => value / paint.grey - 1);
  for (let at = 0; at < rgba.length; at += 4) {
    const s = mask ? mask.rgba[at] / 255 : 0;
    const h = mask ? mask.rgba[at + 1] / 255 : 1;
    if (!s && !h) continue;
    for (let c = 0; c < 3; c += 1) out[at + c] = rgba[at + c] * (1 + s * skin[c] + h * hair[c]);
  }
  return out;
}

/** Where the body's skin meets the neck, in metres: around the collar line, above the chest. */
const COLLAR = { from: 1.425, halfWidth: 0.105 } as const;

/**
 * The colour the body's skin really has around the collar, which its pictures paint a little apart
 * from the palette's. Without bare skin there it is the palette's.
 */
export function collarSkin(body: readonly TexturedPart[], skin: Rgb): Rgb {
  const found: Rgb[] = [];
  for (const part of body) {
    const { positions, uvs } = part.data;
    if (!uvs) continue;
    for (let v = 0; v < positions.length / 3; v += 1) {
      if (positions[v * 3 + 1] < COLLAR.from || Math.abs(positions[v * 3]) > COLLAR.halfWidth) continue;
      const colour = averageTileColour(part.tile, [[uvs[v * 2], uvs[v * 2 + 1]]], part.wrap);
      if (colour && looksLikeSkin(colour, skin)) found.push(colour);
    }
  }
  if (found.length < 8) return skin;
  return [0, 1, 2].map((c) => found.map((colour) => colour[c]).sort((a, b) => a - b)[found.length >> 1]) as Rgb;
}

/** Below the chin a sculpted head is plain neck, which shades like the body it runs into. */
const NECK_TOP = 1.5;

export function neckVertices(positions: ArrayLike<number>): Uint8Array {
  return Uint8Array.from({ length: positions.length / 3 }, (_, v) => (positions[v * 3 + 1] < NECK_TOP ? 1 : 0));
}

/** The middle of the head, in metres on the HD rig. */
const CENTRE: Rgb = [0, 1.64, -0.012];
const COLUMNS = 72;
const ROWS = 36;
/** How far below a hat hair and skin stay, in metres. */
const GAP = { hair: 0.005, buriedHair: 0.012, skin: 0.01 } as const;
/** Hair that is pressed to the head stays this far off the skin, in metres. */
const OFF_SKIN = 0.004;
/** Skin further below the middle of the head than this belongs to the jaw and neck, in metres. */
const LOWEST = -0.1;
/** How much further out hair and skin may stand for every cell that they come down from under a hat, in metres. */
const FLARE = { hair: 0.012, skin: 0.02 } as const;

/** Distance from the middle of the head, and the cell of the sphere around it. */
function direction(p: ArrayLike<number>, at: number): { far: number; cell: number } {
  const [x, y, z] = [p[at] - CENTRE[0], p[at + 1] - CENTRE[1], p[at + 2] - CENTRE[2]];
  const far = Math.hypot(x, y, z) || 1e-6;
  const column = Math.floor((Math.atan2(x, z) / (2 * Math.PI) + 0.5) * COLUMNS) % COLUMNS;
  const row = Math.min(ROWS - 1, Math.floor((Math.acos(y / far) / Math.PI) * ROWS));
  return { far, cell: row * COLUMNS + column };
}

/** Something worn on the head. Where its picture is see-through it covers nothing. */
export interface Headgear {
  readonly positions: ArrayLike<number>;
  readonly indices: ArrayLike<number>;
  /** From 0 to 1 across the picture, repeating. */
  readonly uvs: ArrayLike<number>;
  readonly rgba: ArrayLike<number>;
  readonly width: number;
  readonly height: number;
  /** Painted on the head itself, which therefore keeps its shape there. */
  readonly painted?: boolean;
}

/** Goes over a mesh closely enough to meet every cell of the sphere, but for the narrow ones near the crown. */
function overSurface(
  mesh: Pick<Headgear, "positions" | "indices">,
  visit: (far: number, cell: number, corners: readonly number[], shares: readonly number[]) => void,
): void {
  const STEPS = 6;
  const spot = [0, 0, 0];
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const corners = [mesh.indices[t], mesh.indices[t + 1], mesh.indices[t + 2]];
    for (let i = 0; i <= STEPS; i += 1) {
      for (let j = 0; j <= STEPS - i; j += 1) {
        const shares = [1 - (i + j) / STEPS, i / STEPS, j / STEPS];
        for (let k = 0; k < 3; k += 1) spot[k] = corners.reduce((sum, corner, n) => sum + mesh.positions[corner * 3 + k] * shares[n], 0);
        const { far, cell } = direction(spot, 0);
        visit(far, cell, corners, shares);
      }
    }
  }
}

/** Lets every cell be at most `rise` further out than the one above or below it. */
function levelled(reach: Float32Array, rise: number, sweeps: number, rows = ROWS): void {
  for (let sweep = 0; sweep < sweeps; sweep += 1) {
    for (let i = 0; i < reach.length; i += 1) {
      const cell = sweep % 2 ? reach.length - 1 - i : i;
      const [row, column] = [Math.floor(cell / COLUMNS), cell % COLUMNS];
      if (row >= rows) continue;
      const beside = Math.min(reach[row * COLUMNS + ((column + 1) % COLUMNS)], reach[row * COLUMNS + ((column + COLUMNS - 1) % COLUMNS)]);
      const along = Math.min(row ? reach[cell - COLUMNS] : Infinity, row < ROWS - 1 ? reach[cell + COLUMNS] : Infinity);
      reach[cell] = Math.min(reach[cell], beside + rise * Math.sin(((row + 0.5) / ROWS) * Math.PI), along + rise);
    }
  }
}

/** How near the hats come to the middle of the head in every direction. */
function hatReach(hats: readonly Headgear[]): Float32Array {
  const reach = new Float32Array(COLUMNS * ROWS).fill(Infinity);
  for (const hat of hats) {
    const pixel = (axis: number, size: number, corners: readonly number[], shares: readonly number[]) => {
      const value = corners.reduce((sum, corner, n) => sum + hat.uvs[corner * 2 + axis] * shares[n], 0);
      return Math.min(size - 1, Math.floor((value - Math.floor(value)) * size));
    };
    overSurface(hat, (far, cell, corners, shares) => {
      if (far >= reach[cell]) return;
      const at = pixel(1, hat.height, corners, shares) * hat.width + pixel(0, hat.width, corners, shares);
      if (hat.rgba[at * 4 + 3] >= 128) reach[cell] = far;
    });
  }
  // Close to the crown the cells are so narrow that some are passed over.
  if (reach.some((far) => far < Infinity)) levelled(reach, 0, 4, 3);
  return reach;
}

function heldIn(positions: Float32Array, limits: ArrayLike<number>, lowest: number): Float32Array {
  const out = new Float32Array(positions);
  for (let at = 0; at < out.length; at += 3) {
    if (out[at + 1] - CENTRE[1] < lowest) continue;
    const { far, cell } = direction(out, at);
    const limit = limits[cell];
    if (far <= limit) continue;
    for (let k = 0; k < 3; k += 1) out[at + k] = CENTRE[k] + ((out[at + k] - CENTRE[k]) * limit) / far;
  }
  return out;
}

/** The cells around one, across the back of the head but not over the crown. */
function neighbours(cell: number): number[] {
  const [row, column] = [cell - (cell % COLUMNS), cell % COLUMNS];
  return [row + ((column + 1) % COLUMNS), row + ((column + COLUMNS - 1) % COLUMNS), cell - COLUMNS, cell + COLUMNS].filter(
    (other) => other >= 0 && other < COLUMNS * ROWS,
  );
}

type Shape = Pick<Headgear, "indices"> & { readonly positions: Float32Array };

/**
 * Fits a head and its hair under what is worn on it. Both are held together at the hat's edge and
 * soon have their own shape again below it. Where hair hides the skin, the skin makes room for the
 * hair; elsewhere hair stays clear of it. A head that is larger than the `skull` the hair was made
 * for shrinks to that. Returns new positions.
 */
export function tuckedUnder(
  hats: readonly Headgear[],
  head: Shape,
  hair: Shape | null,
  skull?: Shape,
): { head: Float32Array; hair: Float32Array | null } {
  const covered = hatReach(hats);
  const painted = hatReach(hats.filter((hat) => hat.painted)).map((far) => (far < Infinity ? 1 : 0));
  const skinLimit = hatReach(hats.filter((hat) => !hat.painted));
  levelled(skinLimit, FLARE.skin, 4);
  const bare = new Float32Array(COLUMNS * ROWS);
  if (skull) overSurface(skull, (far, cell) => (bare[cell] = Math.max(bare[cell], far)));
  skinLimit.forEach((far, cell) => {
    skinLimit[cell] = painted[cell] ? Infinity : Math.min(far - GAP.skin, bare[cell] || Infinity);
  });
  if (!hair) return { head: heldIn(head.positions, skinLimit, LOWEST), hair: null };

  const hairy = new Uint8Array(COLUMNS * ROWS);
  overSurface(hair, (_, cell) => (hairy[cell] = 1));
  const hidden = hairy.map((over, cell) => (over && neighbours(cell).every((other) => hairy[other]) ? 1 : 0));
  const surface = new Float32Array(COLUMNS * ROWS);
  overSurface({ positions: heldIn(head.positions, skinLimit, LOWEST), indices: head.indices }, (far, cell) => {
    surface[cell] = Math.max(surface[cell], far);
  });
  const hairLimit = covered.slice();
  levelled(hairLimit, FLARE.hair, 4);
  hairLimit.forEach((far, cell) => {
    // Large pieces of hair cut corners, so hair stays well inside where nobody sees it.
    const buried = [cell, ...neighbours(cell)].every((other) => covered[other] < Infinity);
    hairLimit[cell] = far - (buried ? GAP.buriedHair : GAP.hair);
    if (hidden[cell] && !painted[cell]) {
      skinLimit[cell] = Math.min(skinLimit[cell], hairLimit[cell] - OFF_SKIN * 2);
    } else if (covered[cell] === Infinity) {
      // Hair lies in larger pieces than the cells, so it also has to clear the skin next to it.
      const skin = Math.max(surface[cell], ...neighbours(cell).map((other) => surface[other]));
      hairLimit[cell] = Math.max(hairLimit[cell], skin + OFF_SKIN);
    }
  });
  return { head: heldIn(head.positions, skinLimit, LOWEST), hair: heldIn(hair.positions, hairLimit, -Infinity) };
}

/**
 * Caps, bandanas and hoods are partly painted on the original heads. This keeps what they changed
 * on the tile of a head or face that is also composed without them (`bare`), so that a sculpted
 * head can wear it. Null when nothing did.
 */
export function headgearPicture(
  tile: ComposedTile & { readonly rgba: Uint8ClampedArray },
  bare: Pick<ComposedTile, "indices">,
): Uint8ClampedArray | null {
  const worn = tile.indices.map((index, i) => (index === bare.indices[i] ? 0 : 1));
  if (!worn.includes(1)) return null;
  const [width, height] = [tile.pixelWidth ?? tile.width, tile.pixelHeight ?? tile.height];
  const out = new Uint8ClampedArray(tile.rgba);
  const cell = (x: number, y: number) =>
    worn[Math.min(tile.height - 1, Math.max(0, y)) * tile.width + Math.min(tile.width - 1, Math.max(0, x))];
  for (let y = 0; y < height; y += 1) {
    const v = ((y + 0.5) * tile.height) / height - 0.5;
    const [top, down] = [Math.floor(v), v - Math.floor(v)];
    for (let x = 0; x < width; x += 1) {
      const u = ((x + 0.5) * tile.width) / width - 0.5;
      const [left, right] = [Math.floor(u), u - Math.floor(u)];
      // The indices are four times as coarse as the picture, so the edge runs smoothly between them.
      const share =
        (cell(left, top) * (1 - right) + cell(left + 1, top) * right) * (1 - down) +
        (cell(left, top + 1) * (1 - right) + cell(left + 1, top + 1) * right) * down;
      const at = (y * width + x) * 4 + 3;
      out[at] = Math.round(tile.rgba[at] * share);
    }
  }
  return out;
}
