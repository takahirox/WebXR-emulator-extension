import {createHaptics} from './haptics';
import {mat4} from 'gl-matrix';
import {applyOffset, inverseMatrix} from '../math/transforms';
import {viewTransforms, type Eye} from '../math/views';
import EmulatedXRDevice from '../EmulatedXRDevice';
import type {PolyfillGlobal} from '../../types/polyfill';
import * as realmGeometry from './geometry';
import * as realmSensing from './sensing';
import * as realmLayers from './layers';
import * as realmEnvironment from './environment';
import type {EnvironmentTracker} from './environment';
import * as realmEvents from './events';
import * as realmSessionInit from './session-init';
import type {HapticState, SessionMode} from '../../types/contracts';
import type {HapticSnapshot} from '../../types/session-bridge';
import {convertHitTestOptions, convertTransientHitTestOptions, hitTestAllocation} from './hit-test-options';
import {SourceGamepad, controllerName, type DeviceInput, type InputStep} from '../device-adapter';
import type {XRSpace, XRReferenceSpace, XRBoundedReferenceSpace, XRRigidTransform, XRPose, XRViewerPose, XRView} from './geometry';
import {HALL_PLAY_AREA} from '../virtual-play-area';
import type {XRCompositionLayer, XRProjectionLayer, XRWebGLBinding, XRWebGLLayer} from './layers';
import type {XRAnchor, XRAnchorSet, XRHand, XRJointSpace, XRJointPose, XRLightProbe, XRLightEstimate, XRCPUDepthInformation} from './sensing';
import {interfaceValue, interfaceSequence, float32Output} from './bulk-input';
import {interfaceBrands, brandHost, initializeHandBackend} from './interface-brand';
import XRHitTestSource, {hitSourceState} from './XRHitTestSource';
import XRTransientInputHitTestSource, {transientHitSourceState} from './XRTransientInputHitTestSource';
import XRHitTestResult from './XRHitTestResult';
import XRTransientInputHitTestResult from './XRTransientInputHitTestResult';
import XRInputSourceArray from './XRInputSourceArray';
import type DOMOverlay from '../DOMOverlay';
import {XRSessionEvent, XRInputSourceEvent, XRInputSourcesChangeEvent} from './events';
import {installEventHandlers, type EventHandler} from './event-handlers';
export {XRInputSourceArray, XRSessionEvent, XRInputSourceEvent, XRInputSourcesChangeEvent};

// The registry publishes a fixed factory, never its captured backend writer.
// Related injections execute this implementation with their own geometry. No
// discovered window callback, getter or predicate participates in allocation.
let nextHapticSource = 0;
const documentWindow = Object.getOwnPropertyDescriptor(Document.prototype, 'defaultView')!.get!;
type RuntimeBindings = {geometry: typeof realmGeometry; sensing: typeof realmSensing; layers: typeof realmLayers;
  hitTests: {XRHitTestSource: typeof XRHitTestSource; hitSourceState: typeof hitSourceState; XRTransientInputHitTestSource: typeof XRTransientInputHitTestSource; transientHitSourceState: typeof transientHitSourceState; XRHitTestResult: typeof XRHitTestResult; XRTransientInputHitTestResult: typeof XRTransientInputHitTestResult; convertHitTestOptions: typeof convertHitTestOptions; convertTransientHitTestOptions: typeof convertTransientHitTestOptions; hitTestAllocation: typeof hitTestAllocation};
  environment: typeof realmEnvironment; events: typeof realmEvents; sessionInit: typeof realmSessionInit; InputSourceArray: typeof XRInputSourceArray};
