import assert from 'node:assert/strict';
import {test} from 'node:test';
import {SessionBridge} from '../src/app/session-bridge';
import {fromBackground} from '../src/extension/messaging';
import {isDeviceMessage, isPanelMessage, type RuntimeMessage} from '../src/types/contracts';
import {bridgeId, readCommand, readState} from '../src/types/session-bridge';

const pose = {position: [1, 2, 3], quaternion: [0, 0, 0, 1]};
const overlay = {domOverlayPreview: true, domOverlayPreviewFlat: false};
const state = {...overlay, sessionId: 3, mode: 'immersive-ar', handheld: true, view: 'scene',
  deviceTool: 'touch', sceneTool: 'translate', device: pose, observer: pose} as const;
const status = {action: 'device-session-state', tabId: 11, frameId: 4, requestId: bridgeId(),
  documentId: bridgeId(), revision: 2, state} as const;
const command = {kind: 'view', view: 'device'} as const;

test('project only bounded commands and plain finite state, ignoring page routing claims', () => {
  const device = {...pose, position: new Float32Array(pose.position), tabId: 99};
  device.position[Symbol.iterator] = () => { throw Error('unexpected iterator'); };
  assert.deepEqual(readState({...state, device, frameId: 88, action: 'webxr-device'}), state);
  assert.deepEqual(readCommand({...command, url: 'untrusted'}), command);
  for (const bad of [null, {}, {kind: 'view', view: 'other'}, {kind: 'scene-tool', tool: 'touch'},
    {kind: 'device-tool', tool: 'rotate'}, {kind: 'reset', target: 'tab'}, {kind: 'exit'}]) {
    assert.equal(readCommand(bad), undefined);
  }
  for (const bad of [null, {}, {position: [1, 2]}, {position: [0, 0, '0']}, {position: [NaN, 0, 0]},
    {position: [3e38, 3e38, 0], quaternion: [0, 0, Math.sin(Math.PI / 8), Math.cos(Math.PI / 8)]},
    {position: [1e300, 2, 3]}, {quaternion: [0, 0, 0, 0]}, {quaternion: [0, Infinity, 0, 1]},
    {quaternion: [0, 0, 0, 1.00099999]}]) {
    const invalid = bad && Object.keys(bad).length ? {...pose, ...bad} : bad;
    assert.equal(readCommand({kind: 'pose', target: 'device', pose: invalid}), undefined);
    assert.equal(isDeviceMessage({...status, state: {...state, observer: invalid}}), false);
  }
  for (const invalid of [{mode: 'inline'}, {sessionId: 0}, {view: 'bad'}, {deviceTool: 7}, {sceneTool: 'move'},
    {domOverlayPreview: 1}, {domOverlayPreviewFlat: 'false'}]) {
    assert.equal(readState({...state, ...invalid}), undefined);
  }
});

test('diagnostics copy bounded primitive snapshots and discard page routing claims', () => {
  const diagnostics = {frame: 42, hall: 'ready', features: ['hit-test'], inputs: 1, buttons: 0};
  assert.deepEqual(readState({...state, diagnostics: {...diagnostics, tabId: 4}}), {...state, diagnostics});
  for (const invalid of [{frame: -1}, {hall: 'bogus'}, {features: ['<html>']}, {inputs: 3},
    {buttons: 16}, {features: Array(33).fill('hit-test')}, {features: ['x'.repeat(49)]}]) {
    assert.equal(readState({...state, diagnostics: {...diagnostics, ...invalid}}), undefined);
  }
  for (const kind of ['end-session', 'inspect']) {
    assert.deepEqual(readCommand({kind, frameId: 2}), {kind});
  }
});

test('only bounded active haptics from the reported session cross the bridge', () => {
  const effect = {objectName: 'leftController', sessionId: 3, sourceId: 4, state: 'delayed',
    startDelay: 500, duration: 4500, remaining: 4650, strongMagnitude: 0.8, weakMagnitude: 0.4};
  const read = (haptics: unknown) => readState({...state, handheld: false, stereoEffect: true, controllers: [],
    diagnostics: {frame: 1, hall: 'off', features: [], inputs: 2, buttons: 0, haptics}});
  assert.deepEqual(read([{...effect, frameId: 99}])?.diagnostics?.haptics, [effect]);
  assert.equal(read([effect, effect, effect]), undefined);
  for (const patch of [{sessionId: 2}, {state: 'idle'}, {remaining: NaN}, {remaining: 5001}, {duration: 4501}]) {
    assert.equal(read([{...effect, ...patch}]), undefined);
  }
});

