import type { DeviceConfig, DeviceSize, SessionMode, EmulatedGamepad } from '../types/contracts';
import type { PolyfillGlobal, BaseLayer, RenderState, Viewport } from '../types/polyfill';
import {geometryAllocation, XRSpace} from './api/geometry';
import type XRHitTestSource from './api/XRHitTestSource';
import type {EmulatorEvents} from '../types/contracts';
import {DeviceAdapter as XRDevice, ControllerInput as GamepadXRInputSource, type DeviceInput as XRInputSource} from './device-adapter';
import XRTransientInputHitTestSource from './api/XRTransientInputHitTestSource';
import {interfaceBrands} from './api/interface-brand';
import {rayState} from './api/XRRay';
import {XRSpace as OwnedSpace, XRRigidTransform, transformMatrix, XRPose} from './api/geometry';
import {
  vec3,
  quat,
  mat4
} from 'gl-matrix';
import {applyOffset} from './math/transforms';
import {eyeProjection, eyeViewport, tabletCoordinates, tabletRay, viewerMatrices} from './math/views';
import ARScene from './ARScene';
import {VirtualRoom, type RoomFrame} from './VirtualRoom';
import DOMOverlay from './DOMOverlay';

const DEFAULT_MODES: SessionMode[] = ['inline'];

// @TODO: This value should shared with panel.js?
const DEFAULT_HEADSET_POSITION = [0, 1.6, 0];

// 10000 is for AR Scene
const DIV_Z_INDEX = '9999';

// For AR
const DEFAULT_RESOLUTION = {width: 1024, height: 2048};
const DEFAULT_DEVICE_SIZE = {width: 0.05, height: 0.1, depth: 0.005};

// @TODO: Duplicated with content-scripts.js. Move to somewhere common place?

export default class EmulatedXRDevice extends XRDevice {
  sessions: Map<number, Session>;
  modes: SessionMode[];
  features: string[];
  position: vec3;
  quaternion: quat;
  scale: vec3;
  gamepads: EmulatedGamepad[];
  gamepadInputSources: GamepadXRInputSource[];
  stereoEffectEnabled: boolean;
  div: HTMLDivElement;
  handheld: boolean;
  emulationMode: SessionMode;
  domOverlayPreview = false;
  domOverlayPreviewFlat = false;
  resolution: {width: number; height: number};
  deviceSize: DeviceSize;
  arScene: ARScene | null;
  room = new VirtualRoom();
  roomFrame: RoomFrame | null = null;
  touched: boolean;
  isPointerAndTabledCloseEnough: boolean;
  hitTestSources: XRHitTestSource[];
  hitTestResults: Map<XRHitTestSource, mat4[]>;
  hitTestSourcesForTransientInput: XRTransientInputHitTestSource[];
  hitTestResultsForTransientInput: Map<XRTransientInputHitTestSource, mat4[]>;
  matrix: mat4;
  projectionMatrix: mat4;
  leftProjectionMatrix: mat4;
  rightProjectionMatrix: mat4;
  viewMatrix: mat4;
  leftViewMatrix: mat4;
  rightViewMatrix: mat4;

  // @TODO: write config parameter comment

  constructor(global: PolyfillGlobal, config: DeviceConfig = {}) {
    super(global);

    this.sessions = new Map();

    this.modes = config.modes || DEFAULT_MODES;
    this.features = config.features || [];

    // headset
    this.position = vec3.copy(vec3.create(), DEFAULT_HEADSET_POSITION);
    this.quaternion = quat.create();
    this.scale = vec3.fromValues(1, 1, 1);
    this.matrix = mat4.create();
    this.projectionMatrix = mat4.create();
    this.leftProjectionMatrix = mat4.create();
    this.rightProjectionMatrix = mat4.create();
    this.viewMatrix = mat4.create();
    this.leftViewMatrix = mat4.create();
    this.rightViewMatrix = mat4.create();

    // controllers
    this.gamepads = [];
    this.gamepadInputSources = [];

    // other configurations
    this.stereoEffectEnabled = config.stereoEffect !== undefined ? config.stereoEffect : true;

    // @TODO: Edit this comment
    // For case where baseLayer's canvas isn't in document.body

    this.div = this.global.document.createElement('div');
    this.div.style.position = 'absolute';
    this.div.style.width = '100%';
    this.div.style.height = '100%';
    this.div.style.top = '0';
    this.div.style.left = '0';
    this.div.style.zIndex = DIV_Z_INDEX; // To override window overall
    // For AR

    this.domOverlayPreview = config.domOverlayPreview === true;
    this.domOverlayPreviewFlat = config.domOverlayPreviewFlat === true;
    this.handheld = config.formFactor === 'handheld';
    this.emulationMode = config.emulationMode || (this.handheld ? 'immersive-ar' : 'immersive-vr');
    this.resolution = config.resolution !== undefined ? config.resolution : DEFAULT_RESOLUTION;
    this.deviceSize = config.size !== undefined ? config.size : DEFAULT_DEVICE_SIZE;
    this.arScene = null;
    this.touched = false;
    this.isPointerAndTabledCloseEnough = false; // UGH... @TODO: Rename

    this.hitTestSources = [];
    this.hitTestResults = new Map();

    this.hitTestSourcesForTransientInput = [];
    this.hitTestResultsForTransientInput = new Map();

    //
    this._initializeControllers(config);
    this._setupEventListeners();
  }