function createRuntime(document: Document, bindings: RuntimeBindings) {
  const window = documentWindow.call(document) as PolyfillGlobal;
  if (!window) throw new globalThis.TypeError('Expected an active document.');
  const {navigator, Event, EventTarget, ErrorEvent, DOMException, TypeError, Promise, Float32Array} = window;
  const setTimeout = window.setTimeout.bind(window), clearTimeout = window.clearTimeout.bind(window), queueMicrotask = window.queueMicrotask.bind(window);
  const {XRSpace, XRReferenceSpace, XRBoundedReferenceSpace, XRRigidTransform, transformMatrix, transformObjects, XRPose, XRViewerPose, XRView, sessionObjects, frameObjects, spaceObjects, relativePose, geometryAllocation, enumerableMembers, viewState, invalidState, unsupported} = bindings.geometry;
  const {XRAnchor, XRAnchorSet, XRHand, XRJointSpace, XRJointPose, XRLightProbe, XRLightEstimate, XRCPUDepthInformation, jointObjects} = bindings.sensing;
  const {XRCompositionLayer, XRProjectionLayer, XRWebGLLayer} = bindings.layers;
  const {EnvironmentTracker} = bindings.environment;
  const {XRSessionEvent, XRInputSourceEvent, XRInputSourcesChangeEvent} = bindings.events;
  const {XRHitTestSource, hitSourceState, XRTransientInputHitTestSource, transientHitSourceState, XRHitTestResult, XRTransientInputHitTestResult, convertHitTestOptions, convertTransientHitTestOptions, hitTestAllocation} = bindings.hitTests;
  const XRInputSourceArray = bindings.InputSourceArray;
  const {convertSessionMode, convertSessionInit} = bindings.sessionInit;
  // Unlike the supplied geometry bindings, this permission and the hand writer
  // never cross a caller callback or appear on any public object.
  const runtimeAllocation = Symbol('runtime allocation');
  const requireRuntimeAllocation = (token: symbol | undefined) => {
    if (token !== runtimeAllocation) throw new TypeError('Illegal constructor.');
  };
  const SessionBase: new () => EventTarget = interfaceBrands.SessionObject;
  const FrameBase: new () => object = interfaceBrands.FrameObject;
  const InputSourceBase: new () => object = interfaceBrands.InputSourceObject;
  const handBackends = new WeakMap<XRSession, ReturnType<NonNullable<typeof initializeHandBackend>>>();
  const sourceBackends = new WeakMap<XRInputSource, {session: XRSession; raw: DeviceInput}>();
// Backend permission is module-private, separate from the publicly reachable
// shared interface constructors and from diagnostic properties on their objects.
const allocateHaptics = createHaptics(window);
const now = window.performance.now.bind(window.performance);
const activeHaptics = new Map<number, HapticState & {expires: number}>();
function snapshotHaptics(sessionId: number) {
  const effects: HapticSnapshot[] = [];
  const time = now();
  for (const {expires, ...effect} of activeHaptics.values()) {
    if (effect.sessionId === sessionId && expires > time) {
      effects.push({...effect, remaining: Math.ceil(expires - time)});
    }
  }
  return effects;
}
const retireHaptics = new WeakMap<XRInputSource, () => void>();
const sourceHaptics = new WeakMap<XRInputSource, {cancel: () => void}>();
const systemDevices = new WeakMap<XRSystem, Promise<EmulatedXRDevice>>();
const sessionInputs = new WeakMap<XRSession, XRInputSourceArray>();

class XREventTarget extends EventTarget {
  _emit(event: Event) { this.dispatchEvent(event); }
}
Object.freeze(XREventTarget);
class XRRenderState {
  readonly depthNear: number; readonly depthFar: number; readonly inlineVerticalFieldOfView: number | null; readonly baseLayer: XRWebGLLayer | null;
  readonly layers: readonly XRCompositionLayer[] | null;
  constructor(init: Partial<XRRenderState> = {}) {
    this.depthNear = init.depthNear ?? 0.1; this.depthFar = init.depthFar ?? 1000;
    this.inlineVerticalFieldOfView = init.inlineVerticalFieldOfView === undefined ? null : init.inlineVerticalFieldOfView;
    this.baseLayer = init.baseLayer ?? null; this.layers = init.layers ? Object.freeze([...init.layers]) : null;
    Object.freeze(this);
  }
}
// Emulator-selected limits, applied only when a pending state becomes active.
// Device CRD 2026-06-09 imposes a near minimum and far maximum, not near < far.
const minimumDepthNear = 0.01;
const maximumDepthFar = 10000;
const minimumInlineFov = 0.01;
const maximumInlineFov = 3.13;
type RenderStateInit = {-readonly [K in keyof XRRenderState]?: XRRenderState[K]};
function convertRenderStateInit(value: unknown): RenderStateInit {
  if (value == null) return {};
  if (typeof value !== 'object' && typeof value !== 'function') throw new TypeError('Expected XRRenderStateInit dictionary.');
  const dictionary = value as Record<string, unknown>;
  const init: RenderStateInit = {};
  // WebIDL dictionary members are read and converted once, in lexicographic
  // order (including inherited/non-enumerable members), before session checks.
  const baseLayer = dictionary.baseLayer;
  if (baseLayer !== undefined) {
    if (baseLayer !== null && !(baseLayer instanceof XRWebGLLayer)) throw new TypeError('Expected XRWebGLLayer.');
    init.baseLayer = baseLayer;
  }
  for (const key of ['depthFar', 'depthNear', 'inlineVerticalFieldOfView'] as const) {
    const member = dictionary[key];
    if (member === undefined) continue;
    // Unary + implements ToNumber, including rejecting BigInt (Number() does not).
    const number = +(member as number);
    if (!Number.isFinite(number)) throw new TypeError(`${key} must be a finite double.`);
    init[key] = number;
  }
  const layers = dictionary.layers;
  if (layers !== undefined) {
    if (layers === null) init.layers = null;
    else {
      if ((typeof layers !== 'object' && typeof layers !== 'function') || !(Symbol.iterator in layers)) throw new TypeError('Expected layer sequence.');
      init.layers = Array.from(layers as Iterable<XRCompositionLayer>);
    }
  }
  return init;
}
class XRSystem extends XREventTarget {
  declare ondevicechange: EventHandler;
  private immersive: XRSession | null = null;
  private requesting = false;
  private sessions = new Set<XRSession>();
  constructor(devicePromise: Promise<EmulatedXRDevice>, token: symbol | undefined = undefined) {
    requireRuntimeAllocation(token);
    super();
    systemDevices.set(this, devicePromise);
    window.addEventListener('webxr-device', () => this._emit(new Event('devicechange')));
    window.addEventListener('webxr-exit-immersive', () => { void this.immersive?.end(); });
    // Hidden tabs can suspend RAF. Reuse the active session's lifetime check
    // if the application also prevented delivery of webglcontextlost.
    window.addEventListener('webxr-extension-check', () => {
      if (document.hidden) this.immersive?._checkPresentationLoss();
    });
  }
  isSessionSupported(value?: unknown) {
    return new Promise<boolean>((resolve) => {
      const mode = convertSessionMode(value);
      resolve(this.supports(mode));
    });
  }
  // Bound operations keep backend permission with its system, even when the
  // public binding is borrowed from another injection or an internal operation
  // is extracted. A caller-controlled receiver never reaches session allocation.
  private supports = async (mode: SessionMode) => {
    return (await systemDevices.get(this)!).isSessionSupported(mode);
  };
  requestSession(value?: unknown, dictionary?: unknown) {
    return new Promise<XRSession>((resolve) => {
      const mode = convertSessionMode(value);
      const options = convertSessionInit(dictionary);
      resolve(this.request(mode, options));
    });
  }
  private request = async (mode: SessionMode, options: ReturnType<typeof convertSessionInit>) => {
    const overlayRoot = options.domOverlay?.root;
    const needsActivation = mode !== 'inline' || [...(options.requiredFeatures ?? []), ...(options.optionalFeatures ?? [])].some(feature => feature !== 'inline-stereo');
    if (needsActivation && !navigator.userActivation.isActive) throw new DOMException('XR session request requires transient user activation.', 'SecurityError');
    if (mode !== 'inline' && (this.immersive || this.requesting)) invalidState('An immersive session is already pending or active.');
    if (mode !== 'inline') this.requesting = true;
    try {
      const device = await systemDevices.get(this)!;
      if (!device.isSessionSupported(mode)) unsupported('The selected profile/mode does not support this session mode.');
      const required = new Set(['viewer', ...(mode === 'inline' ? [] : ['local']), ...(options.requiredFeatures ?? [])]);
      const enabled = new Set<string>();
      for (const feature of new Set([...required, ...(options.optionalFeatures ?? [])])) {
        let supported = device.isFeatureSupported(feature, mode);
        if (feature === 'dom-overlay') supported = supported && device.canPresentDOMOverlay(overlayRoot);
        if (feature === 'depth-sensing') {
          if (!options.depthSensing) { supported = false; }
          else {
            const {usagePreference, dataFormatPreference} = options.depthSensing;
            supported = supported && (!usagePreference.length || usagePreference.includes('cpu-optimized')) && (!dataFormatPreference.length || dataFormatPreference.some(format => ['float32', 'unsigned-short', 'luminance-alpha'].includes(format)));
          }
        }
        if (!supported && required.has(feature)) unsupported(`Required feature ${feature} is unavailable in ${mode}.`);
        if (supported) enabled.add(feature);
      }
      const depthFormat = options.depthSensing?.dataFormatPreference.find(format => ['float32', 'unsigned-short', 'luminance-alpha'].includes(format)) ?? 'float32';
      const id = await device.requestSession(mode, enabled);
      const session = new XRSession(device, mode, id, enabled, () => {
        this.sessions.delete(session);
        if (this.immersive === session) {
          this.immersive = null;
          for (const inline of this.sessions) inline._setImmersiveSuppressed(false);
        }
      }, runtimeAllocation);
      session._depthFormat = depthFormat;
      if (enabled.has('dom-overlay')) {
        try { session._startDOMOverlay(overlayRoot as HTMLElement); }
        catch {
          if (required.has('dom-overlay')) {
            await session.end();
            unsupported('The DOM Overlay Preview root could not be presented.');
          }
          enabled.delete('dom-overlay');
          session._omitDOMOverlay();
        }
      }
      this.sessions.add(session);
      if (mode === 'inline' && this.immersive) session._setImmersiveSuppressed(true);
      if (mode !== 'inline') {
        this.immersive = session;
        for (const other of this.sessions) if (other !== session) other._setImmersiveSuppressed(true);
      }
      return session;
    } finally { if (mode !== 'inline') this.requesting = false; }
  };
}

Object.freeze(XRSystem);

type Callback = (time: number, frame: XRFrame) => void;
class XRSession extends SessionBase {
  _emit(event: Event) { this.dispatchEvent(event); }
  private callbacks = new Map<number, Callback>();
  private nextCallback = 0;
  private frameHandle = 0;
  private currentCallbacks: Map<number, Callback> | null = null;
  private animationFrame: XRFrame | null = null;
  readonly _webglLayers = new Set<XRWebGLLayer>();
  readonly _webglBindings = new Set<XRWebGLBinding>();
  _inAnimationCallback = false;
  private pendingRenderState: XRRenderState | null = null;
  private presentation: XRWebGLLayer | null = null;
  private presentationChanged = false;
  private activeRenderState: XRRenderState;
  private endedValue = false;
  private pendingReferenceRequests = new Set<() => void>();
  private visibility: 'visible' | 'visible-blurred' | 'hidden' = document.visibilityState;
  private sources: readonly XRInputSource[] = Object.freeze([]);
  private endListener: (id: number) => void;
  private immersiveSuppressed = false;
  private pagehideListener = () => { if (!this.ended) void this.end(); };
  private visibilityListener = () => this._setVisibility(document.visibilityState);
  readonly _hands: {hand(source: XRInputSource, raw?: DeviceInput): XRHand};
  readonly _anchors = new Set<XRAnchor>();
  readonly _environment = new EnvironmentTracker(this);
  _depthFormat = 'float32';
  private roomCaptureCompleted = false;
  private inputWrappers = new Map<number, XRInputSource>();
  private depthRunning = true;
  private overlay: DOMOverlay | null = null;
  private overlayState: Readonly<{type: 'screen'}> | null = null;
  _startDOMOverlay(root: HTMLElement) {
    this.overlay = this._device.startDOMOverlay(root, () => { if (!this.ended) void this.end(); });
    this.overlayState = Object.freeze({type: 'screen'});
  }
  _omitDOMOverlay() { this.features = Object.freeze(this.features.filter(feature => feature !== 'dom-overlay')); }
  private features: readonly string[];
  readonly isSystemKeyboardSupported = false;
  readonly interactionMode: 'screen-space' | 'world-space';
  readonly _viewer: XRReferenceSpace;
  readonly _hitSources = new Set<XRHitTestSource>();
  readonly _transientSources = new Set<XRTransientInputHitTestSource>();
  declare onend: EventHandler;
  declare onvisibilitychange: EventHandler;
  declare oninputsourceschange: EventHandler;
  declare onselectstart: EventHandler;
  declare onselect: EventHandler;
  declare onselectend: EventHandler;
  declare onsqueezestart: EventHandler;
  declare onsqueeze: EventHandler;
  declare onsqueezeend: EventHandler;
  constructor(readonly _device: EmulatedXRDevice, readonly _mode: SessionMode, readonly _id: number, enabled: Set<string>, private onShutdown: () => void, token: symbol | undefined = undefined) {
    requireRuntimeAllocation(token);
    super(); this.features = Object.freeze([...enabled]); this.interactionMode = _device.handheld ? 'screen-space' : 'world-space';
    sessionInputs.set(this, new XRInputSourceArray(() => this.sources));
    handBackends.set(this, initializeHandBackend!(this, XRHand.prototype, XRJointSpace.prototype, XRJointPose.prototype));
    this._hands = new interfaceBrands.handAllocations.HandTracker(this, XRHand.prototype, XRJointSpace.prototype, XRJointPose.prototype);
    this.activeRenderState = new XRRenderState({inlineVerticalFieldOfView: _mode === 'inline' ? Math.PI / 2 : null});
    const viewerMatrix = () => mat4.clone(_device.getBasePoseMatrix(_id));
    this._viewer = new XRReferenceSpace(this, 'viewer', viewerMatrix);
    interfaceBrands.roomCaptures.set(this, async () => {
      this._assertLive();
      if (this.roomCaptureCompleted) invalidState('Room capture already completed.');
      this._require('plane-detection');
      // Automatic capture: the packaged room needs no manual sensor workflow.
      this.roomCaptureCompleted = true;
    });
    interfaceBrands.viewerPoses.set(this, (frame, reference) => allocateViewerPose(frame, reference));
    // Capture this injection's constructors, Promise and task queue. Borrowed
    // operations must allocate in the session's relevant realm (Device §6.2).
    interfaceBrands.referenceSpaceRequests.set(this, type => new Promise((resolve, reject) => {
      let settled = false;
      let task: number | undefined;
      const settle = (action: () => void) => {
        if (settled) return;
        settled = true;
        if (task !== undefined) clearTimeout(task);
        this.pendingReferenceRequests.delete(cancel);
        try { action(); } catch (error) { reject(error); }
      };
      const cancel = () => settle(() => reject(new DOMException('The session has ended.', 'InvalidStateError')));
      // Binding conversion has completed. A shutdown during coercion precedes
      // this Promise, so only requests created before shutdown are cancellable.
      if (!this.ended) this.pendingReferenceRequests.add(cancel);
      const queue = (action: () => void) => {
        if (settled) return; // Ignore delayed adapter success/failure after cancellation.
        task = setTimeout(() => settle(action), 0);
      };
      if (!enabled.has(type)) {
        queue(() => reject(new DOMException(`Reference space ${type} was not enabled.`, 'NotSupportedError')));
        return;
      }
      try {
        const ready = type === 'viewer' ? Promise.resolve(null) : _device.requestFrameOfReferenceTransform(type, undefined);
        void ready.then(inverse => {
          queue(() => {
            if (type === 'viewer') {
              resolve(new XRReferenceSpace(this, type, viewerMatrix));
            } else {
              const world = inverseMatrix(inverse!)!;
              resolve(type === 'bounded-floor'
                ? new XRBoundedReferenceSpace(this, () => world, HALL_PLAY_AREA)
                : new XRReferenceSpace(this, type, () => world));
            }
          });
        }, error => { queue(() => reject(error)); });
      } catch (error) { queue(() => reject(error)); }
    }));
    this.endListener = id => { if (id === _id) this._finish(); };
    _device.addEventListener('@@webxr-polyfill/vr-present-end', this.endListener);
    document.addEventListener('visibilitychange', this.visibilityListener);
    window.addEventListener('pagehide', this.pagehideListener);
    this.frameHandle = _device.requestAnimationFrame(this.tick);
  }
  get enabledFeatures() { return this.features; }
  get ended() { return this.endedValue; }
  get renderState() { return this.activeRenderState; }
  get visibilityState() { return this.visibility; }
  get inputSources() {
    const inputs = sessionInputs.get(this);
    if (!inputs) throw new TypeError('Expected backend XRSession.');
    return inputs;
  }
  private assertDepthConfiguration() { if (!this.enabledFeatures.includes('depth-sensing')) invalidState('Depth sensing was not enabled.'); }
  private assertDepthFrame() {
    this._assertLive();
    if (!this.animationFrame?._active) invalidState('Depth sensing can only be changed during an active animation frame.');
    this._require('depth-sensing');
  }
  get depthUsage() { this.assertDepthConfiguration(); return 'cpu-optimized'; }
  get depthDataFormat() { this.assertDepthConfiguration(); return this._depthFormat; }
  get depthType() { this.assertDepthConfiguration(); return 'smooth'; }
  get depthActive() { this.assertDepthConfiguration(); return this.depthRunning; }
  pauseDepthSensing() { this.assertDepthFrame(); this.depthRunning = false; }
  resumeDepthSensing() { this.assertDepthFrame(); this.depthRunning = true; }
  get preferredReflectionFormat() { return 'srgba8'; }
  get persistentAnchors() { return Object.freeze([] as string[]); }
  async restorePersistentAnchor(_uuid: string): Promise<XRAnchor> { this._require('anchors'); return unsupported('Persistent anchors are not simulated.'); }
  async deletePersistentAnchor(_uuid: string) { this._require('anchors'); unsupported('Persistent anchors are not simulated.'); }
  async requestLightProbe(options: {reflectionFormat?: string} = {}) {
    this._require('light-estimation');
    if (options.reflectionFormat && !['srgba8', 'rgba16f'].includes(options.reflectionFormat)) throw new TypeError('Invalid XRReflectionFormat.');
    if (options.reflectionFormat === 'rgba16f') unsupported('Only srgba8 reflection format is supported.');
    return new XRLightProbe(this);
  }
  get environmentBlendMode() { return this._mode === 'immersive-ar' ? 'alpha-blend' : 'opaque'; }
  get domOverlayState() { return this.overlayState; }
  get _currentAnimationFrame() { return this.animationFrame; }
  _assertLive() { if (this.ended) invalidState('The session has ended.'); }
  _require(feature: string) { this._assertLive(); if (!this.enabledFeatures.includes(feature)) unsupported(`${feature} was not enabled.`); }
  _owns(space: XRSpace) {
    interfaceValue(space, spaceObjects, 'XRSpace');
    if (space._session !== this) invalidState('Space belongs to a different session.');
  }
  _setVisibility(value: typeof this.visibility) {
    if (this.ended || value === this.visibility) return;
    this._device.setInputHidden(this._id, value === 'hidden');
    if (value === 'hidden') {
      for (const source of this.inputWrappers.values()) sourceHaptics.get(source)?.cancel();
    }
    this.visibility = value; this._emit(new XRSessionEvent('visibilitychange', {session: this}));
  }
  _setImmersiveSuppressed(value: boolean) {
    // Device §4.3 suspends inline frames independently of §4.1 visibility.
    this.immersiveSuppressed = value;
  }
  initiateRoomCapture(): Promise<void> {
    try {
      const capture = interfaceBrands.roomCaptures.get(this);
      if (!capture) throw new TypeError('Expected XRSession receiver.');
      return capture();
    } catch (error) { return Promise.reject(error); }
  }
  requestReferenceSpace(type: unknown): Promise<XRReferenceSpace> {
    try {
      // WebIDL Promise-returning operations reject binding errors. Validate the
      // allocation brand before any argument access or user-defined coercion.
      if (!sessionObjects.has(this)) throw new TypeError('Expected XRSession receiver.');
      const request = interfaceBrands.referenceSpaceRequests.get(this);
      if (!request) throw new TypeError('Expected XRSession receiver.');
      if (arguments.length === 0) throw new TypeError('XRReferenceSpaceType is required.');
      const converted = `${type}`; // ToString, including Symbol rejection.
      if (!['viewer', 'local', 'local-floor', 'bounded-floor', 'unbounded'].includes(converted)) throw new TypeError('Invalid XRReferenceSpaceType.');
      // The pinned Device request/support algorithms have no ended gate.
      // Allocation only reads tracking origins; it never restarts presentation.
      return request(converted);
    } catch (error) { return Promise.reject(error); }
  }
  updateRenderState(value: unknown = {}) {
    const init = convertRenderStateInit(value);
    this._assertLive();
    if (init.baseLayer && (!(init.baseLayer instanceof XRWebGLLayer) || init.baseLayer._session !== this)) invalidState('Layer belongs to a different session.');
    if (init.inlineVerticalFieldOfView !== undefined && this._mode !== 'inline') invalidState('Immersive sessions cannot set inlineVerticalFieldOfView.');
    if (Object.keys(init).length === 0) return;
    if (init.baseLayer !== undefined && init.layers !== undefined) unsupported('baseLayer and layers cannot both be supplied.');
    if (init.layers !== undefined && init.layers !== null) {
      if (!this.enabledFeatures.includes('layers') && (init.layers.length > 1 || init.layers.some(layer => !(layer instanceof XRProjectionLayer)))) unsupported('Only a single projection layer is supported without the layers feature.');
      if (new Set(init.layers).size !== init.layers.length) throw new TypeError('Duplicate composition layers.');
      for (const layer of init.layers) if (!(layer instanceof XRCompositionLayer) || layer._binding._session !== this || layer._destroyed) invalidState('Invalid composition layer.');
      if (init.layers.some(layer => layer._binding._context !== init.layers![0]._binding._context)) unsupported('All layers must share one WebGL context.');
    }
    const state = {...(this.pendingRenderState ?? this.renderState), ...init};
    if (init.baseLayer !== undefined) state.layers = null;
    if (init.layers !== undefined) state.baseLayer = null;
    this.pendingRenderState = new XRRenderState(state);
  }
  _removeLayer(layer: XRCompositionLayer) {
    const state = this.pendingRenderState ?? this.renderState;
    if (!state.layers?.includes(layer)) return;
    this.pendingRenderState = new XRRenderState({...state, layers: state.layers.filter(entry => entry !== layer)});
  }
  private presentationFor(state: XRRenderState) {
    return state.baseLayer ?? state.layers?.[0]?._binding._presentation ?? null;
  }
  _checkPresentationLoss(checkLayer = true) {
    if (this.ended || this._mode !== 'immersive-ar') return;
    // The preview belongs to the session. Replacing an application layer
    // cannot recover its renderer, even if the loss event was intercepted.
    if (this._device.arScene?.renderer.getContext().isContextLost()) {
      void this.end();
      return;
    }
    if (!checkLayer) return;
    const layer = this.presentation ?? this.presentationFor(this.pendingRenderState ?? this.renderState);
    if (layer && this._webglLayers.has(layer) && layer.context.isContextLost()) this._onLayerLost(layer);
  }
  _onLayerLost(layer: XRWebGLLayer) {
    layer._dispose();
    if (this._mode !== 'immersive-ar' || (this.presentation !== layer &&
        this.presentationFor(this.pendingRenderState ?? this.renderState) !== layer)) return;
    // Loss listeners can run on either side of the layer's own listener.
    // Only a live replacement can continue presenting, even in a hidden tab
    // where the next frame may never run or the lost context may recover.
    setTimeout(() => {
      if (this.ended) return;
      const next = this.presentationFor(this.pendingRenderState ?? this.renderState);
      if (!next || !this._webglLayers.has(next) || next.context.isContextLost()) void this.end();
    }, 0);
  }
  requestAnimationFrame(callback: Callback) { if (typeof callback !== 'function') throw new TypeError('Expected callback.'); if (this.ended) return 0; const id = ++this.nextCallback; this.callbacks.set(id, callback); return id; }
  cancelAnimationFrame(id: number) { this.callbacks.delete(id); this.currentCallbacks?.delete(id); }
  async end() {
    this._assertLive(); this._device.endSession(this._id); this._finish();
    await new Promise<void>(resolve => setTimeout(resolve, 0));
  }
  private _finish() {
    if (this.ended) return;
    this.overlay?.dispose(); this.overlay = null;
    this.endedValue = true;
    for (const cancel of this.pendingReferenceRequests) cancel();
    for (const binding of this._webglBindings) binding._dispose();
    this._webglBindings.clear();
    for (const layer of this._webglLayers) layer._dispose();
    this._device.cancelAnimationFrame(this.frameHandle);
    this._device.removeEventListener('@@webxr-polyfill/vr-present-end', this.endListener);
    document.removeEventListener('visibilitychange', this.visibilityListener);
    window.removeEventListener('pagehide', this.pagehideListener);
    for (const anchor of this._anchors) anchor.delete();
    this._environment.clear();
    for (const source of this.inputWrappers.values()) source._retire();
    this.inputWrappers.clear();
    this.callbacks.clear(); this.currentCallbacks?.clear(); this.sources = Object.freeze([]);
    for (const source of [...this._hitSources, ...this._transientSources]) source._deactivate();
    this._hitSources.clear(); this._transientSources.clear();
    // Release system state now, but deliver the public event in a later task.
    setTimeout(() => this._emit(new XRSessionEvent('end', {session: this})), 0);
    this.onShutdown();
  }
  async requestHitTestSource(value?: unknown) {
    interfaceValue(this, sessionObjects, 'XRSession');
    const options = convertHitTestOptions(value);
    if (!this.enabledFeatures.includes('hit-test')) unsupported('hit-test was not enabled.');
    this._assertLive(); this._owns(options.space);
    const source = new XRHitTestSource(this, options, hitTestAllocation); this._hitSources.add(source); this._device.addHitTestSource(source); return source;
  }
  async requestHitTestSourceForTransientInput(value?: unknown) {
    interfaceValue(this, sessionObjects, 'XRSession');
    const options = convertTransientHitTestOptions(value);
    if (!this.enabledFeatures.includes('hit-test')) unsupported('hit-test was not enabled.');
    this._assertLive();
    const source = new XRTransientInputHitTestSource(this, options, hitTestAllocation); this._transientSources.add(source); this._device.addHitTestSourceForTransientInput(source); return source;
  }
  private emitInput(type: string, inputSource: XRInputSource, time: number) {
    const frame = new XRFrame(this, time, false, runtimeAllocation); frame._active = true;
    try { this._emit(new XRInputSourceEvent(type, {frame, inputSource})); } finally { frame._active = false; }
  }
  #deliverInput(step: InputStep, time: number) {
    if (step.expose && !step.expose()) return;
    const removed: XRInputSource[] = [], added: XRInputSource[] = [];
    for (const id of step.retired) {
      const source = this.inputWrappers.get(id)!;
      this.inputWrappers.delete(id);
      source._retire();
      if (this.ended) return;
      removed.push(source);
    }
    const next = step.sources.map(({id, raw}) => {
      let source = this.inputWrappers.get(id);
      if (!source) {
        source = new XRInputSource(this, raw, runtimeAllocation);
        this.inputWrappers.set(id, source);
        added.push(source);
      }
      return source;
    });
    this.sources = Object.freeze(next);
    for (const source of next) source._updatePose();
    if (added.length || removed.length) this._emit(new XRInputSourcesChangeEvent('inputsourceschange', {session: this, added, removed}));
    for (const {id, action, phase} of step.actions) {
      if (this.ended) return;
      const source = this.inputWrappers.get(id)!;
      // A completed action keeps its paired end and identity even if the
      // select/squeeze listener synchronously shuts down this session.
      if (phase === 'complete' && !step.cancelled?.()) this.emitInput(action, source, time);
      this.emitInput(action + (phase === 'start' ? 'start' : 'end'), source, time);
    }
    if (this.ended || step.retireAfterActions === undefined) return;
    const source = this.inputWrappers.get(step.retireAfterActions)!;
    this.inputWrappers.delete(step.retireAfterActions);
    this.sources = Object.freeze(next.filter(item => item !== source));
    source._retire();
    this._emit(new XRInputSourcesChangeEvent('inputsourceschange', {session: this, added: [], removed: [source]}));
  }
  private tick = (time: number) => {
    if (this.ended) return;
    // Check the previous layer before a pending empty state can hide its loss.
    this._checkPresentationLoss(!!this.pendingRenderState && !!this.presentation);
    if (this.ended) return;
    this.frameHandle = this._device.requestAnimationFrame(this.tick);
    if (this.visibility === 'hidden' || this.immersiveSuppressed) return;
    if (this.pendingRenderState) {
      const previous = this.presentation;
      const state = this.pendingRenderState;
      this.activeRenderState = new XRRenderState({...state,
        depthNear: Math.max(minimumDepthNear, state.depthNear),
        depthFar: Math.min(maximumDepthFar, state.depthFar),
        inlineVerticalFieldOfView: state.inlineVerticalFieldOfView === null ? null : Math.max(minimumInlineFov, Math.min(maximumInlineFov, state.inlineVerticalFieldOfView)),
      });
      this.pendingRenderState = null;
      this.presentation = this.presentationFor(this.renderState);
      if (this.presentation && this.presentation !== previous) { this.presentationChanged = true; this._device.onBaseLayerSet(this._id, this.presentation); }
    }
    if (!this.presentation) {
      this.overlay?.update();
      return;
    }
    if (this._mode === 'immersive-ar' && !this._webglLayers.has(this.presentation)) {
      void this.end();
      return;
    }
    if (this.presentation.context.isContextLost()) {
      if (this._mode === 'immersive-ar') this._onLayerLost(this.presentation);
      return;
    }
    const steps = this._device.onFrameStart(this._id, time, {depthNear: this.renderState.depthNear,
      depthFar: this.renderState.depthFar, inlineVerticalFieldOfView: this.renderState.inlineVerticalFieldOfView ?? Math.PI / 2});
    if (this.ended) return;
    this._viewer._update();
    for (const step of steps) {
      this.#deliverInput(step, time);
      if (this.ended) return;
    }
    this._device.computeHitTests(this._id);
    if (this.enabledFeatures.some(feature => feature === 'plane-detection' || feature === 'mesh-detection')) this._environment.update(time);
    const frame = new XRFrame(this, time, true, runtimeAllocation);
    const layers = this.renderState.layers;
    if (layers?.length) layers[0]._binding._prepare(layers);
    const callbacks = this.currentCallbacks = this.callbacks; this.callbacks = new Map(); frame._active = true;
    this.animationFrame = frame;
    for (const layer of this._webglLayers) layer._clear();
    try {
      for (const [id, callback] of callbacks) {
        if (this.ended) break;
        callbacks.delete(id);
        this._inAnimationCallback = true;
        for (const layer of this._webglLayers) layer._activate(true);
        try { callback(time, frame); } catch (error) { window.dispatchEvent(new ErrorEvent('error', {error, message: String(error)})); }
        finally { this._inAnimationCallback = false; for (const layer of this._webglLayers) layer._activate(false); }
      }
      if (!this.ended && !this.presentation.context.isContextLost()) {
        const projectionView = layers?.length ? layers[0]._binding._compose(frame, layers) : undefined;
        const submitted = this.presentation._present(this.presentationChanged);
        this.presentationChanged = false;
        if (this._mode === 'immersive-ar') this._device.presentAR(this._id, !!submitted, projectionView);
      }
    } finally { frame._active = false; this.animationFrame = null; this.currentCallbacks = null; if (!this.ended) this._device.onFrameEnd(this._id); }
  };
}

