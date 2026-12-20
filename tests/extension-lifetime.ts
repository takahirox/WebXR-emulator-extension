import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {serveFirefoxFixtures} from './firefox-upstream';

// Focused Chromium regression for the shared MAIN/ISOLATED lifetime bridge.
const {origin,server} = await serveFirefoxFixtures();
try {
  for(const [deviceKey,questMode] of [['Meta Quest 3','immersive-vr'],['Meta Quest 3','immersive-ar'],['Generic Android Phone (ARCore)','immersive-ar']]) {
    const profile=await mkdtemp(path.join(tmpdir(),'webxr-lifetime-'));
    const context=await chromium.launchPersistentContext(profile,{
      ...(process.env.WEBXR_CHROMIUM_EXECUTABLE?{executablePath:process.env.WEBXR_CHROMIUM_EXECUTABLE}:{channel:'chromium'}),
      headless:false,ignoreDefaultArgs:['--disable-extensions'],args:[`--disable-extensions-except=${process.cwd()}`,`--load-extension=${process.cwd()}`,'--enable-unsafe-swiftshader'],
    });
    try {
      const worker=context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
      const extensionURL=new URL(worker.url());const extensionOrigin=extensionURL.protocol+'//'+extensionURL.host;
      await worker.evaluate(async config=>chrome.storage.local.set({'webxr-extension':JSON.stringify(config)}),{deviceKey,questMode,stereoEffect:true,domOverlayPreview:false});
      const page=await context.newPage();await page.goto(origin+'/csp');
      await page.evaluate(() => {
        const w=window as any, original=w.navigator.xr.requestSession;
        w.navigator.xr.requestSession=function(...args:unknown[]) {return (Reflect.apply(original,this,args) as Promise<any>).then((s:any)=>{w.lifetimeSession=s;return s;});};
      });
      const pageErrors: string[] = [];
      page.on('pageerror', error => pageErrors.push(error.message));
      await page.evaluate(() => {
        const w = window as any;
        window.addEventListener('device-session-state', event => {
          w.projection = event.detail.state;
          if (w.projection.mode) w.firstProjection ??= w.projection;
        });
      });
      if (questMode === 'immersive-vr') {
        await page.evaluate(async () => {
          const w = window as any;
          const first = await w.navigator.xr.requestSession('immersive-vr');
          // A legacy edit is the shared startup pose, even after a scoped reset.
          window.dispatchEvent(new CustomEvent('webxr-pose', {detail: {
            position: [-0.25, 1.6, 0], quaternion: [0, 0, 0, 1]
          }}));
          const sessionId = w.projection.sessionId;
          window.dispatchEvent(new CustomEvent('webxr-session-command', {detail: {
            sessionId, command: {kind: 'reset', target: 'device'}
          }}));
          window.dispatchEvent(new CustomEvent('webxr-session-command', {detail: {
            sessionId, command: {kind: 'pose', target: 'device',
              pose: {position: [0.125, 1.6, 0], quaternion: [0, 1, 0, 0]}}
          }}));
          w.moved = w.projection;
          await first.end();
        });
        assert.equal(await page.evaluate(() => (window as any).moved.device.position[0]), 0.125);
      }
      if (deviceKey !== 'Meta Quest 3') {
        // tsx helper for named functions in serialized Playwright callbacks.
        await page.evaluate('globalThis.__name = value => value');
        // Hold the real packaged response across end and immediate re-entry.
        await page.evaluate(async () => {
          const w = window as any;
          const intercepted = new Promise<void>(resolve => {
            window.addEventListener('webxr-virtual-room-response', event => {
              event.stopImmediatePropagation();
              w.lateRoom = event.detail;
              resolve();
            }, {capture: true, once: true});
          });
          const first = await w.navigator.xr.requestSession('immersive-ar');
          w.oldId = w.projection.sessionId;
          for (const target of ['device', 'observer'] as const) {
            window.dispatchEvent(new CustomEvent('webxr-session-command', {detail: {
              sessionId: w.oldId, command: {kind: 'pose', target,
                pose: {position: [target === 'device' ? 0.125 : -0.125, 1.6, 0], quaternion: [0, 1, 0, 0]}}
            }}));
          }
          w.moved = w.projection;
          await intercepted; // Exit now aborts any unfinished extension fetch.
          await first.end();
          // GLTFLoader can parse a mesh primitive with no vertices.
          const json = new TextEncoder().encode(JSON.stringify({
            asset: {version: '2.0'}, scene: 0, scenes: [{nodes: [0]}],
            nodes: [{mesh: 0}], meshes: [{primitives: [{attributes: {}}]}]
          }));
          const emptyRoom = new ArrayBuffer(20 + Math.ceil(json.length / 4) * 4);
          new Uint32Array(emptyRoom, 0, 5).set([0x46546c67, 2, emptyRoom.byteLength, emptyRoom.byteLength - 20, 0x4e4f534a]);
          new Uint8Array(emptyRoom, 20).fill(0x20).set(json);
          // Replay synchronously during the next request, before the genuine
          // response can resolve. Observe the buffer passed to the loader.
          window.addEventListener('webxr-virtual-room-request', event => {
            window.dispatchEvent(new CustomEvent('webxr-virtual-room-response', {detail: w.lateRoom}));
            // A matching session ID does not make an object or a corrupt GLB
            // valid. Neither may consume the request for the packaged room.
            const corrupt = w.lateRoom.buffer.slice(0);
            new Uint8Array(corrupt)[20] = 0; // First byte of the JSON chunk.
            const respond = (buffer: unknown) => {
              window.dispatchEvent(new CustomEvent('webxr-virtual-room-response', {
                detail: {sessionId: event.detail.sessionId, buffer}
              }));
            };
            respond({byteLength: 1});
            respond(new ArrayBuffer(1));
            respond(corrupt);
            respond(emptyRoom);
            // Race another bad reply against the genuine asynchronous parse.
            window.addEventListener('webxr-virtual-room-response', () => respond(corrupt), {once: true});
          }, {once: true});
          const room = first._device.room;
          const load = room.load;
          w.lateLoads = 0;
          room.load = function(buffer: ArrayBuffer, ...args: unknown[]) {
            if (buffer === w.lateRoom?.buffer) w.lateLoads++;
            const result = load.call(this, buffer, ...args);
            if (buffer === emptyRoom) w.emptyRoomResult = result;
            return result;
          };
        });
        await page.waitForFunction(() => (window as any).lateRoom);
        assert.deepEqual(await page.evaluate(() => {
          const {device, observer} = (window as any).moved;
          return [device.position[0], observer.position[0]];
        }), [0.125, -0.125]);
        assert.equal(await page.evaluate(() => (window as any).projection.mode), null);
      }
      await page.evaluate(() => { (window as any).firstProjection = null; });
      await page.mouse.click(10,10);
      await page.evaluate(mode=>(window as any).smoke.start(mode),questMode);
      const initial = await page.evaluate(() => (window as any).firstProjection);
      const startupX = questMode === 'immersive-vr' ? -0.25 : 0;
      assert.equal(initial.device.position[0], startupX, 'first status uses the shared pose without panel correction');
      assert.deepEqual(initial.device.quaternion, [0, 0, 0, 1]);
      if (initial.handheld) {
        assert.equal(initial.observer.position[0], 0);
        assert.deepEqual(initial.observer.quaternion, [0, 0, 0, 1]);
      }
      await page.waitForFunction(() => (window as any).smoke.state.frames > 0);
      assert.equal(await page.evaluate(() => (window as any).smoke.state.viewerPosition[0]), startupX);
      if (deviceKey !== 'Meta Quest 3') {
        const result = await page.evaluate(() => {
          const w = window as any;
          const id = w.projection.sessionId;
          const send = (command: unknown, sessionId = id) =>
            window.dispatchEvent(new CustomEvent('webxr-session-command', {detail: {sessionId, command}}));
          send({kind: 'view', view: 'device'});
          send({kind: 'device-tool', tool: 'move'});
          send({kind: 'scene-tool', tool: 'rotate'});
          const pose = {position: [0.01, 1.6, -0.2], quaternion: [0, 0, 0, 1]};
          send({kind: 'pose', target: 'device', pose});
          const accepted = w.projection;
          send({kind: 'view', view: 'scene'}, w.oldId);
          send({kind: 'pose', target: 'device', pose: {...pose, position: [0, NaN, 0]}});
          send({kind: 'view', view: 'unknown'});
          send({kind: 'device-tool', tool: 'rotate'});
          send({kind: 'exit'});
          window.dispatchEvent(new CustomEvent('webxr-session-query'));
          const queried = w.projection;
          send({kind: 'reset', target: 'device'});
          return {accepted, queried, reset: w.projection.device.position, lateLoads: w.lateLoads, oldId: w.oldId};
        });
        assert.equal(result.lateLoads, 0);
        assert.notEqual(result.oldId, result.accepted.sessionId);
        assert.deepEqual(result.queried, result.accepted);
        assert.deepEqual([result.accepted.view, result.accepted.deviceTool, result.accepted.sceneTool], ['device', 'move', 'rotate']);
        assert.equal(result.accepted.device.position[0], 0.01);
        assert.equal(result.accepted.observer.position[0], 0);
        assert.deepEqual(result.reset, [0, 1.6, -0.2]);
        assert.equal(await page.evaluate(() => (window as any).emptyRoomResult), false,
          'a parseable mesh without geometry leaves the room request pending');
        await page.waitForFunction(() => (window as any).smoke.state.hits > 0);
        assert.deepEqual(pageErrors, [], 'malformed room responses do not throw');
        await page.evaluate(() => {
          const w = window as any;
          window.dispatchEvent(new CustomEvent('webxr-session-command', {detail: {
            sessionId: w.projection.sessionId, command: {kind: 'pose', target: 'observer',
              pose: {position: [0.125, 1.6, 0], quaternion: [0, 0, 0, 1]}}
          }}));
          w.legacyCameraEvents = 0;
          window.addEventListener('device-pose', () => w.legacyCameraEvents++);
        });
        const enterScene = () => page.evaluate(() => {
          window.dispatchEvent(new CustomEvent('webxr-session-command', {detail: {
            sessionId: (window as any).projection.sessionId, command: {kind: 'view', view: 'scene'}
          }}));
        });
        await enterScene();
        // Click the scene away from the phone without moving the observer.
        await page.locator('div > canvas').click({position: {x: 10, y: 10}});
        assert.equal(await page.evaluate(() => (window as any).projection.observer.position[0]), 0.125);
        const restartPhone = () => page.evaluate(async () => {
          const w = window as any;
          await w.smoke.stop();
          await w.smoke.start('immersive-ar');
        }).then(enterScene);
        await restartPhone();
        assert.equal(await page.evaluate(() => (window as any).projection.observer.position[0]), 0,
          'a stationary click cannot persist the observer pose');
        assert.equal(await page.evaluate(() => (window as any).legacyCameraEvents), 0);

        await page.evaluate(() => {
          const w = window as any;
          w.legacyPhoneEvents = 0;
          window.addEventListener('device-input-pose', event => {
            if (event.detail.objectName === 'leftController') w.legacyPhoneEvents++;
          });
          window.dispatchEvent(new CustomEvent('webxr-session-command', {detail: {
            sessionId: w.projection.sessionId, command: {kind: 'pose', target: 'device',
              pose: {position: [0.025, 1.6, -0.2], quaternion: [0, 0, 0, 1]}}
          }}));
        });
        const dragging = () => page.evaluate(() => (window as any).gizmo.dragging);
        const startDrag = async () => {
          await page.waitForFunction(() => (window as any).smoke.state.frames > 0);
          const point = await page.evaluate(() => {
            const w = window as any;
            const {scene, tablet, camera, renderer} = w.lifetimeSession._device.arScene;
            // Each session now owns and releases its controls.
            w.gizmo = scene.children.find((child: any) => child.controls?.object === tablet).controls;
            const p = tablet.position.clone().project(camera);
            const rect = renderer.domElement.getBoundingClientRect();
            return {x: rect.left + (1 + p.x) * rect.width / 2, y: rect.top + (1 - p.y) * rect.height / 2};
          });
          await page.mouse.move(point.x, point.y);
          await page.mouse.down();
          assert.equal(await dragging(), true, 'pressed the phone translation gizmo');
          return point;
        };
        const setTool = (tool: 'disabled' | 'translate') => page.evaluate(tool => {
          window.dispatchEvent(new CustomEvent('webxr-session-command', {detail: {
            sessionId: (window as any).projection.sessionId, command: {kind: 'scene-tool', tool}
          }}));
        }, tool);
        const phoneX = () => page.evaluate(() => (window as any).projection.device.position[0]);
        const checkNavigation = async () => {
          const rotation = () => page.evaluate(() => (window as any).projection.observer.quaternion);
          const before = await rotation();
          await page.mouse.down();
          await page.mouse.move(60, 40);
          await page.mouse.up();
          assert.notDeepEqual(await rotation(), before, 'observer navigation resumes after drag cancellation');
        };
        assert.equal(await phoneX(), 0.025);
        const point = await startDrag();
        await page.mouse.move(point.x, point.y);
        await page.mouse.up();
        await restartPhone();
        assert.equal(await phoneX(), 0, 'a zero-delta drag cannot persist the session phone pose');
        assert.equal(await page.evaluate(() => (window as any).legacyPhoneEvents), 0);

        await startDrag();
        await setTool('disabled');
        assert.equal(await dragging(), false, 'disabling the tool ends the drag before release');
        await page.mouse.up();
        await setTool('translate');
        await page.mouse.move(20, 20);
        assert.equal(await phoneX(), 0, 'hover after re-enabling cannot drag the phone');
        await checkNavigation();

        await startDrag();
        await page.evaluate(() => (window as any).smoke.stop());
        await page.mouse.up();
        await page.evaluate(() => (window as any).smoke.start('immersive-ar'));
        await enterScene();
        await page.mouse.move(20, 20);
        assert.equal(await dragging(), false, 'session end cancels the active drag');
        assert.equal(await phoneX(), 0, 'hover after restart cannot drag the phone');
        await checkNavigation();
      }
      await page.waitForFunction(()=>(window as any).smoke.state.frames>=30);
      const cdp=await context.newCDPSession(page);await cdp.send('ServiceWorker.enable');await cdp.send('ServiceWorker.stopAllWorkers');
      await page.waitForTimeout(2200);
      assert.equal(await page.evaluate(()=>(window as any).smoke.state.ended),false,'background suspension must not end presentation');
      const popup=await context.newPage();await popup.goto(extensionOrigin+'/src/extension/popup.html');
      await page.bringToFront();
      if (deviceKey === 'Meta Quest 3') await page.evaluate(() => {
        const w=window as any; w.lifetimeHaptics='pending';
        const g=w.lifetimeSession.inputSources[0].gamepad; w.retainedHapticGamepad=g;
        void g.vibrationActuator.playEffect('dual-rumble',{duration:5000,strongMagnitude:1}).then((result:string)=>{w.lifetimeHaptics=result;});
      });
      await popup.evaluate(()=>{setTimeout(()=>chrome.runtime.reload(),0);});
      await page.waitForFunction(()=>(window as any).smoke.state.ended,undefined,{timeout:7000});
      if (deviceKey === 'Meta Quest 3') {
        await page.waitForFunction(()=>(window as any).lifetimeHaptics === 'preempted');
        assert.equal(await page.evaluate(()=>(window as any).retainedHapticGamepad.connected),false,'extension unload disconnects retained haptic source');
      }
      const frames=await page.evaluate(()=>(window as any).smoke.state.frames);await page.waitForTimeout(150);
      assert.equal(await page.evaluate(()=>(window as any).smoke.state.frames),frames,'unload stops XR callbacks');
      console.log(JSON.stringify({browser:context.browser()!.version(),deviceKey,questMode,frames,workerSuspension:'passed',unload:'passed'}));
    } finally {await context.close();await rm(profile,{recursive:true,force:true});}
  }
} finally {server.close();}