  getRecommendedFramebufferSize(sessionId: number) {
    const session = this.sessions.get(sessionId)!;
    if (session.ar) {
      if (this.handheld) return {...this.resolution};
      const display = this.arScene!.renderer.domElement;
      return {width: display.width, height: display.height};
    }
    return {width: this.global.innerWidth, height: this.global.innerHeight};
  }

  onBaseLayerSet(sessionId: number, layer: BaseLayer) {
    const session = this.sessions.get(sessionId)!;

    // Remove old canvas first
    if (session.immersive && session.baseLayer) {
      this._removeBaseLayerCanvasFromDiv(sessionId);
    }

    session.baseLayer = layer;
    if (session.immersive && session.baseLayer) {
      this._appendBaseLayerCanvasToDiv(sessionId);
      if (session.ar) {
        const canvas = session.baseLayer!._presentationCanvas;
        this.arScene!.setCanvas(canvas);
        if (canvas instanceof this.global.HTMLCanvasElement && canvas.parentElement) {
          // Not sure why but this is necessary for Firefox.
          // Otherwise, the canvas won't be rendered in AR scene.
          // @TODO: Figure out the root issue and resolve.
          canvas.parentElement.removeChild(canvas);
        }
      }
    }
  }

  isSessionSupported(mode: SessionMode) {
    return this.modes.includes(mode) && (mode === 'inline' || mode === this.emulationMode);
  }

  isFeatureSupported(featureDescriptor: string, mode: SessionMode = this.emulationMode) {
    // Explicit emulator preview only; screen state does not claim UA conformance.
    if (featureDescriptor === 'dom-overlay') return this.domOverlayPreview && mode === 'immersive-ar' && this.emulationMode === mode && DOMOverlay.available(this.global);
    if (featureDescriptor === 'viewer') return true;
    if (featureDescriptor === 'local' || featureDescriptor === 'local-floor' || featureDescriptor === 'unbounded') return mode !== 'inline';
    if (featureDescriptor === 'bounded-floor') return this.features.includes(featureDescriptor) && mode !== 'inline' && this.isSessionSupported(mode);
    if (!this.features.includes(featureDescriptor)) return false;
    if (featureDescriptor === 'layers') return mode !== 'inline' && typeof WebGL2RenderingContext !== 'undefined';
    if (featureDescriptor === 'hand-tracking') return !this.handheld && mode !== 'inline';
    return mode === 'immersive-ar' && ['hit-test', 'anchors', 'depth-sensing', 'light-estimation', 'plane-detection', 'mesh-detection'].includes(featureDescriptor);
  }