// Freeze constructor ancestry before any realm binding callback sees it.
// A caller-controlled superclass must not return an object to be registered.
Object.freeze(XRSession);

class XRFrame extends FrameBase {
  _active = false;
  private hitResults = new Map<XRHitTestSource, XRHitTestResult[]>();
  private anchorSnapshot: XRAnchorSet;
  private environmentSnapshot: ReturnType<EnvironmentTracker['snapshot']>;
  private transientResults = new Map<XRTransientInputHitTestSource, XRTransientInputHitTestResult[]>();
  constructor(session: XRSession, predictedDisplayTime: number, readonly _animation: boolean, token?: symbol) {
    requireRuntimeAllocation(token);
    super();
    interfaceBrands.frameValues.set(this, {session, predictedDisplayTime,
      pose: (matrix, emulated) => new XRPose(XRRigidTransform._fromMatrix(matrix), emulated, geometryAllocation)});
    handBackends.get(session)!.frame(this, (matrix, emulated) => new XRPose(XRRigidTransform._fromMatrix(matrix), emulated, geometryAllocation));
    this.anchorSnapshot = new XRAnchorSet(session._anchors);
    this.environmentSnapshot = session._environment.snapshot();
    if (_animation) {
      for (const source of session._hitSources) this.hitResults.set(source, session._device.getHitTestResults(source).map(matrix => new XRHitTestResult(this, XRRigidTransform._fromMatrix(matrix), hitTestAllocation)));
      for (const source of session._transientSources) {
        const input = Array.from(session.inputSources).find(input => input.targetRayMode === 'screen' && input.profiles.includes(source._profile));
        const hits = session._device.getHitTestResultsForTransientInput(source).map(matrix => new XRHitTestResult(this, XRRigidTransform._fromMatrix(matrix), hitTestAllocation));
        this.transientResults.set(source, input ? [new XRTransientInputHitTestResult(this, hits, input, hitTestAllocation)] : []);
      }
    }
  }
  _assertActive(animation = false) { this.session._assertLive(); if (!this._active || (animation && !this._animation)) invalidState('XRFrame is not active for this operation.'); }
  _world(space: XRSpace): mat4 | null {
    this.session._owns(space);
    return space._update();
  }
  get session() { return frameState(this).session; }
  get predictedDisplayTime() { return frameState(this).predictedDisplayTime; }
  getPose(space: XRSpace, baseSpace: XRSpace) {
    const state = frameState(this);
    if (arguments.length < 2) throw new TypeError('Expected space and baseSpace.');
    interfaceValue(space, spaceObjects, 'XRSpace');
    interfaceValue(baseSpace, spaceObjects, 'XRSpace');
    this._assertActive();
    // Ownership is checked for both arguments before any unavailable-tracking
    // shortcut or provider call.
    state.session._owns(space); state.session._owns(baseSpace);
    // Hand Input §3.4 requires all-or-none availability, including a joint
    // queried relative to itself. Other statically known spaces keep their
    // existing geometry behavior.
    for (const candidate of [space, baseSpace]) {
      const joint = interfaceBrands.handAllocations.joints.get(candidate);
      if (joint && !joint.update()) return null;
    }
    const relative = relativePose(space, baseSpace);
    return relative ? state.pose(relative.matrix, relative.emulated) : null;
  }
  getViewerPose(referenceSpace: XRReferenceSpace) {
    const state = frameState(this);
    if (arguments.length < 1 || !interfaceBrands.referenceOffsets.has(referenceSpace)) throw new TypeError('Expected XRReferenceSpace.');
    this._assertActive(true); state.session._owns(referenceSpace);
    return interfaceBrands.viewerPoses.get(state.session)!(this, referenceSpace);
  }
  get detectedPlanes() { frameState(this); this._assertActive(); return this.environmentSnapshot.planes; }
  get detectedMeshes() { frameState(this); this._assertActive(); return this.environmentSnapshot.meshes; }
  get trackedAnchors() { this._assertActive(); this.session._require('anchors'); return this.anchorSnapshot; }
  async createAnchor(pose: XRRigidTransform, space: XRSpace) {
    this._assertActive(); this.session._require('anchors');
    if (!transformObjects.has(pose)) throw new TypeError('Expected XRRigidTransform.');
    const world = this._world(space); if (!world) throw new DOMException('Space is not tracked.', 'OperationError');
    const anchor = new XRAnchor(this.session, applyOffset(world, transformMatrix(pose)));
    return new Promise<XRAnchor>((resolve, reject) => queueMicrotask(() => {
      if (this.session.ended) { anchor.delete(); reject(new DOMException('Session ended before anchor tracking began.', 'InvalidStateError')); }
      else { this.session._anchors.add(anchor); resolve(anchor); }
    }));
  }
  getJointPose(joint: XRJointSpace, baseSpace: XRSpace) {
    frameState(this);
    if (arguments.length < 2) throw new TypeError('Expected joint and baseSpace.');
    interfaceValue(joint, jointObjects, 'XRJointSpace');
    interfaceValue(baseSpace, spaceObjects, 'XRSpace');
    return interfaceBrands.handAllocations.pose(this, joint, baseSpace);
  }
  fillJointRadii(joints: Iterable<XRJointSpace>, radii: Float32Array) {
    interfaceValue(this, frameObjects, 'XRFrame');
    if (arguments.length < 2) throw new TypeError('Expected joints and radii.');
    const list = interfaceSequence<XRJointSpace>(joints, jointObjects, 'XRJointSpace');
    const capacity = float32Output(radii);
    this._assertActive();
    for (const joint of list) this.session._owns(joint);
    if (capacity < list.length) throw new TypeError('Insufficient radii array.');
    let valid = true;
    for (const [index, joint] of list.entries()) {
      // All joints of an emulated hand share the same tracking availability.
      // Query native tracking independently of any reference/base space.
      const metadata = interfaceBrands.handAllocations.joints.get(joint)!;
      const tracked = metadata.update() !== null;
      radii[index] = tracked ? metadata.radius : NaN;
      if (!tracked) valid = false;
    }
    return valid;
  }
  fillPoses(spaces: Iterable<XRSpace>, baseSpace: XRSpace, transforms: Float32Array) {
    interfaceValue(this, frameObjects, 'XRFrame');
    if (arguments.length < 3) throw new TypeError('Expected spaces, baseSpace and transforms.');
    const list = interfaceSequence<XRSpace>(spaces, spaceObjects, 'XRSpace');
    interfaceValue(baseSpace, spaceObjects, 'XRSpace');
    const capacity = float32Output(transforms);
    this._assertActive();
    for (const space of list) this.session._owns(space);
    this.session._owns(baseSpace);
    if (capacity < list.length * 16) throw new TypeError('Insufficient transform array.');
    let valid = true;
    for (const [index, space] of list.entries()) {
      const pose = this.getPose(space, baseSpace);
      if (!pose) valid = false;
      for (let component = 0; component < 16; component++) transforms[index * 16 + component] = pose ? transformMatrix(pose.transform)[component] : NaN;
    }
    return valid;
  }
  getLightEstimate(probe: XRLightProbe) {
    this._assertActive(); this.session._require('light-estimation'); if (!(probe instanceof XRLightProbe)) throw new TypeError('Expected XRLightProbe.');
    if (probe._session !== this.session) invalidState('Light probe belongs to a different session.'); return new XRLightEstimate();
  }
  getDepthInformation(view: XRView) {
    this._assertActive(true); this.session._require('depth-sensing');
    if (viewState(view).frame !== this) invalidState('View belongs to a different frame.');
    if (!this.session.depthActive || !this.session._device.roomFrame) return null;
    return new XRCPUDepthInformation(this, view);
  }
  getHitTestResults(source: XRHitTestSource) { frameState(this); hitSourceState(source); this._assertActive(); if (!this.hitResults.has(source)) invalidState('Hit test source was not active for this frame.'); return this.hitResults.get(source)!.slice(); }
  getHitTestResultsForTransientInput(source: XRTransientInputHitTestSource) { frameState(this); transientHitSourceState(source); this._assertActive(); if (!this.transientResults.has(source)) invalidState('Transient source was not active for this frame.'); return this.transientResults.get(source)!.slice(); }
}
function frameState(value: object) {
  const state = interfaceBrands.frameValues.get(value);
  if (!state) throw new TypeError('Expected XRFrame.');
  return state;
}
Object.freeze(XRFrame);

