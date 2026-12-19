// Disposable experiment for #71. Run from the repository root. No extension or panel.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';

const {devices} = JSON.parse(await readFile('src/devices.json', 'utf8'));
const browser = await chromium.launch({args: ['--enable-unsafe-swiftshader']});
try {
  const page = await browser.newPage({viewport: {width: 800, height: 640}, deviceScaleFactor: 2});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('https://prototype.test/**', route => route.request().url().endsWith('/hall')
    ? route.fulfill({path: 'assets/hall_empty.glb'})
    : route.fulfill({contentType: 'text/html', body: '<!doctype html><button>Enter AR</button>'}));
  await page.goto('https://prototype.test/');
  await page.addScriptTag({path: 'polyfill/webxr-polyfill.js'});
  await page.evaluate(deviceDefinition => {
    WebXRPolyfillInjection();
    new CustomWebXRPolyfill();
    dispatchEvent(new CustomEvent('webxr-device-init', {detail: {deviceDefinition}}));
    addEventListener('webxr-virtual-room-request', async ({detail: {sessionId}}) => {
      const buffer = await (await fetch('/hall')).arrayBuffer();
      dispatchEvent(new CustomEvent('webxr-virtual-room-response', {detail: {sessionId, buffer}}));
    });
    document.querySelector('button').onclick = () => {
      window.start = navigator.xr.requestSession('immersive-ar', {requiredFeatures: ['hit-test']});
    };
  }, devices['Generic Android Phone (ARCore)']);
  await page.click('button');
  await page.evaluate(async () => {
    const session = await window.start;
    const viewer = await session.requestReferenceSpace('viewer');
    const local = await session.requestReferenceSpace('local');
    const touches = await session.requestHitTestSourceForTransientInput({
      profile: 'generic-touchscreen', entityTypes: ['mesh'],
    });
    const gl = document.createElement('canvas').getContext('webgl2');
    await gl.makeXRCompatible();
    const layer = new XRWebGLLayer(session, gl, {framebufferScaleFactor: 0.5});
    session.updateRenderState({baseLayer: layer});
    const ar = session._device.arScene;
    const {renderer, screen, tabletCamera} = ar;
    const canvas = renderer.domElement, output = renderer.getContext();
    const state = window.probe = {device: true, events: [], frames: 0, ended: 0};
    session.onend = () => state.ended++;
    for (const type of ['selectstart', 'select', 'selectend']) {
      session.addEventListener(type, () => state.events.push(type));
    }

    // Stand in for a small app with an opaque green target at (u,v) = (.75,.75).
    const width = layer.framebufferWidth, height = layer.framebufferHeight;
    const aspect = width / height;
    function draw(_time, frame) {
      const view = frame.getViewerPose(local).views[0];
      state.phoneX = view.transform.position.x;
      const p = view.projectionMatrix;
      if (session.inputSources.length) {
        const source = session.inputSources[0];
        const m = frame.getPose(source.targetRaySpace, viewer).transform.matrix;
        // The direction is the negative Z column, scaled to z = -1.
        state.ray = [source.targetRayMode, -m[8] / m[10], -m[9] / m[10]];
        const hit = frame.getHitTestResultsForTransientInput(touches)[0]?.results[0];
        if (hit) {
          const {x, y, z} = hit.getPose(viewer).transform.position;
          state.hitUV = [(1 - p[0] * x / z) / 2, (1 + p[5] * y / z) / 2];
        }
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(width * .75 - 10, height * .25 - 10, 20, 20);
      gl.clearColor(0, 1, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.disable(gl.SCISSOR_TEST);
      tabletCamera.projectionMatrix.fromArray(p);
      tabletCamera.projectionMatrixInverse.copy(tabletCamera.projectionMatrix).invert();
      state.frames++;
      session.requestAnimationFrame(draw);
    }
    // The first frame attaches the owned presentation canvas to the document.
    await new Promise(resolve => session.requestAnimationFrame(resolve));
    session.requestAnimationFrame(draw);

    // Replace only the observer pass in this fixture. Share the screen's geometry,
    // shader, application texture, room target and renderer. A unit-distance plane
    // spans 2*tan(90°/2) vertically. This camera only blits the composite.
    const quad = screen.clone(false), blit = ar.camera.clone();
    blit.position.set(0, 0, 0);
    blit.aspect = aspect;
    blit.updateProjectionMatrix();
    quad.position.set(0, 0, -1);
    quad.scale.set(2 * aspect / screen.geometry.parameters.width, 2 / screen.geometry.parameters.height, 1);
    const render = renderer.render.bind(renderer);
    const rect = canvas.getBoundingClientRect();
    const w = Math.min(rect.width, rect.height * aspect), h = w / aspect;
    const x = (rect.width - w) / 2, y = (rect.height - h) / 2;
    const pixel = new Uint8Array(4);
    function greenAt(px, py) {
      output.readPixels(px, py, 1, 1, output.RGBA, output.UNSIGNED_BYTE, pixel);
      return pixel[0] < 10 && pixel[1] > 245 && pixel[2] < 10 && pixel[3] === 255;
    }
    renderer.render = (scene, camera) => {
      if (camera !== ar.camera) return render(scene, camera);
      if (state.device) {
        renderer.setViewport(x, y, w, h);
        render(quad, blit);
        renderer.setViewport(0, 0, rect.width, rect.height);
      } else {
        render(scene, camera);
        // Verify the same target on the model, even after the phone moved.
        const {width, height} = screen.geometry.parameters;
        const target = screen.localToWorld(screen.position.clone().set(.25 * width, -.25 * height, 0));
        target.project(camera);
        state.sceneTarget = greenAt((1 + target.x) * canvas.width / 2, (1 + target.y) * canvas.height / 2);
      }
      state.green = greenAt((x + .75 * w) * devicePixelRatio, (y + .25 * h) * devicePixelRatio);
      state.room = !!ar.room;
      state.same = session._device.arScene === ar && ar.renderer === renderer &&
        renderer.getContext() === output && session.renderState.baseLayer === layer;
      state.presentedDevice = state.device;
    };

    // Bridge the inverse projection to the current virtual finger. The legacy
    // backend divides both lateral distances by half the handset height.
    canvas.addEventListener('pointerdown', event => {
      if (!state.device) return;
      const u = (event.clientX - rect.left - x) / w, v = (event.clientY - rect.top - y) / h;
      if (u < 0 || v < 0 || u >= 1 || v >= 1) return;
      const point = ar.tablet.position.clone().set(2 * u - 1, 1 - 2 * v, -1)
        .applyMatrix4(tabletCamera.projectionMatrixInverse);
      point.multiplyScalar(-session._device.deviceSize.height / (2 * point.z));
      point.z = screen.position.z;
      ar.onTouch(ar.tablet.localToWorld(point).toArray());
    });
    canvas.addEventListener('pointerup', () => ar.onRelease());
    window.finish = async () => {
      await session.end();
      return [state.ended, canvas.isConnected];
    };
  });
  await page.waitForFunction(() => probe.room && probe.green && probe.same);
  await page.mouse.move(100, 160); // hold over left bar for a device frame
  await page.mouse.down();
  await page.waitForFunction(before => probe.frames > before, await page.evaluate(() => probe.frames));
  await page.mouse.up();
  assert.deepEqual(await page.evaluate(() => probe.events), []);
  await page.mouse.move(490, 480); // 360 × 640 preview starting at x = 220
  await page.mouse.down();
  await page.waitForFunction(() => probe.ray);
  await page.mouse.up();
  await page.waitForFunction(() => probe.events.includes('selectend'));
  const {events, ray, hitUV} = await page.evaluate(() => probe);
  assert.deepEqual(events, ['selectstart', 'select', 'selectend']);
  assert.equal(ray[0], 'screen');
  assert.ok(Math.abs(ray[1] - .28125) < 1e-5 && Math.abs(ray[2] + .5) < 1e-5);
  assert.ok(hitUV && hitUV.every(value => Math.abs(value - .75) < 1e-5));
  await page.evaluate(() => dispatchEvent(new CustomEvent('webxr-input-pose', {detail: {
    objectName: 'leftController', position: [.02, 1.6, -.2], quaternion: [0, 0, 0, 1],
  }})));
  await page.waitForFunction(() => Math.abs(probe.phoneX - .02) < 1e-5);
  for (const device of [false, true]) {
    const before = await page.evaluate(() => probe.frames);
    await page.evaluate(value => { probe.device = value; }, device);
    await page.waitForFunction(([value, count]) => probe.presentedDevice === value && probe.green === value &&
      (value || probe.sceneTarget) && probe.frames > count && probe.same && !probe.ended, [device, before]);
    assert.ok(Math.abs(await page.evaluate(() => probe.phoneX) - .02) < 1e-5);
  }
  assert.deepEqual(await page.evaluate(() => finish()), [1, false]);
  assert.deepEqual(errors, []);
  console.log(browser.version(), {events, ray, hitUV, views: ['Device', 'Scene', 'Device']});
} finally {
  await browser.close();
}
