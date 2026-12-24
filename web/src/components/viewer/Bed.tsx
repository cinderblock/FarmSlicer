// The build plate from the printer profile: plate, 10/50 mm grid clipped to
// its outline, the printable volume's edges and the slicer's origin.

import { useMemo } from "react";
import { Line } from "@react-three/drei";
import * as THREE from "three";
import { bedGrid } from "./bedGrid";
import { useViewerColors } from "./palette";
import type { SceneBed } from "./part";

export default function Bed({ bed }: { bed: SceneBed }) {
  const colors = useViewerColors();
  const { plate, minor, major, outline, volume, origin } = useMemo(() => {
    const plate = new THREE.ShapeGeometry(new THREE.Shape(bed.polygon));
    const { minor, major } = bedGrid(bed);
    const outline = [...bed.polygon, bed.polygon[0]].map((p) => new THREE.Vector3(p.x, p.y, 0));
    const volume: THREE.Vector3[] = [];
    if (bed.height > 0) {
      for (let i = 0; i < bed.polygon.length; i++) {
        const a = bed.polygon[i];
        const b = bed.polygon[(i + 1) % bed.polygon.length];
        volume.push(new THREE.Vector3(a.x, a.y, bed.height), new THREE.Vector3(b.x, b.y, bed.height));
      }
      // Vertical edges only at a polygonal bed's corners, not every facet of a round one.
      if (bed.polygon.length <= 8)
        for (const p of bed.polygon) volume.push(new THREE.Vector3(p.x, p.y, 0), new THREE.Vector3(p.x, p.y, bed.height));
    }
    const origin = new THREE.Vector3(-bed.center.x, -bed.center.y, 0);
    return { plate, minor, major, outline, volume, origin };
  }, [bed]);

  const axis = Math.min(bed.max.x - bed.min.x, bed.max.y - bed.min.y) * 0.12;
  return (
    <group>
      <mesh geometry={plate} position={[0, 0, -0.05]} renderOrder={-1}>
        <meshStandardMaterial color={colors.plate} roughness={0.9} polygonOffset polygonOffsetFactor={1} />
      </mesh>
      {minor.length > 0 && <Line points={minor} segments color={colors.gridMinor} lineWidth={1} />}
      {major.length > 0 && <Line points={major} segments color={colors.gridMajor} lineWidth={1.2} />}
      <Line points={outline} color={colors.plateEdge} lineWidth={1.5} />
      {volume.length > 0 && <Line points={volume} segments color={colors.volume} lineWidth={1} transparent opacity={0.6} />}
      {/* The slicer's origin: X and Y axes like the desktop slicers draw them. */}
      <Line points={[origin, origin.clone().add(new THREE.Vector3(axis, 0, 0))]} color="#e5484d" lineWidth={2} />
      <Line points={[origin, origin.clone().add(new THREE.Vector3(0, axis, 0))]} color="#46a758" lineWidth={2} />
    </group>
  );
}
