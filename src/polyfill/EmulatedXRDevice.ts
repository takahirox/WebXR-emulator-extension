import {readCommand, readPose, type Diagnostics, type HapticSnapshot, type SessionState} from '../types/session-bridge';
import type { DeviceConfig, DeviceSize, ImmersiveMode, SessionMode, EmulatedGamepad } from '../types/contracts';
import type { PolyfillGlobal, BaseLayer, RenderState, Viewport } from '../types/polyfill';
import {geometryAllocation, XRSpace} from './api/geometry';
import type XRHitTestSource from './api/XRHitTestSource';
import type {EmulatorEvents} from '../types/contracts';
import {DeviceAdapter as XRDevice, ControllerInput as GamepadXRInputSource, controllerName, controllerSlot, type DeviceInput as XRInputSource, type InputStep, type ScreenInput} from './device-adapter';
import XRTransientInputHitTestSource from './api/XRTransientInputHitTestSource';
import {interfaceBrands} from './api/interface-brand';
import {rayState} from './api/XRRay';
import {XRRigidTransform, XRPose} from './api/geometry';
import {
  vec3,
  quat,
  mat4
} from 'gl-matrix';
import {applyOffset} from './math/transforms';
import {eyeViewport, rayProjection, tabletRay, viewerMatrices} from './math/views';
import type {SubmittedView} from './opaque-framebuffer';
import {sampleController, sampleFrame, type PoseSample} from './simulation/frame';
import {SessionInput} from './simulation/input';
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