  async requestSession(mode: SessionMode, enabledFeatures: Set<string>) {
    if(!this.isSessionSupported(mode)) {
      throw new DOMException(`The selected emulation mode does not support ${mode}.`, 'NotSupportedError');
    }
    const immersive = mode === 'immersive-vr' || mode === 'immersive-ar';
    const session = new Session(mode, enabledFeatures);
    this.sessions.set(session.id, session);
    if (immersive) {
      this.touched = false;
      this.isPointerAndTabledCloseEnough = false;
      for (const input of this.gamepadInputSources) {
        input.active = !this.handheld;
        input.primaryActionPressed = false;
        input.primarySqueezeActionPressed = false;
      }
      for (const gamepad of this.gamepads) for (const button of gamepad.buttons) {
        button.pressed = false; button.value = 0;
      }
    }
    if (mode === 'immersive-ar') {
      if (!this.arScene) {
        this.arScene = new ARScene(this.room, this.deviceSize, this.handheld, this.global);
        this._requestVirtualRoomAsset();
        this.arScene!.onTouch = position => {
          this.touched = true;
          for (let i = 0; i < 3; i++) {
            this.gamepads[0].pose.position[i] = position[i];
          }
          this.arScene!.updatePointerTransform(this.gamepads[0].pose.position, this.gamepads[0].pose.orientation);
          this._notifyInputPoseUpdate(0);
        };
        this.arScene!.onRelease = () => {
          this.touched = false;
        };
        this.arScene!.onCameraPoseUpdate = (positionArray, quaternionArray) => {
          this._updatePose(positionArray, quaternionArray);
          this.arScene!.updateCameraTransform(positionArray, quaternionArray);
          this._notifyPoseUpdate();
        };
        this.arScene!.onTabletPoseUpdate = (positionArray, quaternionArray) => {
          this._updateInputPose(positionArray, quaternionArray, 1);
          this.arScene!.updateTabletTransform(positionArray, quaternionArray);
          this._notifyInputPoseUpdate(1);
        };
      }
      this.arScene.updateCameraTransform(this.position, this.quaternion);
      if (this.handheld) {
        this.arScene.updateTabletTransform(this.gamepads[1].pose.position, this.gamepads[1].pose.orientation);
      }
      this.arScene!.inject(this.div);
    }
    if (immersive) {
      this.dispatchEvent('@@webxr-polyfill/vr-present-start', session.id);
      this._notifyEnterImmersive();
    }
    return Promise.resolve(session.id);
  }

  canPresentDOMOverlay(root: Element | undefined) { return DOMOverlay.accepts(root, this.global.document); }

  startDOMOverlay(root: HTMLElement, invalidate: () => void) {
    this.global.document.documentElement.appendChild(this.div);
    const overlay = new DOMOverlay(root, this.arScene!, this.resolution.width / this.global.devicePixelRatio,
      this.resolution.height / this.global.devicePixelRatio, invalidate, !this.handheld || this.domOverlayPreviewFlat, this.global);
    this.arScene!.domOverlay = overlay;
    return overlay;
  }

  requestAnimationFrame(callback: FrameRequestCallback) {
    return this.global.requestAnimationFrame(callback);
  }

  cancelAnimationFrame(handle: number) {
    this.global.cancelAnimationFrame(handle);
  }

