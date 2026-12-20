import type {mat4} from 'gl-matrix';

type GL = WebGLRenderingContext | WebGL2RenderingContext;
type Size = {width: number; height: number};
export type SubmittedView = {world: mat4; projection: mat4};
export interface OpaqueFramebuffer extends Size { active: boolean; alive: boolean; dirty: boolean }
const owners = new WeakMap<WebGLFramebuffer, OpaqueFramebuffer>();

// A single draw may target several projection attachments. Keep its query
// until every attachment has consumed or superseded the result.
type Coverage = {query: WebGLQuery; users: number};

// Projection textures are written through ordinary app framebuffers. Track the
// attachment without giving those framebuffers opaque XR access restrictions.
class ColorWrites {
  dirty = false;
  pending = false;
  private before?: Uint32Array;
  private after?: Uint32Array;
  private cached = false;
  private visible?: boolean;
  private framebuffer: WebGLFramebuffer | null = null;
  private draws: Coverage[] = [];
  private deferred: {view: SubmittedView; draws: Coverage[]}[] = [];
  constructor(private gl: WebGL2RenderingContext, private texture: WebGLTexture,
              readonly width: number, readonly height: number) {}
  private release(draws: Coverage[]) {
    for (const draw of draws) if (!--draw.users) this.gl.deleteQuery(draw.query);
    draws.length = 0;
  }

  private discardQueries() {
    this.release(this.draws);
    for (const frame of this.deferred) this.release(frame.draws);
    this.deferred.length = 0;
  }

  dispose() {
    this.discardQueries();
    this.gl.deleteFramebuffer(this.framebuffer);
  }

  // Read the projection itself, independently of the app's read attachment,
  // pixel pack buffer and row layout. Keep the app's framebuffer untouched.
  private read(pixels: Uint32Array) {
    const gl = this.gl;
    compositorOperation(() => {
      const read = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
      const pack = gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING);
      const layout = [gl.PACK_ALIGNMENT, gl.PACK_ROW_LENGTH, gl.PACK_SKIP_PIXELS, gl.PACK_SKIP_ROWS];
      const saved = layout.map(key => gl.getParameter(key));
      try {
        if (!this.framebuffer) {
          this.framebuffer = gl.createFramebuffer();
          gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.framebuffer);
          gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.texture, 0);
        } else gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.framebuffer);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        for (const key of layout) gl.pixelStorei(key, key === gl.PACK_ALIGNMENT ? 1 : 0);
        gl.readPixels(0, 0, this.width, this.height, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(pixels.buffer));
      } finally {
        layout.forEach((key, i) => gl.pixelStorei(key, saved[i]));
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pack);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, read);
      }
    });
  }

  private snapshot() {
    this.before ??= new Uint32Array(this.width * this.height);
    if (!this.cached) {
      this.read(this.before);
      this.cached = true;
    }
    return this.before;
  }

  // A draw can produce no fragments, and even overlapping blit rectangles
  // can miss every source sample. Compare once per batch of uncertain writes.
  beforeWrite(draw?: Coverage) {
    if (!this.pending) this.snapshot();
    this.pending = true;
    if (draw) {
      draw.users++;
      this.draws.push(draw);
    }
  }

  // With premultiplied source-over blending only transparent black leaves
  // the underlying projection untouched. Reuse the draw/blit readback.
  contributes() {
    return this.visible ??= this.snapshot().some(pixel => pixel !== 0);
  }

  private pixelsChanged() {
    const {dirty, pending} = this;
    this.dirty = this.pending = false;
    if (dirty) {
      this.cached = false;
      this.visible = undefined;
    }
    if (dirty || !pending) return dirty;
    this.after ??= new Uint32Array(this.width * this.height);
    this.read(this.after);
    // Reuse this readback as the baseline for the next frame.
    const before = this.before!, after = this.after;
    this.before = after;
    this.after = before;
    for (let i = 0; i < before.length; i++) if (before[i] !== after[i]) {
      this.visible = undefined;
      return true;
    }
    return false;
  }

  consume(view: SubmittedView) {
    if (this.pixelsChanged()) {
      this.discardQueries();
      return view;
    }
    // Identical colors can still be a new image. WebGL only exposes sample
    // results after returning to the event loop, so retain the draw's view
    // and resolve batches in submission order on subsequent compositions.
    const gl = this.gl;
    let submitted: SubmittedView | undefined;
    while (this.deferred.length) {
      const frame = this.deferred[0];
      if (!frame.draws.every(({query}) => gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE))) break;
      if (frame.draws.some(({query}) => gl.getQueryParameter(query, gl.QUERY_RESULT))) submitted = frame.view;
      this.release(frame.draws);
      this.deferred.shift();
    }
    if (this.draws.length) {
      this.deferred.push({view, draws: this.draws});
      this.draws = [];
    }
    return submitted;
  }
}
const projections = new WeakMap<GL, Map<WebGLTexture, ColorWrites>>();
const targets = new WeakMap<WebGLFramebuffer, Map<number, WebGLTexture>>();
export function trackProjection(gl: WebGL2RenderingContext, texture: WebGLTexture, width: number, height: number) {
  let textures = projections.get(gl);
  if (!textures) projections.set(gl, textures = new Map());
  const writes = new ColorWrites(gl, texture, width, height);
  textures.set(texture, writes);
  return writes;
}
export function releaseProjection(gl: GL, texture: WebGLTexture) {
  const textures = projections.get(gl);
  textures?.get(texture)?.dispose();
  if (textures?.delete(texture) && !textures.size) projections.delete(gl);
}
const errors = new WeakMap<GL, Set<number>>();
let privileged = 0;
/** Only packaged compositor operations may bypass the ordinary WebGL guards. */
export function compositorOperation<T>(action: () => T): T {
  privileged++;
  try { return action(); } finally { privileged--; }
}
export function ownFramebuffer(framebuffer: WebGLFramebuffer, owner: OpaqueFramebuffer) { owners.set(framebuffer, owner); }

