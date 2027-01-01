// Draws the pictures, all on one canvas: browsers allow a page few of them.
import * as THREE from "three";
import { pixelOf } from "../../../src/printerCameras";
import type { Chamber } from "./chambers";
import { pencilMaterial, unitOf } from "./pencil";
import type { Pose, Scene } from "./pose";
import type { Print } from "./print";
import { handwriting } from "./solids";

/** In the corner the app has no buttons over, of a picture large enough to read it in. */
const NOTE = "Drawn for the demo. Your printers show live video.";
/** Its height by its width. */
const NOTE_SHAPE = 0.08;
const READABLE = 900;
/** The first pass has this many points per point of the picture, so lines don't get stairs. */
const FINER = 1.25;
const QUALITY = 0.8;

/** What to draw. */
export interface View {
  chamber: Chamber;
  /** On the head. */
  name: string;
  print: Print | null;
  scene: Scene;
  pose: Pose;
  /** px; its height follows from the camera. */
  width: number;
  /** Which of several drawings of the same. */
  take: number;
}

export class Easel {
  private readonly canvas: OffscreenCanvas;
  private readonly gl: THREE.WebGLRenderer;
  private readonly pencil = pencilMaterial();
  /** Per point: what's there, and how it looks. */
  private readonly seen: THREE.WebGLRenderTarget;
  private readonly page = new THREE.Scene();
  private readonly sheets = new Map<Chamber, THREE.Mesh>();
  private readonly note = handwriting(NOTE, 1200, 1200 * NOTE_SHAPE, 46);

  /** null when this browser can't. `lost`: it could, and stopped. */
  static open(lost: () => void): Easel | null {
    if (typeof OffscreenCanvas === "undefined") return null;
    const canvas = new OffscreenCanvas(1, 1);
    // Asked for here: three.js would log an error where there's none.
    const context = canvas.getContext("webgl2", { antialias: false, preserveDrawingBuffer: true });
    // Either lets it draw into 16-bit floats.
    if (!context?.getExtension("EXT_color_buffer_float") && !context?.getExtension("EXT_color_buffer_half_float")) return null;
    canvas.addEventListener("webglcontextlost", lost);
    return new Easel(canvas, context);
  }

  private constructor(canvas: OffscreenCanvas, context: WebGL2RenderingContext) {
    this.canvas = canvas;
    this.gl = new THREE.WebGLRenderer({ canvas, context });
    this.gl.setPixelRatio(1);
    this.seen = new THREE.WebGLRenderTarget(1, 1, {
      count: 2,
      type: THREE.HalfFloatType,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
    });
    this.seen.textures[1].type = THREE.UnsignedByteType;
    const { uShape, uLook, uNote } = this.pencil.uniforms;
    [uShape.value, uLook.value] = this.seen.textures;
    uNote.value = this.note;
  }

  /** The whole picture, bent as the camera's lens bends it. */
  private sheetOf(chamber: Chamber): THREE.Mesh {
    const had = this.sheets.get(chamber);
    if (had) return had;
    const { picture, rays, index } = chamber.solids.lens;
    const geometry = new THREE.BufferGeometry();
    const corners = Float32Array.from({ length: (picture.length / 2) * 3 }, (_, i) => (i % 3 === 2 ? 0 : picture[Math.floor(i / 3) * 2 + (i % 3)]));
    geometry.setAttribute("position", new THREE.BufferAttribute(corners, 3));
    geometry.setAttribute("aRay", new THREE.BufferAttribute(rays, 2));
    geometry.setIndex(new THREE.BufferAttribute(index, 1));
    const sheet = new THREE.Mesh(geometry, this.pencil);
    sheet.frustumCulled = false;
    this.sheets.set(chamber, sheet);
    return sheet;
  }

  /** One picture, as a JPEG. */
  async draw({ chamber, name, print, scene, pose, width, take }: View): Promise<ArrayBuffer> {
    const { gl, pencil, seen, page } = this;
    const { solids } = chamber;
    const { camera, lens } = solids;
    const height = Math.round((width * camera.height) / camera.width);
    gl.setSize(width, height, false);
    const finer = camera.focal * (width / camera.width) * FINER;
    seen.setSize(Math.round((lens.right - lens.left) * finer), Math.round((lens.top - lens.bottom) * finer));

    chamber.label(name);
    const { bed, hand } = chamber.place(pose);
    print?.show(scene.layer, scene.upTo, bed);
    if (print) solids.scene.add(print.group);
    gl.setRenderTarget(seen);
    gl.setClearColor(0, 0);
    gl.clear();
    gl.render(solids.scene, solids.eye);
    if (print) solids.scene.remove(print.group);

    const u = pencil.uniforms;
    u.uCover.value.set(lens.left, lens.bottom, lens.right - lens.left, lens.top - lens.bottom);
    u.uSize.value.set(width, height);
    u.uUnit.value = unitOf(width);
    u.uTake.value = take;
    print?.inks.forEach((ink, i) => u.uInks.value[i].copy(ink));
    const [x, y] = pixelOf(camera, hand) ?? [0, 0];
    u.uHand.value.set((x * width) / camera.width, (y * width) / camera.width);
    const [wide, tall, margin] = [width * 0.5, width * 0.5 * NOTE_SHAPE, width * 0.03];
    if (width >= READABLE) u.uNoted.value.set(margin, height - tall - margin, wide, tall);
    else u.uNoted.value.set(0, 0, 0, 0);
    page.clear();
    page.add(this.sheetOf(chamber));
    gl.setRenderTarget(null);
    gl.render(page, solids.eye);
    const blob = await this.canvas.convertToBlob({ type: "image/jpeg", quality: QUALITY });
    return blob.arrayBuffer();
  }
}