  onFrameStart(sessionId: number, time: number, renderState: RenderState) {
    const session = this.sessions.get(sessionId)!;
    if (session.ar) this.roomFrame = this.room.frame(time);
    // guaranteed by the caller that session.baseLayer is not null
    const near = renderState.depthNear;
    const far = renderState.depthFar;
    const width = session.baseLayer!.framebufferWidth;
    const height = session.baseLayer!.framebufferHeight;

    if (session.immersive && !this.handheld) {
      const left = eyeProjection('left', width, height, Math.PI / 2, near, far);
      const right = eyeProjection('right', width, height, Math.PI / 2, near, far);
      mat4.copy(this.leftProjectionMatrix, left.matrix);
      mat4.copy(this.rightProjectionMatrix, right.matrix);
      if (session.ar && this.arScene) this.arScene.applicationAspects = [left.aspect, right.aspect];
    } else {
      const fov = session.ar ? Math.PI / 2 : renderState.inlineVerticalFieldOfView;
      mat4.copy(this.projectionMatrix, eyeProjection('none', width, height, fov, near, far).matrix);
    }

    const tablet = session.ar && this.handheld ? this.gamepads[1].pose : null;
    const matrices = viewerMatrices(tablet?.position ?? this.position, tablet?.orientation ?? this.quaternion, this.scale);
    if (matrices) {
      mat4.copy(this.matrix, matrices.world);
      mat4.copy(this.viewMatrix, matrices.view);
      mat4.copy(this.leftViewMatrix, matrices.left);
      mat4.copy(this.rightViewMatrix, matrices.right);
    }

    if (session.ar && this.arScene) this.arScene.stereoEffectEnabled = this.stereoEffectEnabled;
    if (session.immersive) {
      if (session.ar && this.handheld) {
        if (this.touched && this._isPointerCloseEnoughToTablet()) {
          if (!this.isPointerAndTabledCloseEnough) {
            this._updateInputButtonPressed(true, 0, 0);
            this.isPointerAndTabledCloseEnough = true;
            this.arScene!.touched();
          }
          const coordinates = this._getTouchCoordinates();
          this._updateInputAxes(0, coordinates[0], -coordinates[1]);
        } else {
          if (this.isPointerAndTabledCloseEnough) {
            this._updateInputButtonPressed(false, 0, 0);
            this.isPointerAndTabledCloseEnough = false;
            this.arScene!.released();
          }
          this._updateInputAxes(0, 0, 0);
        }
      }

      for (let i = 0; i < this.gamepads.length; ++i) {
        const gamepad = this.gamepads[i];
        const inputSourceImpl = this.gamepadInputSources[i];
        inputSourceImpl.updateFromGamepad(gamepad);
        if (this.handheld && i === 0) {
          inputSourceImpl.handedness = 'none';
          inputSourceImpl.targetRayMode = 'screen';
        }
        if (inputSourceImpl.primaryButtonIndex !== -1) {
          const primaryActionPressed = gamepad.buttons[inputSourceImpl.primaryButtonIndex].pressed;
          if (primaryActionPressed && !inputSourceImpl.primaryActionPressed) {
            if (this.handheld) inputSourceImpl.active = true;
            this.dispatchEvent('@@webxr-polyfill/input-select-start', { sessionId: session.id, inputSource: inputSourceImpl.inputSource });
          } else if (!primaryActionPressed && inputSourceImpl.primaryActionPressed) {
            if (this.handheld) {
              inputSourceImpl.active = false;
            }
            this.dispatchEvent('@@webxr-polyfill/input-select-end', { sessionId: session.id, inputSource: inputSourceImpl.inputSource });
          }
          // Action state is committed in onFrameEnd().
        }
        if (inputSourceImpl.primarySqueezeButtonIndex !== -1) {
          const primarySqueezeActionPressed = gamepad.buttons[inputSourceImpl.primarySqueezeButtonIndex].pressed;
          if (primarySqueezeActionPressed && !inputSourceImpl.primarySqueezeActionPressed) {
            this.dispatchEvent('@@webxr-polyfill/input-squeeze-start', { sessionId: session.id, inputSource: inputSourceImpl.inputSource });
          } else if (!primarySqueezeActionPressed && inputSourceImpl.primarySqueezeActionPressed) {
            this.dispatchEvent('@@webxr-polyfill/input-squeeze-end', { sessionId: session.id, inputSource: inputSourceImpl.inputSource });
          }
          inputSourceImpl.primarySqueezeActionPressed = primarySqueezeActionPressed;
        }
      }

    }
  }

  computeHitTests(sessionId: number) {
    if (!this.sessions.get(sessionId)?.ar) return;
    this._hitTest(sessionId, this.hitTestSources, this.hitTestResults);
    if (this.handheld) this._hitTest(sessionId, this.hitTestSourcesForTransientInput, this.hitTestResultsForTransientInput);
  }

  onFrameEnd(sessionId: number) {
    // Save action state after dispatch so the next device frame detects edges.
    const session = this.sessions.get(sessionId)!;
    if (session.immersive) {
      for (let i = 0; i < this.gamepads.length; ++i) {
        const gamepad = this.gamepads[i];
        const inputSourceImpl = this.gamepadInputSources[i];
        if (inputSourceImpl.primaryButtonIndex !== -1) {
          const primaryActionPressed = gamepad.buttons[inputSourceImpl.primaryButtonIndex].pressed;
          inputSourceImpl.primaryActionPressed = primaryActionPressed; 
        }
      }
    }
  }

  async requestFrameOfReferenceTransform(type: string, options: unknown) {
    // @TODO: Add note
    const matrix = mat4.create();
    switch (type) {
      case 'viewer':
      case 'local':
      case 'unbounded':
        matrix[13] = -DEFAULT_HEADSET_POSITION[1];
        return matrix;

      case 'local-floor':
      case 'bounded-floor':
        return matrix;

      default:
        throw new DOMException('Unsupported reference space.', 'NotSupportedError');
    }
  }

