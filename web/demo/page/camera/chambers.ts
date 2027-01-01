// The insides of the printers that have a camera here, as it sees them.
import * as THREE from "three";
import { printerCamera, type PrinterCamera, type Vec3 } from "../../../src/printerCameras";
import type { Pose } from "./pose";
import { handwriting, Kind, outline, rounded, Solids } from "./solids";

export interface Chamber {
  solids: Solids;
  /** Where the head waits when it isn't printing: bed X and Y. */
  parked: [x: number, y: number];
  /** Move the bed and the head. Says how high the bed is then, and a point
   *  of the head that its shading goes along with. */
  place(pose: Pose): { bed: number; hand: Vec3 };
  /** What the head's sticker says. */
  label(name: string): void;
}

/** A name on the head, as people put there. */
function named(stick: (says: THREE.Texture) => void): (name: string) => void {
  const written = new Map<string, THREE.Texture>();
  return name => {
    const says = written.get(name) ?? handwriting(name, 512, 160, 104);
    written.set(name, says);
    stick(says);
  };
}

/** A Bambu Lab X1 Carbon, measured off a real one's picture. Its camera is
 *  at the front left and its bed goes down, so 0 is the height of the nozzle. */
function x1c(camera: PrinterCamera): Chamber {
  const solids = new Solids(camera);
  const { scene } = solids;
  const [bed, head, gantry] = [solids.group(), solids.group(), solids.group()];
  const [SIDE, BACK] = [305, 266];

  solids.box(scene, Kind.panel, 1, [SIDE, SIDE + 4], [-120, BACK + 60], [0, 89]);
  solids.box(scene, Kind.deep, 0.5, [SIDE - 3, SIDE + 4], [-120, BACK + 60], [89, 190]);
  solids.box(scene, Kind.tab, 0.62, [SIDE - 6, SIDE - 3], [44, 132], [101, 111]);
  solids.box(scene, Kind.panel, 0.93, [SIDE, SIDE + 4], [-120, BACK], [-420, -22]);
  solids.box(scene, Kind.band, 0.42, [SIDE - 7, SIDE + 3], [-120, BACK], [-22, -2.5]);
  // The back wall, and the slot its screw turns in.
  solids.box(scene, Kind.wall, 0.66, [-160, 122], [BACK, BACK + 34], [-420, -6]);
  solids.box(scene, Kind.wall, 0.66, [152, SIDE], [BACK, BACK + 34], [-420, -6]);
  solids.box(scene, Kind.deep, 0.22, [118, 156], [BACK + 20, BACK + 24], [-420, -8]);
  solids.rod(scene, Kind.rod, 0.95, [150, BACK + 8, -8], [150, BACK + 8, -400], 1.6);
  solids.box(scene, Kind.deep, 0.6, [-160, SIDE], [BACK + 62, BACK + 66], [-10, 190]);
  solids.box(scene, Kind.band, 0.5, [-160, SIDE], [BACK + 50, BACK + 62], [92, 116]);
  solids.box(scene, Kind.darkHead, 0.55, [222, 246], [BACK + 30, BACK + 48], [16, 76]);
  // The chute for what the nozzle spits out.
  solids.front(scene, Kind.sheet, 0.84, outline([46, -7], [103, -9], [103, -74], [86, -101], [53, -88]), [0, BACK - 9, 0], 9);
  // The rod and belt along the right, and a rod and screw of the bed's.
  solids.rod(scene, Kind.rod, 1, [291, -60, 61], [291, BACK + 40, 61], 3.6);
  solids.box(scene, Kind.band, 0.45, [290, 292], [-60, BACK + 40], [73, 80]);
  solids.rod(scene, Kind.rod, 1, [290, 54, -10], [290, 54, -420], 4);
  solids.rod(scene, Kind.darkHead, 0.6, [294, 27, -12], [294, 27, -420], 4.2);
  solids.box(scene, Kind.darkHead, 0.5, [276, SIDE], [12, 68], [-13, -6]);

  // From its top down: the sheet, with the tab it's pulled off by, and the plate.
  solids.slab(bed, Kind.bed, 0.86, rounded(262, 262, 8), [128, 128, -2], 2);
  solids.slab(bed, Kind.darkHead, 0.5, rounded(268, 268, 12), [128, 128, -14], 11);
  solids.slab(bed, Kind.tab, 1, outline([259, 62], [272, 74], [272, 140], [259, 152]), [0, 0, -2], 1.6);
  solids.rod(bed, Kind.darkHead, 0.7, [290, 54, -12], [290, 54, 4], 7.5);
  solids.rod(bed, Kind.darkHead, 0.7, [294, 27, -12], [294, 27, 2], 8);
  solids.box(bed, Kind.darkHead, 0.5, [258, 300], [14, 68], [-14, -8]);

  // From the nozzle's tip up.
  const COVER = -35;
  solids.slab(head, Kind.head, 1.06, rounded(51, 56, 8), [-1, COVER + 28, 23], 64, 4);
  solids.slab(head, Kind.darkHead, 0.4, rounded(46, 50, 5), [-1, COVER + 27, 9], 14, 1.5);
  solids.slab(head, Kind.darkHead, 0.5, rounded(20, 22, 3), [0, 0, 4.2], 6);
  solids.rod(head, Kind.head, 0.95, [0, 0, 0], [0, 0, 4.4], 0.6, 18, 3.6);
  solids.fan(head, [-3, COVER, 52], 16.5);
  solids.box(head, Kind.deep, 0.25, [-27.2, -26.2], [COVER + 17, COVER + 27], [34, 78]);
  const stick = solids.sticker(head, [-1.5, COVER - 0.5, 29], 31, 9.6);

  // What goes along with it in Y only: the two rods it slides on.
  for (const z of [41, 81]) solids.rod(gantry, Kind.rod, 0.6, [-160, 10, z], [285, 10, z], 4.4);
  for (const z of [53, 71]) solids.box(gantry, Kind.band, 0.5, [-160, 285], [7, 9], [z - 2.8, z + 2.8]);
  solids.slab(gantry, Kind.darkHead, 0.5, rounded(24, 44, 5), [288, 12, 34], 54, 2);

  return {
    solids,
    parked: [98, 251],
    place({ x, y, gap }) {
      bed.position.z = -gap;
      head.position.set(x, y, 0);
      gantry.position.y = y;
      return { bed: -gap, hand: [x, y, 40] };
    },
    label: named(stick),
  };
}

