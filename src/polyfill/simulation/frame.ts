import {mat4, type ReadonlyQuat, type ReadonlyVec3} from 'gl-matrix';
import {eyeProjection, viewerMatrices} from '../math/views';

export interface PoseSample {
  position: ReadonlyVec3;
  orientation: ReadonlyQuat;
}

interface Projection {
  width: number;
  height: number;
  depthNear: number;
  depthFar: number;
  inlineVerticalFieldOfView: number;
}

export function sampleFrame(time: number, mode: 'inline' | 'mono' | 'stereo', viewer: PoseSample,
  scale: ReadonlyVec3, projection: Projection) {
  const {width, height, depthNear, depthFar, inlineVerticalFieldOfView} = projection;
  const project = (eye: 'none' | 'left' | 'right') => eyeProjection(eye, width, height,
    mode === 'inline' ? inlineVerticalFieldOfView : Math.PI / 2, depthNear, depthFar);
  const projections = mode === 'stereo' ? {left: project('left'), right: project('right')} : {none: project('none')};
  return {time, matrices: viewerMatrices(viewer.position, viewer.orientation, scale), projections};
}

export function sampleController(pose: PoseSample, left: boolean, pressed: boolean) {
  return {matrix: mat4.fromRotationTranslation(mat4.create(), pose.orientation, pose.position), left, pressed};
}