// Invoked through the session's captured operation, even when the frame method
// was borrowed from a separately injected same-origin document.
function allocateViewerPose(frame: XRFrame, reference: XRReferenceSpace) {
  const session = frameState(frame).session;
  const relative = relativePose(session._viewer, reference);
  if (!relative) return null;
  const viewerWorld = session._viewer._update();
  if (!viewerWorld) return null;
  const inverseViewer = inverseMatrix(viewerWorld);
  if (!inverseViewer) return null;
  const transform = XRRigidTransform._fromMatrix(relative.matrix);
  const device = session._device;
  const eyes: Eye[] = session._mode === 'inline' || device.handheld ? ['none'] : ['left', 'right'];
  const views: XRView[] = [];
  for (const eye of eyes) {
    const view = viewTransforms(relative.matrix, inverseViewer, device.getBaseViewMatrix(eye, session._id));
    if (!view) return null;
    views.push(new XRView(frame, eye, XRRigidTransform._fromMatrix(view.relative),
      device.getProjectionMatrix(eye, session._id), view.world, views.length, geometryAllocation));
  }
  return new XRViewerPose(transform, views, relative.emulated, geometryAllocation);
}
enumerableMembers(XRFrame.prototype, ['session', 'predictedDisplayTime', 'getPose', 'getViewerPose', 'getJointPose', 'fillPoses', 'fillJointRadii', 'getHitTestResults', 'getHitTestResultsForTransientInput']);
// Share allocation branding while retaining the public prototype's own realm.
Object.setPrototypeOf(XRFrame.prototype, window.Object.prototype);