test('discovery validates the idle profile and headset stereo setting', () => {
  const idle = {sessionId: 0, mode: null};
  const profile = {...overlay, handheld: true, mode: 'immersive-ar', stereoEffect: false};
  assert.deepEqual(readState({...idle, profile: {...profile, frameId: 7}}), {...idle, profile});
  for (const bad of [{handheld: 1}, {mode: 'immersive-vr'}, {stereoEffect: 'true'}, {domOverlayPreviewFlat: 1}]) {
    assert.equal(readState({...idle, profile: {...profile, ...bad}}), undefined);
  }
});

test('headset status snapshots at most two validated controller poses in slot order', () => {
  const headset = {...overlay, sessionId: 1, mode: 'immersive-vr', handheld: false, stereoEffect: true, device: pose};
  assert.equal(readState({...headset, stereoEffect: 1, controllers: []}), undefined);
  const right = {...pose, position: [0.75, 1.5, -1]}, left = {...pose, position: [-0.625, 1.5, -1]};
  const controllers = [right, left];
  controllers[Symbol.iterator] = () => { throw Error('unexpected iterator'); };
  assert.deepEqual(readState({...headset, controllers}), {...headset, controllers: [right, left]});
  for (const invalid of [undefined, {}, [pose, pose, pose], [null, pose], [pose, {...pose, position: [NaN, 0, 0]}]]) {
    assert.equal(readState({...headset, controllers: invalid}), undefined);
  }
});

const messages: RuntimeMessage[] = [];
const callbacks: ((ok: boolean) => void)[] = [];
const getURL = (path: string) => 'chrome-extension://test/' + path;
const runtime = {id: 'test', getURL, sendMessage(message: RuntimeMessage, complete: (ok: boolean) => void) {
  messages.push(message);
  callbacks.push(complete);
}};
Object.assign(globalThis, {chrome: {runtime}});

test('panel targets a selected live frame, rejects stale replies and disables commands on disconnect', () => {
  const panel = new SessionBridge(11);
  const refresh = () => {
    panel.refresh();
    const query = messages[messages.length - 1]!.message;
    assert(query.action === 'webxr-session-query');
    assert(isPanelMessage(query));
    return {...status, requestId: query.requestId};
  };
  const first = refresh();
  assert.equal(panel.send(command), false);
  panel.receive({...first, tabId: 12});
  panel.receive({...first, frameId: -1});
  assert.equal(panel.current, undefined);
  panel.receive(first);
  const second = {...first, frameId: 8, documentId: bridgeId(), state: {...state, sessionId: 1}};
  panel.receive(second);
  assert(!panel.select(9));
  assert(panel.select(8));
  assert(panel.send(command));
  const delivery = messages[messages.length - 1]!.message;
  assert.deepEqual(delivery, {action: 'webxr-session-command', tabId: 11, frameId: 8, requestId: first.requestId,
    documentId: second.documentId, sessionId: 1, command});
  assert.deepEqual(panel.current, second.state, 'sending cannot update the authoritative view');
  const failure = callbacks[callbacks.length - 1]!;
  panel.receive({...second, revision: 3, state: {...second.state, view: 'device'}});
  failure(false);
  panel.receive(second);
  panel.receive({...second, documentId: bridgeId(), revision: 4});
  panel.receive({...second, revision: 4, state: {...second.state, view: 'invalid'}});
  assert.deepEqual(panel.current, {...second.state, view: 'device'});
  panel.receive({...second, revision: 5, state: {sessionId: 1, mode: null}});
  panel.receive({...second, revision: 6});
  panel.receive({...first, revision: 3});
  assert.deepEqual(panel.activeFrames, [4], 'the sibling remains available for explicit selection');
  assert(!panel.send(command));
  assert(panel.select(4));
  panel.receive({...first, revision: 5, state: {...state, sessionId: 2}});
  assert.deepEqual(panel.current, state);
  const fresh = refresh();
  panel.receive(first);
  assert(!panel.send(command));
  panel.receive(fresh);
  assert(panel.send(command));
  callbacks[callbacks.length - 1]!(false);
  panel.receive({...fresh, revision: fresh.revision + 1});
  assert(!panel.send(command), 'a late reply cannot reconnect a failed delivery');
  panel.disconnect();
  panel.receive(fresh);
  assert(!panel.send(command));
});

