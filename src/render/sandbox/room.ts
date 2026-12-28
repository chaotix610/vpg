import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { CreateGround } from "@babylonjs/core/Meshes/Builders/groundBuilder";
import { CreatePlane } from "@babylonjs/core/Meshes/Builders/planeBuilder";
import type { Scene } from "@babylonjs/core/scene";

const WALL_HEIGHT = 5;
const WALLS = [
  { name: "NORTH", x: 0, z: 1, colour: "#4a5f86" },
  { name: "EAST", x: 1, z: 0, colour: "#7a5a50" },
  { name: "SOUTH", x: 0, z: -1, colour: "#5d6f58" },
  { name: "WEST", x: -1, z: 0, colour: "#6d5a80" },
] as const;

/**
 * A square room: a floor with a line every metre, and four walls named after
 * their compass direction, because the D-pad moves in those directions.
 * The walls only face inwards, so a camera outside the room looks through them.
 */
export function buildRoom(scene: Scene, halfSize: number): void {
  const size = halfSize * 2;

  const floor = CreateGround("floor", { width: size, height: size }, scene);
  floor.receiveShadows = true;
  const floorMaterial = matte("floor", scene);
  // Two by two metres, repeated: the tiles alternate like a chessboard.
  const tiles = new DynamicTexture("floorTiles", { width: 512, height: 512 }, scene, true);
  const paint = tiles.getContext();
  for (const [x, y] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
    paint.fillStyle = (x + y) % 2 ? "#6b7078" : "#777c85";
    paint.fillRect(x * 256, y * 256, 256, 256);
    paint.strokeStyle = "#4b5058";
    paint.lineWidth = 4;
    paint.strokeRect(x * 256, y * 256, 256, 256);
  }
  tiles.update();
  tiles.wrapU = tiles.wrapV = Texture.WRAP_ADDRESSMODE;
  tiles.uScale = tiles.vScale = size / 2;
  tiles.anisotropicFilteringLevel = 8;
  floorMaterial.diffuseTexture = tiles;
  // Light on a material is capped at 1, and the lights add up to more: without this the shadows would be lost.
  floorMaterial.diffuseColor = new Color3(0.6, 0.6, 0.6);
  floor.material = floorMaterial;

  for (const { name, x, z, colour } of WALLS) {
    const wall = CreatePlane(`wall${name}`, { width: size, height: WALL_HEIGHT }, scene);
    wall.position.set(x * halfSize, WALL_HEIGHT / 2, z * halfSize);
    wall.rotation.y = Math.atan2(x, z);
    const material = matte(`wall${name}`, scene);
    const picture = new DynamicTexture(`wall${name}Picture`, { width: 2048, height: 512 }, scene, true);
    const wallPaint = picture.getContext() as CanvasRenderingContext2D;
    wallPaint.fillStyle = colour;
    wallPaint.fillRect(0, 0, 2048, 512);
    wallPaint.fillStyle = "rgba(0, 0, 0, 0.28)";
    wallPaint.fillRect(0, 480, 2048, 32);
    wallPaint.fillStyle = "rgba(255, 255, 255, 0.3)";
    wallPaint.font = "bold 150px sans-serif";
    wallPaint.textAlign = "center";
    wallPaint.fillText(name, 1024, 230);
    picture.update();
    picture.anisotropicFilteringLevel = 8;
    // Evenly bright, whichever way the light falls, so that every name can be read.
    material.disableLighting = true;
    material.emissiveTexture = picture;
    wall.material = material;
  }
}

function matte(name: string, scene: Scene): StandardMaterial {
  const material = new StandardMaterial(`${name}Material`, scene);
  material.specularColor = Color3.Black();
  return material;
}