/** Every exposed space and input identity is owned by exactly one session. */
class XRInputSource extends InputSourceBase {
  private readonly targetSpace: XRSpace;
  private readonly grip: XRSpace | null;
  private readonly handednessValue: string;
  private readonly targetRayModeValue: string;
  private readonly profilesValue: readonly string[];
  private readonly gamepadState: SourceGamepad | null;
  private targetWorld: mat4 | null = null;
  private gripWorld: mat4 | null = null;
  constructor(private session: XRSession, private raw: DeviceInput, token?: symbol) {
    requireRuntimeAllocation(token);
    super();
    sourceBackends.set(this, {session, raw});
    const active = () => Array.from(session.inputSources).includes(this);
    this.handednessValue = raw.handedness;
    this.targetRayModeValue = raw.targetRayMode;
    this.profilesValue = Object.freeze(session.enabledFeatures.includes('hand-tracking') ? ['generic-hand-select'] : [...raw.profiles]);
    const hasGamepad = !session.enabledFeatures.includes('hand-tracking') && this.targetRayModeValue !== 'screen' && raw.gamepad !== null;
    let retired = false;
    const sourceId = ++nextHapticSource;
    const haptics = hasGamepad && this.targetRayModeValue === 'tracked-pointer' && ['left', 'right'].includes(this.handednessValue)
      ? allocateHaptics(() => !retired && !session.ended && active() && session.visibilityState !== 'hidden', (state, teardown) => {
        const detail = {...state, sessionId: session._id, sourceId,
          objectName: controllerName(this.handednessValue === 'left' ? 1 : 0)};
        // Keep the current phase private. Never replay a public event or
        // extend a phase's lifetime when the Inspector requests a snapshot.
        if (state.state === 'idle') activeHaptics.delete(sourceId);
        else activeHaptics.set(sourceId, {...detail, expires: now() + state.startDelay + state.duration});
        // Diagnostics must not invoke page listeners inside actuator mutation:
        // reentrant play/reset calls could otherwise strand a replaced Promise.
        const publish = () => {
          if (retired && detail.state !== 'idle') return;
          window.dispatchEvent(new window.CustomEvent('device-haptics', {detail}));
        };
        // Retirement has already invalidated the source; publish its final
        // clear before a discarded frame can lose queued microtasks.
        if (teardown) publish(); else queueMicrotask(publish);
      }) : null;
    sourceHaptics.set(this, {cancel: () => haptics?.cancel()});
    // Retirement is permanent even if a page retains the old source/actuator.
    retireHaptics.set(this, () => { retired = true; haptics?.retire(); });
    this.gamepadState = hasGamepad ? new SourceGamepad(this.targetRayModeValue === 'tracked-pointer' ? 'xr-standard' : '', haptics?.value ?? null) : null;
    const provider = (type: string) => () => active() ? (type === 'grip' ? this.gripWorld : this.targetWorld) : null;
    this.targetSpace = new XRSpace(session, provider('target-ray'));
    this.grip = ['gaze', 'screen'].includes(this.targetRayModeValue) ? null : new XRSpace(session, provider('grip'));
  }
  _retire() { retireHaptics.get(this)?.(); this.gamepadState?.retire(); }
  _updatePose() {
    const backend = sourceBackends.get(this);
    if (!backend) throw new TypeError('Expected backend XRInputSource.');
    const {session, raw} = backend;
    if (session.enabledFeatures.includes('hand-tracking')) {
      const controller = session._device.gamepadInputSources.findIndex(input => input.inputSource === raw);
      if (controller < 0) throw new TypeError('Expected connected backend input.');
      handBackends.get(session)!.hand(this, controller);
    }
    if (this.gamepadState && this.raw.gamepad) this.gamepadState.sample(this.raw.gamepad);
    const world = new XRReferenceSpace(this.session, 'local-floor', () => mat4.create()); world._update();
    const target = this.session._device.getInputPose(this.raw, world, 'target-ray');
    const grip = this.session._device.getInputPose(this.raw, world, 'grip');
    this.targetWorld = target ? mat4.clone(transformMatrix(target.transform)) : null;
    this.gripWorld = grip ? mat4.clone(transformMatrix(grip.transform)) : null;
  }
  get hand() { interfaceValue(this, interfaceBrands.inputSources, 'XRInputSource'); return interfaceBrands.handAllocations.sources.get(this) ?? null; }
  get targetRaySpace() { return this.targetSpace; }
  get handedness() { return this.handednessValue; }
  get targetRayMode() { return this.targetRayModeValue; }
  get gripSpace() { return this.grip; }
  get profiles() { return this.profilesValue; }
  get gamepad() { return this.gamepadState?.value ?? null; }
  get skipRendering() { return false; }
}