test('rediscovery waits for the selected document and retires a missing frame', t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const displayed: (string | undefined)[] = [];
  const panel = new SessionBridge(11, () => displayed.push(panel.documentId));
  function discover() {
    panel.refresh();
    const query = messages[messages.length - 1].message;
    assert(query.action === 'webxr-session-query');
    return {...status, requestId: query.requestId};
  }
  panel.receive(discover());
  const next = discover();
  const sibling = {...next, frameId: 5, documentId: bridgeId()};
  panel.receive(sibling);
  assert(!panel.send(command));
  assert.deepEqual(displayed, [undefined, status.documentId, undefined]);
  panel.receive(next);
  assert.deepEqual(displayed, [undefined, status.documentId, undefined, status.documentId]);
  const missing = discover();
  panel.receive({...sibling, requestId: missing.requestId});
  t.mock.timers.tick(1000);
  assert.equal(panel.documentId, sibling.documentId);
  discover();
  t.mock.timers.tick(1000);
  assert.equal(panel.connected, false);
  assert.equal(displayed[displayed.length - 1], undefined);
});

test('stateless router stamps browser identity and restricts panel actions to the packaged sender', async () => {
  let route!: (message: unknown, sender: chrome.runtime.MessageSender, respond: () => void) => unknown;
  const deliveries: unknown[][] = [];
  Object.assign(runtime, {onMessage: {addListener(listener: typeof route) {route = listener;}}});
  Object.assign(chrome, {tabs: {sendMessage(...args: unknown[]) {deliveries.push(args.slice(0, -1));}}});
  await import('../src/extension/background');
  const panel = {id: runtime.id, url: getURL('src/app/panel.html')};
  const content = {id: runtime.id, tab: {id: 22} as chrome.tabs.Tab, frameId: 6};
  assert(!fromBackground(panel) && !fromBackground(content) && !fromBackground({id: 'other'}));
  const message = {action: 'webxr-session-command', tabId: 11, frameId: 4,
    documentId: status.documentId, requestId: status.requestId, sessionId: 3, command};
  const send = (value: unknown, sender: chrome.runtime.MessageSender) => route({source: 'panel', message: value}, sender, () => {});
  for (const fake of [content, {...panel, id: 'other'}, {...panel, tab: content.tab}, {...panel, url: getURL('popup.html')}]) {
    send(message, fake);
  }
  for (const bad of [{frameId: -1}, {frameId: undefined}, {tabId: 1.5}, {sessionId: 0},
    {documentId: ''}, {command: {kind: 'quit'}}, {action: 'device-session-state'}]) send({...message, ...bad}, panel);
  assert.equal(deliveries.length, 0);
  send(message, panel);
  assert.deepEqual(deliveries[0], [11, {source: 'background', message}, {frameId: 4}]);
  send({action: 'webxr-stereo-effect', tabId: 11, enabled: true}, panel);
  assert.equal(deliveries[1].length, 2, 'configuration remains tab-wide');
  for (const action of ['webxr-pose', 'webxr-input-pose']) {
    const update = {action, tabId: 11, ...pose, objectName: 'rightController'};
    const before: number = deliveries.length;
    send({...update, frameId: -1}, panel);
    assert.equal(deliveries.length, before, 'invalid target must not fall back to a broadcast');
    send({...update, frameId: 0}, panel);
    assert.deepEqual(deliveries[before][2], {frameId: 0}, 'startup targets even the top frame explicitly');
    send(update, panel);
    assert.equal(deliveries[before + 1].length, 2, 'manual pose changes remain tab-wide');
  }
  const before = messages.length;
  for (const sender of [panel, {...content, frameId: undefined}, {...content, id: 'other'}]) {
    route({source: 'content', message: status}, sender, () => {});
  }
  assert.equal(messages.length, before);
  route({source: 'content', message: status}, content, () => {});
  assert.deepEqual(messages[messages.length - 1], {source: 'background', message: {...status, tabId: 22, frameId: 6}});
});
