import {mat4, quat, vec3, type ReadonlyMat4, type ReadonlyQuat, type ReadonlyVec3} from 'gl-matrix';
import {applyOffset, inverseMatrix} from './transforms';

export type Eye = 'none' | 'left' | 'right';

// Projection, base layers and projection textures must agree on odd widths.
export function eyeViewport(eye: Eye, width: number, height: number) {
  const half = Math.floor(width / 2);
  return {x: eye === 'right' ? half : 0, y: 0,
    width: eye === 'none' ? width : eye === 'right' ? width - half : half, height};
}

export function eyeProjection(eye: Eye, width: number, height: number, verticalFov: number, near: number, far: number) {
  const aspect = eyeViewport(eye, width, height).width / height;
  return {aspect, matrix: mat4.perspective(mat4.create(), verticalFov, aspect, near, far)};
}

export function viewerMatrices(position: ReadonlyVec3, orientation: ReadonlyQuat, scale: ReadonlyVec3) {
  const world = mat4.fromRotationTranslationScale(mat4.create(), orientation, position, scale);
  const view = inverseMatrix(world);
  if (!view) return null;
  // Preserve the simulated 4 cm eye separation along the viewer's local X.
  const eyeView = (distance: number) => {
    const eye = mat4.translate(mat4.create(), world, [Math.fround(distance), 0, 0]);
    return mat4.invert(eye, eye)!;
  };
  return {world, view, left: eyeView(-0.02), right: eyeView(0.02)};
}

// Keep world space for sensing/composition and express the same eye relative
// to the requested reference space for the public view snapshot.
export function viewTransforms(viewerRelative: ReadonlyMat4, inverseViewer: ReadonlyMat4, view: ReadonlyMat4) {
  const world = inverseMatrix(view);
  return world && {world, relative: applyOffset(viewerRelative, applyOffset(inverseViewer, world))};
}

export function quadProjection(projection: ReadonlyMat4, viewWorld: ReadonlyMat4, spaceWorld: ReadonlyMat4,
  transform: ReadonlyMat4, width: number, height: number) {
  const matrix = applyOffset(spaceWorld, transform);
  mat4.scale(matrix, matrix, [width / 2, height / 2, 1]);
  mat4.multiply(matrix, inverseMatrix(viewWorld)!, matrix);
  return mat4.multiply(matrix, projection, matrix);
}

export function rayProjection(projection: ReadonlyMat4, world: ReadonlyMat4) {
  const inverse = inverseMatrix(projection);
  if (!inverse || !Array.from(inverse).every(Number.isFinite)) return null;
  return {inverse, world, origin: mat4.getTranslation(vec3.create(), world)};
}

// Map top-left normalized coordinates onto the same clip-space plane used by
// CPU depth sampling. The depth scale converts ray distance to axial depth.
export function unprojectRay(view: NonNullable<ReturnType<typeof rayProjection>>, u: number, v: number) {
  if (!(u >= 0 && u < 1 && v >= 0 && v < 1)) return null;
  const {inverse, world, origin} = view;
  const direction = vec3.transformMat4(vec3.create(), [2 * u - 1, 1 - 2 * v, 0], inverse);
  const depthScale = -direction[2] / vec3.length(direction);
  if (!Number.isFinite(depthScale)) return null;
  vec3.transformMat4(direction, direction, world);
  vec3.subtract(direction, direction, origin);
  vec3.normalize(direction, direction);
  return {direction, depthScale};
}

// The existing handheld controls use the physical screen aspect and Y-down
// gamepad axes. Keep that calibration separate from depth unprojection.
export function tabletCoordinates(view: ReadonlyMat4, position: ReadonlyVec3, orientation: ReadonlyQuat,
  width: number, height: number) {
  const pointer = mat4.fromRotationTranslation(mat4.create(), orientation, position);
  mat4.multiply(pointer, view, pointer);
  const x = pointer[12] / (width * 0.5), y = pointer[13] / (height * 0.5);
  return {x, y, touching: Math.abs(x) <= 1 && Math.abs(y) <= 1 && pointer[14] >= 0 && pointer[14] <= 0.01};
}

export function tabletRay(world: ReadonlyMat4, axisX: number, axisY: number, width: number, height: number) {
  const x = axisX * width / height, y = -axisY;
  const direction = vec3.normalize(vec3.create(), [x, y, -1]);
  const rotation = quat.rotationTo(quat.create(), [0, 0, -1], direction);
  const ray = mat4.fromRotationTranslation(mat4.create(), rotation, [x * 0.1, y * 0.1, -0.1]);
  return applyOffset(world, ray);
}
