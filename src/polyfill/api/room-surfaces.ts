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
  const triangles: Triangle[] = [];
  const mirrored = matrixWorld.determinant() < 0;
  const {start, count} = geometry.drawRange;
  const vertices = Array.from({length: position?.count ?? 0}, (_, i) => new Vector3().fromBufferAttribute(position, i));
  for (let offset = 0; offset + 2 < (index?.count ?? vertices.length); offset += 3) {
    const points = [0, 1, 2].map(i => vertices[index ? index.getX(offset + i) : offset + i]);
    if (!points.every(p => p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z))) continue;
    // Depth follows Mesh.raycast's layers, draw range, and material culling.
    // Hit-test and detection candidates remain independent of material sides.
    let depthSide: Side | undefined;
    if (mesh.layers.isEnabled(0) && offset >= start && offset < start + count) {
      const group = Array.isArray(material) && geometry.groups.find(g => offset >= g.start && offset < g.start + g.count);
      depthSide = Array.isArray(material) ? group ? material[group.materialIndex ?? 0]?.side : undefined : material.side;
      if (mirrored && depthSide !== undefined && depthSide !== DoubleSide) depthSide = depthSide === FrontSide ? BackSide : FrontSide;
    }
    triangles.push({offset, points, depthSide});
  }
  return {uuid: mesh.uuid, matrixWorld, triangles};
}

export interface Surface {
  key: string;
  matrix: mat4;
  vertices: number[];
  orientation: 'horizontal' | 'vertical' | null;
  points: Vector3[];
}

export function worldTriangles(mesh: MeshSource) {
  return mesh.triangles.map(({offset, points, depthSide}) => ({
    key: `${mesh.uuid}:${offset}`, points: points.map(p => p.clone().applyMatrix4(mesh.matrixWorld)), depthSide
  }));
}

export function meshSurfaces(triangles: ReturnType<typeof worldTriangles>): Surface[] {
  const surfaces: Surface[] = [];
  for (const {key, points} of triangles) {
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