  endSession(sessionId: number) {
    const session = this.sessions.get(sessionId)!;
    if (session.ended) return;
    session.ended = true;
    if (session.immersive) {
      if (session.baseLayer) this._removeBaseLayerCanvasFromDiv(sessionId);
      if (session.ar && this.arScene) {
        this.roomFrame = null;
        this.arScene.eject();
        this.arScene.releaseCanvas();
      }
      this.div.remove();
      this.touched = false;
      this.isPointerAndTabledCloseEnough = false;
      for (const input of this.gamepadInputSources) input.active = false;
      for (const source of [...this.hitTestSources, ...this.hitTestSourcesForTransientInput]) if (source._session._id === sessionId) source._deactivate();
      this.hitTestSources = this.hitTestSources.filter(source => source._session._id !== sessionId);
      this.hitTestSourcesForTransientInput = this.hitTestSourcesForTransientInput.filter(source => source._session._id !== sessionId);
      this.hitTestResults.clear();
      this.hitTestResultsForTransientInput.clear();
      this.dispatchEvent('@@webxr-polyfill/vr-present-end', sessionId);
      this._notifyLeaveImmersive();
    }
    this.sessions.delete(sessionId);
  }

  doesSessionSupportReferenceSpace(sessionId: number, type: string) {
    const session = this.sessions.get(sessionId)!;
    if (session.ended) {
      return false;
    }
    return session.enabledFeatures.has(type);
  }

  getViewport(sessionId: number, eye: string, layer: BaseLayer, target: Viewport) {
    const viewportEye = this.handheld || eye === 'none' ? 'none' : eye === 'right' ? 'right' : 'left';
    Object.assign(target, eyeViewport(viewportEye, layer.framebufferWidth, layer.framebufferHeight));
    return true;
  }

  getProjectionMatrix(eye: string) {
    return eye === 'none' ? this.projectionMatrix :
           eye === 'left' ? this.leftProjectionMatrix : this.rightProjectionMatrix;
  }

  getBasePoseMatrix() {
    return this.matrix;
  }

  getBaseViewMatrix(eye: string) {
    if (eye === 'none') { return this.viewMatrix; }
    return eye === 'left' ? this.leftViewMatrix : this.rightViewMatrix;
  }

  getInputSources() {
    const inputSources = [];
    for (const inputSourceImpl of this.gamepadInputSources) {
      if (inputSourceImpl.active) {
        inputSources.push(inputSourceImpl.inputSource);
      }
    }
    return inputSources;
  }

  getInputPose(inputSource: XRInputSource, coordinateSystem: XRSpace, poseType: string) {
    const index = this.gamepadInputSources.findIndex(input => input.inputSource === inputSource);
    if (index < 0 || !this.gamepadInputSources[index].active) return null;
    const gamepad = this.gamepads[index];
    if (this.handheld && poseType === 'grip') return null;
    const matrix = this.handheld
      ? tabletRay(this.matrix, gamepad.axes[0], gamepad.axes[1], this.deviceSize.width, this.deviceSize.height)
      : mat4.fromRotationTranslation(mat4.create(), gamepad.pose.orientation, gamepad.pose.position);
    const inverse = coordinateSystem._inverseBaseMatrix;
    if (!inverse) return null;
    return new XRPose(XRRigidTransform._fromMatrix(applyOffset(inverse, matrix)), false, geometryAllocation);
  }

  onWindowResize() {
    // @TODO: implement
  }

  // AR Hitting test

  addHitTestSource(source: XRHitTestSource) {
    this.hitTestSources.push(source);
  }

  removeHitTestSource(source: XRHitTestSource | XRTransientInputHitTestSource) {
    this.hitTestSources = this.hitTestSources.filter(item => item !== source);
    this.hitTestSourcesForTransientInput = this.hitTestSourcesForTransientInput.filter(item => item !== source);
    this.hitTestResults.delete(source as XRHitTestSource);
    this.hitTestResultsForTransientInput.delete(source as XRTransientInputHitTestSource);
  }

  getHitTestResults(source: XRHitTestSource) {
    return this.hitTestResults.get(source) || [];
  }

  addHitTestSourceForTransientInput(source: XRTransientInputHitTestSource) {
    this.hitTestSourcesForTransientInput.push(source);
  }

  getHitTestResultsForTransientInput(source: XRTransientInputHitTestSource) {
    return this.hitTestResultsForTransientInput.get(source) || [];
  }

  // Private methods

