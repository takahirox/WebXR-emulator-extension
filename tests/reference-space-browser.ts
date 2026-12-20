import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {cp, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {serveFirefoxFixtures} from './firefox-upstream';
import {launchFirefox, eventually} from './firefox-driver';
import {activate, configure} from './firefox-contract';
import {attachTarget, getTargets} from './cdp-target';
import {referenceSpaceCases} from './reference-space';
import {rigidTransformCases} from './rigid-transform';
import {poseViewCases} from './pose-view';
import {hapticCases} from './haptics';
import {handCases} from './hands';
import {meshCases} from './meshes';
import {runMeshApplications} from './mesh-applications';
import {planeCases} from './planes';
import {hitTestCases} from './hit-test';
import {runHitTestApplications} from './hit-test-applications';
import {runPlaneApplications} from './plane-applications';

const browser = process.argv[2];
const haptics = process.argv[3] === 'haptics';
const hands = process.argv[3] === 'hands';
const meshApplications = process.argv[3] === 'mesh-applications';
const meshes = process.argv[3] === 'meshes';
const hitApplications = process.argv[3] === 'hit-test-applications';
const hitTests = process.argv[3] === 'hit-test';
const applications = process.argv[3] === 'plane-applications' || hitApplications || meshApplications;
const runApplications = meshApplications ? runMeshApplications : hitApplications ? runHitTestApplications : runPlaneApplications;
const planes = process.argv[3] === 'planes';
const transforms = process.argv[3] === 'transforms';
const poses = process.argv[3] === 'poses';
const selection = haptics ? 'haptics-contract' : hands ? 'hands-contract' : meshApplications ? 'mesh-applications' : meshes ? 'meshes-contract' : hitApplications ? 'hit-test-applications' : hitTests ? 'hit-test-contract' : applications ? 'planes-applications' : planes ? 'planes-contract' : poses ? 'pose-view' : transforms ? 'rigid-transform' : 'reference-space';
const cases = haptics ? hapticCases : hands ? handCases : meshes ? meshCases : hitTests ? hitTestCases : planes ? planeCases : poses ? poseViewCases : transforms ? rigidTransformCases : referenceSpaceCases;
assert(['chromium', 'firefox'].includes(browser), 'Select chromium or firefox');
const {origin, server, provenance} = await serveFirefoxFixtures();
const report: any = {issue: haptics ? 63 : hands ? 61 : meshes || meshApplications ? 55 : hitTests || hitApplications ? 53 : planes ? 57 : applications ? 51 : poses ? 49 : transforms ? 47 : 41, browser, status: 'running', startedAt: new Date().toISOString(), results: [], failures: [], skips: [], instrumentation: applications ? [
  ...(hitApplications ? ['Unchanged pinned hit-test applications and dependencies; API and scene observation retains original calls/results/exceptions. Actual panel buttons and phone screen pointer events exercise selection.'] : ['Unchanged pinned applications and their dependencies; only Sample existing overlay checkbox disabled.']),
  'Three.js observe events installed before scripts; original scene.onBeforeRender called with original arguments. Chromium panel bootstrap paused once to install observer, then resumed before running scenarios.',
  ...(hitApplications ? ['XR request/frame/hit-result pose and original scene-node observation preserves calls, return values and exceptions; actual presentation pixels and backend cleanup counters. Additional observer-owned Android transient subscriptions exercise matching/unmatched profiles and pointer movement; application requests remain unchanged.'] : ['XR request/frame/pose/createAnchor observation preserves arguments, return values and exceptions; inspect application scene geometry, actual presentation canvas, retained plane spaces and cleanup counters.']),
  'Genuine panel TransformControls changes viewer/phone poses; real Quest panel button clicks and desktop right-click on the rendered Android phone dispatch selection. No application geometry or logic replaced.',
] : hitTests ? ['Unchanged pinned WPT XRRay constructor/matrix in real injected frames. Genuine request/frame operations across separately injected same-origin realms. Private room, source, matrix-provider and backend collection inspection is restricted to contract cases; unavailable provider restored synchronously. Real RAF, WebGL and extension panel configuration.'] : planes ? [
  'Genuine separately injected parent and populated child AR sessions and borrowed plane/set/frame operations; real RAF and extension panel configuration.',
  'Attempt shared registry registration, replacement, deletion, record, geometry and membership mutation, plus reflective allocation. Independent backend tracker and constructor superclass probes; no native isolation claim against arbitrary monkey-patching.',
  'API fixture temporarily moves/scales the actual room, removes/restores its room pointer, and makes one plane native provider unavailable; restored in cleanup. These controls are absent from application scenarios.',
  'WPT assertions adapted from pinned e185958; see docs/webxr-planes.md for fake-device setup differences.',
] : poses ? ['Genuine separately injected iframe and popup constructors, getters and borrowed operations; real inline animation frames in all three realms.', 'Inspect _device, _session, callbacks.size and _presentationCanvas for ownership, calibration/presentation, cleanup and controlled input-button events.', 'Construct explicit unavailable/estimated XRSpace providers; mark _emulatedPosition only for the estimated-provider case. Temporarily remove/restore one gamepad slot synchronously for existing joint tracking loss; toggle/restore one existing input slot for source retirement/reacquisition. Await real AR room readiness. Firefox WebDriver activates the actual main/popup windows for realm inline frames, without modifying visibility. No GL, timers or animation callbacks replaced.'] : transforms ? ['Real injected iframe/popup realms; application-visible matrix transfers, pose queries and WebGL triangle pixels.', 'Inspect _session ownership, callbacks.size and the real layer _presentationCanvas for presented pixels/captures; no adapter, GL or timer replacements.'] : [
  'Inspect session pendingReferenceRequests sizes for release; access _device/_id only for targeted races.',
  'Temporarily replace adapter transform method with controlled Promises; restore in finally.',
  'Wrap the temporary package bootstrap to observe the timer captured during installation. Replay cancelled callbacks after shutdown.',
  'Proxy transform matrix counts numeric allocation reads; count timer calls from late adapter continuations.',
  'Call real device endSession; inline additionally emits its presentation-end notification because it has no presentation.',
]};
if (haptics) report.instrumentation = ['Actual unpacked/packaged extension and genuine WebXR DevTools panel, application actuator calls, real WebGL, RAF and timers.', 'Controlled backend source activation and session visibility for deterministic retirement/visibility checks; native child removal for pagehide. Separate deterministic clock tests replay stale callbacks.', 'Cross-realm calls use separately injected live documents; no public registration hook or hardware vibration. Panel text, computed background and independent left/right states observed before acknowledgement.'];
if (hands) report.instrumentation = ['Genuine extension and panel; separately injected populated parent/child Quest sessions and borrowed collection, iterator, joint and frame bindings in both directions.', 'Controlled existing backend translation, rotation, trigger, whole-hand slot loss and source activation; restored in finally; no production testing API. Real RAF and input-event frames. Shared registry readers, constructor/superclass/reflective allocation and buffer mutations probed. Verified uninjected about:blank child publishes a fake session getter and copied registry predicates; attached/removed attempts record synchronous errors, predicate/getter calls and registered joints without replacing genuine bindings. Caller-owned source records/collections cannot allocate through a public tracker. Owned child bindings restored and frames removed in finally.'];
if (meshes || meshApplications) report.instrumentation = [
  'Actual unpacked extension, real DevTools panel and genuine separately injected same-origin realms. No synthetic XR adapter, GL or frame clock.',
  ...(meshApplications ? ['Unchanged pinned Sample and dependency bytes; only existing DOM overlay checkbox disabled. Three.js observe events and original request/frame/pose calls retain results and exceptions.', 'Controlled virtual backend: room translation/rotation, 10% shape scale, removal/restoration. Independent source-buffer reconstruction and observation of original Sample scene geometry, geometry identity/disposal and presentation pixels. Application logic and results unchanged.', 'Genuine panel TransformControls move viewer/phone. Presentation textures and full browser captures retained.'] : ['Temporary room translation/rotation/scale/removal and unavailable native provider restored in cleanup. A temporary triangle rendered with the extension renderer compares WebGL pixels, mesh hits, depth and source raycasting before and after unversioned position and index edits. Frozen registry readers inspected for mutation resistance.']),
];
const filename = `test-results/${selection}-${browser}.json`;
await mkdir('test-results', {recursive: true});
async function saveRendering(result: any, device: string) {
  for (const render of result.rendering ?? []) {
    const file = `test-results/${selection}-${browser}-${device.startsWith('Meta') ? 'quest' : 'android'}-${result.mode}-${render.label}.png`;
    await writeFile(file, Buffer.from(render.png.replace(/^data:image\/png;base64,/, ''), 'base64'));
    delete render.png; render.capture = file;
  }
}
const panelObservations: any[] = []; report.panelObservations = panelObservations;
async function observeHaptics(evaluate: (script: string) => Promise<any>, panel: (script: string) => Promise<any>, capture?: (label: string) => Promise<void>, action?: (stage: string) => Promise<void>) {
  if (!haptics) return;
  const stage = await evaluate('return {name:window.hapticPanelStage,ack:window.hapticPanelAck,side:window.hapticPanelSide}');
  if (!stage.name || stage.name === stage.ack) return;
  const expected = ['right','frames','tab-routing','session-end','settings'].includes(stage.name) ? 'playing' : stage.name.startsWith('idle') || ['frame-removed','all-idle'].includes(stage.name) ? 'idle' : stage.name;
  const observation = await panel(`document.getElementById("inspector").open=true;const e=document.getElementById('${stage.side}ControllerHaptics');return {state:e.dataset.state,text:e.textContent,background:getComputedStyle(e).backgroundColor,other:document.getElementById('${stage.side === 'left' ? 'right' : 'left'}ControllerHaptics').dataset.state};`);
  if (observation.state !== expected) return;
  if (expected !== 'idle') {
    assert(observation.text.includes(stage.side === 'left' ? 'strong 0.80 / weak 0.40' : 'strong 0.25 / weak 1.00'));
    assert.notEqual(observation.background, 'rgba(0, 0, 0, 0)');
    assert.equal(observation.other, stage.name === 'frames' ? 'playing' : 'idle');
  }
  panelObservations.push({stage:stage.name,...observation});
  if (stage.name === 'delayed' || stage.name === 'playing') {
    // The application keeps the same effect running throughout discovery and
    // inspection. Its next phase (preemption or completion) must still arrive.
    await panel('document.body.dataset.reloading="true"; location.reload();');
    const recovered = () => panel(`return !document.body?.dataset.reloading &&
      document.getElementById('leftControllerHaptics')?.textContent`);
    await eventually(recovered, text => text === observation.text, 'rediscover ' + stage.name + ' effect', 4000);
    await panel(`document.getElementById('inspector').open=true;
      document.getElementById('leftControllerHaptics').textContent='';
      document.getElementById('inspect').click();`);
    await eventually(recovered, text => text === observation.text, 'inspect ' + stage.name + ' effect', 4000);
  }
  if (capture && ['playing','right','frames'].includes(stage.name)) await capture(stage.side + '-' + stage.name);
  if (stage.name === 'frame-removed') assert.equal(observation.other, 'playing');
  if (['tab-routing','settings'].includes(stage.name)) {
    await action!(stage.name);
    if (stage.name === 'settings') await eventually(() => panel(`return document.getElementById('${stage.side}ControllerHaptics').dataset.state`), value => value === 'idle', 'lifecycle clears actual haptics panel');
    else assert(!(await panel(`return document.getElementById('${stage.side}ControllerHaptics').textContent`)).includes('0.99'), 'another tab cannot spoof this panel');
  }
  await evaluate(`window.hapticPanelAck=${JSON.stringify(stage.name)};return true`);
}
// The runtime binds the session realm's timer at document_start, before page
// scripts can observe it. Wrap only the test copy's synchronous bootstrap.
// The original timer still schedules every task and returns its actual handle.
async function observeReferenceTimers(root: string, destination: string) {
  for (const entry of ['manifest.json', 'dist', 'polyfill', 'src', 'assets', 'icons', 'licenses']) {
    await cp(path.join(root, entry), path.join(destination, entry), {recursive: true});
  }
  const bootstrap = path.join(destination, 'dist/extension/main-world.js');
  const script = await readFile(bootstrap, 'utf8');
  await writeFile(bootstrap, `{
    const timer = window.setTimeout;
    window.setTimeout = function(...args) {
      window.observeReferenceTimer?.(...args);
      return Reflect.apply(timer, this, args);
    };
    try {
      ${script}
    } finally {
      window.setTimeout = timer;
    }
  }`);
}

let timerFixture: string | undefined;
let close: (() => Promise<void>) | undefined;
try {
  let extensionRoot = browser === 'firefox' ? 'build/firefox' : process.cwd();
  if (selection === 'reference-space') {
    timerFixture = await mkdtemp(path.join(tmpdir(), 'webxr-reference-timers-'));
    await observeReferenceTimers(extensionRoot, timerFixture);
    extensionRoot = timerFixture;
  }
  const scenarios = [
    ['Meta Quest 3', 'immersive-vr', 'immersive-vr'],
    ['Meta Quest 3', 'immersive-ar', 'immersive-ar'],
    ['Generic Android Phone (ARCore)', 'immersive-ar', 'immersive-ar'],
    ['Meta Quest 3', 'immersive-vr', 'inline'],
    ['Generic Android Phone (ARCore)', 'immersive-ar', 'inline'],
  ] as const;
  // tsx preserves function names with __name; supply only that identity helper.
  const expression = `const __name=value=>value;window.referenceSpaceOutcome={state:'running'};
    (${cases.toString()})(arguments[0]).then(value=>{window.referenceSpaceOutcome={state:'passed',value}},error=>{window.referenceSpaceOutcome={state:'failed',failure:String(error),stack:error.stack}});return true;`;
  if (browser === 'firefox') {
    const firefox = await launchFirefox(extensionRoot); close = () => firefox.close();
    report.versions = firefox.versions;
    if (applications) await firefox.bidi('script.addPreloadScript', {functionDeclaration: await readFile('tests/firefox-scenes.js','utf8')});
    await firefox.navigate(origin + '/csp'); await firefox.openPanel();
    if (applications) report.results=await runApplications({
      browser,origin,navigate:url=>firefox.navigate(url),configure:device=>configure(firefox,device,'immersive-ar'),
      evaluate:(script,args)=>firefox.evaluate(script,args),panel:(script,args)=>firefox.panel(script,args),
      clickEntry:async()=>{const button=await firefox.evaluate<Record<string,string>>(`return [...document.querySelectorAll('button')].find(b=>/START|ENTER/.test(b.textContent)&&!b.disabled)`);await firefox.request('POST',`/element/${button['element-6066-11e4-a52e-4f735466cecf']}/click`,{});},
      screenshot:async()=>Buffer.from(await firefox.request<string>('GET','/screenshot'),'base64'),
      phoneSelect:(point,moveTo,button='right')=>firefox.request('POST','/actions',{actions:[{type:'pointer',id:'mouse',parameters:{pointerType:'mouse'},actions:[{type:'pointerMove',duration:100,origin:'viewport',...point},{type:'pointerDown',button:button==='left'?0:2},{type:'pause',duration:button==='left'?50:200},...(moveTo?[{type:'pointerMove',duration:200,origin:'viewport',...moveTo},{type:'pause',duration:200}]:[]),{type:'pointerUp',button:button==='left'?0:2}]}]}),
    });
    else for (const [device, selected, mode] of scenarios) {
      console.log('scenario', browser, device, mode);
      await configure(firefox, device, selected); await firefox.navigate(origin + (hands ? '/hands-isolated' : '/csp'));
      const start = firefox.logs.length;
      const mainHandle = poses ? await firefox.request<string>('GET', '/window') : '';
      await activate(firefox, expression, [mode]);
      const outcome = await eventually(async () => {
        // Firefox may ignore script window.focus(). Activate the actual top-level
        // window needed by this realm's inline RAF, preserving visibility policy.
        if (poses) await firefox.request('POST', '/window', {handle: mainHandle});
        if (await firefox.evaluate(`return !!document.querySelector('#reference-space-session')`)) {
          const element = await firefox.request<Record<string,string>>('POST', '/element', {using:'css selector', value:'#reference-space-session'});
          await firefox.request('POST', `/element/${element['element-6066-11e4-a52e-4f735466cecf']}/click`, {});
        }
        await observeHaptics(script => firefox.evaluate(script), script => firefox.panel(script), async label => {
          await firefox.panel(`document.getElementById(arguments[0]+'ControllerHaptics').scrollIntoView({block:'center'});`,[label.startsWith('left') ? 'left' : 'right']);
          const data = await firefox.chrome<string>(`const t=Services.wm.getMostRecentWindow('navigator:browser').webxrTestToolbox;const d=t.getAdditionalTools().find(d=>d.label==='WebXR');const b=t.doc.getElementById('toolbox-panel-iframe-'+d.id).contentDocument.querySelector('browser');const bitmap=await b.browsingContext.currentWindowGlobal.drawSnapshot(null,1,'white');const c=t.doc.createElementNS('http://www.w3.org/1999/xhtml','canvas');c.width=bitmap.width;c.height=bitmap.height;c.getContext('2d').drawImage(bitmap,0,0);bitmap.close();return c.toDataURL('image/png').split(',')[1];`);
          await writeFile(`test-results/haptics-${browser}-${mode}-${label}.png`,Buffer.from(data,'base64'));
        }, async stage => {
          if (stage === 'tab-routing') {
            const inspected = await firefox.request<string>('GET','/window');
            const other = await firefox.request<{handle:string}>('POST','/window/new',{type:'tab'});
            await firefox.request('POST','/window',{handle:other.handle}); await firefox.navigate(origin+'/csp');
            await firefox.evaluate(`window.dispatchEvent(new CustomEvent('device-haptics',{detail:{objectName:'leftController',sessionId:999,sourceId:999,state:'playing',duration:5000,startDelay:0,strongMagnitude:0.99,weakMagnitude:0.99,tabId:1}}));`);
            await firefox.request('DELETE','/window'); await firefox.request('POST','/window',{handle:inspected});
          } else {
            await configure(firefox,device,selected === 'immersive-vr' ? 'immersive-ar' : 'immersive-vr');
            await configure(firefox,device,selected);
          }
        });
        const value = await firefox.evaluate<any>('return {...window.referenceSpaceOutcome,progress:window.rigidTransformProgress,visibility:document.visibilityState,realm:window.poseViewRealm}');
        if (poses && value.state === 'running' && value.realm === 'popup') {
          const handles = await firefox.request<string[]>('GET', '/window/handles');
          const popupHandle = handles.find(handle => handle !== mainHandle);
          if (popupHandle) await firefox.request('POST', '/window', {handle: popupHandle});
        }
        return value;
      }, value => value?.state !== 'running', 'focused reference-space outcome', 60000);
      assert.equal(outcome.state, 'passed', outcome.failure + '\n' + outcome.stack);
      const result = outcome.value;
      await saveRendering(result, device);
      const errors = firefox.logs.slice(start).filter(log => log.level === 'error');
      assert.deepEqual(errors, [], 'no application runtime errors');
      report.results.push({device, selected, ...result as object, errors});
      await writeFile(filename, JSON.stringify(report, null, 2));
    }
    if (haptics) {
      await configure(firefox,'Meta Quest 3','immersive-vr'); await firefox.navigate(origin+'/csp');
      await activate(firefox, `const s=await navigator.xr.requestSession('immersive-vr');window.hapticUnloadSession=s;const g=document.createElement('canvas').getContext('webgl2');await g.makeXRCompatible();s.updateRenderState({baseLayer:new XRWebGLLayer(s,g)});await new Promise(resolve=>s.requestAnimationFrame(resolve));window.hapticUnloadGamepad=s.inputSources[0].gamepad;window.hapticUnloadResult='pending';void window.hapticUnloadGamepad.vibrationActuator.playEffect('dual-rumble',{duration:5000,strongMagnitude:1}).then(result=>{window.hapticUnloadResult=result;});return true;`);
      await firefox.uninstall();
      await eventually(() => firefox.evaluate('return window.hapticUnloadResult'),value=>value==='preempted','extension unload settles haptic output',7000);
      assert.equal(await firefox.evaluate('return window.hapticUnloadGamepad.connected'),false);
      report.hapticUnload = {result:'preempted', disconnected:true};
    }
    report.browserFetches=firefox.network;report.runtimeErrors=firefox.logs.filter(log=>log.level==='error');
    if(applications)assert.deepEqual(report.runtimeErrors,[],'no application runtime errors');
    await close(); close = undefined;
    report.cleanup = firefox.cleanup;
    assert(Object.values(firefox.cleanup).every(Boolean), 'Firefox owned resources cleaned up');
  } else {
    const profile = await mkdtemp(path.join(tmpdir(), 'webxr-reference-space-'));
    const context = await chromium.launchPersistentContext(profile, {
      ...(process.env.WEBXR_CHROMIUM_EXECUTABLE ? {executablePath: process.env.WEBXR_CHROMIUM_EXECUTABLE} : {channel: 'chromium'}),
      headless: false, ignoreDefaultArgs: ['--disable-extensions'],
      args: [`--disable-extensions-except=${extensionRoot}`, `--load-extension=${extensionRoot}`, '--auto-open-devtools-for-tabs', '--enable-unsafe-swiftshader'],
    }).catch(async error => { await rm(profile, {recursive: true, force: true}); throw error; });
    const targets: Awaited<ReturnType<typeof attachTarget>>[] = [];
    close = async () => { for (const target of targets) await target.detach().catch(() => {}); await context.close(); await rm(profile, {recursive: true, force: true}); };
    const executable = process.env.WEBXR_CHROMIUM_EXECUTABLE ?? chromium.executablePath();
    report.versions = {browser: context.browser()!.version(), node: process.version, playwright: JSON.parse(await readFile('node_modules/playwright/package.json', 'utf8')).version,
      executableSHA256: createHash('sha256').update(await readFile(executable)).digest('hex')};
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    assert(worker.url().endsWith('/dist/extension/background.js'));
    const page = await context.newPage();
    if(applications)await page.addInitScript((await readFile('tests/firefox-scenes.js','utf8'))+';observeScenes();');
    await page.goto(origin + '/csp');
    const errors: string[] = []; report.runtimeErrors=errors; page.on('pageerror', error => errors.push(error.message));
    const cdp = await context.newCDPSession(page);
    const info = await eventually(async () => (await getTargets(cdp)).find(t => t.url.startsWith('devtools://') && t.title.includes(new URL(origin).host)), Boolean, 'real Chromium DevTools target');
    const devtools = await attachTarget(cdp, info!.targetId); targets.push(devtools);
    await eventually(() => devtools.evaluate(async () => {
      const url = './ui/legacy/legacy.js';
      const ui = await import(url);
      const inspector = ui.InspectorView.InspectorView.instance();
      const id = inspector.tabbedPane.tabIds().find((id: string) => id.endsWith('WebXR'));
      if (!id) return false;
      await inspector.showPanel(id); return true;
    }), Boolean, 'registered WebXR tool');
    const panelInfo = await eventually(async () => (await getTargets(cdp)).find(t => t.url.endsWith('/src/app/panel.html')), Boolean, 'actual panel target');
    const panel = await attachTarget(cdp, panelInfo!.targetId); targets.push(panel);
    await eventually(() => panel.evaluate(() => !!document.querySelector('#rightControllerPosition')?.textContent), Boolean, 'panel controls and model readiness');
    if(applications) {
      const observed=await readFile('tests/firefox-scenes.js','utf8');
      await panel.command('Debugger.enable',{});
      const extensionOrigin=worker.url().slice(0,worker.url().indexOf('/','chrome-extension://'.length));
      const {breakpointId}=await panel.command<{breakpointId:string}>('Debugger.setBreakpointByUrl',{url:extensionOrigin+'/dist/app/panel.js',lineNumber:0});
      const paused=panel.nextEvent<{callFrames:{callFrameId:string}[]}>('Debugger.paused');
      await panel.evaluate(()=>location.reload());const pause=await paused;
      await panel.command('Debugger.evaluateOnCallFrame',{callFrameId:pause.callFrames[0].callFrameId,expression:observed+';observeScenes();'});
      await panel.command('Debugger.removeBreakpoint',{breakpointId});await panel.command('Debugger.resume',{});await panel.command('Debugger.disable',{});
      await eventually(()=>panel.evaluate(()=>!!(window as any).firefoxScenes?.length && !!document.querySelector('#rightControllerPosition')?.textContent),Boolean,'observed real panel/assets');
      report.results=await runApplications({
        browser,origin,navigate:async url=>{await page.goto(url);await page.bringToFront();},
        configure:async device=>{
          await panel.evaluate(device=>{const d=document.querySelector('#deviceSelect') as HTMLSelectElement;d.value=device;d.dispatchEvent(new Event('change'));const m=document.querySelector('#questModeSelect') as HTMLSelectElement;m.value='immersive-ar';m.dispatchEvent(new Event('change'));},device);
          await eventually(()=>worker.evaluate(async()=>JSON.parse((await chrome.storage.local.get('webxr-extension'))['webxr-extension'] as string || '{}')),v=>v.deviceKey===device && v.questMode==='immersive-ar','saved real panel configuration');
        },
        evaluate:(script,args=[])=>page.evaluate(`(function(){${script}}).apply(null,${JSON.stringify(args)})`),
        panel:async(script,args=[])=>{const r=await panel.command<any>('Runtime.evaluate',{expression:`(function(){${script}}).apply(null,${JSON.stringify(args)})`,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw new Error(JSON.stringify(r.exceptionDetails));return r.result.value;},
        clickEntry:async()=>{await page.getByRole('button',{name:/START AR|ENTER AR/}).click();},
        screenshot:()=>page.screenshot(),phoneSelect:async(point,moveTo,button='right')=>{await page.mouse.move(point.x,point.y);await page.mouse.down({button});await page.waitForTimeout(button==='left'?50:200);if(moveTo){await page.mouse.move(moveTo.x,moveTo.y,{steps:8});await page.waitForTimeout(200);}await page.mouse.up({button});},
      });
      assert.deepEqual(errors,[],'no application runtime errors');
    } else for (const [device, selected, mode] of scenarios) {
      console.log('scenario', browser, device, mode);
      await panel.evaluate(({device, selected}) => {
        const d = document.querySelector('#deviceSelect') as HTMLSelectElement; d.value = device; d.dispatchEvent(new Event('change'));
        const m = document.querySelector('#questModeSelect') as HTMLSelectElement; m.value = selected; m.dispatchEvent(new Event('change'));
      }, {device, selected});
      await eventually(() => worker.evaluate(async () => JSON.parse((await chrome.storage.local.get('webxr-extension'))['webxr-extension'] as string || '{"deviceKey":"Meta Quest 3","questMode":"immersive-vr"}')), value => value.deviceKey === device && value.questMode === selected, 'saved panel configuration');
      await page.goto(origin + (hands ? '/hands-isolated' : '/csp')); await page.bringToFront(); await page.mouse.click(10,10);
      await page.evaluate(`(function(){${expression}})(${JSON.stringify(mode)})`);
      const outcome = await eventually(async () => {
        if (await page.locator('#reference-space-session').count()) await page.locator('#reference-space-session').click();
        await observeHaptics(script => page.evaluate(`(function(){${script}})()`), async script => {
          const result = await panel.command<any>('Runtime.evaluate', {expression:`(function(){${script}})()`,returnByValue:true}); return result.result.value;
        }, async label => {
          const shot = await devtools.command<{data:string}>('Page.captureScreenshot', {format:'png'});
          await writeFile(`test-results/haptics-${browser}-${mode}-${label}.png`, Buffer.from(shot.data,'base64'));
        }, async stage => {
          if (stage === 'tab-routing') {
            const other = await context.newPage(); await other.goto(origin+'/csp');
            await other.bringToFront();
            await other.evaluate(() => window.dispatchEvent(new CustomEvent('device-haptics',{detail:{objectName:'leftController',sessionId:999,sourceId:999,state:'playing',duration:5000,startDelay:0,strongMagnitude:0.99,weakMagnitude:0.99,tabId:1}})));
            await other.close(); await page.bringToFront();
          } else {
            for (const value of [selected === 'immersive-vr' ? 'immersive-ar' : 'immersive-vr', selected]) {
              await panel.evaluate(value => {const m=document.querySelector('#questModeSelect') as HTMLSelectElement;m.value=value;m.dispatchEvent(new Event('change'));},value);
              // The first preference edit may still be reading shared storage.
              await eventually(() => worker.evaluate(async () => {
                const saved = (await chrome.storage.local.get('webxr-extension'))['webxr-extension'];
                return saved === undefined ? undefined : JSON.parse(saved as string).questMode;
              }), mode => mode === value, 'saved mode change');
            }
          }
        });
        return page.evaluate(() => ({...(window as any).referenceSpaceOutcome, progress:(window as any).rigidTransformProgress, visibility:document.visibilityState}));
      }, value => value?.state !== 'running', 'focused reference-space outcome', 60000);
      assert.equal(outcome.state, 'passed', outcome.failure + '\n' + outcome.stack);
      const result = outcome.value;
      await saveRendering(result, device);
      assert.deepEqual(errors, [], 'no application runtime errors');
      report.results.push({device, selected, ...result, errors: [...errors]});
      await writeFile(filename, JSON.stringify(report, null, 2));
    }
    await close(); close = undefined; report.cleanup = {contextClosed: true, profileRemoved: true};
  }
  report.status = 'passed';
} catch (error) { report.status = 'failed'; report.failures.push(String(error)); throw error; }
finally {
  await close?.(); server.close();
  if (timerFixture) await rm(timerFixture, {recursive: true, force: true});
  report.completedAt = new Date().toISOString();
  report.servedSources=[...provenance.values()];
  report.provenance = {};
  for (const file of ['tests/haptics.ts', 'tests/haptics-clock.ts', 'src/polyfill/api/haptics.ts', 'src/app/panel.ts', 'src/types/contracts.ts', 'src/polyfill/api/hand-allocation.ts', 'tests/hands.ts', 'src/polyfill/api/bulk-input.ts', 'src/polyfill/api/session-init.ts', 'src/polyfill/api/runtime.ts', 'src/polyfill/api/interface-brand.ts', 'src/polyfill/api/hit-test-allocation.ts', 'src/polyfill/api/geometry.ts', 'src/polyfill/math/transforms.ts', 'src/polyfill/math/views.ts', 'src/polyfill/api/XRRay.ts', 'src/polyfill/api/XRHitTestResult.ts', 'src/polyfill/api/layers.ts', 'src/polyfill/CustomWebXRPolyfill.ts', 'tests/firefox-upstream.ts', 'src/polyfill/DOMOverlay.ts', 'src/polyfill/EmulatedXRDevice.ts', 'package-lock.json', 'package.json', 'src/polyfill/api/layer-allocation.ts', 'tests/environment.ts', 'tests/rigid-transform.ts', 'tests/reference-space.ts', 'tests/pose-view.ts', 'src/polyfill/api/environment.ts', 'src/polyfill/api/plane-regions.ts', 'src/polyfill/api/plane-allocation.ts', 'tests/meshes.ts', 'tests/mesh-applications.ts', 'src/polyfill/api/mesh-allocation.ts', 'src/polyfill/api/room-surfaces.ts', 'src/polyfill/VirtualRoom.ts', 'tests/room-frame.ts', 'tests/planes.ts', 'tests/plane-applications.ts', 'tests/hit-test.ts', 'tests/hit-test-applications.ts', 'tests/hit-test-sample-observer.js', 'src/polyfill/api/hit-test-options.ts', 'src/polyfill/api/hit-test-geometry.ts', 'src/polyfill/api/XRHitTestSource.ts', 'src/polyfill/api/XRTransientInputHitTestSource.ts', 'src/polyfill/api/XRTransientInputHitTestResult.ts', 'src/polyfill/ARScene.ts', 'src/polyfill/api/sensing.ts', 'tests/reference-space-browser.ts', 'polyfill/webxr-polyfill.js', 'build/firefox/polyfill/webxr-polyfill.js']) {
    report.provenance[file] = createHash('sha256').update(await readFile(file)).digest('hex');
  }
  await writeFile(filename, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({status: report.status, browser, scenarios: report.results.length, assertions: report.results.reduce((n: number, r: any) => n+(r.assertions??0), 0), failures: report.failures}));
}
