import {chromiumPanel} from './panel-controls';
import {handheldViews} from './handheld-views';
import {runDeferredSessionRequest} from './session-request';
import {startDeviceChangeProbe} from './events';
import {runConformance} from './conformance';
import {runSharedBulkFrame} from './bulk-frame';
import {startProfileSwitchProbe, checkProfileSwitchProbe} from './input-lifecycle';
import {runDOMOverlayPreview} from './dom-overlay-production';
import {runDOMOverlayNegotiation} from './dom-overlay-negotiation';
import {runDOMOverlayPrototype} from './dom-overlay-prototype';
import ConfigurationManager from '../src/ConfigurationManager';
import type { DeviceDefinitions } from '../src/types/contracts';
import { readTabletPixels } from './ar-pixels';
import { installThreeProbe } from './three-probe';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { attachTarget, getTargets } from './cdp-target';
import type { SmokeWindow } from './browser-types';
import type {SessionStatus, SessionCommand} from '../src/types/session-bridge';

type PanelStatus = SessionStatus & {tabId: number; frameId: number};
type StatusProbe = {statuses: PanelStatus[]};

const definitions = JSON.parse(await readFile(new URL('../src/devices.json', import.meta.url), 'utf8')) as DeviceDefinitions;
assert.deepEqual(Object.keys(definitions.devices), ['Meta Quest 3', 'Generic Android Phone (ARCore)']);
const configuration = new ConfigurationManager(definitions);
for (const deviceKey of ['None', 'HTC Vive', 'Oculus Quest', 'Oculus Quest 2', 'unknown', 'toString']) {
  configuration.deserialize(JSON.stringify({deviceKey}));
  assert.equal(configuration.deviceKey, 'Meta Quest 3');
  assert.equal(configuration.emulationMode, 'immersive-vr');
}
configuration.deserialize(JSON.stringify({deviceKey: 'Samsung Galaxy S8+ (AR)', stereoEffect: false}));
assert.equal(configuration.deviceKey, 'Generic Android Phone (ARCore)');
assert.equal(configuration.emulationMode, 'immersive-ar');
configuration.deserialize('invalid JSON');
assert.equal(configuration.deviceKey, 'Meta Quest 3');
assert.equal(configuration.domOverlayPreview, false);
configuration.updateDOMOverlayPreview(true);
configuration.updateDOMOverlayPreviewFlat(true);
const restoredConfiguration = new ConfigurationManager(definitions);
restoredConfiguration.deserialize(configuration.serialize());
assert.equal(restoredConfiguration.domOverlayPreview, true);
assert.equal(restoredConfiguration.domOverlayPreviewFlat, true);
restoredConfiguration.deserialize('{"domOverlayPreview":"true"}');
assert.equal(restoredConfiguration.domOverlayPreview, false);
const executablePath = process.env.WEBXR_CHROMIUM_EXECUTABLE;
// Defaults to the current Playwright desktop Chromium (npx playwright install chromium).
const root = process.cwd();
const fixture = ts.transpileModule(await readFile(path.join(root, 'tests/fixture.ts'), 'utf8'), {
  compilerOptions: {target: ts.ScriptTarget.ES2018, module: ts.ModuleKind.None},
}).outputText;
const threeModules = new Map<string, string>(await Promise.all(['three.module.js', 'three.core.js'].map(async name =>
  [`/${name}`, await readFile(path.join(root, 'node_modules/three/build', name), 'utf8')] as const)));