  // Present the owned output without resizing or reparenting application canvases.

  _appendBaseLayerCanvasToDiv(sessionId: number) {
    const session = this.sessions.get(sessionId)!;
    const canvas = session.baseLayer!._presentationCanvas;

    (session.enabledFeatures.has('dom-overlay') ? this.global.document.documentElement : this.global.document.body).appendChild(this.div);
    if (canvas instanceof this.global.HTMLCanvasElement) this.div.appendChild(canvas);
  }

  _removeBaseLayerCanvasFromDiv(sessionId: number) {
    const canvas = this.sessions.get(sessionId)!.baseLayer!._presentationCanvas;
    if (canvas instanceof this.global.HTMLCanvasElement && canvas.parentElement === this.div) canvas.remove();
    this.div.remove();
  }

  private tabletContact() {
    const pointer = this.gamepads[0].pose;
    return tabletCoordinates(this.viewMatrix, pointer.position, pointer.orientation, this.deviceSize.width, this.deviceSize.height);
  }

  _isPointerCloseEnoughToTablet() {
    return this.tabletContact().touching;
  }

  _getTouchCoordinates() {
    const {x, y} = this.tabletContact();
    return [x, y];
  }

  // Hit Test

  _hitTest<T extends XRHitTestSource | XRTransientInputHitTestSource>(sessionId: number, hitTestSources: T[], hitTestResults: Map<T, mat4[]>) {
    // Remove inactive sources first
    let activeHitTestSourceNum = 0;
    for (let i = 0; i < hitTestSources.length; i++) {
      const source = hitTestSources[i];
      if (source._active) {
        hitTestSources[activeHitTestSourceNum++] = source;
      } else { hitTestResults.delete(source); }
    }
    hitTestSources.length = activeHitTestSourceNum;

    // Do hit test next
    hitTestResults.clear();
    for (const source of hitTestSources as (XRHitTestSource | XRTransientInputHitTestSource)[]) {
      if (sessionId !== source._session._id) {
        continue;
      }

      // Gets base matrix depending on hit test source type
      let baseMatrix;
      if (interfaceBrands.transientHitSources.has(source)) {
        const transient = source as XRTransientInputHitTestSource;
        if (!this.gamepadInputSources[0].active) {
          continue;
        }
        if (!this.gamepadInputSources[0].inputSource.profiles.includes(transient._profile)) {
          continue;
        }
        const world = new OwnedSpace(source._session, () => mat4.create()); world._update();
        const pose = this.getInputPose(this.gamepadInputSources[0].inputSource, world, 'target-ray');
        baseMatrix = pose ? transformMatrix(pose.transform) : undefined;
        if (!baseMatrix) continue;
      } else {
        baseMatrix = (source as XRHitTestSource)._space._update();
        if (!baseMatrix) {
          continue;
        }
      }

      // Calculates origin and direction used for hit test in AR scene
      const offsetRay = rayState(source._offsetRay);
      const origin = vec3.set(vec3.create(), offsetRay.origin.x, offsetRay.origin.y, offsetRay.origin.z);
      const direction = vec3.set(vec3.create(), offsetRay.direction.x, offsetRay.direction.y, offsetRay.direction.z);
      vec3.transformMat4(origin, origin, baseMatrix);
      vec3.transformQuat(direction, direction, mat4.getRotation(quat.create(), baseMatrix));

      const arHitTestResults = this.roomFrame?.hitTest(origin, direction, source._entityTypes) ?? [];
      const results = [];
      for (const result of arHitTestResults) {
        const normal = result.normal;
        const rotation = quat.rotationTo(quat.create(), [0, 1, 0], [normal.x, normal.y, normal.z]);
        const matrix = mat4.fromQuat(mat4.create(), rotation);
        matrix[12] = result.point.x;
        matrix[13] = result.point.y;
        matrix[14] = result.point.z;
        results.push(matrix);
      }
      hitTestResults.set(source as T, results);
    }
  }

  private notify<K extends keyof EmulatorEvents>(type: K, detail: EmulatorEvents[K]) {
    this.global.dispatchEvent(new this.global.CustomEvent(type, {detail}));
  }

  // Notify the update to panel

  _notifyPoseUpdate() {
    this.notify('device-pose', {
      position: this.position,
      quaternion: this.quaternion
    });
  }

