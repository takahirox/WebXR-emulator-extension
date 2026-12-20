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

interface Rectangle {left: number; top: number; width: number; height: number}

// Fit in CSS first. Round the two edges independently in the actual drawing
// buffer, including when a fractional DPR has truncated its dimensions.
export function fitView(rect: Rectangle, width: number, height: number, bufferWidth: number, bufferHeight: number) {
  if (![rect.width, rect.height, width, height, bufferWidth, bufferHeight].every(n => n > 0 && Number.isFinite(n))) return null;
  const scale = Math.min(rect.width / width, rect.height / height);
  const w = width * scale, h = height * scale;
  const dx = (rect.width - w) / 2, dy = (rect.height - h) / 2;
  const left = Math.round(dx * bufferWidth / rect.width), right = Math.round((dx + w) * bufferWidth / rect.width);
  const top = Math.round(dy * bufferHeight / rect.height), bottom = Math.round((dy + h) * bufferHeight / rect.height);
  if (right <= left || bottom <= top) return null;
  return {left: rect.left + dx, top: rect.top + dy, width: w, height: h,
    viewport: {x: left, y: bufferHeight - bottom, width: right - left, height: bottom - top}};
}

export function contactUV(rect: Rectangle, x: number, y: number) {
  const u = (x - rect.left) / rect.width, v = (y - rect.top) / rect.height;
  return u >= 0 && u < 1 && v >= 0 && v < 1 ? {u, v} : null;
}

// Screen axes are in [-1,1] with Y down. Preserve the historical origin on
// z = -0.1 along the optical ray. The phone body never calibrates this ray.
export function tabletRay(world: ReadonlyMat4, inverseProjection: ReadonlyMat4, axisX: number, axisY: number) {
  const point = vec3.transformMat4(vec3.create(), [axisX, -axisY, -1], inverseProjection);
  const origin = vec3.scale(vec3.create(), point, -0.1 / point[2]);
  const [x, y, z] = vec3.normalize(point, point);
  // Shortest rotation from -Z, without rotationTo's near-parallel snap.
  const rotation = quat.fromValues(y, -x, 0, 1 - z);
  quat.normalize(rotation, rotation);
  return applyOffset(world, mat4.fromRotationTranslation(mat4.create(), rotation, origin));
}
