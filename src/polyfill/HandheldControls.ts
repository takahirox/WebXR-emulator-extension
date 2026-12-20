import {Raycaster, Vector2, Vector3} from 'three';
import type {TransformControls} from 'three/addons/controls/TransformControls.js';
import type {DeviceTool, SceneTool, View} from '../types/session-bridge';
import type ARScene from './ARScene';
import type MyControls from './MyControls';
import {contactUV} from './math/views';

type Gesture = {id: number; kind: 'touch' | 'move' | 'scene'; x: number; y: number};

/** Decide ownership before Three's pointer listeners and compatibility mouse events. */
export default class HandheldControls {
  view: View = 'device';
  deviceTool: DeviceTool = 'touch';
  sceneTool: SceneTool = 'translate';
  private gesture?: Gesture;
  private keyboardTouch = false;
  private cursor = {u: 0.5, v: 0.5};
  private keys = new Set<string>();
  private slow = false;
  private lastTime = 0;
  private clickTime = 0;
  private readonly picker = new Raycaster();
  private readonly canvas = this.ar.renderer.domElement;

  constructor(private ar: ARScene, private observer: MyControls, private handles: TransformControls, signal: AbortSignal) {
    const canvas = this.canvas;
    this.sync();
    canvas.tabIndex = 0;
    canvas.setAttribute('aria-label', 'Android AR preview. V switches view, T selects Touch, M selects Move device.');
    const capture = {signal, capture: true};
    canvas.addEventListener('pointerdown', event => this.down(event), capture);
    canvas.addEventListener('pointermove', event => this.move(event), capture);
    canvas.addEventListener('pointerup', event => {
      if (!this.gesture) return;
      if (event.pointerId !== this.gesture.id) {
        event.stopImmediatePropagation();
        return;
      }
      if (this.gesture.kind === 'scene') {
        // Three ignores pointerup for any button except the primary one.
        if (this.handles.dragging && event.button !== 0) this.handles.pointerUp(null);
        this.gesture = undefined;
        return;
      }
      this.finish();
    }, capture);
    const cancelPointer = (event: PointerEvent) => {
      if (event.pointerId === this.gesture?.id) this.cancel();
    };
    canvas.addEventListener('pointercancel', cancelPointer, {signal});
    canvas.addEventListener('lostpointercapture', cancelPointer, {signal});
    canvas.addEventListener('blur', () => this.cancel(), {signal});
    canvas.ownerDocument.defaultView!.addEventListener('blur', () => this.cancel(), {signal});
    canvas.addEventListener('contextmenu', event => {
      if (this.view === 'scene') event.preventDefault();
    }, {signal});
    canvas.addEventListener('mousedown', event => {
      if (this.view !== 'scene') return;
      this.clickTime = event.button === 0 && !handles.dragging && this.pick(event)?.object ? performance.now() : 0;
      event.preventDefault();
    }, {signal});
    canvas.addEventListener('mouseup', event => {
      if (this.view !== 'scene' || event.button !== 0 || !this.clickTime) return;
      if (performance.now() - this.clickTime < 300) {
        this.setSceneTool(this.sceneTool === 'disabled' ? 'translate' : this.sceneTool === 'translate' ? 'rotate' : 'disabled');
      }
      this.clickTime = 0;
    }, {signal});
    canvas.addEventListener('wheel', event => {
      if (this.view !== 'device' || this.deviceTool !== 'move' || event.ctrlKey || event.metaKey || event.altKey) return;
      event.preventDefault();
      this.ar.tablet.translateZ(event.deltaY * [0.001, 0.02, 0.2][event.deltaMode]);
      this.publishPose();
    }, {signal, passive: false});
    canvas.addEventListener('keydown', event => this.key(event), {signal});
    canvas.addEventListener('keyup', event => this.key(event), {signal});
    // Three fires mouseUp while dragging is still true.
    handles.addEventListener('dragging-changed', () => this.sync());
  }

  private sync() {
    const scene = this.view === 'scene';
    this.observer.enabled = scene && !this.handles.dragging && this.gesture?.kind !== 'touch';
    this.handles.enabled = scene && this.sceneTool !== 'disabled' && this.gesture?.kind !== 'touch';
    this.handles.getHelper().visible = scene && this.sceneTool !== 'disabled';
  }