Object.freeze(XRInputSource);
enumerableMembers(XRInputSource.prototype, ['hand']);

// WebIDL regular operations are enumerable, writable and configurable.
Object.defineProperty(XRSession.prototype, 'requestReferenceSpace', {enumerable: true});

// Shared allocation bases do not replace public realm-local inheritance.
Object.setPrototypeOf(XRSession.prototype, EventTarget.prototype);
// Keep source ancestry with its owning document, including shared factories.
Object.setPrototypeOf(XRInputSource.prototype, window.Object.prototype);
installEventHandlers(XRSystem.prototype, ['devicechange'], value => value instanceof XRSystem);
installEventHandlers(XRSession.prototype, [
  'end', 'visibilitychange', 'inputsourceschange', 'selectstart', 'select', 'selectend', 'squeezestart', 'squeeze', 'squeezeend',
], value => sessionObjects.has(value));

enumerableMembers(XRSession.prototype, ['requestHitTestSource', 'requestHitTestSourceForTransientInput']);

  // The factory creates the device and system itself. It cannot accept a caller
  // backend promise, session, source record, allocator callback or permission.
  const device = new Promise<EmulatedXRDevice>(resolve => {
    const init = (event: WindowEventMap['webxr-device-init']) => {
      window.removeEventListener('webxr-device-init', init);
      resolve(new EmulatedXRDevice(window, {...event.detail.deviceDefinition, stereoEffect: event.detail.stereoEffect}, snapshotHaptics));
    };
    window.addEventListener('webxr-device-init', init);
  });
  // Async function bodies belong to the factory's realm. Public operations
  // still return a Promise from the binding realm, retaining descriptor/arity.
  const promiseOperations: [object, string[]][] = [
    [XRSession.prototype, ['restorePersistentAnchor', 'deletePersistentAnchor', 'requestLightProbe', 'end', 'requestHitTestSource', 'requestHitTestSourceForTransientInput']],
    [XRFrame.prototype, ['createAnchor']],
  ];
  for (const [prototype, names] of promiseOperations) for (const name of names) {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, name)!, original = descriptor.value;
    const operation = function(this: unknown, ...args: unknown[]) {
      return new Promise(resolve => { resolve(Reflect.apply(original, this, args)); });
    };
    Object.defineProperties(operation, {name: {value: original.name}, length: {value: original.length}});
    Object.defineProperty(prototype, name, {...descriptor, value: operation});
  }
  const xr = new XRSystem(device, runtimeAllocation);
  return {XREventTarget, XRRenderState, XRSystem, XRSession, XRFrame, XRInputSource, xr};
}

