import assert from 'node:assert/strict';
import {test} from 'node:test';
import {sampleController, sampleFrame} from '../src/polyfill/simulation/frame';
import {SessionInput} from '../src/polyfill/simulation/input';

const projection = {width: 801, height: 600, depthNear: 0.1, depthFar: 100, inlineVerticalFieldOfView: 1};

test('viewer, projection and hand samples are independent of later pose writes', () => {
  const position = [1, 2, 3], pose = {position, orientation: [0, 0, 0, 1]};
  const inline = sampleFrame(10, 'inline', pose, [1, 1, 1], projection);
  const hand = sampleController(pose, true, false);
  position[0] = 7;
  const stereo = sampleFrame(20, 'stereo', pose, [1, 1, 1], projection);
  assert.equal(inline.time, 10);
  assert.equal(inline.matrices!.world[12], 1);
  assert.equal(hand.matrix[12], 1);
  assert.equal(stereo.matrices!.world[12], 7);
  assert.equal(stereo.projections.left!.aspect, 400 / 600);
  assert.equal(stereo.projections.right!.aspect, 401 / 600);
  assert.equal(inline.projections.none!.aspect, 801 / 600);
});

test('tap, movement and release retain each contact and its final coordinates', () => {
  const input = new SessionInput();
  input.touch(0, 0);
  input.touch(0.25, 0.5);
  input.release();
  input.release();
  input.touch(1, 1);
  const frame = input.sampleContacts();
  const [tap, held] = frame.steps;
  assert.notEqual(tap.id, held.id);
  assert.deepEqual([tap.x, tap.y], [0.25, 0.5]);
  assert.deepEqual(tap.actions.map(a => a.phase), ['start', 'complete']);
  assert.deepEqual(held.actions.map(a => a.phase), ['start']);
  assert(tap.expose());
  assert(held.expose());
  input.release(true); // reentrant cancellation after sampling
  frame.commit();
  const next = input.sampleContacts();
  assert.deepEqual(next.steps.map(s => s.actions), [[{id: held.id, action: 'select', phase: 'cancel'}]]);
  assert(next.steps[0].expose());
  next.commit();
  input.touch(0, 0);
  input.release(true);
  input.release();
  assert.deepEqual(input.sampleContacts().steps, []);
});

test('cancelling during selectstart skips unseen contacts and preserves new input for the next frame', () => {
  const input = new SessionInput();
  input.touch(0, 0);
  input.release();
  input.touch(1, 1);
  input.release();
  const frame = input.sampleContacts();
  const [first, second] = frame.steps;
  assert(first.expose());
  input.cancelContacts();
  input.touch(0.5, 0.5);
  input.release();
  assert(first.cancelled());
  assert(!second.expose());
  frame.commit();
  const next = input.sampleContacts();
  assert.deepEqual(next.steps.map(s => [s.x, s.y]), [[0.5, 0.5]]);
  assert(next.steps[0].expose());
  assert(!next.steps[0].cancelled());
  next.commit();
  assert.deepEqual(input.sampleContacts().steps, []);
});

test('hiding cancels a released exposed contact and discards later unsampled taps', () => {
  const input = new SessionInput();
  input.touch(0, 0);
  const first = input.sampleContacts();
  assert(first.steps[0].expose());
  first.commit();
  input.release();
  input.touch(1, 1);
  input.release();
  input.touch(2, 2);
  input.setHidden(true);
  input.touch(3, 3);
  input.release();
  input.setHidden(false);
  const restored = input.sampleContacts();
  assert.deepEqual(restored.steps.map(step => step.actions),
    [[{id: first.steps[0].id, action: 'select', phase: 'cancel'}]]);
  assert(restored.steps[0].expose());
  restored.commit();
  assert.deepEqual(input.sampleContacts().steps, []);
});

test('hiding drops queued button edges and cancels held actions before fresh input', () => {
  const input = new SessionInput();
  const right = {slot: 0, handedness: 'right', targetRayMode: 'tracked-pointer', profiles: ['test'], hasGamepad: true};
  input.button(0, 'select', true);
  const first = input.sampleControllers([right]);
  const {id} = first.sources[0];
  first.commit();
  input.button(0, 'select', false);
  input.button(0, 'squeeze', true);
  input.setHidden(true);
  input.button(0, 'select', true);
  input.button(0, 'select', false);
  input.setHidden(false);
  input.button(0, 'squeeze', false);
  input.button(0, 'select', true);
  const restored = input.sampleControllers([right]);
  assert.deepEqual(restored.actions, [{id, action: 'select', phase: 'cancel'}, {id, action: 'select', phase: 'start'}]);
  restored.commit();
  input.button(0, 'select', false);
  assert.deepEqual(input.sampleControllers([right]).actions, [{id, action: 'select', phase: 'complete'}]);
});

test('button taps preserve order and commit excludes writes during dispatch', () => {
  const input = new SessionInput();
  const right = {slot: 0, handedness: 'right', targetRayMode: 'tracked-pointer', profiles: ['test'], hasGamepad: true};
  const left = {...right, slot: 1, handedness: 'left'};
  input.button(0, 'select', true);
  input.button(1, 'squeeze', true);
  input.button(0, 'select', false);
  const frame = input.sampleControllers([right, left]);
  const [a, b] = frame.sources;
  assert.deepEqual(frame.actions, [{id: a.id, action: 'select', phase: 'start'},
    {id: b.id, action: 'squeeze', phase: 'start'}, {id: a.id, action: 'select', phase: 'complete'}]);
  input.button(1, 'squeeze', false);
  frame.commit();
  const next = input.sampleControllers([left]);
  assert.deepEqual(next.retired, [a.id]);
  assert.deepEqual(next.actions, [{id: b.id, action: 'squeeze', phase: 'complete'}]);
  next.commit();
  input.button(1, 'select', true);
  input.sampleControllers([left]).commit();
  input.button(1, 'select', false);
  const replaced = input.sampleControllers([right, {...left, profiles: ['changed']}]);
  assert.deepEqual(replaced.retired, [b.id]);
  assert.deepEqual(replaced.actions, []);
  assert.notEqual(replaced.sources[0].id, a.id);
  assert.notEqual(replaced.sources[1].id, b.id);
});

test('queued taps stay with their source when one controller is replaced', () => {
  const input = new SessionInput();
  const right = {slot: 0, handedness: 'right', targetRayMode: 'tracked-pointer', profiles: ['test'], hasGamepad: true};
  const left = {...right, slot: 1, handedness: 'left'};
  const first = input.sampleControllers([right, left]);
  const [original, retained] = first.sources;
  first.commit();

  for (const action of ['select', 'squeeze'] as const) {
    input.button(0, action, true);
    input.button(1, action, true);
    input.button(0, action, false);
    input.button(1, action, false);
  }
  const replacement = {...right, profiles: ['changed']};
  const frame = input.sampleControllers([replacement, left]);
  assert.deepEqual(frame.retired, [original.id]);
  assert.notEqual(frame.sources[0].id, original.id);
  assert.equal(frame.sources[1].id, retained.id);
  assert.deepEqual(frame.actions, [
    {id: retained.id, action: 'select', phase: 'start'},
    {id: retained.id, action: 'select', phase: 'complete'},
    {id: retained.id, action: 'squeeze', phase: 'start'},
    {id: retained.id, action: 'squeeze', phase: 'complete'},
  ]);
  input.button(0, 'select', true);
  frame.commit();
  assert.deepEqual(input.sampleControllers([replacement, left]).actions,
    [{id: frame.sources[0].id, action: 'select', phase: 'start'}]);
});