  setView(view: View, tool = this.deviceTool) {
    if (view !== this.view || tool !== this.deviceTool) {
      this.cancel();
      this.view = view;
      this.deviceTool = tool;
      this.sync();
      this.ar.domOverlay?.update();
    }
    // The bridge acknowledges even an unchanged command with a fresh state.
    this.ar.onControlsUpdate?.();
  }

  setSceneTool(tool: SceneTool) {
    if (tool !== this.sceneTool) this.cancel();
    this.sceneTool = tool;
    if (tool !== 'disabled') this.handles.setMode(tool);
    this.sync();
    this.ar.onControlsUpdate?.();
  }

  private pick(event: MouseEvent) {
    const p = contactUV(this.canvas.getBoundingClientRect(), event.clientX, event.clientY);
    if (!p) return;
    const {camera, screen, tablet} = this.ar;
    this.picker.setFromCamera(new Vector2(2 * p.u - 1, 1 - 2 * p.v), camera);
    // Camera clip planes measure forward depth, Raycaster measures distance along the ray.
    const forward = this.picker.ray.direction.dot(camera.getWorldDirection(new Vector3()));
    this.picker.near = camera.near / forward;
    this.picker.far = camera.far / forward;
    // Only the closest physical surface accepts a press. Ignore editor helpers.
    const [hit] = this.picker.intersectObjects([screen, tablet], false);
    if (!hit) return;
    const [wall] = this.picker.intersectObject(this.ar.room.root);
    if (wall && wall.distance < hit.distance) return;
    return hit;
  }

  private contact(event: PointerEvent) {
    if (this.view === 'device') {
      const rect = this.ar.contentRect();
      return rect && contactUV(rect, event.clientX, event.clientY);
    }
    const hit = this.pick(event);
    if (hit?.object !== this.ar.screen || !hit.uv) return;
    const u = hit.uv.x, v = 1 - hit.uv.y;
    if (u >= 0 && u < 1 && v >= 0 && v < 1) return {u, v};
  }