const server = createServer((request, response) => {
  const moduleName = request.url?.replace('/node_modules/three/build', '');
  if (threeModules.has(moduleName!)) {
    response.setHeader('Content-Type', 'application/javascript');
    response.end(threeModules.get(moduleName!));
  } else if (request.url === '/examples/bounded-floor.js') {
    response.setHeader('Content-Type', 'application/javascript');
    void readFile(path.join(root, 'examples/bounded-floor.js'), 'utf8').then(body => response.end(body));
  } else if (request.url === '/fixture.js') {
    response.setHeader('Content-Type', 'application/javascript');
    response.end(fixture);
  } else if (request.url === '/bulk-isolated') {
    response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    response.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    response.setHeader('Content-Type', 'text/html');
    response.end('<!doctype html><body>Isolated bulk buffer fixture</body>');
  } else if (request.url === '/deferred-session') {
    response.setHeader('Content-Type', 'text/html');
    response.end('<!doctype html><body>Deferred extension configuration fixture</body>');
  } else if (request.url === '/' || request.url === '/frame' || request.url === '/csp') {
    // Embedded AR images may use blob URLs, but must not need blob connections.
    if (request.url === '/csp') response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' blob: data:; frame-src 'self' http://localhost:*; style-src 'self' 'unsafe-inline'; object-src 'none'");
    response.setHeader('Content-Type', 'text/html');
    response.end('<!doctype html><html><head><script src="/fixture.js"></script></head><body>WebXR regression sample</body></html>');
  } else { response.statusCode = 204; response.end(); }
});
server.listen(0, '127.0.0.1');
await new Promise<void>(resolve => server.once('listening', resolve));
const address = server.address();
assert(address && typeof address !== 'string');
const origin = `http://127.0.0.1:${address.port}`;
const profile = await mkdtemp(path.join(tmpdir(), 'webxr-smoke-'));
const context = await chromium.launchPersistentContext(profile, {
  ...(executablePath ? {executablePath} : {channel: 'chromium'}),
  headless: false, ignoreDefaultArgs: ['--disable-extensions'],
  args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`, '--auto-open-devtools-for-tabs', '--enable-unsafe-swiftshader'],
}).catch(async error => { server.close(); await rm(profile, {recursive: true, force: true}); throw error; });
await context.addInitScript(installThreeProbe);
const attached: Awaited<ReturnType<typeof attachTarget>>[] = [];
const overlayPrototypes: Awaited<ReturnType<typeof runDOMOverlayPrototype>>[] = [];
try {
  context.setDefaultTimeout(20000);
  console.log('Checking MV3 installation and synchronous injection');
  await mkdir(path.join(root, 'test-results'), {recursive: true});
  const page = await context.newPage();
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on('pageerror', error => { pageErrors.push(error.message); console.error(error.message); });
  page.on('console', message => { if (message.type() === 'error') { consoleErrors.push(message.text()); console.error(message.text()); } });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  assert(worker.url().endsWith('/dist/extension/background.js'), 'MV3 service worker installed');
  const extensionOrigin = worker.url().slice(0, worker.url().indexOf('/', 'chrome-extension://'.length));
  const popup = await context.newPage();
  await popup.goto(`${extensionOrigin}/src/extension/popup.html`);
  assert.match(await popup.locator('body').innerText(), /Open "WebXR" tab/);
  await popup.close();
  await page.goto(`${origin}/csp`);
  assert.equal(await page.evaluate(() => (window as unknown as SmokeWindow).smoke.state.synchronousXR), true, 'navigator.xr must be installed before the first page script');
  assert.equal(await page.evaluate(() => (window as unknown as SmokeWindow).smoke.state.synchronousGlobals), true, 'XR globals must exist in the first script');
  assert.equal(await page.evaluate(() => (window as unknown as SmokeWindow).smoke.state.overridesNativeXR), true, 'the first script sees the emulator instead of native WebXR');
  assert.equal(await page.evaluate(() => !!(window as unknown as {chrome?: {runtime?: {id?: string}}}).chrome?.runtime?.id), false);
  assert.equal(await page.evaluate(() => (window as unknown as SmokeWindow).smoke.state.startupSessionError), 'SecurityError', 'immersive startup without user activation is rejected');
  const cdp = await context.newCDPSession(page);
  const workerVersions = new Map<string, {versionId: string; scriptURL: string; runningStatus: string}>();
  cdp.on('ServiceWorker.workerVersionUpdated', ({versions}) => {
    for (const version of versions) workerVersions.set(version.versionId, version);
  });
  await cdp.send('ServiceWorker.enable');
  const manifest = await worker.evaluate(() => chrome.runtime.getManifest());
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.background?.service_worker, 'dist/extension/background.js');
  async function eventually<T>(read: () => Promise<T>, accept: (value: T) => boolean, label: string): Promise<T> {
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      const value = await read();
      if (accept(value)) return value;
      await page.waitForTimeout(100);
    }
    throw new Error(`Timed out: ${label}`);
  }
  console.log('Opening WebXR DevTools panel');
  async function stopWorker() {
    const running = await eventually(async () => [...workerVersions.values()].find(version => version.scriptURL === worker.url() && version.runningStatus === 'running'), Boolean, 'running worker version');
    await cdp.send('ServiceWorker.stopWorker', {versionId: running!.versionId});
    // Playwright retains its Worker object across suspension. Observe Chrome's
    // actual lifecycle state instead of waiting for a new Playwright object.
    await eventually(async () => workerVersions.get(running!.versionId)?.runningStatus, status => status === 'stopped', 'worker stopped');
  }
  async function openPanel(exclude = new Set<string>()) {
    const targets = async () => (await getTargets(cdp)).filter(target => !exclude.has(target.targetId));
    const devtoolsInfo = await eventually(async () => (await targets()).find(target =>
      target.url.startsWith('devtools://') && target.title.includes(new URL(origin).host)), Boolean, 'DevTools target');
    const devtools = await attachTarget(cdp, devtoolsInfo!.targetId);
    attached.push(devtools);
    await eventually(() => devtools.evaluate(async () => {
      const modulePath = './ui/legacy/legacy.js';
      const ui = await import(modulePath) as {InspectorView: {InspectorView: {instance(): {tabbedPane: {tabIds(): string[]}; showPanel(id: string): Promise<unknown>}}}};
      const inspector = ui.InspectorView.InspectorView.instance();
      const id = inspector.tabbedPane.tabIds().find(id => id.endsWith('WebXR'));
      if (!id) return false;
      await inspector.showPanel(id);
      return true;
    }), Boolean, 'registered WebXR DevTools tab');
    const panelInfo = await eventually(async () => (await targets()).find(target =>
      target.url.endsWith('/src/app/panel.html')), Boolean, 'panel target');
    const panel = await attachTarget(cdp, panelInfo!.targetId);
    attached.push(panel);
    await eventually(() => panel.evaluate(() => document.querySelector('#rightControllerPosition')?.textContent), value => !!value, 'loaded controller assets');
    return {devtools, panel, panelInfo};
  }
  const {devtools, panel, panelInfo} = await openPanel();
  assert.equal(await panel.evaluate(() => (document.querySelector('#deviceSelect') as HTMLSelectElement).value), 'Meta Quest 3');
  assert.deepEqual(await panel.evaluate(() => Array.from((document.querySelector('#deviceSelect') as HTMLSelectElement).options, option => option.text)), ['Meta Quest 3', 'Generic Android Phone (ARCore)']);
  assert.equal(await panel.evaluate(() => document.querySelectorAll('canvas').length), 1);
  await chromiumPanel(page, panel, devtools, panelInfo!.targetId);
  await panel.evaluate(() => {
    const select = document.querySelector('#deviceSelect') as HTMLSelectElement;
    select.value = 'Meta Quest 3';
    select.dispatchEvent(new Event('change'));
    const checkbox = document.querySelector('#stereoCheckbox') as HTMLInputElement;
    checkbox.checked = false;
    checkbox.dispatchEvent(new Event('change'));
  });
  await eventually(() => panel.evaluate(async () => JSON.parse((await new Promise<Record<string, unknown>>(resolve => chrome.storage.local.get('webxr-extension', result => resolve(result))))['webxr-extension'] as string) as {deviceKey: string; stereoEffect: boolean}), value => value.deviceKey === 'Meta Quest 3' && value.stereoEffect === false, 'configuration persistence');
  // OOPIF extension frames do not consistently run Page init scripts. Pause
  // before the local panel bundle to install the test-only observation hook.
  await panel.command('Runtime.enable', {});
  await panel.command('Log.enable', {});
  async function reloadPanelWith(setup: () => void) {
    await panel.command('Debugger.enable', {});
    const {breakpointId} = await panel.command<{breakpointId: string}>('Debugger.setBreakpointByUrl', {
      url: `${extensionOrigin}/dist/app/panel.js`, lineNumber: 0,
    });
    const paused = panel.nextEvent<{callFrames: {callFrameId: string}[]}>('Debugger.paused');
    await panel.evaluate(() => { location.reload(); });
    const pause = await paused;
    await panel.command('Debugger.evaluateOnCallFrame', {callFrameId: pause.callFrames[0].callFrameId,
      expression: `(${setup.toString()})()`});
    await panel.command('Debugger.removeBreakpoint', {breakpointId});
    await panel.command('Debugger.resume', {});
    await panel.command('Debugger.disable', {});
  }
  await reloadPanelWith(installThreeProbe);
  await eventually(() => panel.evaluate(() => ({device: (document.querySelector('#deviceSelect') as HTMLSelectElement | null)?.value, stereo: (document.querySelector('#stereoCheckbox') as HTMLInputElement | null)?.checked, pose: document.querySelector('#rightControllerPosition')?.textContent})), value => value.device === 'Meta Quest 3' && value.stereo === false && !!value.pose, 'restored panel configuration');
  async function supportedModes() {
    return page.evaluate(() => Promise.all((['inline', 'immersive-vr', 'immersive-ar'] as const).map(mode => (window as unknown as SmokeWindow).navigator.xr.isSessionSupported(mode))));
  }
  assert.deepEqual(await supportedModes(), [true, true, false]);
  assert.equal(await page.evaluate(async () => {
    try { await (window as unknown as SmokeWindow).navigator.xr.requestSession('immersive-ar', {requiredFeatures: []}); }
    catch (error) { return (error as DOMException).name; }
  }), 'NotSupportedError');
  console.log('Checking Quest VR API conformance');
  const conformance = [await runConformance(page, 'immersive-vr', false)];
  console.log('Checking inline and VR controls');
  await page.evaluate(() => (window as unknown as SmokeWindow).smoke.start('inline'));
  await page.waitForFunction(() => (window as unknown as SmokeWindow).smoke.state.views[0]?.eye === 'none');
  await page.evaluate(() => (window as unknown as SmokeWindow).smoke.stop());
  await page.evaluate(() => (window as unknown as SmokeWindow).smoke.start('immersive-vr'));
  await page.waitForFunction(() => (window as unknown as SmokeWindow).smoke.state.frames > 2);
  await page.waitForFunction(() => (window as unknown as SmokeWindow).smoke.state.views.length === 2);
  assert.deepEqual(await page.evaluate(() => (window as unknown as SmokeWindow).smoke.state.views.map(view => view.eye)), ['left', 'right']);
  console.log('Checking content-to-panel recovery after worker shutdown');
  await stopWorker();
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('device-pose', {detail: {position: [0.3, 1.8, 0.1], quaternion: [0, 0, 0, 1]}}));
    window.dispatchEvent(new CustomEvent('device-input-pose', {detail: {objectName: 'rightController', position: [0.7, 1.4, -0.8], quaternion: [0, 0, 0, 1]}}));
  });
  await eventually(() => panel.evaluate(() => [document.querySelector('#headsetPosition')?.textContent, document.querySelector('#rightControllerPosition')?.textContent]), value => value[0] === '0.30 1.80 0.10' && value[1] === '0.70 1.40 -0.80', 'page-to-panel pose bridge');
  console.log('Checking panel-to-content recovery after worker shutdown');
  await stopWorker();
  await panel.evaluate(() => { (document.querySelector('#resetPoseButton') as HTMLButtonElement).click(); });
  await page.waitForFunction(() => Math.abs((window as unknown as SmokeWindow).smoke.state.viewerPosition[1]) < 0.01 && Math.abs((window as unknown as SmokeWindow).smoke.state.inputPositions.right?.[0] - 0.5) < 0.01);
  await eventually(() => panel.evaluate(() => !!(window as unknown as import('./browser-types').PanelProbeWindow).panelProbe), Boolean, 'panel camera capture');
  const {backendNodeId} = await devtools.command<{backendNodeId: number}>('DOM.getFrameOwner', {frameId: panelInfo!.targetId});
  const {model} = await devtools.command<{model: {content: number[]; width: number; height: number}}>('DOM.getBoxModel', {backendNodeId});
  await panel.evaluate(() => {
    const {renderer, scene, camera} = (window as unknown as import('./browser-types').PanelProbeWindow).panelProbe!;
    renderer.domElement.scrollIntoView({block: 'center'});
    camera.position.set(-6, 4, 8);
    camera.lookAt(0, 1.6, -0.5);
    renderer.render(scene, camera);
  });
  for (const position of [[0, 1.6, 0], [0.5, 1.5, -1]]) {
    const localPoints = await panel.evaluate((position: number[]) => {
      const {renderer, scene, camera} = (window as unknown as import('./browser-types').PanelProbeWindow).panelProbe!;
      const center = camera.position.clone().fromArray(position);
      for (const child of scene.children) {
        const controls = (child as import('three').Object3D & {controls?: import('three/addons/controls/TransformControls.js').TransformControls}).controls;
        if (!controls || controls.getHelper() !== child) continue;
        const selected = !!controls.object && controls.object.position.distanceTo(center) < 0.001;
        controls.enabled = selected;
        controls.getHelper().visible = selected;
        if (selected) { controls.setMode('translate'); controls.setSize(0.65); }
      }
      renderer.render(scene, camera);
      const canvas = renderer.domElement;
      const rect = canvas.getBoundingClientRect();
      const scale = center.distanceTo(camera.position) * 1.9 * Math.tan(Math.PI * 45 / 360) * 0.65 / 4;
      const start = center.clone().add(center.clone().set(scale * 0.6, 0, 0)).project(camera);
      const end = center.clone().add(center.clone().set(scale * 0.9, 0, 0)).project(camera);
      return [start, end].map(point => ({
        x: rect.left + (point.x + 1) * rect.width / 2,
        y: rect.top + (1 - point.y) * rect.height / 2,
      }));
    }, position);
    const points = localPoints.map(point => ({x: point.x + model.content[0], y: point.y + model.content[1]}));
    // Real pointer input supplies active pointer capture, as modern controls require.
    await devtools.command('Input.dispatchMouseEvent', {type: 'mouseMoved', ...points[0]});
    await devtools.command('Input.dispatchMouseEvent', {type: 'mousePressed', ...points[0], button: 'left', buttons: 1, clickCount: 1});
    await devtools.command('Input.dispatchMouseEvent', {type: 'mouseMoved', ...points[1], button: 'left', buttons: 1});
    await devtools.command('Input.dispatchMouseEvent', {type: 'mouseReleased', ...points[1], button: 'left', clickCount: 1});
    assert.equal(await panel.evaluate(() => (window as unknown as import('./browser-types').PanelProbeWindow).panelProbe!.scene.children.filter(child => (child as import('three').Object3D & {controls?: {enabled: boolean}}).controls?.enabled).length), 1, 'a quick gizmo drag must not enable another model control');
  }
  const orbit = await panel.evaluate(() => {
    const {renderer, camera} = (window as unknown as import('./browser-types').PanelProbeWindow).panelProbe!;
    const rect = renderer.domElement.getBoundingClientRect();
    return {before: camera.quaternion.toArray(), x: rect.left + rect.width * 0.1, y: rect.top + rect.height * 0.1};
  });
  await devtools.command('Input.dispatchMouseEvent', {type: 'mouseMoved', x: orbit.x + model.content[0], y: orbit.y + model.content[1]});
  await devtools.command('Input.dispatchMouseEvent', {type: 'mousePressed', x: orbit.x + model.content[0], y: orbit.y + model.content[1], button: 'left', buttons: 1, clickCount: 1});
  await devtools.command('Input.dispatchMouseEvent', {type: 'mouseMoved', x: orbit.x + model.content[0] + 20, y: orbit.y + model.content[1] + 10, button: 'left', buttons: 1});
  await devtools.command('Input.dispatchMouseEvent', {type: 'mouseReleased', x: orbit.x + model.content[0] + 20, y: orbit.y + model.content[1] + 10, button: 'left', clickCount: 1});
  assert.notDeepEqual(await panel.evaluate(() => (window as unknown as import('./browser-types').PanelProbeWindow).panelProbe!.camera.quaternion.toArray()), orbit.before, 'OrbitControls rotates the panel camera');
  const panelScreenshot = await devtools.command<{data: string}>('Page.captureScreenshot', {format: 'png',
    clip: {x: model.content[0], y: model.content[1], width: model.width, height: model.height, scale: 1}});
  await writeFile(path.join(root, 'test-results/panel.png'), Buffer.from(panelScreenshot.data, 'base64'));
  await page.waitForFunction(() => (window as unknown as SmokeWindow).smoke.state.viewerPosition[0] > 0.01 && (window as unknown as SmokeWindow).smoke.state.inputPositions.right?.[0] > 0.51);
  await panel.evaluate(() => { (document.querySelector('#rightSelectButton') as HTMLButtonElement).click(); (document.querySelector('#leftSqueezeButton') as HTMLButtonElement).click(); });
  await page.waitForFunction(() => {
    const events = (window as unknown as SmokeWindow).smoke.state.events;
    return events.selectstart > 0 && events.squeezestart > 0;
  });
  await panel.evaluate(() => { (document.querySelector('#rightSelectButton') as HTMLButtonElement).click(); (document.querySelector('#leftSqueezeButton') as HTMLButtonElement).click(); });
  await page.waitForFunction(() => {
    const events = (window as unknown as SmokeWindow).smoke.state.events;
    return events.selectend > 0 && events.select > 0 && events.squeezeend > 0 && events.squeeze > 0;
  });
  const vr = await page.evaluate(() => (window as unknown as SmokeWindow).smoke.state);
  assert.deepEqual(vr.errors, []);
  await panel.evaluate(() => { (document.querySelector('#exitButton') as HTMLButtonElement).click(); });
  await page.waitForFunction(() => (window as unknown as SmokeWindow).smoke.state.ended);
  console.log('Checking same-origin/cross-origin frames and tab isolation');
  const otherTab = await context.newPage();
  await otherTab.goto(`${origin}/frame`);
  await otherTab.evaluate(() => {
    const probe = window as unknown as {bridgePoses: number[][]};
    probe.bridgePoses = [];
    window.addEventListener('webxr-pose', event => probe.bridgePoses.push(Array.from(event.detail.position)));
    window.addEventListener('webxr-session-command', () => probe.bridgePoses.push([]));
  });
  // Observe the real panel's discovery replies without exposing test hooks
  // or adding controls to the shipped extension.
  const observeStatuses = () => panel.evaluate(() => {
    const probe = window as unknown as StatusProbe;
    probe.statuses = [];
    chrome.runtime.onMessage.addListener(({source, message}) => {
      if (source === 'background' && message.action === 'device-session-state' &&
          message.tabId === chrome.devtools.inspectedWindow.tabId) probe.statuses.push(message);
    });
  });
  await observeStatuses();
  const readStatuses = () => panel.evaluate(() => (window as unknown as StatusProbe).statuses);
  const sendCommand = (route: PanelStatus, command: SessionCommand) =>
    panel.evaluate(({route, command}) => {
      const {tabId, frameId, documentId, requestId, state} = route;
      return chrome.runtime.sendMessage({source: 'panel', message: {
        action: 'webxr-session-command', tabId, frameId, documentId, requestId, sessionId: state.sessionId, command
      }});
    }, {route, command});
  const frameURLs = [`${origin}/frame`, `http://localhost:${address.port}/frame`];
  const addFrames = (urls: string[]) => page.evaluate(urls => {
    for (const url of urls) {
      const frame = document.createElement('iframe');
      frame.src = url;
      frame.allow = 'xr-spatial-tracking';
      document.body.appendChild(frame);
    }
  }, urls);
  await addFrames(frameURLs);
  await eventually(async () => page.frames().filter(frame => frameURLs.includes(frame.url())).length, count => count === 2, 'both frames loaded');
  const [firstFrame, secondFrame] = page.frames().filter(frame => frame !== page.mainFrame());
  const startFrame = async (frame: typeof firstFrame, mode: 'immersive-vr' | 'immersive-ar' = 'immersive-vr') => {
    await frame.waitForFunction(() => !!(window as unknown as SmokeWindow).smoke);
    assert.equal(await frame.evaluate(() => { const state = (window as unknown as SmokeWindow).smoke.state; return state.synchronousXR && state.synchronousGlobals && state.overridesNativeXR; }), true);
    await frame.evaluate(mode => {
      delete document.body.dataset.poseFrame;
      window.addEventListener('device-enter-immersive', () => {
        const smoke = (window as unknown as SmokeWindow).smoke;
        if (mode === 'immersive-vr') {
          window.addEventListener('webxr-pose', () => {
            document.body.dataset.poseFrame = String(smoke.state.frames);
          }, {once: true});
        } else {
          const controller = new AbortController();
          window.addEventListener('webxr-input-pose', event => {
            if (event.detail.objectName !== 'leftController') return;
            document.body.dataset.poseFrame = String(smoke.state.frames);
            controller.abort();
          }, {signal: controller.signal});
        }
      }, {once: true});
      return (window as unknown as SmokeWindow).smoke.start(mode);
    }, mode);
    await frame.waitForFunction(() => (window as unknown as SmokeWindow).smoke.state.frames >
      Math.max(2, Number(document.body.dataset.poseFrame)));
  };
  await startFrame(firstFrame);
  const firstReplies = await eventually(readStatuses, replies => replies.some(r => r.state.mode && r.frameId), 'first live frame');
  const firstRoute = firstReplies.reverse().find(r => r.state.mode && r.frameId)!;
  const move: SessionCommand = {kind: 'pose', target: 'device', pose: {position: [0.125, 1.6, 0], quaternion: [0, 0, 0, 1]}};
  // These two doubles straddle the tolerance only after Float32 storage.
  const accepted = {...move, pose: {...move.pose, quaternion: [0, 0, 0, 1.0009999]}};
  const rejected = {...move, pose: {position: [0.25, 1.6, 0], quaternion: [0, 0, 0, 1.00099999]}};
  assert.equal(await sendCommand(firstRoute, accepted), true);
  await firstFrame.waitForFunction(() => (window as unknown as SmokeWindow).smoke.state.viewerPosition[0] === 0.125);
  const projected = await eventually(async () => (await readStatuses()).find(r =>
    r.frameId === firstRoute.frameId && r.state.mode && r.state.device.position[0] === 0.125 &&
    r.state.device.quaternion[3] === Math.fround(1.0009999)), Boolean, 'acknowledged Float32 pose');
  assert(projected);
  assert.notEqual(await sendCommand(firstRoute, rejected), true);
  await firstFrame.evaluate(detail => {
    // MAIN must also reject a direct page event before mutating the viewer.
    window.dispatchEvent(new CustomEvent('webxr-session-command', {detail}));
    window.dispatchEvent(new CustomEvent('webxr-session-query'));
  }, {sessionId: firstRoute.state.sessionId, command: rejected});
  const queried = await eventually(async () => (await readStatuses()).find(r =>
    r.frameId === firstRoute.frameId && r.revision > projected.revision), Boolean, 'fresh status after rejected pose');
  assert.deepEqual({...queried?.state, diagnostics: undefined}, {...projected.state, diagnostics: undefined});
  assert(queried!.state.diagnostics!.frame >= projected.state.diagnostics!.frame);
  const beforeGizmo = await firstFrame.evaluate(() => (window as unknown as SmokeWindow).smoke.state.frames);
  assert.equal(await panel.evaluate(() => {
    const {scene} = (window as unknown as import('./browser-types').PanelProbeWindow).panelProbe!;
    for (const child of scene.children) {
      const controls = (child as import('three').Object3D & {controls?: import('three/addons/controls/TransformControls.js').TransformControls}).controls;
      if (!controls?.object || controls.getHelper() !== child || Math.abs(controls.object.position.z) > 0.001) continue;
      controls.enabled = true;
      controls.getHelper().visible = true;
      controls.setMode('rotate');
      // TransformControls changes axis on pointer hover and leave.
      controls.axis = 'X';
      controls.axis = null;
      return true;
    }
    return false;
  }), true, 'switch and hover the headset gizmo before any panel restore');
  await firstFrame.waitForFunction(n => (window as unknown as SmokeWindow).smoke.state.frames > n + 2, beforeGizmo);
  assert.equal(await firstFrame.evaluate(() => (window as unknown as SmokeWindow).smoke.state.viewerPosition[0]),
    0.125, 'mode switches and hover preserve a scoped pose');
  // Exercise MAIN validation directly. Every component fits in a float, but
  // the inverse rotation would combine the two large translations into -Infinity.
  const beforeOverflow = await firstFrame.evaluate(sessionId => {
    const {frames, viewerPosition, views} = (window as unknown as SmokeWindow).smoke.state;
    const pose = {position: [3e38, 3e38, 0], quaternion: [0, 0, Math.sin(Math.PI / 8), Math.cos(Math.PI / 8)]};
    window.dispatchEvent(new CustomEvent('webxr-session-command', {detail: {
      sessionId, command: {kind: 'pose', target: 'device', pose}
    }}));
    return {frames, viewerPosition, views};
  }, firstRoute.state.sessionId);
  assert.equal(beforeOverflow.views.length, 2);
  await firstFrame.waitForFunction(n => (window as unknown as SmokeWindow).smoke.state.frames > n, beforeOverflow.frames);
  const afterOverflow = await firstFrame.evaluate(() => (window as unknown as SmokeWindow).smoke.state);
  assert.deepEqual(afterOverflow.viewerPosition, beforeOverflow.viewerPosition);
  assert.deepEqual(afterOverflow.views, beforeOverflow.views);
  await firstFrame.evaluate(() => {
    for (const [objectName, x, angle] of [['rightController', 0.75, 0.2], ['leftController', -0.625, -0.3]] as const) {
      window.dispatchEvent(new CustomEvent('webxr-input-pose', {detail: {
        objectName, position: [x, 1.5, -1], quaternion: [Math.sin(angle / 2), 0, 0, Math.cos(angle / 2)]
      }}));
    }
  });
  await firstFrame.waitForFunction(() => {
    const {right, left} = (window as unknown as SmokeWindow).smoke.state.inputPositions;
    return right?.[0] === 0.75 && left?.[0] === -0.625;
  });
  const controllerPositions = () => firstFrame.evaluate(() => (window as unknown as SmokeWindow).smoke.state.inputPositions);
  const beforeReload = await controllerPositions();
  console.log('Checking held Quest buttons when session discovery precedes configuration');
  const toggleInputs = () => panel.evaluate(() => {
    document.querySelector<HTMLButtonElement>('#rightSelectButton')!.click();
    document.querySelector<HTMLButtonElement>('#leftSqueezeButton')!.click();
  });
  await toggleInputs();
  await firstFrame.waitForFunction(() => {
    const {events} = (window as unknown as SmokeWindow).smoke.state;
    return events.selectstart && events.squeezestart;
  });
  await reloadPanelWith(() => {
    const fetch = window.fetch;
    window.fetch = async (...args) => {
      if (String(args[0]).endsWith('/devices.json')) {
        await new Promise<void>(resolve => document.addEventListener('load-devices', () => resolve(), {once: true}));
      }
      return fetch(...args);
    };
  });
  await eventually(() => panel.evaluate(() => !document.querySelector('#deviceSelect option') &&
    document.querySelector('#rightSelectButton')?.getAttribute('aria-pressed') === 'true'),
    Boolean, 'discovered held input before devices.json');
  await panel.evaluate(() => document.dispatchEvent(new Event('load-devices')));
  await eventually(() => panel.evaluate(() => document.querySelector('#headsetPosition')?.textContent),
    value => value === '0.13 1.60 0.00', 'reopened panel restores the first viewer pose');
  const panelControllers = () => panel.evaluate(() => ['right', 'left'].map(hand => ({
    position: document.querySelector('#' + hand + 'ControllerPosition')?.textContent,
    rotation: document.querySelector('#' + hand + 'ControllerRotation')?.textContent
  })));
  await eventually(panelControllers, ([right, left]) =>
    right.position === '0.75 1.50 -1.00' && left.position === '-0.63 1.50 -1.00' &&
    right.rotation === '0.20 0.00 0.00' && left.rotation === '-0.30 0.00 0.00',
    'reopened panel restores both controller transforms');
  assert.deepEqual(await controllerPositions(), beforeReload, 'reopening preserves the live controller poses');
  const feedback = () => panel.evaluate(() => Array.from(document.querySelectorAll('#trackedInputs button'),
    button => [button.getAttribute('aria-pressed'), button.classList.contains('pressed')]));
  assert.deepEqual(await feedback(), [['true', true], ['false', false], ['false', false], ['true', true]]);
  await toggleInputs();
  await firstFrame.waitForFunction(() => {
    const {events} = (window as unknown as SmokeWindow).smoke.state;
    return events.selectend && events.squeezeend;
  });
  assert.deepEqual(await feedback(), Array(4).fill(['false', false]));
  await observeStatuses();
  await firstFrame.evaluate(() => { window.dispatchEvent(new CustomEvent('webxr-session-query')); });
  await startFrame(secondFrame);
  const liveFrames = await eventually(readStatuses, replies =>
    new Set(replies.filter(r => r.state.mode && r.frameId !== 0).map(r => r.frameId)).size === 2, 'two live session routes');
  assert.equal(await firstFrame.evaluate(() => (window as unknown as SmokeWindow).smoke.state.viewerPosition[0]),
    0.125, 'starting a sibling session preserves the first viewer pose');
  assert.equal(await secondFrame.evaluate(() => (window as unknown as SmokeWindow).smoke.state.viewerPosition[0]),
    0, 'the sibling starts with the shared default, independent of the restored pose');
  assert.deepEqual(await secondFrame.evaluate(() => {
    const {right, left} = (window as unknown as SmokeWindow).smoke.state.inputPositions;
    return [right[0], left[0]];
  }), [0.5, -0.5], 'restored controller poses stay local to the first frame');
  const route = liveFrames.reverse().find(r => r.state.mode && r.frameId === firstRoute.frameId)!;
  const sibling = liveFrames.find(r => r.state.mode && r.frameId && r.frameId !== route.frameId)!;
  assert.equal(await sendCommand({...route, frameId: sibling.frameId}, move), false, 'wrong document rejected');
  assert.equal(await sendCommand(route, {kind: 'reset', target: 'device'}), true);
  await firstFrame.waitForFunction(() => (window as unknown as SmokeWindow).smoke.state.viewerPosition[0] === 0);
  await stopWorker();
  assert.equal(await sendCommand(route, move), true, 'targeted pose wakes worker');
  await eventually(readStatuses, replies => replies.some(r => r.frameId === route.frameId &&
    r.requestId !== route.requestId && r.state.mode && r.state.device.position[0] === 0.125), 'fresh projection after worker restart');
  await eventually(() => Promise.all(page.frames().slice(1).map(frame => frame.evaluate(() =>
    (window as unknown as SmokeWindow).smoke.state.viewerPosition[0]))),
    xs => xs.filter(x => x === 0.125).length === 1, 'only one frame moved');
  assert.equal(await sendCommand(route, move), false, 'obsolete discovery rejected');
  const latestSibling = await eventually(async () => (await readStatuses()).reverse().find(r =>
    r.frameId === sibling.frameId && r.requestId !== sibling.requestId && r.state.mode), Boolean, 'refreshed sibling route');
  assert(latestSibling);
  assert.equal(await sendCommand(latestSibling, {...move, pose: {...move.pose, position: [-0.125, 1.6, 0]}}), true);
  await secondFrame.waitForFunction(() => (window as unknown as SmokeWindow).smoke.state.viewerPosition[0] === -0.125);
  await firstFrame.evaluate(() => (window as unknown as SmokeWindow).smoke.stop());
  const headsetPosition = () => panel.evaluate(() => document.querySelector('#headsetPosition')?.textContent);
  await eventually(headsetPosition, value => value === '0.00 1.60 0.00', 'reopened editor drops the ended session pose');
  assert.deepEqual((await panelControllers()).map(controller => controller.position),
    ['0.50 1.50 -1.00', '-0.50 1.50 -1.00'], 'both restored controllers clear on session end');
  await startFrame(firstFrame);
  await eventually(readStatuses, replies => replies.some(r => r.frameId === route.frameId &&
    r.state.sessionId > route.state.sessionId && r.state.mode && r.state.device.position[0] === 0), 'new session startup pose');
  assert.equal(await firstFrame.evaluate(() => (window as unknown as SmokeWindow).smoke.state.viewerPosition[0]), 0);
  assert.equal(await headsetPosition(), '0.00 1.60 0.00', 'editor matches the restarted viewer');
  assert.equal(await secondFrame.evaluate(() => (window as unknown as SmokeWindow).smoke.state.viewerPosition[0]),
    -0.125, 'restarting the selected session preserves the sibling pose');
  await panel.evaluate(() => { (document.querySelector('#resetPoseButton') as HTMLButtonElement).click(); });
  for (const frame of page.frames().filter(frame => frame !== page.mainFrame())) {
    await frame.waitForFunction(() => Math.abs((window as unknown as SmokeWindow).smoke.state.inputPositions.right?.[0] - 0.5) < 0.01);
    await frame.evaluate(() => {
      window.dispatchEvent(new CustomEvent('device-pose', {detail: {position: [0.25, 1.7, 0], quaternion: [0, 0, 0, 1]}}));
    });
    await eventually(() => panel.evaluate(() => document.querySelector('#headsetPosition')?.textContent), value => value === '0.25 1.70 0.00', 'frame-to-panel routing');
    await frame.evaluate(() => (window as unknown as SmokeWindow).smoke.stop());
  }
  assert.deepEqual(await otherTab.evaluate(() => (window as unknown as {bridgePoses: number[][]}).bridgePoses), [], 'commands must not leak to another tab');
  await otherTab.close();
  await page.evaluate(() => {
    document.querySelectorAll('iframe').forEach(frame => frame.remove());
    window.dispatchEvent(new CustomEvent('device-pose', {detail: {position: [99], quaternion: [0, 0, 0, 1]}}));
  });
  await page.waitForTimeout(100);
  assert.equal(await panel.evaluate(() => document.querySelector('#headsetPosition')?.textContent), '0.25 1.70 0.00', 'reject malformed page pose');
  console.log('Checking Quest VR/MR switching and persistence');
  // Switch while presenting.
  await page.evaluate(() => (window as unknown as SmokeWindow).smoke.start('immersive-vr'));
  await panel.evaluate(() => {
    const mode = document.querySelector('#questModeSelect') as HTMLSelectElement;
    mode.value = 'immersive-ar'; mode.dispatchEvent(new Event('change'));
    const stereo = document.querySelector('#stereoCheckbox') as HTMLInputElement;
    stereo.checked = true; stereo.dispatchEvent(new Event('change'));
  });
  await page.waitForFunction(() => (window as unknown as SmokeWindow).smoke.state.ended);
  await eventually(() => panel.evaluate(async () => JSON.parse((await chrome.storage.local.get('webxr-extension'))['webxr-extension'] as string).questMode), mode => mode === 'immersive-ar', 'MR mode persisted');
  await panel.evaluate(() => { location.reload(); });
  await eventually(() => panel.evaluate(() => (document.querySelector('#questModeSelect') as HTMLSelectElement | null)?.value), mode => mode === 'immersive-ar', 'MR selection restored in panel');
  await cdp.send('Emulation.setDeviceMetricsOverride', {width: 1280, height: 720, deviceScaleFactor: 2, mobile: false});
  await page.reload();
  await page.evaluate(() => (window as unknown as SmokeWindow).smoke.start('immersive-ar'));
  await page.waitForFunction(() => (window as unknown as SmokeWindow).smoke.state.hits > 0 && (window as unknown as SmokeWindow).smoke.state.views.length === 2);
  assert.deepEqual(await supportedModes(), [true, false, true]);
  const mr = await page.evaluate(() => (window as unknown as SmokeWindow).smoke.state);
  assert.deepEqual(mr.inputModes, ['tracked-pointer', 'tracked-pointer']);
  assert(mr.views[1].x > mr.views[0].x, 'MR has separate eye poses');
  assert(mr.views.every(view => view.projection > 0 && view.viewport.width > 0), 'MR projections and viewports are usable');
  assert(mr.views[1].viewport.x > 0, 'MR uses stereo viewports');
  async function assertMRAlignment(width: number, height: number, dpr: number) {
    const sample = await eventually(() => page.evaluate(() => ({
      state: (window as unknown as SmokeWindow).smoke.state,
      room: (window as unknown as import('./browser-types').PanelProbeWindow).roomViews || [],
    })), sample => sample.room.length === 2 && sample.room.every(eye => eye.width === width * dpr && eye.height === height * dpr)
      && sample.state.framebuffer.width === 2560 && sample.state.framebuffer.height === 1440,
    `MR room and application buffers at ${width}x${height}, DPR ${dpr}`);
    for (let i = 0; i < 2; i++) {
      const room = sample.room[i];
      const app = sample.state.views[i];
      const expected = [i * width * dpr / 2, 0, width * dpr / 2, height * dpr];
      assert.deepEqual(room.viewport, expected, 'room eye stays inside its physical render target');
      assert.deepEqual(room.scissor, expected, 'room eye scissor matches its viewport');
      assert.equal(room.scissorTest, true, 'room eyes have separate scissor regions');
      assert.deepEqual([app.viewport.x, app.viewport.y, app.viewport.width, app.viewport.height], [i * 1280, 0, 1280, 1440],
        'owned application viewports stay fixed through display resize');
      assert(Math.abs(room.projection - app.projection) < 0.00001, 'room and application eye projections align');
      assert(Math.abs(app.projection - 1.125) < 0.00001, 'eye projection follows owned view regions');
    }
    assert.equal(sample.state.ended, false, 'resize preserves the active MR session');
  }
  console.log('Checking MR eye alignment at DPR 2 and active-session resizing');
  await assertMRAlignment(1280, 720, 2);
  overlayPrototypes.push(await runDOMOverlayPrototype(page, false, 'dpr2'));
  // Capture through CDP so Playwright does not restore its default viewport metrics.
  const mrDPR2Screenshot = await cdp.send('Page.captureScreenshot', {format: 'png'});
  await writeFile(path.join(root, 'test-results/quest-mr-dpr2.png'), Buffer.from(mrDPR2Screenshot.data, 'base64'));
  // Resize the same active session from a wide display to a square display.
  await cdp.send('Emulation.setDeviceMetricsOverride', {width: 900, height: 900, deviceScaleFactor: 2, mobile: false});
  await assertMRAlignment(900, 900, 2);
  overlayPrototypes.push(await runDOMOverlayPrototype(page, false, 'resized-dpr2'));
  const mrResizedScreenshot = await cdp.send('Page.captureScreenshot', {format: 'png'});
  await writeFile(path.join(root, 'test-results/quest-mr-resized.png'), Buffer.from(mrResizedScreenshot.data, 'base64'));
  await cdp.send('Emulation.setDeviceMetricsOverride', {width: 1280, height: 720, deviceScaleFactor: 1, mobile: false});
  await assertMRAlignment(1280, 720, 1);
  overlayPrototypes.push(await runDOMOverlayPrototype(page, false, 'dpr1'));
  await page.screenshot({path: path.join(root, 'test-results/quest-mr.png')});
  await panel.evaluate(() => { (document.querySelector('#resetPoseButton') as HTMLButtonElement).click(); });
  await page.waitForFunction(() => Math.abs((window as unknown as SmokeWindow).smoke.state.inputPositions.right?.[0] - 0.5) < 0.01);
  await textureMode('transparent');
  const mrRoomPixels = await page.evaluate(readTabletPixels);
  await textureMode('pattern');
  const mrCompositePixels = await page.evaluate(readTabletPixels);
  assert.equal(mrRoomPixels.glError, 0);
  assert.equal(mrCompositePixels.glError, 0);
  for (const [actual, expected] of [[mrCompositePixels.pixels[0], [64, 128, 191, 255]], [mrCompositePixels.pixels[1], [191, 64, 32, 255]], [mrCompositePixels.pixels[3], mrRoomPixels.pixels[3]]]) {
    expected.forEach((value, i) => assert(Math.abs(actual[i] - value) <= 4, 'MR compositor preserves app orientation, color and transparent room pixels'));
  }
  assert(mrRoomPixels.pixels.every(pixel => pixel.slice(0, 3).some(channel => channel > 0)), 'MR room renders in both eyes');
  await page.screenshot({path: path.join(root, 'test-results/quest-mr-texture.png')});
  await panel.evaluate(() => {
    const stereo = document.querySelector('#stereoCheckbox') as HTMLInputElement;
    stereo.checked = false; stereo.dispatchEvent(new Event('change'));
  });
  await page.waitForFunction(() => (window as unknown as SmokeWindow).smoke.state.views[1]?.viewport.width > 0);
  await panel.evaluate(() => {
    const stereo = document.querySelector('#stereoCheckbox') as HTMLInputElement;
    stereo.checked = true; stereo.dispatchEvent(new Event('change'));
  });
  await page.waitForFunction(() => (window as unknown as SmokeWindow).smoke.state.views[1]?.viewport.x > 0);
  const mrPanelScreenshot = await devtools.command<{data: string}>('Page.captureScreenshot', {format: 'png', clip: {x: model.content[0], y: model.content[1], width: model.width, height: model.height, scale: 1}});
  await writeFile(path.join(root, 'test-results/panel-mr.png'), Buffer.from(mrPanelScreenshot.data, 'base64'));
  const beforeMR = {...mr.events};
  await panel.evaluate(() => { (document.querySelector('#rightSelectButton') as HTMLButtonElement).click(); (document.querySelector('#leftSqueezeButton') as HTMLButtonElement).click(); });
  await page.waitForFunction(before => {
    const events = (window as unknown as SmokeWindow).smoke.state.events;
    return events.selectstart > (before.selectstart || 0) && events.squeezestart > (before.squeezestart || 0);
  }, beforeMR);
  await panel.evaluate(() => { (document.querySelector('#rightSelectButton') as HTMLButtonElement).click(); (document.querySelector('#leftSqueezeButton') as HTMLButtonElement).click(); });
  await page.waitForFunction(before => {
    const events = (window as unknown as SmokeWindow).smoke.state.events;
    return events.selectend > (before.selectend || 0) && events.squeezeend > (before.squeezeend || 0);
  }, beforeMR);
  await panel.evaluate(() => {
    const mode = document.querySelector('#questModeSelect') as HTMLSelectElement;
    mode.value = 'immersive-vr'; mode.dispatchEvent(new Event('change'));
  });
  await page.waitForFunction(() => (window as unknown as SmokeWindow).smoke.state.ended);
  await page.evaluate(() => (window as unknown as SmokeWindow).smoke.start('immersive-vr'));
  await page.waitForFunction(() => (window as unknown as SmokeWindow).smoke.state.views.length === 2 && (window as unknown as SmokeWindow).smoke.state.inputModes.length === 2);
  await page.screenshot({path: path.join(root, 'test-results/quest-vr.png')});
  // Closed frames must not prevent delivery to the remaining top-level document.
  await panel.evaluate(() => {
    const select = document.querySelector('#deviceSelect') as HTMLSelectElement;
    select.value = 'Generic Android Phone (ARCore)';
    select.dispatchEvent(new Event('change'));
  });
  await page.waitForTimeout(200);
  await page.waitForFunction(() => (window as unknown as SmokeWindow).smoke.state.ended);
  await page.evaluate(() => (window as unknown as SmokeWindow).smoke.setTextureMode('default'));
  console.log('Checking AR room and hit tests');
  await page.evaluate(() => (window as unknown as SmokeWindow).smoke.start('immersive-ar'));
  await page.waitForFunction(() => (window as unknown as SmokeWindow).smoke.state.hits > 0 && (window as unknown as SmokeWindow).smoke.state.hitPosition?.every(Number.isFinite));
  assert.deepEqual(await supportedModes(), [true, false, true]);
  assert.deepEqual(await page.evaluate(() => (window as unknown as SmokeWindow).smoke.state.views.map(view => view.eye)), ['none']);
  assert.equal(await panel.evaluate(() => document.querySelector('#leftControllerTitle')?.textContent), 'Phone');
  assert.equal(await panel.evaluate(() => getComputedStyle(document.querySelector('#rightSelectButton')!).display), 'none');
  await panel.evaluate(() => document.querySelector<HTMLInputElement>('#sceneView')!.click());
  await eventually(() => panel.evaluate(() => document.querySelector<HTMLInputElement>('#sceneView')!.checked), Boolean, 'enter Scene for observer tests');
  const phonePanelScreenshot = await devtools.command<{data: string}>('Page.captureScreenshot', {format: 'png', clip: {x: model.content[0], y: model.content[1], width: model.width, height: model.height, scale: 1}});
  await writeFile(path.join(root, 'test-results/panel-phone.png'), Buffer.from(phonePanelScreenshot.data, 'base64'));
  const roomTextures = await page.evaluate(() => {
    const textures = new Map<string, {loaded: boolean; flipY?: boolean; colorSpace?: string}>();
    (window as unknown as import('./browser-types').PanelProbeWindow).panelProbe!.scene.traverse(object => {
      const mesh = object as import('three').Mesh;
      if (!mesh.isMesh) return;
      for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        if (material.name !== 'sky' && material.name !== 'wall') continue;
        const map = (material as import('three').MeshStandardMaterial).map;
        const image = map?.image as HTMLImageElement | ImageBitmap | undefined;
        textures.set(material.name, {loaded: !!image && image.width > 0 && image.height > 0,
          flipY: map?.flipY, colorSpace: map?.colorSpace});
      }
    });
    return Object.fromEntries(textures);
  });
  assert.deepEqual(Object.keys(roomTextures).sort(), ['sky', 'wall'], 'both textured room materials loaded');
  for (const [name, texture] of Object.entries(roomTextures)) {
    assert.deepEqual(texture, {loaded: true, flipY: false, colorSpace: 'srgb'}, `${name} texture loads under connect-src self with glTF orientation and color space`);
  }
  console.log('Checking projected live DOM phone prototype and stereo feasibility');
  overlayPrototypes.push(await runDOMOverlayPrototype(page, true, 'dpr1'));
  await cdp.send('Emulation.setDeviceMetricsOverride', {width: 900, height: 900, deviceScaleFactor: 2, mobile: false});
  overlayPrototypes.push(await runDOMOverlayPrototype(page, true, 'resized-dpr2'));
  await cdp.send('Emulation.setDeviceMetricsOverride', {width: 1280, height: 720, deviceScaleFactor: 1, mobile: false});
  await page.waitForFunction(() => {
    const canvas = (window as unknown as import('./browser-types').PanelProbeWindow).panelProbe!.renderer.domElement;
    return canvas.width === 1280 && canvas.height === 720 && canvas.getBoundingClientRect().width === 1280;
  });
  assert.equal(await page.locator('canvas').count(), 2, 'AR output and untouched application canvas are separate');
  const canvasBox = await page.evaluate(() => {
    const rect = (window as unknown as import('./browser-types').PanelProbeWindow).panelProbe!.renderer.domElement.getBoundingClientRect();
    return {x: rect.x, y: rect.y, width: rect.width, height: rect.height};
  });
  assert(canvasBox);
  const phonePoint = {x: canvasBox.x + canvasBox.width / 2, y: canvasBox.y + canvasBox.height / 2};
  const capture = await page.evaluateHandle(() => {
    const canvas = (window as unknown as import('./browser-types').PanelProbeWindow).panelProbe!.renderer.domElement;
    let mouseId = -1, touchLost = false;
    canvas.addEventListener('pointerdown', event => {
      if (event.pointerType === 'mouse') mouseId = event.pointerId;
    }, {once: true});
    canvas.addEventListener('lostpointercapture', event => {
      if (event.pointerType === 'touch') touchLost = true;
    }, {once: true});
    return () => ({mouseId, mouseCaptured: canvas.hasPointerCapture(mouseId), touchLost});
  });
  const phoneEventsBeforeTouch = await page.evaluate(() => ({...(window as unknown as SmokeWindow).smoke.state.events}));
  await page.mouse.move(phonePoint.x, phonePoint.y);
  await page.mouse.down({button: 'right'});
  await page.waitForFunction(before => (window as unknown as SmokeWindow).smoke.state.transientHits > 0 && (window as unknown as SmokeWindow).smoke.state.events.selectstart > (before.selectstart || 0), phoneEventsBeforeTouch);
  const arHitCounts = await page.evaluate(() => ({persistent: (window as unknown as SmokeWindow).smoke.state.hits, transient: (window as unknown as SmokeWindow).smoke.state.transientHits}));
  await cdp.send('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: [phonePoint]});
  await cdp.send('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []});
  const nextPhoneFrame = async () => {
    const frame = await page.evaluate(() => (window as unknown as SmokeWindow).smoke.state.frames);
    await page.waitForFunction(before => (window as unknown as SmokeWindow).smoke.state.frames > before, frame);
  };
  await nextPhoneFrame();
  const {mouseId, mouseCaptured, touchLost} = await capture.evaluate(read => read());
  assert(mouseCaptured && touchLost, 'the touch lost capture while the mouse retained it');
  assert.deepEqual(await page.evaluate(() => (window as unknown as SmokeWindow).smoke.state.eventOrder), ['added', 'selectstart'],
    'a second pointer losing capture leaves the original phone contact active');
  assert.deepEqual(await page.evaluate(() => (window as unknown as SmokeWindow).smoke.state.inputModes), ['screen']);
  await page.mouse.up({button: 'right'});
  await page.waitForFunction(before => (window as unknown as SmokeWindow).smoke.state.events.selectend > (before.selectend || 0), phoneEventsBeforeTouch);
  await page.waitForFunction(() => (window as unknown as SmokeWindow).smoke.state.eventOrder.includes('removed'));
  assert.deepEqual(await page.evaluate(() => (window as unknown as SmokeWindow).smoke.state.eventOrder), ['added', 'selectstart', 'select', 'selectend', 'removed']);
  for (const reason of ['blur', 'hidden', 'scene-tool']) {
    const offset = await page.evaluate(() => (window as unknown as SmokeWindow).smoke.state.eventOrder.length);
    const contactEvents = () => page.evaluate(offset => (window as unknown as SmokeWindow).smoke.state.eventOrder.slice(offset), offset);
    await page.mouse.down({button: 'right'});
    await nextPhoneFrame();
    assert.equal(await capture.evaluate(read => read().mouseCaptured), true, 'phone captured the right button');
    assert.deepEqual(await contactEvents(), ['added', 'selectstart'], 'the application saw the contact before cancellation');
    await page.evaluate(reason => {
      if (reason === 'blur') window.dispatchEvent(new Event('blur'));
      else if (reason === 'scene-tool') {
        window.addEventListener('device-session-state', event => {
          window.dispatchEvent(new CustomEvent('webxr-session-command', {detail: {
            sessionId: event.detail.state.sessionId, command: {kind: 'scene-tool', tool: 'rotate'}
          }}));
        }, {once: true});
        window.dispatchEvent(new CustomEvent('webxr-session-query'));
      } else {
        // Exercise visibility cleanup independently of the blur that normally precedes it.
        Object.defineProperty(document, 'visibilityState', {value: 'hidden', configurable: true});
        try { document.dispatchEvent(new Event('visibilitychange')); }
        finally {
          Reflect.deleteProperty(document, 'visibilityState');
          document.dispatchEvent(new Event('visibilitychange'));
        }
      }
    }, reason);
    await nextPhoneFrame();
    assert.equal(await capture.evaluate(read => read().mouseCaptured), false, reason + ' releases capture before mouseup');
    const cancelled = ['added', 'selectstart', 'selectend', 'removed'];
    assert.deepEqual(await contactEvents(), cancelled, reason + ' ends the contact once without selection');
    await page.mouse.up({button: 'right'});
    await nextPhoneFrame();
    assert.deepEqual(await contactEvents(), cancelled, reason + ' ignores the later release');
  }
  const setPhoneGizmo = (enabled: boolean) => page.evaluate(enabled => {
    const {scene} = (window as unknown as import('./browser-types').PanelProbeWindow).panelProbe!;
    for (const child of scene.children) {
      const controls = (child as import('three').Object3D & {controls?: import('three/addons/controls/TransformControls.js').TransformControls}).controls;
      if (controls?.getHelper() !== child) continue;
      controls.enabled = child.visible = enabled;
      return;
    }
    throw new Error('Missing phone gizmo');
  }, enabled);
  await setPhoneGizmo(false);
  const offset = await page.evaluate(() => (window as unknown as SmokeWindow).smoke.state.eventOrder.length);
  await cdp.send('Input.dispatchMouseEvent', {type: 'mousePressed', ...phonePoint, button: 'right', buttons: 2, clickCount: 1});
  await nextPhoneFrame();
  assert(await capture.evaluate(read => read().mouseCaptured), 'phone captures independently of the gizmo');
  // Release outside without an intervening move that could end the contact early.
  await cdp.send('Input.dispatchMouseEvent', {type: 'mouseReleased', x: -10, y: phonePoint.y, button: 'right', clickCount: 1});
  await nextPhoneFrame();
  assert.deepEqual(await page.evaluate(() => (window as unknown as SmokeWindow).smoke.state.inputModes), []);
  await page.mouse.move(phonePoint.x, phonePoint.y);
  await nextPhoneFrame();
  assert.deepEqual(await page.evaluate(offset => (window as unknown as SmokeWindow).smoke.state.eventOrder.slice(offset), offset),
    ['added', 'selectstart', 'select', 'selectend', 'removed'], 'outside release completes once before re-entry');
  const moveOffset = await page.evaluate(() => (window as unknown as SmokeWindow).smoke.state.eventOrder.length);
  await page.mouse.down({button: 'right'});
  await nextPhoneFrame();
  assert(await capture.evaluate(read => read().mouseCaptured), 'phone captures before moving off the screen');
  await page.mouse.move(canvasBox.x + canvasBox.width * 0.1, phonePoint.y);
  await nextPhoneFrame();
  assert.equal(await capture.evaluate(read => read().mouseCaptured), false, 'leaving the phone releases capture while the button is held');
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.mouse.up({button: 'right'});
  await nextPhoneFrame();
  assert.deepEqual(await page.evaluate(offset => (window as unknown as SmokeWindow).smoke.state.eventOrder.slice(offset), moveOffset),
    ['added', 'selectstart', 'select', 'selectend', 'removed'], 'blur and mouseup after leaving the phone do not repeat the selection');
  await setPhoneGizmo(true);
  await capture.dispose();
  await page.screenshot({path: path.join(root, 'test-results/ar.png')});
  console.log('Checking AR screen color, orientation, and alpha compositing');
  async function textureMode(mode: 'transparent' | 'pattern') {
    const frame = await page.evaluate(mode => {
      const smoke = (window as unknown as SmokeWindow).smoke;
      smoke.setTextureMode(mode);
      return smoke.state.frames;
    }, mode);
    await page.waitForFunction(frame => (window as unknown as SmokeWindow).smoke.state.frames > frame + 3, frame);
  }
  await textureMode('transparent');
  const roomPixels = await page.evaluate(readTabletPixels);
  await textureMode('pattern');
  const compositePixels = await page.evaluate(readTabletPixels);
  assert.equal(roomPixels.glError, 0, 'room WebGL error');
  assert.equal(compositePixels.glError, 0, 'compositor WebGL error');
  const near = (actual: number[], expected: number[], label: string) => expected.forEach((value, i) =>
    assert(Math.abs(actual[i] - value) <= 4, `${label} channel ${i}: ${actual[i]} vs ${value}`));
  near(compositePixels.pixels[0], [64, 128, 191, 255], 'opaque top patch');
  near(compositePixels.pixels[1], [191, 64, 32, 255], 'opaque bottom patch');
  near(compositePixels.pixels[3], roomPixels.pixels[3], 'transparent patch preserves room');
  const decode = (v: number) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  const encode = (v: number) => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
  const mixed = [0.2, 0.6, 0.8].map((v, i) => encode((decode(v) + decode(roomPixels.pixels[2][i] / 255)) / 2));
  near(compositePixels.pixels[2], [...mixed, 255], 'half alpha blends in linear light');
  await page.screenshot({path: path.join(root, 'test-results/ar-texture.png')});
  await page.mouse.move(canvasBox.x + canvasBox.width * 0.1, canvasBox.y + canvasBox.height * 0.1);
  await page.mouse.down();
  await page.mouse.move(canvasBox.x + canvasBox.width * 0.1 + 40, canvasBox.y + canvasBox.height * 0.1 + 15, {steps: 8});
  await page.mouse.up();
  await eventually(() => panel.evaluate(() => document.querySelector('#headsetRotation')?.textContent), value => !!value && value !== '0.00 0.00 0.00', 'AR mouse camera controls and pose notification');
  // Exercise the actual phone transform control and its pose notification.
  await page.evaluate(() => {
    const {scene} = (window as unknown as import('./browser-types').PanelProbeWindow).panelProbe!;
    scene.traverse(object => {
      const controls = (object as import('three').Object3D & {controls?: import('three/addons/controls/TransformControls.js').TransformControls}).controls;
      if (!controls?.object || controls.getHelper() !== object) return;
      controls.object.position.set(0.025, 1.63, -0.2);
      controls.object.rotation.y = 0.1;
      controls.dispatchEvent({type: 'objectChange'});
    });
  });
  await page.waitForFunction(() => Math.abs((window as unknown as SmokeWindow).smoke.state.viewerPosition[0] - 0.025) < 0.001);
  await eventually(() => panel.evaluate(() => document.querySelector('#leftControllerPosition')?.textContent), value => value === '0.03 1.63 -0.20', 'phone 6DoF transform notification');
  console.log('Checking panel reopen after a different tab saves Quest during Android AR');
  const targets = new Set((await getTargets(cdp)).map(target => target.targetId));
  const settingsTab = await context.newPage();
  await settingsTab.goto(origin);
  const settings = await openPanel(targets);
  const changeProfile = async (key: string) => {
    await settings.panel.evaluate(key => {
      const select = document.querySelector<HTMLSelectElement>('#deviceSelect')!;
      select.value = key;
      select.dispatchEvent(new Event('change'));
    }, key);
    await eventually(() => settings.panel.evaluate(async () =>
      JSON.parse((await chrome.storage.local.get('webxr-extension'))['webxr-extension'] as string).deviceKey),
      value => value === key, 'second tab stores ' + key);
  };
  const setSharedOverlay = async (enabled: boolean) => {
    await settings.panel.evaluate(enabled => {
      const preview = document.querySelector<HTMLInputElement>('#domOverlayPreviewCheckbox')!;
      const layout = document.querySelector<HTMLSelectElement>('#domOverlayPreviewLayout')!;
      if (preview.checked !== enabled) preview.click();
      layout.value = enabled ? 'screen' : 'auto';
      layout.dispatchEvent(new Event('change'));
    }, enabled);
    await eventually(() => settings.panel.evaluate(async () =>
      JSON.parse((await chrome.storage.local.get('webxr-extension'))['webxr-extension'] as string)),
      config => config.domOverlayPreview === enabled && config.domOverlayPreviewFlat === enabled,
      'second tab saves overlay preferences');
  };
  const checkLocalOverlay = async () => {
    assert.deepEqual(await panel.evaluate(async () => {
      const saved = JSON.parse((await chrome.storage.local.get('webxr-extension'))['webxr-extension'] as string);
      return [document.querySelector<HTMLInputElement>('#domOverlayPreviewCheckbox')!.checked,
        document.querySelector<HTMLSelectElement>('#domOverlayPreviewLayout')!.value,
        saved.domOverlayPreview, saved.domOverlayPreviewFlat];
    }), [false, 'auto', true, true], 'the inspected page keeps its own preview and layout without changing storage');
  };
  await setSharedOverlay(true);
  await changeProfile('Meta Quest 3');
  await page.bringToFront();
  await panel.evaluate(() => { document.body.dataset.reloading = 'true'; location.reload(); });
  await eventually(() => panel.evaluate(() => !document.body?.dataset.reloading &&
    !!document.querySelector('#leftControllerPosition')?.textContent &&
    document.querySelector('#sessionStatus')?.textContent?.includes('Scene')), Boolean, 'live Android Scene after reload');
  assert.equal(await panel.evaluate(() => document.querySelector<HTMLSelectElement>('#deviceSelect')!.value),
    'Generic Android Phone (ARCore)');
  await checkLocalOverlay();
  assert(await panel.evaluate(() => document.querySelector('#sceneView')!.matches(':enabled:checked') &&
    document.querySelector('#poseX')!.matches(':enabled') && document.querySelector('#inspect')!.matches(':enabled') &&
    ['haptics', 'trackedInputs', 'questModeLabel', 'stereoEffectLabel'].every(id => document.getElementById(id)!.hidden) &&
    !!document.querySelector('#environment')!.getClientRects().length));
  await eventually(() => panel.evaluate(() => document.querySelector('#leftControllerPosition')?.textContent),
    value => value === '0.03 1.63 -0.20', 'reopened panel restores the live phone pose');
  await panel.evaluate(() => document.querySelector<HTMLInputElement>('#deviceView')!.click());
  await eventually(() => panel.evaluate(() => document.querySelector('#touchTool')!.matches(':enabled:checked')),
    Boolean, 'reopened Android panel switches to Device Touch');
  assert.equal(await panel.evaluate(async () =>
    JSON.parse((await chrome.storage.local.get('webxr-extension'))['webxr-extension'] as string).deviceKey),
    'Meta Quest 3', 'session controls preserve the saved profile from the second tab');
  assert(Math.abs(await page.evaluate(() => (window as unknown as SmokeWindow).smoke.state.viewerPosition[0]) - 0.025) < 0.001);
  const ray = await page.evaluate(() => {
    const xrWindow = window as unknown as SmokeWindow;
    const ray = new xrWindow.XRRay(new xrWindow.XRRigidTransform({x: 1, y: 2, z: 3}));
    return {origin: [ray.origin.x, ray.origin.y, ray.origin.z], direction: [ray.direction.x, ray.direction.y, ray.direction.z]};
  });
  assert.deepEqual(ray.origin, [1, 2, 3]);
  // Translation leaves the direction unchanged; signed zeros are equivalent.
  assert(ray.direction.every((value, index) => value === [0, 0, -1][index]), 'XRRay direction after translation');
  await page.evaluate(() => (window as unknown as SmokeWindow).smoke.cancelHitTests());
  await page.waitForFunction(() => (window as unknown as SmokeWindow).smoke.state.hits === 0);
  const ar = await page.evaluate(() => (window as unknown as SmokeWindow).smoke.state);
  assert.deepEqual(ar.errors, []);
  await page.evaluate(() => (window as unknown as SmokeWindow).smoke.stop());
  await page.waitForFunction(() => (window as unknown as SmokeWindow).smoke.state.ended);
  const idleProfile = (key: string) => eventually(() => panel.evaluate(key =>
    document.querySelector<HTMLSelectElement>('#deviceSelect')?.value === key &&
    document.querySelector('#sessionStatus')?.textContent === 'No immersive session', key),
    Boolean, 'idle inspected document adopts ' + key);
  await panel.evaluate(() => { document.body.dataset.reloading = 'true'; location.reload(); });
  await eventually(() => panel.evaluate(() => !document.body?.dataset.reloading), Boolean, 'reload idle panel');
  await idleProfile('Generic Android Phone (ARCore)');
  await checkLocalOverlay();
  console.log('Checking live Quest stereo and cross-tab profile changes on navigation');
  await page.reload();
  await idleProfile('Meta Quest 3');
  await setSharedOverlay(false);
  await page.evaluate(() => (window as unknown as SmokeWindow).smoke.start('immersive-vr'));
  await page.waitForFunction(() => (window as unknown as SmokeWindow).smoke.state.frames > 2);
  await page.evaluate(() => {
    for (const type of ['webxr-device', 'webxr-stereo-effect']) {
      window.addEventListener(type, () => { document.body.dataset.reconfigured = type; });
    }
  });
  const setSharedStereo = async (enabled: boolean) => {
    await settings.panel.evaluate(enabled => {
      const stereo = document.querySelector<HTMLInputElement>('#stereoCheckbox')!;
      if (stereo.checked !== enabled) stereo.click();
    }, enabled);
    await eventually(() => settings.panel.evaluate(async () =>
      JSON.parse((await chrome.storage.local.get('webxr-extension'))['webxr-extension'] as string).stereoEffect),
      value => value === enabled, 'second tab stores stereo setting');
  };
  await setSharedStereo(false);
  await panel.evaluate(() => { document.body.dataset.reloading = 'true'; location.reload(); });
  await eventually(() => panel.evaluate(() => !document.body?.dataset.reloading &&
    document.querySelector('#sessionStatus')?.textContent === 'immersive-vr' &&
    !!document.querySelector('#rightControllerPosition')?.textContent), Boolean, 'reopened Quest panel');
  assert(await panel.evaluate(() => document.querySelector<HTMLInputElement>('#stereoCheckbox')!.checked));
  assert.equal(await panel.evaluate(async () =>
    JSON.parse((await chrome.storage.local.get('webxr-extension'))['webxr-extension'] as string).stereoEffect), false);
  assert(await page.evaluate(() => !document.body.dataset.reconfigured && !(window as unknown as SmokeWindow).smoke.state.ended));
  await setSharedStereo(true);
  await changeProfile('Generic Android Phone (ARCore)');
  console.log('Checking Stereo preserves hidden overlay settings and the profile saved by another tab');
  assert(await panel.evaluate(() => {
    const preview = document.querySelector<HTMLInputElement>('#domOverlayPreviewCheckbox')!;
    return preview.checked && !preview.getClientRects().length;
  }));
  for (const enabled of [false, true]) {
    await panel.evaluate(() => document.querySelector<HTMLInputElement>('#stereoCheckbox')!.click());
    const saved = await eventually(() => panel.evaluate(async () =>
      JSON.parse((await chrome.storage.local.get('webxr-extension'))['webxr-extension'] as string)),
      value => value.stereoEffect === enabled, 'first tab saves Stereo');
    assert.equal(saved.domOverlayPreview, false);
    assert.equal(saved.domOverlayPreviewFlat, false);
    assert.equal(saved.deviceKey, 'Generic Android Phone (ARCore)');
  }
  assert.equal(await page.evaluate(() => document.body.dataset.reconfigured), 'webxr-stereo-effect');
  const delayDiscovery = () => panel.evaluate(() => {
    // Delay only discovery triggered by iframe startup. The original query
    // and its replies still go through the installed extension.
    const send = chrome.runtime.sendMessage;
    chrome.runtime.sendMessage = ((...args: unknown[]) => {
      if ((args[0] as {message?: {action: string}})?.message?.action !== 'webxr-session-query') {
        return Reflect.apply(send, chrome.runtime, args);
      }
      chrome.runtime.sendMessage = send;
      setTimeout(() => Reflect.apply(send, chrome.runtime, args), 600);
    }) as typeof send;
  });
  console.log('Checking the idle Quest profile after a selected Android iframe exits or disappears');
  await page.evaluate(() => (window as unknown as SmokeWindow).smoke.stop());
  await idleProfile('Meta Quest 3');
  await observeStatuses();
  for (const exit of ['panel', 'rediscovery']) {
    const [phone] = await Promise.all([
      page.waitForEvent('framenavigated', frame => frame.url() === frameURLs[0]),
      addFrames([frameURLs[0]])
    ]);
    await phone.waitForFunction(() => !!(window as unknown as SmokeWindow).smoke);
    if (exit === 'panel') {
      // Finish iframe discovery first so it cannot refresh the top profile after VR ends.
      await eventually(readStatuses, replies => replies.some(({frameId, state}) =>
        frameId !== 0 && !state.mode && state.profile?.handheld), 'idle Android iframe');
      await page.evaluate(() => (window as unknown as SmokeWindow).smoke.start('immersive-vr'));
      await eventually(() => panel.evaluate(() => document.querySelector('#sessionStatus')?.textContent),
        value => value === 'immersive-vr', 'top-level Quest VR with existing Android iframe');
      await page.evaluate(() => (window as unknown as SmokeWindow).smoke.stop());
      await idleProfile('Meta Quest 3');
    }
    await phone.evaluate(() => (window as unknown as SmokeWindow).smoke.start('immersive-ar'));
    await eventually(() => panel.evaluate(() =>
      document.querySelector<HTMLSelectElement>('#deviceSelect')?.value === 'Generic Android Phone (ARCore)' &&
      document.querySelector('#touchTool')?.matches(':enabled:checked')), Boolean, 'selected Android iframe');
    if (exit === 'panel') {
      await panel.evaluate(() => document.querySelector<HTMLButtonElement>('#exitButton')!.click());
      await phone.waitForFunction(() => (window as unknown as SmokeWindow).smoke.state.ended);
    } else {
      // A sibling triggers rediscovery. Remove the selected frame before
      // the query reaches it so the panel must fall back to the top page.
      await delayDiscovery();
      await addFrames([frameURLs[0]]);
      await eventually(() => panel.evaluate(() => document.querySelector('#sessionStatus')?.textContent),
        text => text === 'Reconnecting…', 'rediscovering the missing phone');
    }
    await page.evaluate(() => document.querySelectorAll('iframe').forEach(frame => frame.remove()));
    await idleProfile('Meta Quest 3');
    assert(await panel.evaluate(() => document.querySelector('#questModeLabel')!.getClientRects().length &&
      document.querySelector<HTMLSelectElement>('#questModeSelect')!.value === 'immersive-vr' &&
      document.querySelector<HTMLElement>('#handheld')!.hidden && document.querySelector('#rightSelectButton')!.matches(':disabled')));
    assert.deepEqual(await supportedModes(), [true, true, false]);
    assert.equal(await panel.evaluate(async () =>
      JSON.parse((await chrome.storage.local.get('webxr-extension'))['webxr-extension'] as string).deviceKey),
      'Generic Android Phone (ARCore)', 'restoring Quest preserves the shared Android preference');
  }
  console.log('Checking a tab-wide profile change ends iframe VR without restoring the old idle Quest profile');
  await changeProfile('Meta Quest 3');
  await settingsTab.close();
  const [questFrame] = await Promise.all([
    page.waitForEvent('framenavigated', frame => frame.url() === frameURLs[0]),
    addFrames([frameURLs[0]])
  ]);
  await startFrame(questFrame);
  await eventually(() => panel.evaluate(() => document.querySelector('#sessionStatus')?.textContent),
    value => value === 'immersive-vr', 'selected Quest VR iframe');
  await panel.evaluate(() => {
    const device = document.querySelector<HTMLSelectElement>('#deviceSelect')!;
    device.value = 'Generic Android Phone (ARCore)';
    device.dispatchEvent(new Event('change'));
  });
  await questFrame.waitForFunction(() => (window as unknown as SmokeWindow).smoke.state.ended);
  await idleProfile('Generic Android Phone (ARCore)');
  assert.deepEqual(await supportedModes(), [true, false, true]);
  await eventually(() => panel.evaluate(async () =>
    JSON.parse((await chrome.storage.local.get('webxr-extension'))['webxr-extension'] as string).deviceKey),
    value => value === 'Generic Android Phone (ARCore)', 'Android saved after iframe VR ended');
  await page.reload();
  await idleProfile('Generic Android Phone (ARCore)');
  assert.equal(await page.evaluate(() => (window as unknown as SmokeWindow).smoke.state.synchronousXR), true);
  // The selected AR device must also be restored in the reloaded document.
  await page.evaluate(() => (window as unknown as SmokeWindow).smoke.start('immersive-ar'));
  await page.waitForFunction(() => (window as unknown as SmokeWindow).smoke.state.hits > 0);
  console.log('Checking Android scene tool changes keep the phone pose local to the selected frame');
  await observeStatuses();
  await page.evaluate(() => { window.dispatchEvent(new CustomEvent('webxr-session-query')); });
  const phoneReplies = await eventually(readStatuses, replies => replies.some(r => r.frameId === 0 &&
    r.state.mode && r.state.handheld), 'live phone route');
  const phoneRoute = phoneReplies.reverse().find(r => r.frameId === 0 && r.state.mode)!;
  assert(phoneRoute.state.mode && phoneRoute.state.handheld && phoneRoute.state.sceneTool === 'translate');
  assert.deepEqual(Array.from(phoneRoute.state.device.position, n => n.toFixed(2)), ['0.00', '1.60', '-0.20']);
  // A false delivery result would disconnect this live frame in SessionBridge.
  let revision = phoneRoute.revision;
  for (const [command, view] of [
    [{kind: 'view', view: 'scene'}, 'scene'],
    [{kind: 'device-tool', tool: 'touch'}, 'scene'],
    [{kind: 'view', view: 'device'}, 'device'],
    [{kind: 'view', view: 'device'}, 'device'],
    [{kind: 'view', view: 'scene'}, 'scene'],
  ] as const) {
    assert.equal(await sendCommand(phoneRoute, command), true, JSON.stringify(command));
    const reply = await eventually(async () => (await readStatuses()).find(r =>
      r.documentId === phoneRoute.documentId && r.revision > revision &&
      r.state.sessionId === phoneRoute.state.sessionId && r.state.mode && r.state.handheld &&
      r.state.view === view && r.state.deviceTool === 'touch'), Boolean, 'fresh phone state after ' + JSON.stringify(command));
    revision = reply!.revision;
  }
  assert.equal(await sendCommand(phoneRoute, {...move, pose: {...move.pose, position: [0.125, 1.6, -0.2]}}), true);
  await page.waitForFunction(() => (window as unknown as SmokeWindow).smoke.state.viewerPosition[0] === 0.125);
  assert.equal(await sendCommand(phoneRoute, {kind: 'scene-tool', tool: 'rotate'}), true);
  await eventually(readStatuses, replies => replies.some(r => r.frameId === 0 && r.state.mode &&
    r.state.handheld && r.state.sceneTool === 'rotate'), 'phone rotation tool selected');
  await panel.evaluate(() => {
    const target = document.querySelector<HTMLSelectElement>('#poseTarget')!;
    target.value = 'observer';
    target.dispatchEvent(new Event('change'));
    const input = document.querySelector<HTMLInputElement>('#poseX')!;
    input.focus();
    input.value = '1.234';
    input.dispatchEvent(new Event('input'));
  });
  await delayDiscovery();
  const [phoneSibling] = await Promise.all([
    page.waitForEvent('framenavigated', frame => frame.url() === frameURLs[0]),
    addFrames([frameURLs[0]])
  ]);
  await eventually(() => panel.evaluate(() =>
    document.activeElement?.id === 'poseX' &&
    ['exitButton', 'inspect', 'applyPose', 'resetSelected', 'deviceView', 'poseTarget', 'frameSelect']
      .every(id => document.getElementById(id)!.matches(':disabled'))), Boolean, 'session actions disabled during rediscovery');
  await panel.evaluate(() => {
    document.querySelector<HTMLButtonElement>('#exitButton')!.click();
    document.querySelector<HTMLFormElement>('#poseForm')!.requestSubmit();
    if (!document.querySelector<HTMLInputElement>('#poseX')!.validity.valid) throw Error('valid draft rejected');
  });
  await startFrame(phoneSibling, 'immersive-ar');
  await eventually(() => panel.evaluate(() => document.querySelectorAll('#frameSelect option').length),
    count => count === 2, 'both phone sessions discovered');
  assert.deepEqual(await panel.evaluate(() => [
    document.querySelector<HTMLSelectElement>('#poseTarget')!.value,
    document.querySelector<HTMLInputElement>('#poseX')!.value, document.activeElement?.id
  ]), ['observer', '1.234', 'poseX'], 'iframe discovery preserves the focused Observer draft');
  await panel.evaluate(() => document.querySelector<HTMLButtonElement>('#applyPose')!.click());
  await eventually(readStatuses, replies => replies.some(r => r.frameId === 0 && r.state.mode &&
    r.state.handheld && Math.abs(r.state.observer.position[0] - 1.234) < 0.00001), 'recovered route accepts the draft');
  await panel.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>('#poseX')!;
    input.focus();
    input.value = '0.75';
    input.dispatchEvent(new Event('input'));
  });
  assert(await panel.evaluate(() => {
    const frames = document.querySelector<HTMLSelectElement>('#frameSelect')!;
    const target = document.querySelector<HTMLSelectElement>('#poseTarget')!;
    const input = document.querySelector<HTMLInputElement>('#poseX')!;
    frames.value = Array.from(frames.options).find(option => option.value !== '0')!.value;
    frames.dispatchEvent(new Event('change'));
    const cleared = target.value === 'device' && input.valueAsNumber === 0 && document.activeElement !== input;
    frames.value = '0';
    frames.dispatchEvent(new Event('change'));
    return cleared && input.valueAsNumber === 0.125;
  }), 'switching frames clears the draft and projects each live phone');
  assert.equal(await page.evaluate(() => (window as unknown as SmokeWindow).smoke.state.viewerPosition[0]), 0.125);
  assert.equal(await phoneSibling.evaluate(() => (window as unknown as SmokeWindow).smoke.state.viewerPosition[0]),
    0, 'switching the scene tool must not replace the shared startup pose');
  await phoneSibling.evaluate(() => (window as unknown as SmokeWindow).smoke.stop());
  await page.evaluate(() => document.querySelector('iframe')!.remove());
  // Replace an active phone presentation with Quest MR, exercising renderer disposal.
  await panel.evaluate(() => {
    const device = document.querySelector('#deviceSelect') as HTMLSelectElement;
    device.value = 'Meta Quest 3'; device.dispatchEvent(new Event('change'));
    const mode = document.querySelector('#questModeSelect') as HTMLSelectElement;
    mode.value = 'immersive-ar'; mode.dispatchEvent(new Event('change'));
  });
  await page.waitForFunction(() => (window as unknown as SmokeWindow).smoke.state.ended);
  await eventually(supportedModes, modes => modes[2] && !modes[1], 'Quest MR after phone presentation');
  await page.evaluate(() => (window as unknown as SmokeWindow).smoke.start('immersive-ar'));
  await page.waitForFunction(() => (window as unknown as SmokeWindow).smoke.state.hits > 0 && (window as unknown as SmokeWindow).smoke.state.views.length === 2);
  assert.deepEqual(await page.evaluate(() => (window as unknown as SmokeWindow).smoke.state.inputModes), ['tracked-pointer', 'tracked-pointer']);
  await page.evaluate(() => (window as unknown as SmokeWindow).smoke.stop());
  // Ending before the app supplies a base layer must also release presentation.
  await page.evaluate(async () => {
    const session = await (window as unknown as SmokeWindow).navigator.xr.requestSession('immersive-ar', {requiredFeatures: []});
    await session.end();
  });
  await page.evaluate(() => (window as unknown as SmokeWindow).smoke.start('immersive-ar'));
  await page.waitForFunction(() => (window as unknown as SmokeWindow).smoke.state.hits > 0);
  await page.evaluate(() => (window as unknown as SmokeWindow).smoke.stop());
  console.log('Checking Quest MR API conformance');
  conformance.push(await runConformance(page, 'immersive-ar', false));
  const profileSwitchProbe = await startProfileSwitchProbe(page);
  const deviceChangeProbe = await startDeviceChangeProbe(page);
  await panel.evaluate(() => {
    const device = document.querySelector('#deviceSelect') as HTMLSelectElement;
    device.value = 'Generic Android Phone (ARCore)'; device.dispatchEvent(new Event('change'));
  });
  await eventually(() => panel.evaluate(() => (document.querySelector('#deviceSelect') as HTMLSelectElement).value), value => value === 'Generic Android Phone (ARCore)', 'phone conformance profile');
  // The XRSystem device promise is private. Reuse the existing held-session
  // fixture's adapter observation rather than restoring a public backend handle.
  await eventually(() => profileSwitchProbe.evaluate(saved => saved.session._device.handheld), Boolean, 'phone profile reaches the page runtime');
  const deviceChange = await deviceChangeProbe.evaluate(probe => { probe.cleanup(); return probe.state; });
  await deviceChangeProbe.dispose();
  assert.deepEqual(deviceChange, {valid: true, order: ['listener', 'property']}, 'real devicechange reaches both styles once within native dispatch');
  console.log('Checking Android AR API conformance');
  // The phone canvas captures the pointer, so scripted button edges need a live pointer ID.
  conformance.push(await runConformance(page, 'immersive-ar', true, mouseId));
  await checkProfileSwitchProbe(profileSwitchProbe);
  await profileSwitchProbe.dispose();
  console.log('Checking shared bulk buffers in an isolated page');
  const isolated = await context.newPage();
  let sharedBulkFrame: Awaited<ReturnType<typeof runSharedBulkFrame>>;
  try { await isolated.goto(`${origin}/bulk-isolated`); sharedBulkFrame = await runSharedBulkFrame(isolated); }
  finally { await isolated.close(); }
  await writeFile(path.join(root, 'test-results/events.json'), JSON.stringify({browser: await context.browser()!.version(), deviceChange, profiles: conformance.map(result => result.events)}, null, 2));
  await writeFile(path.join(root, 'test-results/input-lifecycle.json'), JSON.stringify({browser: await context.browser()!.version(), profiles: conformance.map(result => result.inputLifecycle), panelProfileSwitch: 'passed: held Quest MR Gamepad remains disconnected and unchanged through Android AR inputs'}, null, 2));
  console.log('Checking session requests with deferred device initialization');
  const deferredSessionRequests = [];
  for (const [deviceKey, mode] of [
    ['Meta Quest 3', 'inline'], ['Meta Quest 3', 'immersive-vr'], ['Meta Quest 3', 'immersive-ar'],
    ['Generic Android Phone (ARCore)', 'inline'], ['Generic Android Phone (ARCore)', 'immersive-ar'],
  ] as const) {
    const deferredPage = await context.newPage();
    try {
      await deferredPage.goto(origin);
      await deferredPage.waitForFunction(() => !!(window as unknown as {sessionRequestStartup?: unknown}).sessionRequestStartup);
      const startup = await deferredPage.evaluate(() => (window as unknown as {sessionRequestStartup: {passed: string[]; failures: string[]}}).sessionRequestStartup);
      assert.deepEqual(startup.failures, [], 'session argument conversion and activation without a gesture');
      // Exercise a fresh injected runtime, holding its genuine async init event.
      // Reconstructing CustomWebXRPolyfill now reuses the installed XRSystem.
      await deferredPage.addInitScript(() => {
        window.addEventListener('webxr-device-init', event => {
          const state = window as unknown as {allowDeferredDeviceInit?: boolean; deferredInitHeld?: boolean};
          if (!state.allowDeferredDeviceInit) { event.stopImmediatePropagation(); state.deferredInitHeld = true; }
        }, true);
      });
      await deferredPage.goto(origin + '/deferred-session');
      await deferredPage.waitForFunction(() => (window as unknown as {deferredInitHeld?: boolean}).deferredInitHeld);
      deferredSessionRequests.push({...await runDeferredSessionRequest(deferredPage, mode, {...definitions.devices[deviceKey], emulationMode: mode === 'inline' ? 'immersive-ar' : mode, domOverlayPreview: true}), deviceKey, startup});
    } finally { await deferredPage.close(); }
  }
  await writeFile(path.join(root, 'test-results/session-request.json'), JSON.stringify({browser: await context.browser()!.version(), deferredSessionRequests, conversion: conformance.map(result => result.sessionRequest)}, null, 2));
  console.log('Checking disabled public DOM overlay negotiation and late shadow attachment');
  const overlayNegotiation = await runDOMOverlayNegotiation(page);
  const setPreview = async (enabled: boolean) => {
    await panel.evaluate((enabled: boolean) => {
      const input = document.querySelector('#domOverlayPreviewCheckbox') as HTMLInputElement;
      input.checked = enabled; input.dispatchEvent(new Event('change'));
    }, enabled);
    await eventually(() => panel.evaluate(async () => JSON.parse((await chrome.storage.local.get('webxr-extension'))['webxr-extension'] as string).domOverlayPreview), value => value === enabled, 'preview opt-in persisted');
  };
  assert.equal(await panel.evaluate(() => (document.querySelector('#domOverlayPreviewCheckbox') as HTMLInputElement).checked), false, 'preview disabled by default');
  await setPreview(true);
  await panel.evaluate(() => { location.reload(); });
  await eventually(() => panel.evaluate(() => (document.querySelector('#domOverlayPreviewCheckbox') as HTMLInputElement | null)?.checked), value => value === true, 'preview opt-in restored after panel reload');
  await page.reload();
  assert.equal(await page.locator('[popover]').count(), 0, 'opt-in alone does not present an overlay after page reload');
  await cdp.send('Emulation.setDeviceMetricsOverride', {width: 800, height: 640, deviceScaleFactor: 2, mobile: false});
  await handheldViews(page);
  await cdp.send('Emulation.setDeviceMetricsOverride', {width: 1280, height: 720, deviceScaleFactor: 1, mobile: false});
  // The Three.js probe is restored by the existing page init script.
  console.log('Checking public Android interactive DOM overlay preview');
  const overlayPreviews = [await runDOMOverlayPreview(page, true, stopWorker)];
  async function startSwitchPreview() {
    await page.evaluate(async () => {
      const w = window as unknown as {navigator: {xr: import('../src/polyfill/api/runtime').XRSystem}; overlaySwitch: {root: HTMLElement; session: import('../src/polyfill/api/runtime').XRSession}};
      const root = document.createElement('section'); root.id = 'overlay-switch';
      const button = document.createElement('button'); button.textContent = 'Lifecycle action';
      button.addEventListener('click', () => { root.dataset.clicked = 'true'; }); root.append(button);
      document.body.append(root);
      const session = await w.navigator.xr.requestSession('immersive-ar', {requiredFeatures: ['dom-overlay'], domOverlay: {root}});
      w.overlaySwitch = {root, session};
    });
  }
  async function checkSwitchCleanup() {
    await page.waitForFunction(() => (window as unknown as {overlaySwitch: {session: {ended: boolean}}}).overlaySwitch.session.ended);
    assert(await page.evaluate(() => { const s = (window as unknown as {overlaySwitch: {root: HTMLElement}}).overlaySwitch; const clean = !s.root.hasAttribute('popover') && s.root.style.length === 0; s.root.remove(); return clean; }), 'configuration change cleans up overlay');
  }
  await startSwitchPreview();
  await panel.evaluate(() => { const layout = document.querySelector('#domOverlayPreviewLayout') as HTMLSelectElement; layout.value = 'screen'; layout.dispatchEvent(new Event('change')); });
  await checkSwitchCleanup(); await startSwitchPreview();
  const flatRoot = await page.locator('#overlay-switch').boundingBox();
  assert(flatRoot && flatRoot.x === 24 && flatRoot.y === 24 && flatRoot.width > 300, 'manual Android fallback is a readable flat panel');
  await page.getByRole('button', {name: 'Lifecycle action'}).click();
  assert.equal(await page.locator('#overlay-switch').getAttribute('data-clicked'), 'true', 'manual fallback executes original app listener');
  await panel.evaluate(() => { location.reload(); });
  await eventually(() => panel.evaluate(() => (document.querySelector('#domOverlayPreviewLayout') as HTMLSelectElement | null)?.value), value => value === 'screen', 'Android fallback layout persists');
  await panel.evaluate(() => { const layout = document.querySelector('#domOverlayPreviewLayout') as HTMLSelectElement; layout.value = 'auto'; layout.dispatchEvent(new Event('change')); });
  await checkSwitchCleanup();
  await startSwitchPreview();
  await panel.evaluate(() => {
    const device = document.querySelector('#deviceSelect') as HTMLSelectElement;
    device.value = 'Meta Quest 3'; device.dispatchEvent(new Event('change'));
  });
  await checkSwitchCleanup();
  console.log('Checking public Quest MR interactive DOM overlay preview');
  overlayPreviews.push(await runDOMOverlayPreview(page, false, stopWorker));
  await startSwitchPreview();
  await setPreview(false); await checkSwitchCleanup();
  const questDisabledNegotiation = await runDOMOverlayNegotiation(page, false);
  await setPreview(true); await startSwitchPreview();
  await panel.evaluate(() => { const mode = document.querySelector('#questModeSelect') as HTMLSelectElement; mode.value = 'immersive-vr'; mode.dispatchEvent(new Event('change')); });
  await checkSwitchCleanup();
  assert.equal(await page.evaluate(async () => {
    const xr = (window as unknown as {navigator: {xr: import('../src/polyfill/api/runtime').XRSystem}}).navigator.xr;
    try { await xr.requestSession('immersive-vr', {requiredFeatures: ['dom-overlay'], domOverlay: {root: document.body}}); }
    catch (error) { return (error as Error).name; }
  }), 'NotSupportedError', 'preview never enabled in Quest VR');
  await page.reload();
  assert.equal(await page.locator('[popover]').count(), 0, 'page reload starts without stale overlays');
  await panel.evaluate(() => { const mode = document.querySelector('#questModeSelect') as HTMLSelectElement; mode.value = 'immersive-ar'; mode.dispatchEvent(new Event('change')); });
  await page.waitForFunction(() => (window as unknown as SmokeWindow).navigator.xr.isSessionSupported('immersive-ar'));
  await page.mouse.click(10, 10);
  await startSwitchPreview();
  console.log('Checking active preview cleanup on extension reload');
  const reloadWorker = context.serviceWorkers().find(worker => worker.url().endsWith('/dist/extension/background.js'));
  assert(reloadWorker);
  await reloadWorker.evaluate(() => { setTimeout(() => chrome.runtime.reload(), 0); });
  await checkSwitchCleanup();
  // In this command-line sideloaded Chromium, runtime.reload unloads the
  // extension without restarting its worker. Reopen the SAME temporary profile
  // with the unpacked extension to check stored settings and a fresh injection.
  await context.close();
  const restarted = await chromium.launchPersistentContext(profile, {
    ...(executablePath ? {executablePath} : {channel: 'chromium'}),
    headless: false, ignoreDefaultArgs: ['--disable-extensions'],
    args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`, '--enable-unsafe-swiftshader'],
  });
  try {
    const worker = restarted.serviceWorkers()[0] || await restarted.waitForEvent('serviceworker');
    const stored = await worker.evaluate(async () => JSON.parse((await chrome.storage.local.get('webxr-extension'))['webxr-extension'] as string));
    assert.equal(stored.domOverlayPreview, true); assert.equal(stored.domOverlayPreviewFlat, false);
    const reloadedPage = await restarted.newPage(); await reloadedPage.goto(`${origin}/csp`);
    assert.equal(await reloadedPage.evaluate(() => (window as unknown as SmokeWindow).smoke.state.overridesNativeXR), true, 'extension restart injects before application scripts');
    await reloadedPage.mouse.click(10, 10);
    assert.deepEqual(await reloadedPage.evaluate(async () => {
      const xr = (window as unknown as {navigator: {xr: import('../src/polyfill/api/runtime').XRSystem}}).navigator.xr;
      const root = document.createElement('section'); document.body.append(root);
      const session = await xr.requestSession('immersive-ar', {requiredFeatures: ['dom-overlay'], domOverlay: {root}});
      const result = {enabled: session.enabledFeatures.includes('dom-overlay'), type: session.domOverlayState?.type};
      await session.end(); root.remove(); return result;
    }), {enabled: true, type: 'screen'}, 'persisted opt-in enables a fresh session after extension reload/relaunch');
  } finally { await restarted.close(); }
  await writeFile(path.join(root, 'test-results/dom-overlay-preview.json'), JSON.stringify({browser: await context.browser()!.version(), disabledNegotiation: [overlayNegotiation, questDisabledNegotiation], previews: overlayPreviews, lifecycle: ['profile switch', 'opt-out', 'Quest MR to VR', 'page reload', 'panel reload persistence', 'extension reload cleanup', 'same-profile browser relaunch persistence']}, null, 2));
  await writeFile(path.join(root, 'test-results/dom-overlay-feasibility.json'), JSON.stringify({browser: await context.browser()!.version(), overlayPrototypes}, null, 2));
  await writeFile(path.join(root, 'test-results/fixed-foveation.json'), JSON.stringify({browser: await context.browser()!.version(), profiles: conformance.map(result => ({...result.fixedFoveation, threeClients: result.threeClients}))}, null, 2));
  await writeFile(path.join(root, 'test-results/webgl-layer.json'), JSON.stringify({browser: await context.browser()!.version(), profiles: conformance.map(result => result.webglLayer)}, null, 2));
  await writeFile(path.join(root, 'test-results/webxr-conformance.json'), JSON.stringify({browser: await context.browser()!.version(), conformance, sharedBulkFrame}, null, 2));
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(panel.errors, [], 'no panel runtime or WebGL errors');
  assert.deepEqual(consoleErrors, [], 'no page shader, WebGL, or loader errors');
  console.log(JSON.stringify({browser: await context.browser()!.version(), passed: ['MV3 service worker and popup', 'worker shutdown/recovery in both directions', 'same-origin and cross-origin frames, frame removal, tab isolation', 'malformed page message rejection', 'synchronous injection with restrictive script CSP', 'real DevTools panel and assets', 'profile migration, device/stereo persistence after panel reload', 'Quest VR/MR switching, stereo views, tracked input, mode persistence and session restart', 'inline and monoscopic phone views', 'bidirectional pose messages, reset, and headset/controller gizmo drags', 'OrbitControls pointer drag', 'VR select/squeeze press and release', 'panel exit immersive', 'AR virtual room hit testing, transient touch/select, and cancellation', 'AR mouse camera movement', 'AR screen sRGB, orientation, and transparent/half-alpha/opaque texture pixels', 'XRRay rigid transform', 'page reload startup'], vrEvents: vr.events, roomPixels, compositePixels, arHitCounts, arFrames: ar.frames}, null, 2));
} finally {
  for (const target of attached.reverse()) await target.detach().catch(() => {});
  await context.close();
  server.close();
  await rm(profile, {recursive: true, force: true});
}
