import {BackSide, DoubleSide, FrontSide, Matrix4, Mesh, Object3D, Vector3, type Side} from 'three';
import type {mat4} from 'gl-matrix';

/** Only walk the hall. A helper can itself be a group containing ordinary meshes. */
export function roomMeshes(room: Object3D | null) {
  const meshes: Mesh[] = [];
  function visit(object: Object3D) {
    if (/^(sky|gizmo|helper)$/i.test(object.name) || /Helper|Gizmo/.test(object.type) ||
        object.userData.helper || object.userData.gizmo) return;
    // Mesh constructors differ across same-origin injections.
    if ((object as Mesh).isMesh === true) meshes.push(object as Mesh);
    for (const child of object.children) visit(child);
  }
  if (room) visit(room);
  return meshes;
}

interface Triangle {
  offset: number;
  points: Vector3[];
  depthOnly: boolean;
  depthSide: Side | undefined;
}
export interface MeshSource {
  uuid: string;
  matrixWorld: Matrix4;
  triangles: Triangle[];
}

// Capture local coordinates once, including edits made without setting needsUpdate.
// Plane partitioning needs the original axes even under nonuniform world scale.
export function meshSource(mesh: Mesh): MeshSource {
  const {geometry, material} = mesh;
  const position = geometry.getAttribute('position'), index = geometry.index;
  const matrixWorld = mesh.matrixWorld.clone();
  const triangles = new Map<number, Triangle>();
  const mirrored = matrixWorld.determinant() < 0;
  const {start, count} = geometry.drawRange;
  const vertices = Array.from({length: position?.count ?? 0}, (_, i) => new Vector3().fromBufferAttribute(position, i));
  const length = index?.count ?? vertices.length;
  function capture(offset: number, depthOnly: boolean) {
    if (offset + 2 >= length) return;
    const points = [0, 1, 2].map(i => vertices[index ? index.getX(offset + i) : offset + i]);
    if (!points.every(p => p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z))) return;
    const triangle: Triangle = {offset, points, depthOnly, depthSide: undefined};
    triangles.set(offset, triangle);
    return triangle;
  }
  // Detection always uses the authored triples. Mesh.raycast starts a new
  // sequence at each clipped draw start, which may fall inside a triple.
  for (let offset = 0; offset + 2 < length; offset += 3) capture(offset, false);
  function depthRange(first: number, end: number, side: Side) {
    if (mirrored && side !== DoubleSide) side = side === FrontSide ? BackSide : FrontSide;
    for (let offset = Math.max(first, start); offset < Math.min(length, end, start + count); offset += 3) {
      const triangle = triangles.get(offset) ?? capture(offset, true);
      if (!triangle) continue;
      // Overlapping groups can expose both faces of the same triangle.
      const previous = triangle.depthSide;
      triangle.depthSide = previous === undefined || previous === side ? side : DoubleSide;
    }
  }
  if (mesh.layers.isEnabled(0)) {
    if (Array.isArray(material)) {
      for (const group of geometry.groups) {
        const entry = material[group.materialIndex ?? 0];
        if (entry) depthRange(group.start, group.start + group.count, entry.side);
      }
    } else depthRange(0, length, material.side);
  }
  return {uuid: mesh.uuid, matrixWorld, triangles: [...triangles.values()]};
}

export interface Surface {
  key: string;
  matrix: mat4;
  vertices: number[];
  orientation: 'horizontal' | 'vertical' | null;
  points: Vector3[];
}

export function worldTriangles(mesh: MeshSource) {
  return mesh.triangles.map(({offset, points, depthSide, depthOnly}) => ({
    key: `${mesh.uuid}:${offset}`, points: points.map(p => p.clone().applyMatrix4(mesh.matrixWorld)), depthSide, depthOnly
  }));
}

export function meshSurfaces(triangles: ReturnType<typeof worldTriangles>): Surface[] {
  const surfaces: Surface[] = [];
  for (const {key, points, depthOnly} of triangles) {
    if (depthOnly) continue;
    const x = points[1].clone().sub(points[0]);
    const edge = points[2].clone().sub(points[0]);
    const y = x.clone().cross(edge);
    if (y.lengthSq() < 1e-12) continue;
    x.normalize(); y.normalize(); const z = x.clone().cross(y);
    const center = points[0].clone().add(points[1]).add(points[2]).multiplyScalar(1 / 3);
    const matrix = new Matrix4().makeBasis(x, y, z).setPosition(center);
    const vertices = points.flatMap(point => { const delta = point.clone().sub(center); return [delta.dot(x), 0, delta.dot(z)]; });
    surfaces.push({key, points, matrix: new Float32Array(matrix.elements), vertices,
      orientation: Math.abs(y.y) > 0.999 ? 'horizontal' : Math.abs(y.y) < 0.001 ? 'vertical' : null});
  }
  return surfaces;
}