const bufferLength = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength')!.get!;
function isRoomBuffer(value: unknown): value is ArrayBuffer {
  try {
    // The intrinsic accepts other realms' ArrayBuffers but rejects lookalikes
    // and shared memory. Check the GLB 2 header before invoking Three.js.
    const length = bufferLength.call(value);
    if (length < 20) return false;
    const header = new DataView(value as ArrayBuffer, 0, 20);
    return header.getUint32(0, true) === 0x46546c67 && header.getUint32(4, true) === 2 &&
      header.getUint32(8, true) === length && header.getUint32(16, true) === 0x4e4f534a;
  } catch {
    return false;
  }
}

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
  emulationMode: ImmersiveMode;
  domOverlayPreview = false;
  domOverlayPreviewFlat = false;
  resolution: {width: number; height: number};
  deviceSize: DeviceSize;
  arScene: ARScene | null;
  room = new VirtualRoom();
  roomFrame: RoomFrame | null = null;
  private immersiveSession?: Session;
  private lastImmersiveId = 0;
  private sessionRevision = 0;
  private pendingRoom?: number;
  hitTestSources: XRHitTestSource[];
  hitTestResults: Map<XRHitTestSource, mat4[]>;
  hitTestSourcesForTransientInput: XRTransientInputHitTestSource[];
  hitTestResultsForTransientInput: Map<XRTransientInputHitTestSource, mat4[]>;
  // @TODO: write config parameter comment

  constructor(global: PolyfillGlobal, config: DeviceConfig, private snapshotHaptics: (sessionId: number) => HapticSnapshot[]) {
    super(global);

    this.sessions = new Map();

    this.modes = config.modes || DEFAULT_MODES;
    this.features = config.features || [];

    // headset
    this.position = vec3.copy(vec3.create(), DEFAULT_HEADSET_POSITION);
    this.quaternion = quat.create();
    this.scale = vec3.fromValues(1, 1, 1);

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

    if (session.immersive && !session.ar && session.baseLayer) this._removeBaseLayerCanvasFromDiv(sessionId);
    session.baseLayer = layer;
    if (!session.immersive) return;
    if (session.ar) {
      // Keep the focused display attached across layer changes. The transfer
      // canvas is texture storage and never needs to enter the document.
      if (!this.div.isConnected) this.global.document.body.appendChild(this.div);
      this.arScene!.setCanvas(layer._presentationCanvas);
    } else {
      this._appendBaseLayerCanvasToDiv(sessionId);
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
      this.immersiveSession = session;
      this.lastImmersiveId = session.id;
      session.input.setHidden(this.global.document.hidden);
      for (const input of this.gamepadInputSources) input.active = !this.handheld;
      for (const gamepad of this.gamepads) for (const button of gamepad.buttons) {
        button.pressed = false; button.value = 0;
      }
    }
    if (mode === 'immersive-ar') {
      const scene = this.arScene = new ARScene(this.room, this.deviceSize, this.handheld, this.global);
      scene.fitScreen(this.resolution);
      scene.onControlsUpdate = () => this.publishSession();
      scene.onCameraPoseUpdate = (position, quaternion) => {
        this._updatePose(position, quaternion);
        this._notifyPoseUpdate();
      };
      const camera = this.cameraPose(session);
      scene.updateCameraTransform(camera.position, camera.orientation);
      if (this.handheld) {
        const tablet = this.tabletPose(session);
        scene.updateTabletTransform(tablet.position, tablet.orientation);
        scene.onDeviceMove = (position, orientation) => {
          session.tabletPose = {position, orientation};
          this.publishSession();
        };
        scene.onTabletPoseUpdate = (position, quaternion) => {
          // Only real edits through the legacy handles update the shared pose.
          const pose = this.tabletPose(session);
          if (position.every((value, i) => value === pose.position[i]) &&
              quaternion.every((value, i) => value === pose.orientation[i])) return;
          this._updateInputPose(position, quaternion, 1);
          this._notifyInputPoseUpdate(1);
        };
        scene.onTouch = (u, v) => {
          if (session.ended || this.global.document.hidden) return;
          session.input.touch(2 * u - 1, 2 * v - 1);
        };
        scene.onRelease = cancel => {
          if (cancel) session.input.cancelContacts();
          else session.input.release();
        };
      }
      scene.inject(this.div, () => this.endSession(session.id));
      this.pendingRoom = session.id;
      this.notify('webxr-virtual-room-request', {sessionId: session.id});
    }
    if (immersive) {
      this.dispatchEvent('@@webxr-polyfill/vr-present-start', session.id);
      this._notifyEnterImmersive();
      this.publishSession();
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

  private cameraPose(session: Session) {
    return session.cameraPose ?? {position: this.position, orientation: this.quaternion};
  }

  private tabletPose(session: Session) {
    return session.tabletPose ?? this.gamepads[1].pose;
  }

  setInputHidden(sessionId: number, hidden: boolean) {
    const session = this.immersiveSession;
    if (session?.id !== sessionId) return;
    session.input.setHidden(hidden);
    if (hidden && this.handheld) {
      this.arScene?.controls?.cancel();
    }
  }

  onFrameStart(sessionId: number, time: number, renderState: RenderState): InputStep[] {
    const session = this.sessions.get(sessionId)!;
    const layer = session.baseLayer!;
    if (session.ar) this.arScene?.updateControls(time);
    if (session.ended) return [];
    // Only the legacy adapter knows that the phone occupies the second
    // controller slot and the headset controls the external camera.
    const viewer = this.handheld ? this.tabletPose(session) : this.cameraPose(session);
    const mode = !session.immersive ? 'inline' : this.handheld ? 'mono' : 'stereo';
    const frame = sampleFrame(time, mode, viewer, this.scale,
      {...renderState, width: layer.framebufferWidth, height: layer.framebufferHeight});
    session.frame = frame;
    session.frameNumber++;
    if (session.ar) this.roomFrame = this.room.frame(time);
    if (frame.matrices) session.matrices = frame.matrices;
    if (!session.immersive) return [];
    if (session.ar && this.arScene) {
      this.arScene.stereoEffectEnabled = this.stereoEffectEnabled;
      const {left, right} = frame.projections;
      if (left && right) this.arScene.applicationAspects = [left.aspect, right.aspect];
    }

    if (this.handheld) {
      // Only use the current frame before the first submission. A singular
      // submitted view cannot map new taps, even during a recovery frame.
      const view = session.submitted === undefined ?
        rayProjection(frame.projections.none!.matrix, session.matrices.world) : session.submitted;
      if (!view) this.cancelScreenContacts(session);
      const {steps, commit} = session.input.sampleContacts();
      session.commit = () => {
        commit();
        // Input and animation callbacks can queue more taps before presentation.
        if (!view) this.cancelScreenContacts(session);
      };
      const batches: InputStep[] = [];
      let screen = session.screen;
      for (const {id, x, y, actions, retire, expose, cancelled} of steps) {
        // Only exposed contacts survive cancellation. Keep their last valid
        // ray through selectend and retire them via the usual delivery path.
        const ray = view ? tabletRay(view.world, view.inverse, x, y) : screen!.ray;
        const raw = screen ?? {handedness: 'none', targetRayMode: 'screen',
          profiles: ['generic-touchscreen'], gamepad: null, ray};
        raw.ray = ray;
        screen = retire ? undefined : raw;
        batches.push({sources: [{id, raw}], actions, retired: [], retireAfterActions: retire ? id : undefined,
          cancelled, expose: () => {
            if (!expose()) return false;
            session.screen = retire ? undefined : raw;
            if (retire) this.arScene!.released();
            else this.arScene!.touched();
            return true;
          }});
      }
      return batches;
    }

    session.controllers = this.gamepads.map((gamepad, slot) => {
      this.gamepadInputSources[slot].updateFromGamepad(gamepad, frame.time);
      return sampleController(gamepad.pose, gamepad.hand === 'left', gamepad.buttons[0]?.pressed ?? false);
    });
    const active = [];
    for (const [slot, input] of this.gamepadInputSources.entries()) {
      if (!input.active) continue;
      const {handedness, targetRayMode, profiles, gamepad} = input.inputSource;
      active.push({slot, handedness, targetRayMode, profiles, hasGamepad: gamepad !== null});
    }
    const {sources, actions, retired, commit} = session.input.sampleControllers(active);
    session.commit = commit;
    return [{sources: sources.map(({id, slot}) => ({id, raw: this.gamepadInputSources[slot].inputSource})), actions, retired}];
  }

  computeHitTests(sessionId: number) {
    if (!this.sessions.get(sessionId)?.ar) return;
    this._hitTest(sessionId, this.hitTestSources, this.hitTestResults);
    if (this.handheld) this._hitTest(sessionId, this.hitTestSourcesForTransientInput, this.hitTestResultsForTransientInput);
  }

  private cancelScreenContacts(session: Session) {
    this.arScene?.controls?.cancelTouch();
    session.input.cancelContacts();
  }

  presentAR(sessionId: number, submitted: boolean, projectionView?: SubmittedView) {
    const session = this.sessions.get(sessionId);
    if (!session?.ar || session.ended) return;
    const world = projectionView?.world ?? session.matrices.world;
    const projection = projectionView?.projection ?? session.frame?.projections.none?.matrix;
    if (this.handheld && submitted && projection) session.submitted = rayProjection(projection, world);
    this.arScene?.present(submitted, world, projection);
  }

  onFrameEnd(sessionId: number) {
    const session = this.sessions.get(sessionId)!;
    session.commit?.();
    session.commit = undefined;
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

  endSession(sessionId: number, reason?: 'profile-change') {
    const session = this.sessions.get(sessionId);
    if (!session || session.ended) return;
    session.ended = true;
    if (session.immersive) {
      if (session.baseLayer) this._removeBaseLayerCanvasFromDiv(sessionId);
      if (session.ar && this.arScene) {
        this.pendingRoom = undefined;
        this.roomFrame = null;
        this.arScene.dispose();
        this.arScene = null;
        this.room = new VirtualRoom();
      }
      this.div.remove();
      this.immersiveSession = undefined;
      for (const input of this.gamepadInputSources) input.active = false;
      for (const source of [...this.hitTestSources, ...this.hitTestSourcesForTransientInput]) if (source._session._id === sessionId) source._deactivate();
      this.hitTestSources = this.hitTestSources.filter(source => source._session._id !== sessionId);
      this.hitTestSourcesForTransientInput = this.hitTestSourcesForTransientInput.filter(source => source._session._id !== sessionId);
      this.hitTestResults.clear();
      this.hitTestResultsForTransientInput.clear();
      this.dispatchEvent('@@webxr-polyfill/vr-present-end', sessionId);
      this._notifyLeaveImmersive();
      // Keep the idle profile available when another frame takes over. During
      // a device change, discovery will report the replacement profile instead.
      this.publishSession(reason !== 'profile-change');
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

  getProjectionMatrix(eye: 'none' | 'left' | 'right', sessionId: number) {
    return this.sessions.get(sessionId)!.frame!.projections[eye]!.matrix;
  }

  getBasePoseMatrix(sessionId = this.immersiveSession?.id) {
    return sessionId === undefined ? mat4.create() : this.sessions.get(sessionId)?.matrices.world ?? mat4.create();
  }

  getBaseViewMatrix(eye: string, sessionId: number) {
    const matrices = this.sessions.get(sessionId)!.matrices;
    return eye === 'none' ? matrices.view : eye === 'left' ? matrices.left : matrices.right;
  }

  getControllerSample(sessionId: number, slot: number) {
    return this.gamepads[slot] && this.sessions.get(sessionId)?.controllers[slot];
  }

  getInputPose(inputSource: XRInputSource, coordinateSystem: XRSpace, poseType: string) {
    const index = this.gamepadInputSources.findIndex(input => input.inputSource === inputSource);
    if (this.handheld && poseType === 'grip') return null;
    const matrix = this.handheld ? (inputSource as ScreenInput).ray : this.immersiveSession?.controllers[index]?.matrix;
    if (!matrix) return null;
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
        const screen = this.sessions.get(sessionId)?.screen;
        if (!screen?.profiles.includes(transient._profile)) continue;
        baseMatrix = screen.ray;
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
    this.publishSession();
    this.notify('device-pose', {
      position: this.position,
      quaternion: this.quaternion
    });
  }

  // controllerIndex: 0 => Right, 1 => Left
  _notifyInputPoseUpdate(controllerIndex: number) {
    if (this.handheld && controllerIndex === 1) this.publishSession();
    const pose = this.gamepads[controllerIndex].pose;
    const objectName = controllerName(controllerIndex);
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

  private notifySession(state: SessionState) {
    this.notify('device-session-state', {revision: ++this.sessionRevision, state});
  }

  private publishSession(includeDetails = false) {
    const session = this.immersiveSession;
    const overlay = {domOverlayPreview: this.domOverlayPreview, domOverlayPreviewFlat: this.domOverlayPreviewFlat};
    if (!session || session.ended) {
      const profile = includeDetails ? {...overlay, handheld: this.handheld, mode: this.emulationMode,
        stereoEffect: this.stereoEffectEnabled} : undefined;
      this.notifySession({mode: null, sessionId: this.lastImmersiveId, profile});
      return;
    }
    const sessionId = session.id;
    const snapshot = ({position, orientation}: PoseSample) =>
      ({position: Array.from(position), quaternion: Array.from(orientation)});
    const camera = snapshot(this.cameraPose(session));
    // Snapshot on transitions and Inspector requests, never stream XR frames.
    const diagnostics: Diagnostics = {
      frame: session.frameNumber,
      features: [...session.enabledFeatures],
      hall: !session.ar ? 'off' : this.room.hall ? 'ready' : session.roomError ? 'error' : 'loading',
      inputs: this.handheld ? Number(!!session.screen) : this.gamepadInputSources.filter(input => input.active).length,
      // Two bits per tracked slot, select followed by squeeze.
      buttons: this.handheld ? 0 : this.gamepads.reduce((bits, pad, slot) =>
        bits | (Number(pad.buttons[0].pressed) << (2 * slot)) | (Number(pad.buttons[1]?.pressed ?? false) << (2 * slot + 1)), 0)
    };
    if (!this.handheld) {
      if (includeDetails) diagnostics.haptics = this.snapshotHaptics(sessionId);
      this.notifySession({...overlay, sessionId, diagnostics, mode: session.ar ? 'immersive-ar' : 'immersive-vr',
        handheld: false, stereoEffect: this.stereoEffectEnabled, device: camera,
        controllers: this.gamepads.map(gamepad => snapshot(gamepad.pose))});
    } else if (session.ar && this.arScene) {
      this.notifySession({...overlay, sessionId, diagnostics, mode: 'immersive-ar', handheld: true,
        device: snapshot(this.tabletPose(session)), observer: camera,
        view: this.arScene.controls!.view, deviceTool: this.arScene.controls!.deviceTool, sceneTool: this.arScene.sceneTool});
    }
  }

  // Device status update methods invoked from event listeners.

  _updateStereoEffect(enabled: boolean) {
    this.stereoEffectEnabled = enabled;
  }

  _updatePose(positionArray: ArrayLike<number>, quaternionArray: ArrayLike<number>) {
    if (this.immersiveSession) this.immersiveSession.cameraPose = undefined;
    for (let i = 0; i < 3; i++) {
      this.position[i] = positionArray[i];
    }
    for (let i = 0; i < 4; i++) {
      this.quaternion[i] = quaternionArray[i];
    }
  }

  _updateInputPose(positionArray: ArrayLike<number>, quaternionArray: ArrayLike<number>, index: number) {
    if (index >= this.gamepads.length) { return; }
    if (this.handheld && index === 1 && this.immersiveSession) this.immersiveSession.tabletPose = undefined;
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
    const button = this.gamepads[controllerIndex]?.buttons[buttonIndex];
    if (!button || button.pressed === pressed) return;
    // Keep the physical sample current even when session actions are suppressed.
    button.pressed = pressed;
    button.value = pressed ? 1 : 0;
    const input = this.gamepadInputSources[controllerIndex];
    if (this.handheld) {
      // Direct device button samples encode a contact at the current axes.
      // Panel button messages remain disabled for the phone.
      if (controllerIndex === 0 && buttonIndex === input.primaryButtonIndex) {
        const [x, y] = this.gamepads[controllerIndex].axes;
        if (pressed) this.immersiveSession?.input.touch(x, y);
        else this.immersiveSession?.input.release();
      }
      return;
    }
    if (!input.active) return;
    const action = buttonIndex === input.primaryButtonIndex ? 'select' :
      buttonIndex === input.primarySqueezeButtonIndex ? 'squeeze' : null;
    if (action) this.immersiveSession?.input.button(controllerIndex, action, pressed);
  }

  _updateInputAxes(controllerIndex: number, x: number, y: number) {
    if (controllerIndex >= this.gamepads.length) { return; }
    const gamepad = this.gamepads[controllerIndex];
    gamepad.axes[this.handheld ? 0 : 2] = x;
    gamepad.axes[this.handheld ? 1 : 3] = y;
    if (this.handheld && controllerIndex === 0 && gamepad.buttons[0].pressed) {
      this.immersiveSession?.input.move(x, y);
    }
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
      this.gamepadInputSources.push(new GamepadXRInputSource(primaryButtonIndex, primarySqueezeButtonIndex));
    }
  }

  // Set up event listeners. Events are sent from panel via background.

  _setupEventListeners() {
    this.global.addEventListener('webxr-session-query', () => this.publishSession(true));
    this.global.addEventListener('webxr-session-command', event => {
      const sessionId = event.detail?.sessionId;
      const command = readCommand(event.detail?.command);
      const session = this.immersiveSession;
      if (!session || session.ended || session.id !== sessionId || !command) return;
      if (command.kind === 'end-session') return this.endSession(session.id);
      if (command.kind === 'inspect') return this.publishSession(true);
      if (!this.handheld && !('target' in command && command.target === 'device')) return;

      const controls = this.arScene?.controls;
      switch (command.kind) {
        case 'view': controls?.setView(command.view); return;
        case 'device-tool': controls?.setView(controls.view, command.tool); return;
        case 'scene-tool': this.arScene!.setSceneTool(command.tool); return;
        case 'reset':
        case 'pose': {
          const phone = this.handheld && command.target === 'device';
          const {position, quaternion} = command.kind === 'pose' ? command.pose :
            {position: phone ? [0, 1.6, -0.2] : DEFAULT_HEADSET_POSITION, quaternion: [0, 0, 0, 1]};
          if (phone) {
            session.tabletPose = {position: Array.from(position), orientation: Array.from(quaternion)};
            this.arScene!.updateTabletTransform(position, quaternion);
          } else {
            session.cameraPose = {position: new Float32Array(position), orientation: new Float32Array(quaternion)};
            this.arScene?.updateCameraTransform(position, quaternion);
          }
          break;
        }
      }
      this.publishSession();
    });

    this.global.addEventListener('webxr-device', event => {
      const config = event.detail.deviceDefinition;

      // Finish presentation before replacing its views, canvas, and input sources.
      for (const session of this.sessions.values()) {
        if (session.immersive && !session.ended) this.endSession(session.id, 'profile-change');
      }
      this.modes = config.modes || DEFAULT_MODES;
      this.features = config.features || [];
      this.domOverlayPreview = config.domOverlayPreview === true;
      this.domOverlayPreviewFlat = config.domOverlayPreviewFlat === true;
      this.handheld = config.formFactor === 'handheld';
      this.emulationMode = config.emulationMode || (this.handheld ? 'immersive-ar' : 'immersive-vr');
      this.resolution = config.resolution || DEFAULT_RESOLUTION;
      this.deviceSize = config.size || DEFAULT_DEVICE_SIZE;
      this._initializeControllers(config);
    });

    this.global.addEventListener('webxr-pose', event => {
      const pose = readPose(event.detail);
      if (!pose) return;
      const {position: positionArray, quaternion: quaternionArray} = pose;
      this._updatePose(positionArray, quaternionArray);
      this.arScene?.updateCameraTransform(positionArray, quaternionArray);
      if (this.immersiveSession) this.publishSession();
    }, false);

    this.global.addEventListener('webxr-input-pose', event => {
      const pose = readPose(event.detail);
      if (!pose) return;
      const {position: positionArray, quaternion: quaternionArray} = pose;
      const slot = controllerSlot(event.detail.objectName);
      if (slot < 0) return;
      this._updateInputPose(positionArray, quaternionArray, slot);
      if (this.handheld) {
        if (slot === 0) this.arScene?.updatePointerTransform(positionArray, quaternionArray);
        else this.arScene?.updateTabletTransform(positionArray, quaternionArray);
      }
      if (this.immersiveSession && (!this.handheld || slot === 1)) this.publishSession();
    });

    this.global.addEventListener('webxr-input-button', event => {
      if (this.handheld) return;
      const {objectName, buttonIndex, pressed} = event.detail;
      const slot = controllerSlot(objectName);
      if (slot >= 0) {
        this._updateInputButtonPressed(pressed, slot, buttonIndex);
        if (this.immersiveSession) this.publishSession();
      }
    });

    this.global.addEventListener('webxr-stereo-effect', event => {
      this._updateStereoEffect(event.detail.enabled);
    });

    this.global.addEventListener('webxr-virtual-room-response', async event => {
      const {sessionId, buffer} = event.detail ?? {};
      const session = this.immersiveSession;
      if (!session || session.ended || sessionId !== this.pendingRoom || session.id !== sessionId) return;
      const loaded = isRoomBuffer(buffer) && await this.room.load(buffer, 'initial');
      if (session.ended || this.pendingRoom !== sessionId) return;
      if (loaded) this.pendingRoom = undefined;
      session.roomError = !loaded;
      this.publishSession();
    });
  }
};

// The upstream device hook allows a handheld AR session to expose one `none` eye.
let SESSION_ID = 0;

class Session {
  frameNumber = 0;
  roomError = false;
  // Scoped commands override shared startup transforms only until a legacy
  // edit of that target or the end of this session.
  cameraPose?: PoseSample;
  tabletPose?: PoseSample;
  readonly input = new SessionInput();
  matrices = viewerMatrices([0, 0, 0], [0, 0, 0, 1], [1, 1, 1])!;
  frame?: ReturnType<typeof sampleFrame>;
  submitted?: ReturnType<typeof rayProjection>;
  controllers: ReturnType<typeof sampleController>[] = [];
  screen?: ScreenInput;
  commit?: () => void;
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
