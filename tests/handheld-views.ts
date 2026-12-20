import assert from 'node:assert/strict';
import type {Page} from 'playwright';
import {activate} from './firefox-contract';
import type {launchFirefox} from './firefox-driver';

// Serialized into the inspected page in both installed-extension runners.
// Observe the actual final render before the browser discards its back buffer.
async function startViewTest(overlay: 'projected' | 'flat' | null, projection: boolean, restart?: 'indexed' | 'plain') {
  const w = window as any;
  const app: HTMLCanvasElement = restart ? w.viewTest.app : document.createElement('canvas');
  if (!restart) { app.width = 127; app.height = 73; document.body.append(app); }
  const gl = app.getContext('webgl2')!;
  if (restart && gl !== w.viewTest.gl) throw new Error('Restart changed the application context');
  if (overlay === 'projected' || restart === 'plain') {
    // Register before layer construction, even ahead of capture listeners.
    app.addEventListener('webglcontextlost', event => {
      event.preventDefault();
      if (overlay) event.stopImmediatePropagation();
    }, {capture: true, once: true});
  }
  await gl.makeXRCompatible();
  const root = document.createElement('section');
  const input = document.createElement('input'), checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  const scroll = document.createElement('div'), tall = document.createElement('div');
  if (overlay) {
    if (overlay === 'flat') tall.style.position = 'fixed';
    tall.style.height = '3000px';
    scroll.style.cssText = 'height:20%; overflow:auto';
    scroll.append(tall);
    for (const element of [input, checkbox]) element.style.cssText = 'display:block;width:50%;height:12%';
    root.append(input, checkbox, scroll);
    document.body.append(root);
  }
  const trace: string[] = [], contexts = new Set(), renderers = new Set();
  const original = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function(this: HTMLCanvasElement, ...args: any[]) {
    const result = Reflect.apply(original, this, args);
    if (result && args[0] === 'webgl2') contexts.add(result);
    return result;
  } as typeof original;
  const observe = (event: any) => { if (event.detail.isWebGLRenderer) renderers.add(event.detail); };
  w.__THREE_DEVTOOLS__.addEventListener('observe', observe);
  const s = await w.navigator.xr.requestSession('immersive-ar', overlay ?
    {requiredFeatures: ['dom-overlay', 'local-floor'], domOverlay: {root}} :
    {requiredFeatures: ['hit-test', 'local-floor', 'anchors', ...(projection ? ['layers'] : [])]});
  const ar = s._device.arScene, renderer = ar.renderer, canvas = renderer.domElement;
  const context = renderer.getContext();
  // An app can stop public event delivery before the binding even exists.
  const ended = new Promise<void>(resolve => s.addEventListener('end', (event: Event) => {
    if (projection) event.stopImmediatePropagation();
    t.ends++;
    HTMLCanvasElement.prototype.getContext = original;
    w.__THREE_DEVTOOLS__.removeEventListener('observe', observe);
    resolve();
  }));
  const binding = projection && new w.XRWebGLBinding(s, gl);
  const hidden = binding && binding.createProjectionLayer({scaleFactor: 0.5, clearOnAccess: false});
  const layer = binding ? binding.createProjectionLayer({scaleFactor: 0.5, clearOnAccess: false}) :
    new w.XRWebGLLayer(s, gl, {framebufferScaleFactor: 0.5, antialias: false});
  let framebuffer: WebGLFramebuffer | null = null;
  const viewer = await s.requestReferenceSpace('viewer'), local = await s.requestReferenceSpace('local-floor');
  const quad = binding && binding.createQuadLayer({space: local, width: 0.06, height: 0.06,
    viewPixelWidth: 8, viewPixelHeight: 8, clearOnAccess: false});
  const transient = !overlay && await s.requestHitTestSourceForTransientInput({profile: 'generic-touchscreen', entityTypes: ['mesh']});
  const command = (command: unknown) => window.dispatchEvent(new CustomEvent('webxr-session-command', {detail: {sessionId: s._id, command}}));
  const point = (u: number, v: number) => {
    const r = canvas.getBoundingClientRect();
    if (ar.controls.view === 'scene') {
      const p = ar.screen.localToWorld(ar.camera.position.clone().set(u - 0.5, 0.5 - v, 0)).project(ar.camera);
      return {x: r.left + (p.x + 1) * r.width / 2, y: r.top + (1 - p.y) * r.height / 2};
    }
    const k = Math.min(r.width / 540, r.height / 960);
    return {x: r.left + r.width / 2 + (u - 0.5) * 540 * k, y: r.top + r.height / 2 + (v - 0.5) * 960 * k};
  };
  const t: any = w.viewTest = {command, point, s, ar, canvas, app, gl, root, input, checkbox, scroll, trace, ended,
    frames: 0, ends: 0, changes: 0, disposed: 0, draw: true, pattern: false, identity: true,
    next: () => new Promise(resolve => s.requestAnimationFrame(() => resolve(true))),
    stable: () => (binding ? s.renderState.layers[0] === hidden && s.renderState.layers[1] === layer : s.renderState.baseLayer === layer) &&
      s.interactionMode === 'screen-space' && s._device.arScene === ar &&
      ar.renderer === renderer && contexts.size === 1 && contexts.has(context) && renderers.size === 1 && renderers.has(renderer) &&
      canvas.isConnected && app.parentNode === document.body && app.width === 127 && app.height === 73 && !t.ends};
  checkbox.onchange = () => t.changes++;
  let source: any;
  s.addEventListener('inputsourceschange', (event: any) => {
    if (event.added.length) {
      source = event.added[0]; trace.push('added');
      t.identity &&= source.targetRayMode === 'screen' && source.gamepad === null && source.profiles.includes('generic-touchscreen');
    }
    if (event.removed.length) { trace.push('removed'); t.identity &&= source === event.removed[0]; }
  });
  for (const type of ['selectstart', 'select', 'selectend']) s.addEventListener(type, (event: any) => {
    t.identity &&= event.inputSource === source;
    if (type === 'selectstart' || type === 'selectend') {
      t[type] = [...event.frame.getPose(source.targetRaySpace, local).transform.matrix];
    }
    trace.push(type);
  });
  t.released = [];
  canvas.addEventListener('pointerdown', (event: PointerEvent) => { t.down = {x: event.clientX, y: event.clientY}; });
  ar.screen.geometry.addEventListener('dispose', () => t.released.push('screen'));
  const dispose = renderer.dispose;
  renderer.dispose = function() { t.disposed++; return dispose.call(this); };
  const render = renderer.render;
  renderer.render = function(...args: any[]) {
    const result = Reflect.apply(render, this, args);
    if (!renderer.getRenderTarget() && t.read) {
      const read = (p: {x: number; y: number}) => {
        const r = canvas.getBoundingClientRect(), pixel = new Uint8Array(4);
        context.readPixels(Math.floor((p.x - r.left) * context.drawingBufferWidth / r.width),
          Math.floor((r.bottom - p.y) * context.drawingBufferHeight / r.height), 1, 1, context.RGBA, context.UNSIGNED_BYTE, pixel);
        return [...pixel];
      };
      const r = canvas.getBoundingClientRect();
      t.read([read(point(0.25, 0.25)), read(point(0.25, 0.75)), read(point(0.75, 0.25)),
        read(point(0.85, 0.85)), read({x: r.left + 2, y: r.top + 2}), read(point(0.75, 0.75))]);
      t.read = null;
    }
    return result;
  };
  t.pixels = () => new Promise(resolve => { t.read = resolve; });
  if (binding) {
    const program = gl.createProgram()!;
    const attach = (type: number, source: string) => {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, '#version 300 es\n' + source);
      gl.compileShader(shader); gl.attachShader(program, shader); gl.deleteShader(shader);
    };
    attach(gl.VERTEX_SHADER, `uniform bool offscreen; void main() {
      gl_Position = vec4(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0, 0, 1);
      if (offscreen) gl_Position.x += 4.0;
    }`);
    attach(gl.FRAGMENT_SHADER, `precision mediump float; uniform bool drop; out vec4 color;
      void main() { if (drop) discard; color = vec4(0, 1, 0, 1); }`);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program)!);
    t.drawTriangle = (x: number, y: number, rejection?: string) => {
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, framebuffer);
      gl.useProgram(program);
      gl.uniform1i(gl.getUniformLocation(program, 'offscreen'), Number(rejection === 'offscreen'));
      gl.uniform1i(gl.getUniformLocation(program, 'drop'), Number(rejection === 'discard'));
      gl.viewport(x, y, layer.textureWidth, layer.textureHeight);
      if (rejection === 'depth') { gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.NEVER); }
      gl.drawArrays(gl.TRIANGLES, 0, rejection === 'incomplete' ? 2 : 3);
      if (rejection === 'depth') { gl.disable(gl.DEPTH_TEST); gl.depthFunc(gl.LESS); }
      gl.useProgram(null);
    };
    const replacement = gl.createTexture();
    const indexed = restart === 'plain' ? null : gl.getExtension('OES_draw_buffers_indexed') as OES_draw_buffers_indexed | null;
    t.indexed = !!indexed;
    t.writeProjection = (operation: string, empty: boolean) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      if (operation === 'clear' || operation === 'clearBufferfv') {
        // Leave a prior error unread during the valid same-color clear.
        if (!empty) gl.enable(gl.TEXTURE_2D);
        if (operation === 'clear') {
          gl.clearColor(0, 1, 0, 1);
          gl.clear(gl.COLOR_BUFFER_BIT | (empty ? 1 : 0));
        } else gl.clearBufferfv(gl.COLOR, 0, empty ? [1] : [0, 1, 0, 1]);
      } else if (operation === 'indexed clear') {
        const destination = gl.createFramebuffer();
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, destination);
        gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, t.image.colorTexture, 0);
        gl.drawBuffers([gl.NONE, gl.COLOR_ATTACHMENT1]);
        gl.colorMask(true, true, true, true);
        indexed!.colorMaskiOES(empty ? 1 : 0, false, false, false, false);
        gl.enable(gl.SCISSOR_TEST); gl.scissor(115, 700, 40, 40);
        gl.clearColor(1, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
        gl.disable(gl.SCISSOR_TEST);
        gl.deleteFramebuffer(destination);
      } else if (operation === 'triangle') {
        gl.enable(gl.CULL_FACE);
        gl.cullFace(empty ? gl.FRONT_AND_BACK : gl.BACK);
        t.drawTriangle(0, 0);
        gl.disable(gl.CULL_FACE);
      } else if (operation === 'query' || operation === 'mixed query') {
        const mixed = operation === 'mixed query';
        const target = mixed ? gl.ANY_SAMPLES_PASSED_CONSERVATIVE : gl.ANY_SAMPLES_PASSED;
        const query = t.query = gl.createQuery()!;
        gl.beginQuery(target, query);
        t.drawTriangle(0, 0, empty ? 'discard' : undefined);
        t.currentQuery = gl.getQuery(target, gl.CURRENT_QUERY) === query;
        if (mixed) {
          // These samples count for the app, but cannot update the projection.
          gl.colorMask(false, false, false, false);
          t.drawTriangle(0, 0);
          gl.colorMask(true, true, true, true);
        }
        // Keep the rejected draw's query open through composition.
        if (!mixed && empty) t.s.requestAnimationFrame(() => gl.endQuery(target));
        else gl.endQuery(target);
        if (mixed && !empty) {
          // Reusing the app query must not overwrite pending draw coverage.
          gl.beginQuery(target, query);
          gl.endQuery(target);
        }
      } else if (operation === 'resolve') {
        const read = gl.createFramebuffer(), color = gl.createRenderbuffer();
        const width = layer.textureWidth, height = layer.textureHeight;
        gl.bindFramebuffer(gl.FRAMEBUFFER, read);
        gl.bindRenderbuffer(gl.RENDERBUFFER, color);
        gl.renderbufferStorageMultisample(gl.RENDERBUFFER, 4, gl.RGBA8, width, height);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, color);
        gl.clearColor(0, 1, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, framebuffer);
        const x = empty ? width : 0;
        gl.blitFramebuffer(x, 0, x + width, height, x, 0, x + width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
        gl.deleteFramebuffer(read); gl.deleteRenderbuffer(color);
      } else if (operation === 'immutable resize' || operation === 'copyTexSubImage2D') {
        const read = gl.createFramebuffer(), texture = gl.createTexture();
        gl.bindFramebuffer(gl.FRAMEBUFFER, read);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 1, 1);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
        gl.clearColor(0, 1, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, framebuffer);
        const x = empty ? 2 : 0;
        if (operation === 'immutable resize') {
          // A rejected resize must not bring the out-of-bounds source pixel into range.
          if (empty) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 4, 4, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
          gl.blitFramebuffer(x, 0, x + 1, 1, 115, 700, 155, 740, gl.COLOR_BUFFER_BIT, gl.NEAREST);
        } else {
          gl.bindTexture(gl.TEXTURE_2D, t.image.colorTexture);
          gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 135, 720, x, 0, 1, 1);
        }
        gl.deleteFramebuffer(read); gl.deleteTexture(texture);
      } else if (operation === 'green upload') {
        gl.bindTexture(gl.TEXTURE_2D, t.image.colorTexture);
        // An unrelated, unread error must not prevent a valid same-color upload.
        if (!empty) gl.enable(gl.TEXTURE_2D);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, empty ? layer.textureWidth : 135, 720, 1, 1,
          gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 255, 0, 255]));
      } else if (operation === 'clear after rejected attachment') {
        if (empty) {
          gl.bindTexture(gl.TEXTURE_2D, replacement);
          gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X, replacement, 0);
        } else {
          // No reattachment between the rejected mutation and the clear.
          gl.enable(gl.SCISSOR_TEST); gl.scissor(115, 700, 40, 40);
          gl.clearColor(1, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
          gl.disable(gl.SCISSOR_TEST);
        }
      } else if (operation.startsWith('blit')) {
        const read = gl.createFramebuffer(), texture = gl.createTexture();
        const array = operation === 'blit array';
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, read);
        if (array) {
          gl.bindTexture(gl.TEXTURE_2D_ARRAY, texture);
          gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, 2, 2, 2);
          gl.framebufferTextureLayer(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, texture, 0, 1);
        } else {
          gl.bindTexture(gl.TEXTURE_2D, texture);
          gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 2, 2);
          gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
        }
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, read);
        gl.clearColor(array ? 1 : 0, 0, array ? 0 : 1, 1); gl.clear(gl.COLOR_BUFFER_BIT);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, framebuffer);
        if (operation === 'blit single pixel') {
          // The rectangle intersects the source, but the only sample maps to x=4.
          gl.blitFramebuffer(0, 0, empty ? 8 : 2, 2, 100, 700, 101, 701, gl.COLOR_BUFFER_BIT, gl.NEAREST);
          gl.bindFramebuffer(gl.READ_FRAMEBUFFER, framebuffer);
          const pixel = new Uint8Array(4);
          gl.readPixels(100, 700, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
          t.destination = [...pixel];
        } else if (array) {
          const x = empty ? 4 : 0;
          gl.blitFramebuffer(x, 0, x + 2, 2, 115, 700, 155, 740, gl.COLOR_BUFFER_BIT, gl.NEAREST);
        } else if (operation === 'blit scissored') {
          // The scissor keeps the left half, which maps outside the 2x2 source on the first blit.
          gl.enable(gl.SCISSOR_TEST);
          gl.scissor(115, 700, 40, 40);
          const x = empty ? -2 : 0;
          gl.blitFramebuffer(x, 0, x + 4, 2, 115, 700, 195, 740, gl.COLOR_BUFFER_BIT, gl.NEAREST);
          gl.disable(gl.SCISSOR_TEST);
        } else {
          // The flipped source either misses the attachment or overlaps its last column.
          gl.blitFramebuffer(3, 0, empty ? 2 : 1, 2, 110, 700, 142, 740, gl.COLOR_BUFFER_BIT, gl.NEAREST);
        }
        gl.deleteFramebuffer(read); gl.deleteTexture(texture);
      } else {
        const texture = gl.getFramebufferAttachmentParameter(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.FRAMEBUFFER_ATTACHMENT_OBJECT_NAME);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        const red = new Uint8Array(40 * 40 * 4);
        for (let i = 0; i < red.length; i += 4) red[i] = red[i + 3] = 255;
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 115, 700, empty ? 0 : 40, 40, gl.RGBA, gl.UNSIGNED_BYTE, red);
      }
      gl.bindTexture(gl.TEXTURE_2D, null);
    };
    ended.then(() => { gl.deleteTexture(replacement); gl.deleteProgram(program); });
  }
  const frame = (_: number, f: any) => {
    t.frames++;
    const pose = f.getViewerPose(local);
    t.pose = [...pose.transform.matrix];
    t.projection = [...pose.views[0].projectionMatrix];
    if (transient) {
      if (t.frames === 1) t.anchorReady = f.createAnchor(new w.XRRigidTransform({z: -1}), local).then((a: any) => { t.anchor = a; });
      if (t.anchor) t.tracked = f.trackedAnchors.has(t.anchor) && f.getPose(t.anchor.anchorSpace, local).transform.position.z === -1;
      const group = f.getHitTestResultsForTransientInput(transient)[0];
      if (group?.results.length) {
        t.identity &&= group.inputSource === source;
        const space = t.frozenViewer ?? viewer;
        const projection = t.frozenProjection ?? t.projection;
        const ray = f.getPose(source.targetRaySpace, space).transform.matrix;
        const hit = group.results[0].getPose(space).transform.position;
        const project = (x: number, y: number, z: number) => [(1 - x / z * projection[0]) / 2, (1 + y / z * projection[5]) / 2];
        t.pick = [project(ray[8], ray[9], ray[10]), project(hit.x, hit.y, hit.z), project(ray[12], ray[13], ray[14])];
        const rect = canvas.getBoundingClientRect();
        t.error = Math.max(...t.pick.map(([u, v]: number[]) => {
          const p = point(u, v);
          return Math.max(Math.abs(p.x - t.down.x) * context.drawingBufferWidth / rect.width,
            Math.abs(p.y - t.down.y) * context.drawingBufferHeight / rect.height);
        }));
      }
    }
    if (binding && !t.reuse) {
      // Access alone preserves the previous color image with clearOnAccess disabled.
      const image = binding.getViewSubImage(layer, pose.views[0]);
      if (!framebuffer) {
        t.image = image;
        framebuffer = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        // Retain a first projection at the initial pose underneath the visible one.
        const first = binding.getViewSubImage(hidden, pose.views[0]);
        t.hiddenViewer = local.getOffsetReferenceSpace(pose.transform);
        t.hiddenPose = t.pose;
        t.hiddenProjection = t.projection;
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, first.colorTexture, 0);
        gl.clearColor(1, 0, 1, 1); gl.clear(gl.COLOR_BUFFER_BIT);
        hidden.opacity = 0;
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, image.colorTexture, 0);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, image.depthStencilTexture, 0);
      } else if (!t.draw) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        gl.colorMask(false, false, false, false);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.colorMask(true, true, true, true);
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(0, 0, 0, 960);
        gl.clearColor(1, 0, 1, 1); gl.clear(gl.COLOR_BUFFER_BIT);
        gl.scissor(image.colorTextureWidth, 0, 1, 1);
        gl.clearBufferfv(gl.COLOR, 0, [1, 0, 1, 1]);
        gl.disable(gl.SCISSOR_TEST);
        t.drawTriangle(image.colorTextureWidth, 0);
        t.drawTriangle(0, -image.colorTextureHeight);
      }
    }
    if (t.freeze) {
      t.frozenViewer = local.getOffsetReferenceSpace(pose.transform);
      t.frozenProjection = t.projection;
      t.retainedPose = t.pose;
    }
    if (t.draw) {
      if (t.freeze) {
        if (quad) {
          // Put an opaque blue quad over the green marker, half a metre
          // from the submitted camera. Its space stays fixed as the phone moves.
          quad.space = t.frozenViewer;
          quad.transform = new w.XRRigidTransform({x: 0.25 / t.projection[0], y: -0.25 / t.projection[5], z: -0.5});
          const image = binding.getSubImage(quad, f);
          const target = gl.createFramebuffer();
          gl.bindFramebuffer(gl.FRAMEBUFFER, target);
          gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, image.colorTexture, 0);
          gl.clearColor(0, 0, 1, 1); gl.clear(gl.COLOR_BUFFER_BIT);
          gl.deleteFramebuffer(target);
        }
        t.draw = t.freeze = false;
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer ?? layer.framebuffer);
      gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
      if (t.pattern) {
        gl.enable(gl.SCISSOR_TEST);
        for (const [x, y, red, green, alpha] of [[0, 480, 1, 0, 1], [0, 0, 0, 1, 1], [270, 480, 0.5, 0, 0.5]]) {
          gl.scissor(x, y, 270, 480); gl.clearColor(red, green, 0, alpha); gl.clear(gl.COLOR_BUFFER_BIT);
        }
        gl.scissor(378, 192, 54, 96);
        gl.clearColor(0, 1, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
        gl.disable(gl.SCISSOR_TEST);
      }
    }
    s.requestAnimationFrame(frame);
  };
  s.updateRenderState(binding ? {layers: [hidden, layer, quad]} : {baseLayer: layer});
  s.requestAnimationFrame(frame);
  const deadline = Date.now() + 15000;
  do {
    await t.next();
    if (Date.now() > deadline) throw new Error('No loaded hall');
  } while (!s._device.room.hall || t.frames < 2);
  await t.anchorReady;
  ar.screen.material.map.renderTarget.addEventListener('dispose', () => t.released.push('target'));
  ar.appTexture.value.addEventListener('dispose', () => t.released.push('app'));
  return ar.controls.view;
}