// Publish once during synchronous document_start installation. A copied registry
// cannot replace this factory's closed-over allocation storage or hand writer.
const runtimeKey = Symbol.for('WebXR-emulator.runtime-factory');
const runtimeHost = brandHost as {[runtimeKey]: typeof createRuntime};
if (!Object.prototype.hasOwnProperty.call(runtimeHost, runtimeKey)) {
  Object.defineProperty(runtimeHost, runtimeKey, {value: Object.freeze(createRuntime)});
}
export const {XREventTarget, XRRenderState, XRSystem, XRSession, XRFrame, XRInputSource, xr} = runtimeHost[runtimeKey](document,
  {geometry: realmGeometry, sensing: realmSensing, layers: realmLayers, environment: realmEnvironment, events: realmEvents, sessionInit: realmSessionInit, InputSourceArray: XRInputSourceArray,
    hitTests: {XRHitTestSource, hitSourceState, XRTransientInputHitTestSource, transientHitSourceState, XRHitTestResult, XRTransientInputHitTestResult, convertHitTestOptions, convertTransientHitTestOptions, hitTestAllocation}});
export type XREventTarget = InstanceType<typeof XREventTarget>;
export type XRRenderState = InstanceType<typeof XRRenderState>;
export type XRSystem = InstanceType<typeof XRSystem>;
export type XRSession = InstanceType<typeof XRSession>;
export type XRFrame = InstanceType<typeof XRFrame>;
export type XRInputSource = InstanceType<typeof XRInputSource>;