  // controllerIndex: 0 => Right, 1 => Left
  _notifyInputPoseUpdate(controllerIndex: number) {
    const pose = this.gamepads[controllerIndex].pose;
    const objectName = controllerIndex === 0 ? 'rightController' : 'leftController';
    this.notify('device-input-pose', {
      position: pose.position,
      quaternion: pose.orientation,
      objectName: objectName
    });
  }

  _notifyEnterImmersive() {
    this.notify('device-enter-immersive', {});
  }

  _notifyLeaveImmersive() {
    this.notify('device-leave-immersive', {});
  }

  // Send request to content-scripts

  _requestVirtualRoomAsset() {
    this.notify('webxr-virtual-room-request', {});
  }

  // Device status update methods invoked from event listeners.

  _updateStereoEffect(enabled: boolean) {
    this.stereoEffectEnabled = enabled;
  }

  _updatePose(positionArray: ArrayLike<number>, quaternionArray: ArrayLike<number>) {
    for (let i = 0; i < 3; i++) {
      this.position[i] = positionArray[i];
    }
    for (let i = 0; i < 4; i++) {
      this.quaternion[i] = quaternionArray[i];
    }
  }

  _updateInputPose(positionArray: ArrayLike<number>, quaternionArray: ArrayLike<number>, index: number) {
    if (index >= this.gamepads.length) { return; }
    const gamepad = this.gamepads[index];
    const pose = gamepad.pose;
    for (let i = 0; i < 3; i++) {
      pose.position[i] = positionArray[i];
    }
    for (let i = 0; i < 4; i++) {
      pose.orientation[i] = quaternionArray[i];
    }
  }

  _updateInputButtonPressed(pressed: boolean, controllerIndex: number, buttonIndex: number) {
    if (controllerIndex >= this.gamepads.length) { return; }
    const gamepad = this.gamepads[controllerIndex];
    if (buttonIndex >= gamepad.buttons.length) { return; }
    gamepad.buttons[buttonIndex].pressed = pressed;
    gamepad.buttons[buttonIndex].value = pressed ? 1.0 : 0.0;
  }

  _updateInputAxes(controllerIndex: number, x: number, y: number) {
    if (controllerIndex >= this.gamepads.length) { return; }
    const gamepad = this.gamepads[controllerIndex];
    gamepad.axes[this.handheld ? 0 : 2] = x;
    gamepad.axes[this.handheld ? 1 : 3] = y;
  }

  _initializeControllers(config: DeviceConfig) {
    const hasController = config.controllers !== undefined;
    const controllerNum = hasController ? config.controllers!.length : 0;
    this.gamepads.length = 0;
    this.gamepadInputSources.length = 0;
    for (let i = 0; i < controllerNum; i++) {
      const controller = config.controllers![i];
      const id = controller.id || '';
      const hasPosition = controller.hasPosition || false;
      const buttonNum = controller.buttonNum || 0;
      const primaryButtonIndex = controller.primaryButtonIndex !== undefined ? controller.primaryButtonIndex : 0;
      const primarySqueezeButtonIndex = controller.primarySqueezeButtonIndex !== undefined ? controller.primarySqueezeButtonIndex : -1;
      const gamepad = createGamepad(id, i === 0 ? 'right' : 'left', buttonNum, hasPosition);
      gamepad.pose.position = this.handheld ? [0, 1.6, i === 0 ? -0.15 : -0.2] : [i === 0 ? 0.5 : -0.5, 1.5, -1];
      this.gamepads.push(gamepad);
      // The virtual phone pointer becomes a screen input when updated each frame.
      const imputSourceImpl = new GamepadXRInputSource(primaryButtonIndex, primarySqueezeButtonIndex);
      imputSourceImpl.active = !this.handheld; // Override property for transient imput
      this.gamepadInputSources.push(imputSourceImpl);
    }
  }

  // Set up event listeners. Events are sent from panel via background.

