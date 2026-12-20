import {sendRuntimeMessage} from '../extension/messaging';
import {isDeviceMessage} from '../types/contracts';
import {advances, bridgeId, isIndex, readCommand, type SessionCommand, type SessionStatus} from '../types/session-bridge';

// A panel owns the selection. Replies project page state, never optimistically
// apply a command or infer a session from the stored device configuration.
export class SessionBridge {
  private requestId?: string;
  private selected?: number;
  private preferred?: number;
  private discoveryTimer?: ReturnType<typeof setTimeout>;
  private frames = new Map<number, SessionStatus>();

  constructor(private tabId: number, private changed = () => {}) {}

  get activeFrames() {
    return [...this.frames].filter(([, frame]) => frame.state.mode).map(([id]) => id);
  }

  get frameId() { return this.selected; }
  get documentId() { return this.selected === undefined ? undefined : this.frames.get(this.selected)?.documentId; }
  get rediscovering() { return this.preferred !== undefined; }
  get idleProfile() {
    if (this.rediscovering || this.selected !== undefined) return;
    const top = this.frames.get(0)?.state;
    return top?.mode === null ? top.profile : undefined;
  }
  get connected() { return this.frames.size > 0; }

  disconnect() {
    clearTimeout(this.discoveryTimer);
    this.frames.clear();
    this.selected = undefined;
    this.preferred = undefined;
    this.requestId = undefined;
    this.changed();
  }

  refresh() {
    clearTimeout(this.discoveryTimer);
    this.frames.clear();
    this.preferred = this.selected ?? this.preferred;
    this.selected = undefined;
    this.requestId = bridgeId();
    // Retire the old routes immediately, but keep the editor mounted while
    // the selected frame answers. Other frames can reply in either order.
    if (this.rediscovering) {
      // A removed frame may never reply. Fall back to a responding frame
      // or clear the editor if the inspected document has disconnected.
      this.discoveryTimer = setTimeout(() => {
        this.preferred = undefined;
        this.selected = this.activeFrames[0];
        this.changed();
      }, 1000);
    } else this.changed();
    sendRuntimeMessage({source: 'panel', message: {
      action: 'webxr-session-query', tabId: this.tabId, requestId: this.requestId
    }});
  }

  receive(message: unknown) {
    if (!isDeviceMessage(message) || message.action !== 'device-session-state' ||
        message.tabId !== this.tabId || !isIndex(message.frameId) || message.requestId !== this.requestId) return;
    const {frameId, state} = message;
    const previous = this.frames.get(frameId);
    if (previous && (previous.documentId !== message.documentId || !advances(previous, message))) return;
    this.frames.set(frameId, message);
    if (this.preferred !== undefined) {
      if (this.preferred !== frameId) return false;
      clearTimeout(this.discoveryTimer);
      this.preferred = undefined;
      this.selected = frameId;
    } else if (state.mode && this.selected === undefined && !previous?.state.mode) this.selected = frameId;
    const selected = this.selected === frameId;
    if (selected && !state.mode) this.selected = undefined;
    this.changed();
    // The panel also needs the selected frame's final, inactive projection.
    return selected;
  }

  select(frameId: number) {
    if (!this.frames.get(frameId)?.state.mode) return false;
    clearTimeout(this.discoveryTimer);
    this.preferred = undefined;
    this.selected = frameId;
    this.changed();
    return true;
  }

  get current() {
    if (this.selected === undefined) return;
    const state = this.frames.get(this.selected)?.state;
    if (state?.mode) return state;
  }

  send(value: SessionCommand) {
    const command = readCommand(value);
    const frameId = this.selected, state = this.current;
    if (!command || !state || frameId === undefined ||
        (!state.handheld && command.kind !== 'inspect' && command.kind !== 'end-session' && !('target' in command && command.target === 'device'))) return false;
    const frame = this.frames.get(frameId)!;
    const {requestId, documentId} = frame;
    sendRuntimeMessage({source: 'panel', message: {
      action: 'webxr-session-command', tabId: this.tabId, frameId, documentId, requestId,
      sessionId: state.sessionId, command
    }}, delivered => {
      if (!delivered && this.frames.get(frameId) === frame) {
        // Preserve the last session ID so an in-flight reply cannot revive it.
        this.frames.set(frameId, {...frame, state: {mode: null, sessionId: state.sessionId}});
        if (this.selected === frameId) this.selected = undefined;
        this.changed();
      }
    });
    return true;
  }
}
