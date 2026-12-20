import type {HapticState, ImmersiveMode, Pose} from './contracts';

export type View = 'scene' | 'device';
export type DeviceTool = 'touch' | 'move';
export type SceneTool = 'translate' | 'rotate' | 'disabled';
type PoseTarget = 'device' | 'observer';
export type SessionCommand =
  | {kind: 'inspect' | 'end-session'}
  | {kind: 'view'; view: View}
  | {kind: 'device-tool'; tool: DeviceTool}
  | {kind: 'scene-tool'; tool: SceneTool}
  | {kind: 'pose'; target: PoseTarget; pose: Pose}
  | {kind: 'reset'; target: PoseTarget};

export type HapticSnapshot = HapticState & {remaining: number};
export interface Diagnostics {
  frame: number;
  hall: 'loading' | 'ready' | 'error' | 'off';
  features: string[];
  inputs: number;
  buttons: number;
  haptics?: HapticSnapshot[];
}

interface OverlaySettings {domOverlayPreview: boolean; domOverlayPreviewFlat: boolean}
interface IdleProfile extends OverlaySettings {handheld: boolean; mode: ImmersiveMode; stereoEffect: boolean}
export type SessionState = {sessionId: number; diagnostics?: Diagnostics} & (
  | {mode: null; profile?: IdleProfile}
  | (OverlaySettings & {mode: ImmersiveMode; handheld: false; stereoEffect: boolean; device: Pose; controllers: Pose[]})
  | (OverlaySettings & {mode: 'immersive-ar'; handheld: true; device: Pose; observer: Pose;
     view: View; deviceTool: DeviceTool; sceneTool: SceneTool})
);

export interface SessionRequest {sessionId: number; command: SessionCommand}
export interface SessionQuery {requestId: string}
export interface SessionRoute extends SessionQuery {documentId: string}
export interface SessionProjection {revision: number; state: SessionState}
export interface SessionStatus extends SessionRoute, SessionProjection {}

// A reply can arrive out of order at either event boundary. Even a newer
// revision cannot revive a retired session or change its negotiated profile.
export function advances(previous: SessionProjection | undefined, next: SessionProjection) {
  if (!previous) return true;
  if (next.revision <= previous.revision) return false;
  const before = previous.state, after = next.state;
  if (after.sessionId !== before.sessionId) return after.sessionId > before.sessionId;
  return !after.mode || (before.mode === after.mode && before.handheld === after.handheld);
}

export function isIndex(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

// Available in isolated worlds on HTTP as well as secure origins. These
// correlate requests and documents, never grant authority to a page.
export function bridgeId() {
  return Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8, '0')).join('');
}

export function isBridgeId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object';
}

// Snapshot only the expected components, once. Never iterate a page-supplied
// iterator, forward getters, or allow finite doubles to overflow float poses.
function vector(value: unknown, size: number) {
  if (!Array.isArray(value) && !ArrayBuffer.isView(value)) return;
  const input = value as ArrayLike<unknown>;
  if (input.length !== size) return;
  const result: number[] = [];
  for (let i = 0; i < size; i++) {
    const n = input[i];
    if (typeof n !== 'number' || !Number.isFinite(Math.fround(n))) return;
    result.push(n);
  }
  return result;
}

function validPose(position: number[], quaternion: number[]) {
  // An inverse rotation can put the entire translation on one axis. Leave
  // room for the difference between two poses when forming relative views.
  return Math.abs(Math.hypot(...quaternion) - 1) < 0.001 &&
    Number.isFinite(Math.fround(2 * Math.hypot(...position)));
}

export function readPose(value: unknown): Pose | undefined {
  if (!record(value)) return;
  const position = vector(value.position, 3), quaternion = vector(value.quaternion, 4);
  // Keep the original precision for Three.js, but require the stored camera
  // pose to pass the same checks when it comes back through the bridge.
  if (!position || !quaternion || !validPose(position, quaternion) ||
      !validPose(position.map(Math.fround), quaternion.map(Math.fround))) return;
  return {position, quaternion};
}

function isView(value: unknown): value is View { return value === 'scene' || value === 'device'; }
function isDeviceTool(value: unknown): value is DeviceTool { return value === 'touch' || value === 'move'; }
function isSceneTool(value: unknown): value is SceneTool { return value === 'translate' || value === 'rotate' || value === 'disabled'; }

export function readCommand(value: unknown): SessionCommand | undefined {
  if (!record(value)) return;
  const {kind, view, tool, target} = value;
  if (kind === 'inspect' || kind === 'end-session') return {kind};
  if (kind === 'view' && isView(view)) return {kind, view};
  if (kind === 'device-tool' && isDeviceTool(tool)) return {kind, tool};
  if (kind === 'scene-tool' && isSceneTool(tool)) return {kind, tool};
  if (target !== 'device' && target !== 'observer') return;
  if (kind === 'reset') return {kind, target};
  if (kind === 'pose') {
    const pose = readPose(value.pose);
    if (pose) return {kind, target, pose};
  }
}