type Point = {x: number; y: number};
export async function handheldViews(browser: Page | Awaited<ReturnType<typeof launchFirefox>>) {
  const firefox = 'panel' in browser;
  const run = async (expr: string): Promise<any> => {
    const body = 'const __name=x=>x, t=window.viewTest; return (async()=>{' + expr + '})()';
    return firefox ? browser.evaluate(body) : browser.evaluate('(()=>{' + body + '})()');
  };
  const start = async (overlay: 'projected' | 'flat' | null, projection = false, restart?: 'indexed' | 'plain') => {
    const expr = 'return (' + startViewTest.toString() + ')(...' + JSON.stringify([overlay, projection, restart]) + ')';
    assert.equal(firefox ? await activate(browser, 'const __name=x=>x;' + expr) : await run(expr), 'device');
    assert.equal(await run('return t.ar.controls.deviceTool'), 'touch');
  };
  const mouse = async (action: 'move' | 'down' | 'up', p?: Point, button = 0) => {
    if (firefox) {
      const step = p ? {type: 'pointerMove', duration: 60, origin: 'viewport', x: Math.round(p.x), y: Math.round(p.y)} :
        {type: action === 'down' ? 'pointerDown' : 'pointerUp', button};
      await browser.request('POST', '/actions', {actions: [{type: 'pointer', id: 'mouse', parameters: {pointerType: 'mouse'}, actions: [step]}]});
    } else if (p) await browser.mouse.move(p.x, p.y);
    else if (action !== 'move') await browser.mouse[action]({button: button ? 'right' : 'left'});
  };
  const click = async (p: Point) => { await mouse('move', p); await mouse('down'); await mouse('up'); };
  const key = async (value: string) => {
    if (firefox) await browser.request('POST', '/actions', {actions: [{type: 'key', id: 'keys',
      actions: [{type: 'keyDown', value}, {type: 'keyUp', value}]}]});
    else await browser.keyboard.press(value);
  };
  const wheel = async (p: Point) => {
    if (firefox) await browser.request('POST', '/actions', {actions: [{type: 'wheel', id: 'wheel', actions: [
      {type: 'scroll', origin: 'viewport', x: Math.round(p.x), y: Math.round(p.y), deltaX: 0, deltaY: 160, duration: 100},
    ]}]});
    else { await mouse('move', p); await browser.mouse.wheel(0, 160); }
  };
  const view = (name: string) => run(`t.command({kind:'view',view:'${name}'});await t.next()`);
  const trace = () => run('await t.next();return t.trace.splice(0)');
  const complete = ['added', 'selectstart', 'select', 'selectend', 'removed'];
  const end = async () => {
    assert.deepEqual(await run(`await t.s.end(); return [t.ends,t.disposed,t.canvas.isConnected,t.s._device.arScene,
      t.gl.isContextLost(),t.app.width,t.app.height,t.root.hasAttribute('popover'),t.root.hasAttribute('style')]`),
      [1, 1, false, null, false, 127, 73, false, false]);
    assert.deepEqual(await run('return t.released.sort()'), ['app', 'screen', 'target']);
    await run('t.root.remove(); t.app.remove()');
  };

  await start(null);
  await run("t.command({kind:'scene-tool',tool:'disabled'});t.canvas.style.cssText+=';position:fixed;left:7px;top:5px;width:94vw;height:93vh'");
  await view('device');
  assert(await run(`t.canvas.focus();
    for (const flag of ['ctrlKey','metaKey','altKey','isComposing']) {
      const event = new KeyboardEvent('keydown',{code:'KeyV',[flag]:true,cancelable:true});
      if (!t.canvas.dispatchEvent(event) || t.ar.controls.view !== 'device') return false;
    }
    t.canvas.contentEditable='true';
    t.canvas.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyM'}));
    t.canvas.removeAttribute('contenteditable');
    return t.ar.controls.deviceTool==='touch'`), 'ignore composition, editing and browser modifiers');
  const room = await run('return t.pixels()');
  const pattern = await run('t.pattern=true;return t.pixels()');
  assert.deepEqual(pattern[0], [255, 0, 0, 255]);
  assert.deepEqual(pattern[1], [0, 255, 0, 255]);
  assert.deepEqual(pattern[3], room[3]);
  assert(room[3].slice(0, 3).some((n: number) => n > 0));
  assert.deepEqual(pattern[4], [0, 0, 0, 255]);
  const linear = (n: number) => n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
  for (let i = 0; i < 3; i++) assert(Math.abs(linear(pattern[2][i] / 255) - (linear(room[2][i] / 255) + Number(i === 0)) / 2) < 0.02);
  await click({x: 10, y: 10});
  assert.deepEqual(await trace(), []);
  const initial = await run('return t.pose');
  assert.deepEqual(pattern[5], [0, 255, 0, 255]);
  const checkPick = async (mode: string, marker = [0, 255, 0, 255]) => {
    await view(mode);
    assert.deepEqual(await run('return (await t.pixels())[5]'), marker, mode + ' marker');
    const point = await run('t.pick=null;return t.point(0.75,0.75)');
    await mouse('move', point);
    const button = mode === 'scene' ? 2 : 0;
    await mouse('down', undefined, button);
    const pick = await run('await t.next();return t.pick');
    assert(pick, mode + ' transient hit');
    assert(await run('return t.error < 1'), mode + ' ray origin, direction and transient hit reproject within one pixel');
    for (const uv of pick) for (const n of uv) assert(Math.abs(n - 0.75) < 0.015, mode + ' pick ' + JSON.stringify(pick));
    await mouse('up', undefined, button);
    assert.deepEqual(await trace(), complete);
    assert(await run('return t.identity && t.tracked && t.stable()'));
  };
  await checkPick('device');
  await mouse('down');
  assert.deepEqual(await trace(), ['added', 'selectstart']);
  // A zero far plane submits a singular projection. End the held contact
  // with its last mapped ray, even though the pointer is still down.
  assert(await run(`t.s.updateRenderState({depthFar:0});await t.next();await t.next();
    return t.ar.tabletCamera.projectionMatrix.determinant()===0 && !t.s.inputSources.length && !t.ar.pointer.visible`));
  assert.deepEqual(await trace(), ['selectend', 'removed']);
  assert.deepEqual(await run('return t.selectend'), await run('return t.selectstart'));
  await mouse('up');
  await click(await run('return t.point(0.25,0.25)'));
  await mouse('down');
  await run('t.s.updateRenderState({depthFar:1000});await t.next();await t.next()');
  await mouse('move', await run('return t.point(0.5,0.5)'));
  await mouse('up');
  assert.deepEqual(await trace(), [], 'unmappable taps and held pointers cannot replay on recovery');
  assert(await run('return t.identity && !t.s.inputSources.length && t.stable()'));
  await view('scene');
  await run(`t.command({kind:'pose',target:'observer',pose:{position:[0,1.6,-0.1954],quaternion:[0,0,0,1]}});
    await t.next()`);
  await mouse('move', await run('return t.point(0.5,0.5)'));
  await mouse('down', undefined, 2); await mouse('up', undefined, 2);
  assert.deepEqual(await trace(), [], 'screen inside the observer near plane cannot receive a touch');
  await run("t.command({kind:'reset',target:'observer'})");
  await checkPick('scene');
  const checkFrozenImage = async (quad = false) => {
    if (quad) await run(`t.command({kind:'pose',target:'device',pose:{position:[-0.15,1.6,-0.2],quaternion:[0,0,0,1]}});
      t.s.updateRenderState({depthNear:0.15});
      await t.next()`);
    const frozen = await run('t.pattern=t.freeze=true;await t.next();return t.pose');
    if (quad) {
      assert.notDeepEqual(frozen, await run('return t.hiddenPose'), 'the two projections retain distinct poses');
      assert(await run('return t.frozenProjection[14]!==t.hiddenProjection[14]'), 'the two projections retain distinct depths');
    }
    assert.deepEqual(await run('return t.ar.tabletCamera.matrix.elements'), frozen, 'camera follows the visible projection');
    await run(`t.command({kind:'pose',target:'device',pose:{position:[0.1,1.6,-0.2],quaternion:[0,0,0,1]}});
      t.s.updateRenderState({depthNear:0.2})`);
    if (quad) {
      await view('device');
      await run(`t.reuse=true;
        const gl=t.gl;
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER,null);
        t.pack=gl.createBuffer();gl.bindBuffer(gl.PIXEL_PACK_BUFFER,t.pack);
        gl.pixelStorei(gl.PACK_ROW_LENGTH,7);gl.pixelStorei(gl.PACK_SKIP_ROWS,1)`);
      for (const rejection of ['offscreen', 'discard', 'depth', 'incomplete']) {
        const pixel = await run(`t.s.requestAnimationFrame(() => t.drawTriangle(0,0,'${rejection}'));
          return (await t.pixels())[0]`);
        assert.equal(await run('return t.gl.getError()'), 0, rejection + ' draw is valid');
        assert.deepEqual(pixel, [255, 0, 0, 255], rejection + ' retains the red marker');
        assert.deepEqual(await run('return t.ar.tabletCamera.matrix.elements'), frozen, rejection + ' retains the pose');
        assert.deepEqual(await run('return t.ar.tabletCamera.projectionMatrix.elements'), await run('return t.frozenProjection'),
          rejection + ' retains the projection');
      }
      assert(await run(`const gl=t.gl;
        const restored=gl.getParameter(gl.READ_FRAMEBUFFER_BINDING)===null &&
          gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING)===t.pack &&
          gl.getParameter(gl.PACK_ROW_LENGTH)===7 && gl.getParameter(gl.PACK_SKIP_ROWS)===1;
        gl.deleteBuffer(t.pack);gl.pixelStorei(gl.PACK_ROW_LENGTH,0);gl.pixelStorei(gl.PACK_SKIP_ROWS,0);
        t.reuse=false;return restored`), 'draw tracking preserves the application read framebuffer and pack state');
    }
    for (const name of ['scene', 'device']) {
      if (name === 'device') await run('t.reuse=true');
      await checkPick(name, quad ? [0, 0, 255, 255] : undefined);
      assert.deepEqual(await run('return t.ar.tabletCamera.matrix.elements'), frozen, 'picks use the unchanged submission');
      assert(await run(`return Math.abs(t.pose[12]-0.1)<1e-6 && t.stable() &&
        t.projection[14]!==t.frozenProjection[14] &&
        t.frozenProjection.every((v,i)=>v===t.ar.tabletCamera.projectionMatrix.elements[i])`));
    }
    if (quad) {
      assert.deepEqual(await run('return (await t.pixels())[0]'), [255, 0, 0, 255], 'clipped draws preserve the red marker');
      assert.equal(await run('return t.gl.getError()'), 0, 'clipped draws are valid');
      assert.deepEqual(await run(`t.frozenViewer=t.frozenProjection=null;
        t.s.requestAnimationFrame(() => t.drawTriangle(1,0));
        return (await t.pixels())[0]`), [0, 255, 0, 255], 'a partially overlapping viewport replaces the red marker');
    } else await run('t.draw=true;t.frozenViewer=t.frozenProjection=null;await t.next()');
    assert(await run(`return t.pose.every((v,i)=>v===t.ar.tabletCamera.matrix.elements[i]) &&
      t.projection.every((v,i)=>v===t.ar.tabletCamera.projectionMatrix.elements[i])`), 'drawing again updates the submission');
    if (quad) { await checkPick('scene'); await checkPick('device'); }
  };
  await checkFrozenImage();
  await run("t.command({kind:'reset',target:'device'})");
  await view('scene');
  await run("t.command({kind:'scene-tool',tool:'translate'});await t.next()");
  await mouse('move', await run('return t.point(0.5,0.5)'));
  await mouse('down');
  assert(await run('return t.ar.controls.handles.dragging'), 'pressed translation gizmo');
  await mouse('down', undefined, 2);
  await mouse('up');
  assert(!await run('return t.ar.controls.handles.dragging'), 'primary release ends the drag while right is held');
  await mouse('up', undefined, 2);
  await view('device'); await view('scene');
  assert(await run('return t.ar.controls.observer.enabled'));
  const observer = await run('return t.ar.camera.quaternion.toArray()');
  await mouse('move', {x: 50, y: 60}); await mouse('down'); await mouse('move', {x: 75, y: 83}); await mouse('up');
  assert.deepEqual(await run('await t.next();return t.pose'), initial);
  assert.notDeepEqual(await run('return t.ar.camera.quaternion.toArray()'), observer, 'observer navigation resumes');
  await key('v');
  assert.equal(await run('return t.ar.controls.view'), 'device');
  await mouse('move', await run('return t.point(0.5,0.5)')); await mouse('down');
  await run(`await t.next();t.command({kind:'view',view:'device'});t.command({kind:'device-tool',tool:'touch'})`);
  await mouse('up');
  assert.deepEqual(await trace(), complete, 'unchanged view and tool preserve the active touch');
  await mouse('down');
  await run('await t.next()'); await key('m'); await mouse('up');
  assert.deepEqual(await trace(), ['added', 'selectstart', 'selectend', 'removed']);
  await mouse('down'); await mouse('move', await run('return t.point(0.6,0.6)')); await mouse('up');
  const moved = await run('await t.next();return t.pose');
  assert.notDeepEqual(moved, initial);
  await view('scene'); await view('device');
  assert.deepEqual(await run('return t.pose'), moved);
  assert(await run("return t.stable() && t.ar.controls.deviceTool==='move' && t.projection.every((v,i)=>v===t.ar.tabletCamera.projectionMatrix.elements[i])"));
  await wheel(await run('return t.point(0.5,0.5)'));
  const translated = await run('await t.next();await t.next();return t.pose');
  assert.notDeepEqual(translated.slice(12, 15), moved.slice(12, 15));
  assert.deepEqual(translated.slice(0, 12), moved.slice(0, 12));
  const submitted = await run('t.draw=false;await t.next();return t.ar.tabletCamera.matrix.elements');
  assert(submitted.every((n: number, i: number) => Math.abs(n - translated[i]) < 1e-6));
  await key('w');
  assert.notDeepEqual(await run('await t.next();return t.pose'), translated);
  assert.deepEqual(await run('return t.ar.tabletCamera.matrix.elements'), submitted, 'unchanged submission retains its pose');
  for (const cancel of [
    "t.command({kind:'view',view:'scene'});t.command({kind:'view',view:'device'})",
    "t.command({kind:'device-tool',tool:'touch'});t.command({kind:'device-tool',tool:'move'})",
    't.canvas.blur();t.canvas.focus()',
  ]) {
    assert(await run(`const press=repeat=>t.canvas.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyW',repeat}));
      const phone=t.ar.tablet, before=phone.position.clone();
      press(false);
      const moved=phone.position.clone();
      ${cancel};
      press(true);await t.next();
      t.canvas.dispatchEvent(new KeyboardEvent('keyup',{code:'KeyW'}));
      return !before.equals(moved) && phone.position.equals(moved)`), 'repeat after ' + cancel);
  }
  assert.deepEqual(await trace(), []);
  await key('t'); await key(' ');
  assert.deepEqual(await trace(), complete);
  // Queue both complete taps before a frame so cancellation must also drop
  // the second contact before the application sees it.
  await run(`t.s.addEventListener('selectstart',()=>t.canvas.blur(),{once:true});
    t.canvas.addEventListener('blur',()=>t.trace.push('blur'),{once:true});
    for (let i=0;i<2;i++) for (const type of ['keydown','keyup'])
      t.canvas.dispatchEvent(new KeyboardEvent(type,{code:'Space'}))`);
  assert.deepEqual(await trace(), ['added', 'selectstart', 'blur', 'selectend', 'removed']);
  assert(await run('await t.next();return t.identity && !t.trace.length && !t.s.inputSources.length'));
  assert(await run('return t.tracked && t.stable()'));
  await end();

  const loseAndRestore = async () => {
    assert.deepEqual(await run(`const loss=t.gl.getExtension('WEBGL_lose_context');
      loss.loseContext();
      await Promise.race([t.ended,new Promise((_,reject)=>setTimeout(()=>reject(Error('AR did not end on context loss')),5000))]);
      const restored=new Promise(resolve=>t.app.addEventListener('webglcontextrestored',resolve,{once:true}));
      loss.restoreContext();await restored;
      return [t.ends,t.disposed,t.canvas.isConnected,t.s._device.arScene,t.s._webglLayers.size,t.gl.isContextLost(),
        t.root.hasAttribute('popover'),t.root.hasAttribute('style')]`), [1,1,false,null,0,false,false,false]);
    assert.deepEqual(await run('return t.released.sort()'), ['app', 'screen', 'target']);
    await run('t.root.remove()');
  };
  for (const layout of ['projected', 'flat'] as const) {
    await start(layout);
    await view('device');
    const center = (element: string) => run(`const r=t.${element}.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}`);
    await click(await center('checkbox'));
    await click(await center('input'));
    await key('v'); await key('t'); await key('m');
    assert(await run("return document.activeElement===t.input && t.ar.controls.view==='device'"));
    await view('scene'); await view('device');
    assert(await run("return t.input.value==='vtm' && document.activeElement===t.input && t.checkbox.checked && t.changes===1 && t.root.parentNode===document.body"));
    if (layout === 'projected') {
      await wheel(await center('scroll'));
      assert(await run('await t.next();await t.next();return t.scroll.scrollTop>0'));
    }
    assert.deepEqual(await trace(), []);
    if (layout === 'projected') {
      assert(await run("return t.root.matches(':popover-open')"));
      for (const restart of ['plain', 'indexed'] as const) {
        const supported = await run("return !!t.gl.getExtension('OES_draw_buffers_indexed')");
        if (!supported && restart === 'indexed') break;
        await loseAndRestore();
        await start(null, true, restart);
        await view('device');
        if (restart === 'indexed') {
          assert(await run('return t.indexed'));
          await run("t.gl.getExtension('OES_draw_buffers_indexed').colorMaskiOES(1,false,false,false,false)");
        }
        assert.deepEqual(await run('t.pattern=true;return (await t.pixels())[0]'), [255, 0, 0, 255], restart);
        assert.deepEqual(await run(`t.s.requestAnimationFrame(()=>{
          t.gl.clearColor(0,1,0,1);t.gl.clear(t.gl.COLOR_BUFFER_BIT)
        });return (await t.pixels())[0]`), [0, 255, 0, 255], restart + ' clears previous red pixel');
        if (restart === 'indexed') {
          assert.deepEqual(await run('return t.gl.getIndexedParameter(t.gl.COLOR_WRITEMASK,1)'), [false,false,false,false]);
        }
        assert.equal(await run('return t.gl.getError()'), 0, restart + ' after restoration');
      }
    }
    await end();
  }
  await start(null, true);
  assert(await run('return t.s.inputSources.length===0 && t.ar.controls.deviceTool==="touch"'));
  await run("t.command({kind:'scene-tool',tool:'disabled'})");
  await checkFrozenImage(true);
  // Fill the entire projection, including the column missed by the partial
  // viewport. Then move back under the world-locked blue quad and draw the
  // same green pixels again without clearing or reacquiring the texture.
  await run('t.s.requestAnimationFrame(()=>t.drawTriangle(0,0));await t.next()');
  assert.deepEqual(await run('return (await t.pixels())[5]'), [0, 255, 0, 255]);
  await run(`t.command({kind:'pose',target:'device',pose:{position:[-0.15,1.6,-0.2],quaternion:[0,0,0,1]}});
    t.s.updateRenderState({depthNear:0.15});
    t.s.requestAnimationFrame(()=>t.drawTriangle(0,0));
    await t.next();
    for (let i=0;i<10 && t.ar.tabletCamera.matrix.elements[12]!==t.pose[12];i++) await t.next()`);
  assert.equal(await run('return t.gl.getError()'), 0, 'identical redraw is valid');
  assert.deepEqual(await run('return t.ar.tabletCamera.matrix.elements'), await run('return t.pose'), 'identical redraw updates camera');
  assert.deepEqual(await run('return t.ar.tabletCamera.projectionMatrix.elements'), await run('return t.projection'), 'identical redraw updates projection');
  for (const mode of ['scene', 'device']) await checkPick(mode, [0, 0, 255, 255]);
  await run(`const [back,front,quad]=t.s.renderState.layers;
    back.opacity=1;front.blendTextureSourceAlpha=false;quad.opacity=0;await t.next()`);
  const checkCamera = async (label: string, retained: boolean) => {
    assert.deepEqual(await run('return t.ar.tabletCamera.matrix.elements'), await run(retained ? 'return t.retainedPose' : 'return t.pose'), label + ' pose');
    assert.deepEqual(await run('return t.ar.tabletCamera.projectionMatrix.elements'), await run(retained ? 'return t.frozenProjection' : 'return t.projection'), label + ' projection');
    await checkPick('device');
  };
  await checkCamera('opaque foreground projection', false);
  const indexed = await run('return t.indexed');
  let marker = [0, 255, 0, 255];
  for (const [operation, x, depthNear, color, emptyError, writeError] of [
    ['clear', 0.1, 0.2, [0, 255, 0, 255], 'INVALID_VALUE', 'INVALID_ENUM'],
    ['clearBufferfv', 0.05, 0.25, [0, 255, 0, 255], 'INVALID_VALUE', 'INVALID_ENUM'],
    ['immutable resize', 0.04, 0.2, [0, 255, 0, 255], 'INVALID_OPERATION'],
    ['copyTexSubImage2D', 0.06, 0.25, [0, 255, 0, 255]],
    ['green upload', 0.08, 0.3, [0, 255, 0, 255], 'INVALID_VALUE', 'INVALID_ENUM'],
    // Resolve the same full green image at a new pose and projection.
    ['resolve', 0.15, 0.2, [0, 255, 0, 255]],
    ['query', 0.1, 0.25, [0, 255, 0, 255]],
    ['mixed query', 0.05, 0.2, [0, 255, 0, 255]],
    ['texSubImage2D', 0.18, 0.25, [255, 0, 0, 255]],
    ['blit scissored', -0.02, 0.3, [0, 0, 255, 255]],
    ['clear after rejected attachment', 0.1, 0.15, [255, 0, 0, 255], 'INVALID_OPERATION'],
    ['triangle', 0.18, 0.2, [0, 255, 0, 255]],
    ['blit single pixel', 0.08, 0.25, [0, 255, 0, 255]],
    ['indexed clear', 0.12, 0.2, [255, 0, 0, 255]],
    ['blitFramebuffer', 0.25, 0.3, [0, 0, 255, 255]],
    ['blit array', 0.15, 0.2, [255, 0, 0, 255]],
    // Repeat the scaled texture-layer blit with no change to the red pixels.
    ['blit array', 0.05, 0.25, [255, 0, 0, 255]],
  ] as const) {
    if (operation === 'indexed clear' && !indexed) continue;
    await run(`t.freeze=true;await t.next();t.freeze=false;
      t.command({kind:'pose',target:'device',pose:{position:[${x},1.6,-0.2],quaternion:[0,0,0,1]}});
      t.s.updateRenderState({depthNear:${depthNear}});await t.next()`);
    for (const empty of [true, false]) {
      if (!empty) marker = [...color];
      const label = (empty ? 'empty ' : 'successful ') + operation;
      const pixel = await run(`t.s.requestAnimationFrame(()=>t.writeProjection('${operation}',${empty}));return (await t.pixels())[0]`);
      if (operation === 'query' || operation === 'mixed query') {
        assert.deepEqual(await run(`const gl=t.gl;
          await t.next();
          for(let i=0;i<10 && !gl.getQueryParameter(t.query,gl.QUERY_RESULT_AVAILABLE);i++) await t.next();
          const available=gl.getQueryParameter(t.query,gl.QUERY_RESULT_AVAILABLE);
          const result=gl.getQueryParameter(t.query,gl.QUERY_RESULT);
          gl.deleteQuery(t.query);
          await t.next();await t.next();
          return [t.currentQuery,available,!!result]`), [true, true, operation === 'query' ? !empty : empty], label);
      }
      if (operation === 'indexed clear') {
        assert.deepEqual(await run(`const gl=t.gl;
          const masks=[0,1].map(i=>gl.getIndexedParameter(gl.COLOR_WRITEMASK,i).some(Boolean));
          gl.colorMask(true,true,true,true);return masks`), [empty, !empty], label + ' preserves application masks');
      }
      const error = (empty ? emptyError : writeError) ?? 'NO_ERROR';
      assert.deepEqual(await run('return [t.gl.getError(),t.gl.getError()]'), [await run(`return t.gl.${error}`), 0], label);
      assert.deepEqual(pixel, marker, label + ' marker');
      if (operation === 'blit single pixel') {
        assert.deepEqual(await run('return t.destination'), empty ? [0, 255, 0, 255] : [0, 0, 255, 255], label);
      }
      if (!empty) await run('t.frozenViewer=t.frozenProjection=null');
      await checkCamera(label, empty);
      // At x=0.25 the phone extends beyond the observer's viewport.
      if (x !== 0.25) await checkPick('scene');
    }
    await view('device');
  }
  // A clear at the new pose exposes the original magenta projection. The
  // foreground stays at full opacity and only its source alpha changes.
  await run(`t.s.renderState.layers[1].blendTextureSourceAlpha=true;
    t.frozenViewer=t.hiddenViewer;t.frozenProjection=t.hiddenProjection;
    t.pattern=false;t.draw=true;await t.next();t.draw=false`);
  assert.deepEqual(await run('return t.ar.tabletCamera.matrix.elements'), await run('return t.hiddenPose'));
  assert.deepEqual(await run('return t.ar.tabletCamera.projectionMatrix.elements'), await run('return t.hiddenProjection'));
  for (const mode of ['device', 'scene']) await checkPick(mode, [255, 0, 255, 255]);
  await run(`t.frozenViewer=t.frozenProjection=null;
    t.s.requestAnimationFrame(()=>t.drawTriangle(0,0));await t.next()`);
  await checkCamera('visible foreground after transparent clear', false);
  assert.equal(await run('return t.gl.getError()'), 0, 'blended foreground');
  assert(await run(`const gl=t.gl, layers=t.s.renderState.layers;
    if (!gl.isTexture(t.image.colorTexture) || !gl.isTexture(t.image.depthStencilTexture)) return false;
    const stopped=new Promise(resolve=>t.canvas.addEventListener('webglcontextlost',event=>{
      event.preventDefault();event.stopImmediatePropagation();resolve();
    },{capture:true,once:true}));
    t.ar.renderer.getContext().getExtension('WEBGL_lose_context').loseContext();
    await Promise.race([Promise.all([stopped,t.ended]),new Promise((_,reject)=>setTimeout(()=>reject(Error('Missed preview loss')),5000))]);
    return t.ends===1 && !t.canvas.isConnected && !gl.isContextLost() && t.disposed===1 &&
      !t.s._device.arScene && !t.s._webglLayers.size && !t.s._webglBindings.size &&
      layers.every(layer=>layer._destroyed) && !gl.isTexture(t.image.colorTexture) && !gl.isTexture(t.image.depthStencilTexture)`),
    'stopping end propagation cannot retain composition layers or their textures');
  assert.deepEqual(await run('return t.released.sort()'), ['app', 'screen', 'target']);
  assert.deepEqual(await run(`const gl=t.gl, pixel=new Uint8Array(4);
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);
    gl.clearColor(1,0,0,1);gl.clear(gl.COLOR_BUFFER_BIT);
    gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
    return [...pixel,gl.getError()]`), [255,0,0,255,0], 'app context still renders after shutdown');

  await start('projected');
  await view('device');
  await run(`window.addEventListener('pagehide', () => {
    sessionStorage.viewCleanup = JSON.stringify([t.s.ended, t.disposed, t.canvas.isConnected,
      t.root.hasAttribute('popover'), t.root.hasAttribute('style'), t.app.width, t.app.height]);
  }, {once:true})`);
  if (firefox) await browser.request('POST', '/refresh', {});
  else await browser.reload();
  assert.deepEqual(await run('return JSON.parse(sessionStorage.viewCleanup)'), [true, 1, false, false, false, 127, 73]);
  console.log('Android AR installed view contract passed');
}
