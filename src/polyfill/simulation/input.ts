type Action = 'select' | 'squeeze';
export interface InputAction {
  id: number;
  action: Action;
  phase: 'start' | 'complete' | 'cancel';
}
interface Controller {
  slot: number;
  handedness: string;
  targetRayMode: string;
  profiles: readonly string[];
  hasGamepad: boolean;
}
interface Contact {
  id: number;
  x: number;
  y: number;
  exposed: boolean;
  end?: 'complete' | 'cancel';
}

function sameController(a: Controller, b: Controller) {
  return a.handedness === b.handedness && a.targetRayMode === b.targetRayMode &&
    a.hasGamepad === b.hasGamepad && a.profiles.length === b.profiles.length &&
    a.profiles.every((profile, index) => profile === b.profiles[index]);
}

/** One immersive session owns its source IDs and pending edges. Browser
 * objects, including disconnected gamepads retained by an app, stay outside. */
export class SessionInput {
  private nextId = 0;
  private controllers = new Map<number, Controller & {id: number}>();
  private held = new Map<number, Set<Action>>();
  private hidden = false;
  private cancelHeld = false;
  private buttons: {slot: number; sourceId: number | undefined; action: Action; pressed: boolean}[] = [];
  private contacts: Contact[] = [];
  private current?: Contact;

  setHidden(hidden: boolean) {
    this.hidden = hidden;
    if (!hidden) return;
    this.cancelContacts();
    this.buttons = [];
    this.cancelHeld = true;
  }

  cancelContacts() {
    // Only starts already exposed to the application need a matching end.
    // A release may have cleared current without being sampled yet.
    this.current = undefined;
    for (const contact of this.contacts) contact.end = 'cancel';
    this.contacts = this.contacts.filter(contact => contact.exposed);
  }

  button(slot: number, action: Action, pressed: boolean) {
    if (!this.hidden) this.buttons.push({slot, sourceId: this.controllers.get(slot)?.id, action, pressed});
  }

  sampleControllers(active: Controller[]) {
    const next = new Map<number, Controller & {id: number}>();
    const retired: number[] = [];
    for (const controller of active) {
      const previous = this.controllers.get(controller.slot);
      next.set(controller.slot, previous && sameController(previous, controller) ? previous :
        {...controller, id: ++this.nextId, profiles: [...controller.profiles]});
    }
    for (const [slot, previous] of this.controllers) {
      if (next.get(slot) !== previous) retired.push(previous.id);
    }
    this.controllers = next;
    for (const id of retired) this.held.delete(id);
    const buttons = this.buttons, count = buttons.length;
    const actions: InputAction[] = [];
    if (this.cancelHeld) {
      for (const [id, held] of this.held) {
        for (const action of held) actions.push({id, action, phase: 'cancel'});
      }
      this.held.clear();
      this.cancelHeld = false;
    }
    for (const {slot, sourceId, action, pressed} of buttons) {
      const source = next.get(slot);
      // Allow input before the first sample, but never transfer a retired source's edges.
      if (!source || (sourceId !== undefined && source.id !== sourceId)) continue;
      const held = this.held.get(source.id) ?? new Set<Action>();
      if (pressed === held.has(action)) continue;
      if (pressed) held.add(action);
      else held.delete(action);
      this.held.set(source.id, held);
      actions.push({id: source.id, action, phase: pressed ? 'start' : 'complete'});
    }
    return {sources: [...next.values()], retired, actions, commit: () => { buttons.splice(0, count); }};
  }

  touch(x: number, y: number) {
    if (this.hidden) return;
    if (!this.current) {
      this.current = {id: ++this.nextId, x, y, exposed: false};
      this.contacts.push(this.current);
    } else {
      this.move(x, y);
    }
  }

  move(x: number, y: number) {
    if (!this.current) return;
    this.current.x = x;
    this.current.y = y;
  }

  release(cancelled = false) {
    const contact = this.current;
    if (!contact) return;
    this.current = undefined;
    contact.end = cancelled ? 'cancel' : 'complete';
    if (cancelled && !contact.exposed) this.contacts.pop();
  }

  sampleContacts() {
    // Each contact gets a separate exposure, even for two taps in one frame.
    // Retain its last position through the final action and retire afterwards.
    let finished = 0;
    const steps = this.contacts.map(contact => {
      const {id, x, y, end} = contact;
      const actions: InputAction[] = [];
      if (!contact.exposed) actions.push({id, action: 'select', phase: 'start'});
      if (end) actions.push({id, action: 'select', phase: end});
      // An earlier event can cancel this entire queue during delivery.
      // Only count delivered contacts so commit preserves any fresh taps.
      const cancelled = () => contact.end === 'cancel';
      const expose = () => {
        if (!contact.exposed && cancelled()) return false;
        contact.exposed = true;
        if (end) finished++;
        return true;
      };
      return {id, x, y, actions, retire: Boolean(end), expose, cancelled};
    });
    // Never consume an edge queued by an event or animation callback.
    return {steps, commit: () => { this.contacts.splice(0, finished); }};
  }
}
