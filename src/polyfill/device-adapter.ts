import type {mat4} from 'gl-matrix';
import type {InputAction} from './simulation/input';
import type {EmulatedGamepad} from '../types/contracts';
import type {PolyfillGlobal} from '../types/polyfill';
import type {VirtualHapticActuator} from './api/haptics';

export type XRGamepad = Omit<Gamepad, 'vibrationActuator'> & {vibrationActuator: VirtualHapticActuator | null; hapticActuators: readonly GamepadHapticActuator[]};

export interface DeviceInput {
  readonly handedness: string;
  readonly targetRayMode: string;
  readonly profiles: readonly string[];
  readonly gamepad: XRGamepad | null;
}
export interface InputStep {
  sources: {id: number; raw: DeviceInput}[];
  retired: number[];
  actions: InputAction[];
  expose?: () => boolean;
  cancelled?: () => boolean;
  retireAfterActions?: number;
}
export interface ScreenInput extends DeviceInput {
  ray: mat4;
}

const controllerNames = ['rightController', 'leftController'] as const;
export function controllerName(slot: number) { return controllerNames[slot]; }
export function controllerSlot(name: string) { return controllerNames.findIndex(value => value === name); }

type Listener = (id: number) => void;

/** Internal events carry device data, never DOM events from the page. */
export class DeviceAdapter {
  private listeners = new Map<string, Set<Listener>>();
  constructor(readonly global: PolyfillGlobal) {}
  addEventListener(type: string, listener: Listener) {
    const list = this.listeners.get(type) ?? new Set<Listener>(); list.add(listener); this.listeners.set(type, list);
  }
  removeEventListener(type: string, listener: Listener) { this.listeners.get(type)?.delete(listener); }
  dispatchEvent(type: string, detail: number) {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(detail);
  }
}

/** Snapshot-compatible xr-standard gamepad state controlled by the existing panel. */
export class ControllerInput {
  active = false;
  handedness = 'none';
  targetRayMode = 'tracked-pointer';
  private readonly gamepadValue: XRGamepad;
  private axes: readonly number[] = Object.freeze([]);
  private buttons: readonly GamepadButton[] = Object.freeze([]);
  private timestamp = 0;
  readonly inputSource: DeviceInput;
  constructor(readonly primaryButtonIndex: number, readonly primarySqueezeButtonIndex: number) {
    const controller = this;
    this.gamepadValue = Object.freeze({
      id: '', index: -1, mapping: 'xr-standard' as const,
      get connected() { return controller.active; },
      get timestamp() { return controller.timestamp; },
      get axes() { return controller.axes; },
      get buttons() { return controller.buttons; },
      vibrationActuator: null, hapticActuators: Object.freeze([]),
    });
    this.inputSource = {
      get handedness() { return controller.handedness; },
      get targetRayMode() { return controller.targetRayMode; },
      get profiles() { return ['meta-quest-touch-plus', 'oculus-touch-v3', 'oculus-touch', 'generic-trigger-squeeze-thumbstick']; },
      get gamepad() { return controller.gamepadValue!; },
    };
  }
  updateFromGamepad(gamepad: EmulatedGamepad, time: number) {
    this.handedness = gamepad.hand;
    this.timestamp = time;
    this.axes = Object.freeze([...gamepad.axes]);
    // The panel supplies digital presses, without independent touch sensing.
    this.buttons = Object.freeze(gamepad.buttons.map((button, index) => Object.freeze(index === 2 ? {pressed: false, touched: false, value: 0} : {...button, touched: button.pressed})));
  }
}

/** One source's exposure: sampled while active, permanently disconnected on retirement. */
export class SourceGamepad {
  private connected = true;
  private timestamp = 0;
  private axes: readonly number[] = Object.freeze([]);
  private buttons: readonly GamepadButton[] = Object.freeze([]);
  readonly value: XRGamepad;
  constructor(mapping: '' | 'xr-standard', actuator: VirtualHapticActuator | null = null) {
    const state = this;
    this.value = Object.freeze({
      id: '', index: -1, mapping,
      get connected() { return state.connected; },
      get timestamp() { return state.timestamp; },
      get axes() { return state.axes; },
      get buttons() { return state.buttons; },
      vibrationActuator: actuator, hapticActuators: Object.freeze([]),
    });
  }
  sample(gamepad: XRGamepad) {
    if (!this.connected) return;
    this.timestamp = gamepad.timestamp;
    this.axes = Object.freeze([...gamepad.axes]);
    this.buttons = Object.freeze(gamepad.buttons.map(button => Object.freeze({pressed: button.pressed, touched: button.touched, value: button.value})));
  }
  retire() { this.connected = false; }
}