  private down(event: PointerEvent) {
    if (this.canvas.ownerDocument.hidden) return;
    if (this.gesture || this.keyboardTouch || (event.pointerType && !event.isPrimary)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    const device = this.view === 'device';
    if (device && event.button !== 0) return;
    const point = device || event.button === 2 ? this.contact(event) : null;
    if (device && !point) return;
    const kind = !point ? 'scene' : device && this.deviceTool === 'move' ? 'move' : 'touch';
    this.canvas.focus({preventScroll: true});
    if (!this.canvas.ownerDocument.pointerLockElement) this.canvas.setPointerCapture(event.pointerId);
    this.gesture = {id: event.pointerId, kind, x: event.clientX, y: event.clientY};
    if (kind === 'scene') return;
    event.preventDefault();
    this.sync();
    if (kind === 'touch' && point) this.touch(point);
  }

  private move(event: PointerEvent) {
    const gesture = this.gesture;
    if (!gesture) return;
    if (event.pointerId !== gesture.id) {
      event.stopImmediatePropagation();
      return;
    }
    if (gesture.kind === 'scene') {
      // Releasing left while another button is held produces pointermove,
      // not pointerup. Keep capture until the last button is released.
      if (this.handles.dragging && !(event.buttons & 1)) this.handles.pointerUp(null);
      if (Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > 4) this.clickTime = 0;
      return;
    }
    if (event.button === (this.view === 'device' ? 0 : 2) && !(event.buttons & (this.view === 'device' ? 1 : 2))) {
      this.finish();
      return;
    }
    if (gesture.kind === 'touch') {
      const point = this.contact(event);
      if (point) this.touch(point);
      else if (this.view === 'scene') this.finish();
      return;
    }
    const dx = event.clientX - gesture.x, dy = event.clientY - gesture.y;
    gesture.x = event.clientX; gesture.y = event.clientY;
    if (!dx && !dy) return;
    const phone = this.ar.tablet;
    if (event.shiftKey) phone.translateX(dx * 0.001).translateY(-dy * 0.001);
    else phone.rotateY(-dx * 0.005).rotateX(-dy * 0.005);
    this.publishPose();
  }

  private publishPose() {
    const {position, quaternion} = this.ar.tablet;
    this.ar.onDeviceMove?.(position.toArray(), quaternion.normalize().toArray());
  }

  private touch(point: {u: number; v: number}) {
    this.cursor = point;
    const {u, v} = point;
    const {screen, pointer} = this.ar;
    pointer.position.set(u - 0.5, 0.5 - v, 0);
    screen.localToWorld(pointer.position);
    this.ar.onTouch?.(u, v);
  }

  private finish(cancel = false) {
    const gesture = this.gesture;
    this.gesture = undefined;
    this.keyboardTouch = false;
    if (gesture && this.canvas.hasPointerCapture(gesture.id)) this.canvas.releasePointerCapture(gesture.id);
    if (cancel) {
      this.observer.enabled = false; // Drop an unfinished pan or rotation on blur.
      this.keys.clear();
      this.clickTime = 0;
      // Three adds a move listener on every enabled down, including a miss.
      if (gesture?.kind === 'scene' || this.handles.dragging) {
        this.handles.pointerUp(null);
        this.handles.connect(this.canvas);
      }
    }
    this.sync();
    if (cancel || gesture?.kind !== 'move') this.ar.onRelease?.(cancel);
  }

  cancel() { this.finish(true); }

  cancelTouch() {
    if (this.gesture?.kind === 'touch' || this.keyboardTouch) this.finish(true);
  }

  private key(event: KeyboardEvent) {
    const down = event.type === 'keydown', code = event.code;
    this.slow = event.shiftKey;
    if (!down) {
      const held = this.keys.delete(code);
      if (code === 'Space' && this.keyboardTouch) this.finish(event.isComposing || event.altKey || event.metaKey || event.ctrlKey);
      else if (!held) return;
      event.preventDefault();
      return;
    }
    if (event.defaultPrevented || event.target !== this.canvas || this.canvas.ownerDocument.hidden || this.canvas.ownerDocument.activeElement !== this.canvas || event.isComposing ||
        event.ctrlKey || event.metaKey || event.altKey || this.canvas.isContentEditable) return;
    if (code === 'KeyV' || code === 'KeyT' || code === 'KeyM') {
      if (!event.repeat) {
        if (code === 'KeyV') this.setView(this.view === 'scene' ? 'device' : 'scene');
        else this.setView('device', code === 'KeyT' ? 'touch' : 'move');
      }
    } else if (this.view !== 'device' || this.gesture) return;
    else if (this.deviceTool === 'touch') {
      if (code === 'Space') {
        if (!event.repeat) { this.keyboardTouch = true; this.touch(this.cursor); }
      } else {
        const dx = Number(code === 'ArrowRight') - Number(code === 'ArrowLeft');
        const dy = Number(code === 'ArrowDown') - Number(code === 'ArrowUp');
        if (!dx && !dy) return;
        const clamp = (n: number) => Math.max(0, Math.min(0.999999, n));
        this.cursor = {u: clamp(this.cursor.u + dx * 0.02), v: clamp(this.cursor.v + dy * 0.02)};
        if (this.keyboardTouch) this.touch(this.cursor);
      }
    } else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'KeyW', 'KeyS', 'KeyA', 'KeyD', 'KeyQ', 'KeyE'].includes(code)) {
      if (!event.repeat && !this.keys.has(code)) {
        this.keys.add(code);
        this.step(1 / 60);
      }
    } else return;
    event.preventDefault();
  }

  update(time: number) {
    if (this.keys.size) this.step(Math.min(0.05, Math.max(0, (time - this.lastTime) / 1000)));
    this.lastTime = time;
  }

  private step(seconds: number) {
    const delta = (positive: string, negative: string) =>
      (Number(this.keys.has(positive)) - Number(this.keys.has(negative))) * seconds * (this.slow ? 0.2 : 1);
    this.ar.tablet.rotateY(delta('ArrowLeft', 'ArrowRight')).rotateX(delta('ArrowUp', 'ArrowDown'))
      .translateX(delta('KeyD', 'KeyA')).translateY(delta('KeyE', 'KeyQ')).translateZ(delta('KeyS', 'KeyW'));
    this.publishPose();
  }
}