  _setupEventListeners() {
    this.global.addEventListener('webxr-device', event => {
      const config = event.detail.deviceDefinition;

      // Finish presentation before replacing its views, canvas, and input sources.
      for (const session of this.sessions.values()) {
        if (session.immersive && !session.ended) this.endSession(session.id);
      }
      const wasHandheld = this.handheld;
      this.modes = config.modes || DEFAULT_MODES;
      this.features = config.features || [];
      this.domOverlayPreview = config.domOverlayPreview === true;
      this.domOverlayPreviewFlat = config.domOverlayPreviewFlat === true;
      this.handheld = config.formFactor === 'handheld';
      this.emulationMode = config.emulationMode || (this.handheld ? 'immersive-ar' : 'immersive-vr');
      this.resolution = config.resolution || DEFAULT_RESOLUTION;
      this.deviceSize = config.size || DEFAULT_DEVICE_SIZE;
      if (wasHandheld !== this.handheld && this.arScene) {
        this.room.dispose();
        this.room = new VirtualRoom();
        this.arScene.dispose();
        this.arScene = null;
      }
      this._initializeControllers(config);
    });

    this.global.addEventListener('webxr-pose', event => {
      const positionArray = event.detail.position;
      const quaternionArray = event.detail.quaternion;
      this._updatePose(positionArray, quaternionArray);
      this.arScene?.updateCameraTransform(positionArray, quaternionArray);
    }, false);

    this.global.addEventListener('webxr-input-pose', event => {
      const positionArray = event.detail.position;
      const quaternionArray = event.detail.quaternion;
      const objectName = event.detail.objectName;

      if (this.handheld) {
        // In AR-mode, right controller corresponds to pointer and left controller corresponds to tablet
        switch (objectName) {
          case 'rightController':
            this._updateInputPose(positionArray, quaternionArray, 0);
            if (this.arScene) {
              this.arScene!.updatePointerTransform(positionArray, quaternionArray);
            }
            break;
          case 'leftController':
            this._updateInputPose(positionArray, quaternionArray, 1);
            if (this.arScene) {
              this.arScene!.updateTabletTransform(positionArray, quaternionArray);
            }
            break;
        }
      } else {
        switch (objectName) {
          case 'rightController':
          case 'leftController':
            this._updateInputPose(positionArray, quaternionArray,
              objectName === 'rightController' ? 0 : 1); // @TODO: remove magic number
            break;
        }
      }
    });

    this.global.addEventListener('webxr-input-button', event => {
      // The phone receives transient screen touches instead of controller buttons.
      if (this.handheld) {
        return;
      }

      const pressed = event.detail.pressed;
      const objectName = event.detail.objectName;
      const buttonIndex = event.detail.buttonIndex;

      switch (objectName) {
        case 'rightController':
        case 'leftController':
          this._updateInputButtonPressed(pressed,
            objectName === 'rightController' ? 0 : 1, // @TODO: remove magic number
            buttonIndex);
          break;
      }
    }, false);

    this.global.addEventListener('webxr-stereo-effect', event => {
      this._updateStereoEffect(event.detail.enabled);
    });

    this.global.addEventListener('webxr-virtual-room-response', event => {
      const virtualRoomAssetBuffer = event.detail.buffer;
      if (this.arScene) this.room.load(virtualRoomAssetBuffer);
    });
  }
};

// The upstream device hook allows a handheld AR session to expose one `none` eye.
let SESSION_ID = 0;

class Session {
  mode: SessionMode;
  immersive: boolean;
  vr: boolean;
  ar: boolean;
  id: number;
  baseLayer: BaseLayer | null;
  inlineVerticalFieldOfView: number;
  ended: boolean;
  enabledFeatures: Set<string>;
  constructor(mode: SessionMode, enabledFeatures: Set<string>) {
    this.mode = mode;
    this.immersive = mode == 'immersive-vr' || mode == 'immersive-ar';
    this.vr = mode === 'immersive-vr';
    this.ar = mode === 'immersive-ar';
    this.id = ++SESSION_ID;
    this.baseLayer = null;
    this.inlineVerticalFieldOfView = Math.PI * 0.5;
    this.ended = false;
    this.enabledFeatures = enabledFeatures;
  }
}

const createGamepad = (id: string, hand: 'right' | 'left', buttonNum: number, hasPosition: boolean): EmulatedGamepad => {
  const buttons = [];
  for (let i = 0; i < buttonNum; i++) {
    buttons.push({
      pressed: false,
      touched: false,
      value: 0.0
    });
  }
  return {
    id: id || '',
    pose: {
      hasPosition: hasPosition,
      position: [0, 0, 0],
      orientation: [0, 0, 0, 1]
    },
    buttons: buttons,
    hand: hand,
    mapping: 'xr-standard',
    axes: [0, 0, 0, 0]
  };
};