export function installOpaqueFramebufferGuards(Context: typeof WebGLRenderingContext | typeof WebGL2RenderingContext) {
  const prototype = Context.prototype as unknown as Record<string, (...args: any[]) => any>;
  const nativeGetError = prototype.getError;
  const nativeGetParameter = prototype.getParameter;
  const queueError = (gl: GL, error: number) => {
    let pending = errors.get(gl);
    if (!pending) errors.set(gl, pending = new Set());
    // Preserve existing native error flags, including errors preceding this call.
    for (let i = 0; i < 32; i++) { const value = nativeGetError.call(gl); if (!value) break; pending.add(value); }
    pending.add(error);
  };
  prototype.getError = function(this: GL) {
    const pending = errors.get(this);
    if (pending?.size) { const first = pending.values().next().value!; pending.delete(first); return first; }
    return nativeGetError.call(this);
  };
  const binding = (gl: GL, read = false) => nativeGetParameter.call(gl, read && gl instanceof WebGL2RenderingContext ? gl.READ_FRAMEBUFFER_BINDING : gl.FRAMEBUFFER_BINDING);
  const bound = (gl: GL, read = false) => owners.get(binding(gl, read));
  const targetRead = (gl: GL, target: number) => gl instanceof WebGL2RenderingContext && target === gl.READ_FRAMEBUFFER;
  const markDraw = (gl: GL, name: string, args: any[]) => {
    const framebuffer = binding(gl);
    const owner = owners.get(framebuffer);
    if (owner) { owner.dirty = true; return; }
    const colors = targets.get(framebuffer);
    if (!colors || !(gl instanceof WebGL2RenderingContext)) return;
    if (name === 'clear' && !(args[0] & gl.COLOR_BUFFER_BIT)) return;
    const blit = name === 'blitFramebuffer';
    if (blit && (!(args[8] & gl.COLOR_BUFFER_BIT) || args[0] === args[2] || args[1] === args[3])) return;
    const draw = name.startsWith('draw') || name.startsWith('multiDraw');
    const triangles = draw &&
      (args[0] === gl.TRIANGLES || args[0] === gl.TRIANGLE_STRIP || args[0] === gl.TRIANGLE_FAN);
    if (name.startsWith('draw')) {
      const arrays = name.startsWith('drawArrays');
      const count = arrays ? args[2] : name === 'drawRangeElements' ? args[3] : args[1];
      if (count === 0 || (name.includes('Instanced') && args[arrays ? 3 : 4] === 0)) return;
    }
    let coverage: Coverage | undefined;
    for (const [index, texture] of colors) {
      const target = projections.get(gl)?.get(texture);
      if (!target || target.dirty || (blit && target.pending)) continue;
      if (triangles && nativeGetParameter.call(gl, gl.CULL_FACE) &&
          nativeGetParameter.call(gl, gl.CULL_FACE_MODE) === gl.FRONT_AND_BACK) return;
      if (name.startsWith('clearBuffer') && (args[0] !== gl.COLOR || args[1] !== index)) continue;
      if (nativeGetParameter.call(gl, gl.DRAW_BUFFER0 + index) === gl.NONE) continue;
      if (!blit && (nativeGetParameter.call(gl, gl.RASTERIZER_DISCARD) || !nativeGetParameter.call(gl, gl.COLOR_WRITEMASK).some(Boolean))) continue;
      // Only draws use the viewport. The scissor clips all three operations.
      // An empty intersection leaves the old pixels and their camera intact.
      let left = 0, bottom = 0, right = target.width, top = target.height;
      if (blit) {
        left = Math.max(left, Math.min(args[4], args[6]));
        right = Math.min(right, Math.max(args[4], args[6]));
        bottom = Math.max(bottom, Math.min(args[5], args[7]));
        top = Math.min(top, Math.max(args[5], args[7]));
      } else if (!name.startsWith('clear')) {
        const [x, y, width, height] = nativeGetParameter.call(gl, gl.VIEWPORT);
        left = Math.max(left, x); right = Math.min(right, x + width);
        bottom = Math.max(bottom, y); top = Math.min(top, y + height);
      }
      if (nativeGetParameter.call(gl, gl.SCISSOR_TEST)) {
        const [x, y, width, height] = nativeGetParameter.call(gl, gl.SCISSOR_BOX);
        left = Math.max(left, x); right = Math.min(right, x + width);
        bottom = Math.max(bottom, y); top = Math.min(top, y + height);
      }
      if (left >= right || bottom >= top) continue;
      // Never nest an occlusion query inside one owned by the application.
      if (draw && !coverage && !gl.getQuery(gl.ANY_SAMPLES_PASSED, gl.CURRENT_QUERY) &&
          !gl.getQuery(gl.ANY_SAMPLES_PASSED_CONSERVATIVE, gl.CURRENT_QUERY)) {
        const query = gl.createQuery();
        if (query) coverage = {query, users: 0};
      }
      if (draw || blit) target.beforeWrite(coverage);
      else target.dirty = true;
    }
    if (coverage) {
      gl.beginQuery(gl.ANY_SAMPLES_PASSED, coverage.query);
      return () => gl.endQuery(gl.ANY_SAMPLES_PASSED);
    }
  };
  const wrap = (name: string, guard: (gl: GL, args: any[]) => number | undefined, fallback?: unknown, writes = false) => {
    const original = prototype[name]; if (!original) return;
    prototype[name] = function(this: GL, ...args: any[]) {
      const error = privileged ? undefined : guard(this, args);
      if (error !== undefined) { queueError(this, error); return fallback; }
      const finish = !privileged && writes ? markDraw(this, name, args) : undefined;
      try { return original.apply(this, args); } finally { finish?.(); }
    };
  };
  for (const name of ['framebufferTexture2D', 'framebufferRenderbuffer', 'framebufferTextureLayer', 'getFramebufferAttachmentParameter']) {
    wrap(name, (gl, args) => {
      const framebuffer = binding(gl, targetRead(gl, args[0]));
      if (owners.has(framebuffer)) return gl.INVALID_OPERATION;
      if (framebuffer && name !== 'getFramebufferAttachmentParameter' && projections.has(gl) && gl instanceof WebGL2RenderingContext) {
        if (args[1] < gl.COLOR_ATTACHMENT0 || args[1] > gl.COLOR_ATTACHMENT15) return;
        const index = args[1] - gl.COLOR_ATTACHMENT0;
        const target = name === 'framebufferTexture2D' && args[4] === 0 && projections.get(gl)?.get(args[3]);
        let colors = targets.get(framebuffer);
        if (target) {
          if (!colors) targets.set(framebuffer, colors = new Map());
          colors.set(index, args[3]);
        } else colors?.delete(index);
      }
    }, name === 'getFramebufferAttachmentParameter' ? null : undefined);
  }
  wrap('deleteFramebuffer', (gl, args) => owners.has(args[0]) ? gl.INVALID_OPERATION : undefined);
  const originalStatus = prototype.checkFramebufferStatus;
  prototype.checkFramebufferStatus = function(this: GL, target: number) {
    const owner = bound(this, targetRead(this, target));
    if (!privileged && owner && (!owner.active || !owner.alive)) return this.FRAMEBUFFER_UNSUPPORTED;
    return originalStatus.call(this, target);
  };
  const unavailable = (owner?: OpaqueFramebuffer) => owner && (!owner.active || !owner.alive);
  for (const name of ['clear', 'drawArrays', 'drawElements', 'drawRangeElements', 'drawArraysInstanced', 'drawElementsInstanced', 'clearBufferfv', 'clearBufferiv', 'clearBufferuiv', 'clearBufferfi']) {
    wrap(name, gl => unavailable(bound(gl)) ? gl.INVALID_FRAMEBUFFER_OPERATION : undefined, undefined, true);
  }
  for (const name of ['readPixels', 'copyTexImage2D', 'copyTexSubImage2D', 'copyTexSubImage3D', 'texImage2D', 'texSubImage2D']) {
    wrap(name, (gl, args) => {
      if (!name.startsWith('tex') && unavailable(bound(gl, true))) return gl.INVALID_FRAMEBUFFER_OPERATION;
      if (projections.has(gl) && name !== 'readPixels' && args[0] === gl.TEXTURE_2D && args[1] === 0 && gl instanceof WebGL2RenderingContext) {
        const texture = nativeGetParameter.call(gl, gl.TEXTURE_BINDING_2D);
        if (!texture) return;
        // The short TexImageSource overloads have no explicit width/height.
        const source = name === 'texImage2D' && args.length === 6 ? args[5] :
          name === 'texSubImage2D' && args.length === 7 ? args[6] : undefined;
        const index = name === 'texImage2D' ? 3 : name === 'texSubImage2D' ? 4 : name === 'copyTexImage2D' ? 5 : 6;
        const width = source ? source.videoWidth ?? source.naturalWidth ?? source.displayWidth ?? source.width : args[index];
        const height = source ? source.videoHeight ?? source.naturalHeight ?? source.displayHeight ?? source.height : args[index + 1];
        const target = projections.get(gl)?.get(texture);
        if (target && width > 0 && height > 0) target.dirty = true;
      }
    });
  }
  wrap('blitFramebuffer', gl => unavailable(bound(gl)) || unavailable(bound(gl, true)) ? gl.INVALID_FRAMEBUFFER_OPERATION : undefined, undefined, true);
  const getExtension = prototype.getExtension;
  const patched = new WeakSet<object>();
  prototype.getExtension = function(this: GL, name: string) {
    const extension = getExtension.call(this, name);
    if (extension && !patched.has(extension)) {
      patched.add(extension);
      for (const key of new Set([...Object.getOwnPropertyNames(extension), ...Object.getOwnPropertyNames(Object.getPrototypeOf(extension))])) {
        const attachment = /^framebufferTexture/.test(key);
        if (!attachment && !/^(drawArrays|drawElements|multiDraw)/.test(key)) continue;
        const original = extension[key]; if (typeof original !== 'function') continue;
        const gl = this;
        extension[key] = function(...args: any[]) {
          if (!privileged && attachment && bound(gl, targetRead(gl, args[0]))) { queueError(gl, gl.INVALID_OPERATION); return; }
          if (!privileged && !attachment && unavailable(bound(gl))) { queueError(gl, gl.INVALID_FRAMEBUFFER_OPERATION); return; }
          const finish = !privileged && !attachment ? markDraw(gl, key, args) : undefined;
          try { return original.apply(extension, args); } finally { finish?.(); }
        };
      }
    }
    return extension;
  };
}
