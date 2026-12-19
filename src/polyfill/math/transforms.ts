import {mat4, vec3, type ReadonlyMat4, type ReadonlyVec3} from 'gl-matrix';

type Point = readonly [number, number, number, number];

// Rigid transforms retain double precision until the binding exports a float array.
export function rigidTransform(position: Point, orientation: Point) {
  const squared = orientation.reduce((sum, value) => sum + value * value, 0);
  if (!squared || !Number.isFinite(squared)) return null;
  const length = Math.sqrt(squared);
  const rotation = orientation.map(component => component / length);
  return {rotation, matrix: mat4.fromRotationTranslation(new Array(16), rotation, position)};
}

export function inverseRigidTransform(matrix: ReadonlyMat4) {
  return mat4.invert(new Array(16), matrix);
}

export function transformComponents(matrix: ReadonlyMat4) {
  return {position: mat4.getTranslation([0, 0, 0], matrix), rotation: mat4.getRotation([0, 0, 0, 1], matrix)};
}

// Space and frame calculations use the device's float precision. Offsets act
// in the parent's local coordinates, so the newest offset is on the right.
export function applyOffset(parent: ReadonlyMat4, offset: ReadonlyMat4) {
  return mat4.multiply(mat4.create(), parent, offset);
}

export function inverseMatrix(matrix: ReadonlyMat4) {
  return mat4.invert(mat4.create(), matrix);
}

export function relativeTransform(source: ReadonlyMat4, base: ReadonlyMat4) {
  const inverse = inverseMatrix(base);
  return inverse && applyOffset(inverse, source);
}

export function offsetBounds(bounds: readonly ReadonlyVec3[], offset: ReadonlyMat4) {
  const inverse = inverseMatrix(offset);
  return inverse && bounds.map(point => vec3.transformMat4(vec3.create(), point, inverse));
}