function inRange(value: unknown, maximum: number): value is number {
  return typeof value === 'number' && value >= 0 && value <= maximum;
}

export function readHaptic(value: unknown): HapticState | undefined {
  if (!record(value)) return;
  const {objectName, sessionId, sourceId, state, startDelay, duration, strongMagnitude, weakMagnitude} = value;
  if ((objectName !== 'leftController' && objectName !== 'rightController') ||
      !isIndex(sessionId) || !sessionId || !isIndex(sourceId) || !sourceId ||
      (state !== 'idle' && state !== 'delayed' && state !== 'playing') ||
      !inRange(startDelay, 5000) || !inRange(duration, 5000 - startDelay) ||
      !inRange(strongMagnitude, 1) || !inRange(weakMagnitude, 1)) return;
  return {objectName, sessionId, sourceId, state, startDelay, duration, strongMagnitude, weakMagnitude};
}

// Bound both array traversal and string sizes at the page boundary.
function readDiagnostics(value: unknown, sessionId: number): Diagnostics | undefined {
  if (!record(value)) return;
  const {frame, hall, features, inputs, buttons} = value;
  if (!isIndex(frame) || !isIndex(inputs) || inputs > 2 || !isIndex(buttons) || buttons > 15 ||
      (hall !== 'loading' && hall !== 'ready' && hall !== 'error' && hall !== 'off') || !Array.isArray(features)) return;
  const count = features.length;
  if (!isIndex(count) || count > 32) return;
  const names: string[] = [];
  for (let index = 0; index < count; index++) {
    const name = features[index];
    if (typeof name !== 'string' || !/^[a-z0-9-]{1,48}$/.test(name)) return;
    names.push(name);
  }
  const diagnostics: Diagnostics = {frame, hall, features: names, inputs, buttons};
  const effects = value.haptics;
  if (effects !== undefined) {
    if (!Array.isArray(effects)) return;
    const count = effects.length;
    if (!isIndex(count) || count > 2) return;
    diagnostics.haptics = [];
    for (let i = 0; i < count; i++) {
      const entry = effects[i];
      const effect = readHaptic(entry);
      if (!effect || effect.sessionId !== sessionId || effect.state === 'idle') return;
      const remaining = entry.remaining;
      if (!inRange(remaining, effect.startDelay + effect.duration) || !remaining) return;
      diagnostics.haptics.push({...effect, remaining});
    }
  }
  return diagnostics;
}

function readOverlay(value: Record<string, unknown>) {
  const {domOverlayPreview, domOverlayPreviewFlat} = value;
  if (typeof domOverlayPreview === 'boolean' && typeof domOverlayPreviewFlat === 'boolean') {
    return {domOverlayPreview, domOverlayPreviewFlat};
  }
}

export function readState(value: unknown): SessionState | undefined {
  if (!record(value)) return;
  const {sessionId, mode, handheld} = value;
  if (!isIndex(sessionId)) return;
  if (mode === null) {
    const profile = value.profile;
    if (profile === undefined) return {sessionId, mode};
    if (!record(profile)) return;
    const {handheld, mode: configuredMode, stereoEffect} = profile;
    const overlay = readOverlay(profile);
    if (!overlay || typeof handheld !== 'boolean' || typeof stereoEffect !== 'boolean' ||
        (configuredMode !== 'immersive-ar' && (handheld || configuredMode !== 'immersive-vr'))) return;
    return {sessionId, mode, profile: {...overlay, handheld, mode: configuredMode, stereoEffect}};
  }
  if (!sessionId || (mode !== 'immersive-ar' && mode !== 'immersive-vr')) return;
  const raw = value.diagnostics;
  const diagnostics = readDiagnostics(raw, sessionId);
  if (raw !== undefined && !diagnostics) return;
  const overlay = readOverlay(value);
  if (!overlay) return;
  const info = diagnostics ? {...overlay, diagnostics} : overlay;
  const device = readPose(value.device);
  if (!device) return;
  if (handheld === false) {
    const inputs = value.controllers, stereoEffect = value.stereoEffect;
    if (!Array.isArray(inputs) || typeof stereoEffect !== 'boolean') return;
    const count = inputs.length;
    if (!isIndex(count) || count > 2) return;
    const controllers: Pose[] = [];
    for (let slot = 0; slot < count; slot++) {
      const pose = readPose(inputs[slot]);
      if (!pose) return;
      controllers.push(pose);
    }
    return {...info, sessionId, mode, handheld, stereoEffect, device, controllers};
  }
  const {view, deviceTool, sceneTool} = value;
  const observer = readPose(value.observer);
  if (mode === 'immersive-ar' && handheld === true && observer &&
      isView(view) && isDeviceTool(deviceTool) && isSceneTool(sceneTool)) {
    return {...info, sessionId, mode, handheld, device, observer, view, deviceTool, sceneTool};
  }
}