/** Made up: these printers have whatever webcam their owner fitted, so the
 *  app knows no place for it, and has no 3D model to lay over its picture. */
const WEBCAM: PrinterCamera = {
  width: 1280,
  height: 720,
  position: [4, -64, 94],
  yaw: -36,
  pitch: -15,
  roll: 0,
  focal: 960,
  curve: -0.05,
  centre: [0, 0],
};

/** A Voron 2.4 with a 350 mm bed. That stays where it is, at 0, and the
 *  whole gantry goes up. */
function voron(): Chamber {
  const solids = new Solids(WEBCAM);
  const { scene } = solids;
  const [head, beam, gantry] = [solids.group(), solids.group(), solids.group()];
  const [LEFT, RIGHT, FRONT, BACK, FLOOR, TOP] = [-62, 412, -70, 408, -34, 430];

  // The floor, the walls, and the frame they're screwed to.
  solids.box(scene, Kind.sheet, 0.7, [LEFT, RIGHT], [FRONT, BACK], [FLOOR - 4, FLOOR]);
  solids.box(scene, Kind.wall, 0.8, [LEFT, RIGHT], [BACK, BACK + 4], [FLOOR, TOP]);
  solids.box(scene, Kind.panel, 0.95, [RIGHT, RIGHT + 4], [FRONT, BACK], [FLOOR, TOP]);
  const post = (x: number, y: number) => {
    solids.box(scene, Kind.band, 0.5, [x, x + 20], [y, y + 20], [FLOOR, TOP]);
    solids.box(scene, Kind.deep, 0.2, [x + 7, x + 13], [y - 0.4, y], [FLOOR, TOP]);
    solids.box(scene, Kind.deep, 0.2, [x - 0.4, x], [y + 7, y + 13], [FLOOR, TOP]);
  };
  post(LEFT, BACK - 20);
  post(RIGHT - 20, BACK - 20);
  post(RIGHT - 20, FRONT);
  solids.box(scene, Kind.rod, 0.5, [LEFT, RIGHT], [BACK - 20, BACK], [FLOOR, FLOOR + 20]);
  solids.box(scene, Kind.deep, 0.2, [LEFT, RIGHT], [BACK - 20.4, BACK - 20], [FLOOR + 7, FLOOR + 13]);
  solids.box(scene, Kind.rod, 0.5, [RIGHT - 20, RIGHT], [FRONT, BACK], [FLOOR, FLOOR + 20]);
  solids.box(scene, Kind.deep, 0.2, [RIGHT - 20.4, RIGHT - 20], [FRONT, BACK], [FLOOR + 7, FLOOR + 13]);
  // The rail and the belt the gantry goes up by.
  solids.box(scene, Kind.rod, 1, [RIGHT - 16, RIGHT - 4], [BACK - 28, BACK - 20], [FLOOR + 24, TOP]);
  solids.box(scene, Kind.tab, 0.45, [RIGHT - 34, RIGHT - 28], [BACK - 14, BACK - 12], [FLOOR, TOP]);
  // The air filter.
  solids.front(scene, Kind.panel, 0.72, rounded(120, 62, 8), [176, BACK - 46, 28], 46, 3);
  for (let i = 0; i < 7; i++) solids.box(scene, Kind.deep, 0.25, [132 + i * 13, 139 + i * 13], [BACK - 46.6, BACK - 46], [8, 48]);

  // The bed on its feet.
  solids.slab(scene, Kind.bed, 0.86, rounded(350, 350, 6), [175, 175, -1], 1);
  solids.slab(scene, Kind.rod, 0.8, rounded(355, 355, 4), [175, 175, -9], 8);
  for (const [x, y] of [[20, 20], [330, 20], [330, 330], [20, 330]]) solids.rod(scene, Kind.darkHead, 0.5, [x, y, FLOOR], [x, y, -9], 6);

  // From the nozzle's tip up: what blows on the print, the cover, its fan.
  solids.front(head, Kind.darkHead, 0.5, outline([-7, 12], [7, 12], [18, 30], [18, 38], [-18, 38], [-18, 30]), [0, -16, 0], 30, 2);
  solids.front(head, Kind.head, 1.05, outline([-11, 24], [11, 24], [22, 40], [25, 60], [20, 82], [11, 90], [-11, 90], [-20, 82], [-25, 60], [-22, 40]), [0, -32, 0], 32, 4);
  solids.front(head, Kind.darkHead, 0.45, rounded(40, 54, 5), [0, -2, 58], 24, 2);
  solids.slab(head, Kind.darkHead, 0.5, rounded(14, 16, 3), [0, 0, 7], 8);
  solids.rod(head, Kind.head, 0.95, [0, 0, 0], [0, 0, 7], 0.6, 18, 4);
  solids.fan(head, [0, -32, 62], 16);
  // The filament's tube, and the cable with it.
  solids.rod(head, Kind.rod, 1, [0, 4, 88], [26, 60, 230], 2.2, 12);
  solids.rod(head, Kind.darkHead, 0.4, [8, 10, 84], [40, 70, 225], 4, 12);
  const stick = solids.sticker(head, [0, -32.6, 37], 26, 8.2);

  // Goes along in Y: the beam with its rail, and the belts.
  const [ENDS, OVER] = [[-26, 376] as [number, number], 50];
  solids.box(beam, Kind.band, 0.55, ENDS, [26, 46], [OVER, OVER + 20]);
  solids.box(beam, Kind.rod, 1, ENDS, [19, 26], [OVER + 5, OVER + 15]);
  for (const z of [OVER + 24, OVER + 32]) solids.box(beam, Kind.tab, 0.45, ENDS, [34, 36], [z, z + 6]);
  for (const x of ENDS) solids.slab(beam, Kind.darkHead, 0.5, rounded(40, 46, 5), [x, 36, OVER - 6], 50, 2);

  // Goes up with them: the two beams along the sides.
  for (const x of [-46, 376]) {
    solids.box(gantry, Kind.band, 0.5, [x, x + 20], [FRONT + 24, BACK - 24], [OVER - 24, OVER - 4]);
    solids.box(gantry, Kind.deep, 0.2, [x - 0.4, x], [FRONT + 24, BACK - 24], [OVER - 17, OVER - 11]);
  }
  solids.box(gantry, Kind.band, 0.45, [-46, 396], [BACK - 44, BACK - 24], [OVER - 24, OVER - 4]);
  for (const x of [-36, 386]) solids.slab(gantry, Kind.darkHead, 0.45, rounded(46, 46, 5), [x, BACK - 40, OVER], 44, 2);

  return {
    solids,
    parked: [296, 318],
    place({ x, y, gap }) {
      head.position.set(x, y, gap);
      beam.position.set(0, y, gap);
      gantry.position.z = gap;
      return { bed: 0, hand: [x, y, gap + 50] };
    },
    label: named(stick),
  };
}

/** null: a printer whose inside nobody has drawn. */
export function chamberOf(model: string): Chamber | null {
  if (model.startsWith("Voron")) return voron();
  const camera = model === "Bambu Lab X1 Carbon" ? printerCamera(model) : null;
  return camera && x1c(camera);
}
