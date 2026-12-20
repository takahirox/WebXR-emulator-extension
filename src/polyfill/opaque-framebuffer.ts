import type {mat4} from 'gl-matrix';

type GL = WebGLRenderingContext | WebGL2RenderingContext;
type Size = {width: number; height: number};
export type SubmittedView = {world: mat4; projection: mat4};
export interface OpaqueFramebuffer extends Size { active: boolean; alive: boolean; dirty: boolean }
const owners = new WeakMap<WebGLFramebuffer, OpaqueFramebuffer>();
const indexedBuffers = new WeakMap<GL, OES_draw_buffers_indexed>();

// Restoration reuses the GL object but disables its extensions. Observe both
// events in case an earlier listener stops delivery of the loss event.
function rememberIndexedBuffers(gl: GL, extension: OES_draw_buffers_indexed) {
  if (indexedBuffers.get(gl) === extension) return;
  indexedBuffers.set(gl, extension);
  const forget = () => {
    gl.canvas.removeEventListener('webglcontextlost', forget, true);
    gl.canvas.removeEventListener('webglcontextrestored', forget, true);
    if (indexedBuffers.get(gl) === extension) indexedBuffers.delete(gl);
  };
  gl.canvas.addEventListener('webglcontextlost', forget, true);
  gl.canvas.addEventListener('webglcontextrestored', forget, true);
}

// The compositor only writes buffer zero. A global colorMask would overwrite
// the application's independent masks on all other draw buffers.
export function compositorColorMask(gl: GL, r: boolean, g: boolean, b: boolean, a: boolean) {
  const indexed = indexedBuffers.get(gl);
  if (indexed) indexed.colorMaskiOES(0, r, g, b, a);
  else gl.colorMask(r, g, b, a);
}

// A draw can contribute to several projection attachments and an app query.
type Coverage = {query: WebGLQuery; users: number};
function releaseCoverage(gl: WebGL2RenderingContext, draws: Coverage[]) {
  for (const draw of draws) if (!--draw.users) gl.deleteQuery(draw.query);
  draws.length = 0;
}

// WebGL allows just one active occlusion query. Keep the app's original
// query as the first segment, measure each projection draw separately and
// resume on a fresh segment. Only the app sees the OR of all the results.
const segments = new WeakMap<WebGLQuery, {gl: WebGL2RenderingContext; parts: Coverage[]}>();
const queryOwners = new WeakMap<WebGLQuery, WebGLQuery>();
function pauseOcclusion(gl: WebGL2RenderingContext, draw?: Coverage) {
  for (const target of [gl.ANY_SAMPLES_PASSED, gl.ANY_SAMPLES_PASSED_CONSERVATIVE]) {
    const app = gl.getQuery(target, gl.CURRENT_QUERY);
    if (!app) continue;
    const next = gl.createQuery();
    if (!next) return null;
    gl.endQuery(target);
    let group = segments.get(app);
    if (!group) segments.set(app, group = {gl, parts: []});
    if (draw) {
      draw.users++;
      group.parts.push(draw);
    }
    group.parts.push({query: next, users: 1});
    queryOwners.set(next, app);
    return () => gl.beginQuery(target, next);
  }
}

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
  private discardQueries() {
    releaseCoverage(this.gl, this.draws);
    for (const frame of this.deferred) releaseCoverage(this.gl, frame.draws);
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
      releaseCoverage(gl, frame.draws);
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
export function compositorOperation<T>(action: () => T, gl?: WebGL2RenderingContext): T {
  // A query spanning XR frames must not count the compositor's own samples.
  const resume = gl && projections.has(gl) ? pauseOcclusion(gl) : undefined;
  privileged++;
  try { return action(); } finally { privileged--; resume?.(); }
}
export function ownFramebuffer(framebuffer: WebGLFramebuffer, owner: OpaqueFramebuffer) { owners.set(framebuffer, owner); }

// Walk destination pixel centers in increasing source order, including flips.
// The first center at or above zero must still lie inside both clipped ranges.
function samplesSource(src0: number, src1: number, dst0: number, dst1: number,
                       low: number, high: number, size: number) {
  const scale = (src1 - src0) / (dst1 - dst0);
  const first = src0 + ((scale > 0 ? low + 0.5 : high - 0.5) - dst0) * scale;
  const step = Math.abs(scale);
  const skip = Math.max(0, Math.ceil(-first / step));
  return skip < high - low && first + skip * step < size;
}

export function installOpaqueFramebufferGuards(Context: typeof WebGLRenderingContext | typeof WebGL2RenderingContext) {
  const prototype = Context.prototype as unknown as Record<string, (...args: any[]) => any>;
  const nativeGetError = prototype.getError;
  const nativeGetParameter = prototype.getParameter;
  const queueError = (gl: GL, error?: number) => {
    let pending = errors.get(gl);
    if (!pending) errors.set(gl, pending = new Set());
    // Preserve existing native error flags, including errors preceding this call.
    let failed = false;
    for (let i = 0; i < 32; i++) {
      const value = nativeGetError.call(gl);
      if (!value) break;
      pending.add(value);
      failed = true;
    }
    if (error !== undefined) pending.add(error);
    return failed;
  };
  // Isolate errors from this call without consuming the application's flags.
  // A native exception also leaves the last accepted state intact.
  const onSuccess = (gl: GL, commit: () => void) => {
    queueError(gl);
    return (returned: boolean) => {
      if (!queueError(gl) && returned) commit();
    };
  };
  prototype.getError = function(this: GL) {
    const pending = errors.get(this);
    if (pending?.size) { const first = pending.values().next().value!; pending.delete(first); return first; }
    return nativeGetError.call(this);
  };
  const binding = (gl: GL, read = false) => nativeGetParameter.call(gl, read && gl instanceof WebGL2RenderingContext ? gl.READ_FRAMEBUFFER_BINDING : gl.FRAMEBUFFER_BINDING);
  const bound = (gl: GL, read = false) => owners.get(binding(gl, read));
  const targetRead = (gl: GL, target: number) => gl instanceof WebGL2RenderingContext && target === gl.READ_FRAMEBUFFER;
  // WebGL2 exposes the read attachment and mip level but no texture size
  // query. Remember allocations even when the source predates the XR session.
  const storage = new WeakMap<WebGLTexture | WebGLRenderbuffer, Map<number, Size>>();
  const readSize = (gl: WebGL2RenderingContext): Size | undefined => {
    const framebuffer = binding(gl, true);
    if (!framebuffer) return {width: gl.drawingBufferWidth, height: gl.drawingBufferHeight};
    const owner = owners.get(framebuffer);
    if (owner) return owner;
    const attachment = nativeGetParameter.call(gl, gl.READ_BUFFER);
    if (attachment === gl.NONE) return;
    const parameter = (key: number) => gl.getFramebufferAttachmentParameter(gl.READ_FRAMEBUFFER, attachment, key);
    const object = parameter(gl.FRAMEBUFFER_ATTACHMENT_OBJECT_NAME);
    const levels = storage.get(object);
    if (!levels) return;
    const level = object instanceof WebGLTexture ? parameter(gl.FRAMEBUFFER_ATTACHMENT_TEXTURE_LEVEL) : 0;
    const base = levels.get(0);
    return levels.get(level) ?? (base && {width: Math.max(1, base.width >> level), height: Math.max(1, base.height >> level)});
  };
  const markDraw = (gl: GL, name: string, args: any[]) => {
    const framebuffer = binding(gl);
    const owner = owners.get(framebuffer);
    if (owner) { owner.dirty = true; return; }
    const colors = targets.get(framebuffer);
    if (!colors || !(gl instanceof WebGL2RenderingContext)) return;
    if (name === 'clear' && !(args[0] & gl.COLOR_BUFFER_BIT)) return;
    const blit = name === 'blitFramebuffer';
    if (blit && (!(args[8] & gl.COLOR_BUFFER_BIT) || args[0] === args[2] || args[1] === args[3])) return;
    const source = blit ? readSize(gl) : undefined;
    let writes: ColorWrites[] | undefined;
    const draw = name.startsWith('draw') || name.startsWith('multiDraw');
    const triangles = draw &&
      (args[0] === gl.TRIANGLES || args[0] === gl.TRIANGLE_STRIP || args[0] === gl.TRIANGLE_FAN);
    if (name.startsWith('draw')) {
      const arrays = name.startsWith('drawArrays');
      const count = arrays ? args[2] : name === 'drawRangeElements' ? args[3] : args[1];
      if (count === 0 || (name.includes('Instanced') && args[arrays ? 3 : 4] === 0)) return;
    }
    let coverage: Coverage | undefined;
    let resume: (() => void) | null | undefined;
    for (const [index, texture] of colors) {
      const target = projections.get(gl)?.get(texture);
      if (!target || target.dirty) continue;
      if (triangles && nativeGetParameter.call(gl, gl.CULL_FACE) &&
          nativeGetParameter.call(gl, gl.CULL_FACE_MODE) === gl.FRONT_AND_BACK) return;
      if (name.startsWith('clearBuffer') && (args[0] !== gl.COLOR || args[1] !== index)) continue;
      if (nativeGetParameter.call(gl, gl.DRAW_BUFFER0 + index) === gl.NONE) continue;
      if (!blit) {
        if (nativeGetParameter.call(gl, gl.RASTERIZER_DISCARD)) return;
        const mask = indexedBuffers.has(gl) ? gl.getIndexedParameter(gl.COLOR_WRITEMASK, index) :
          nativeGetParameter.call(gl, gl.COLOR_WRITEMASK);
        if (!mask.some(Boolean)) continue;
      }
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
      if (name.startsWith('clear') || (source &&
          samplesSource(args[0], args[2], args[4], args[6], left, right, source.width) &&
          samplesSource(args[1], args[3], args[5], args[7], bottom, top, source.height))) {
        (writes ??= []).push(target);
        continue;
      }
      if (draw && !coverage) {
        const query = gl.createQuery();
        if (query) {
          coverage = {query, users: 0};
          resume = pauseOcclusion(gl, coverage);
          if (resume === null) { gl.deleteQuery(query); coverage = undefined; }
        }
      }
      target.beforeWrite(coverage);
    }
    if (writes) {
      // Covered clears and blits submit even identical colors, but only when
      // WebGL accepts the operation. Preserve earlier errors for getError.
      return onSuccess(gl, () => {
        for (const target of writes) target.dirty = true;
      });
    }
    if (coverage) {
      gl.beginQuery(gl.ANY_SAMPLES_PASSED, coverage.query);
      return () => { gl.endQuery(gl.ANY_SAMPLES_PASSED); resume?.(); };
    }
  };
  type Finish = (returned: boolean) => void;
  const wrap = (name: string, guard: (gl: GL, args: any[]) => number | Finish | undefined, fallback?: unknown, writes = false) => {
    const original = prototype[name]; if (!original) return;
    prototype[name] = function(this: GL, ...args: any[]) {
      const check = privileged ? undefined : guard(this, args);
      if (typeof check === 'number') { queueError(this, check); return fallback; }
      const finish = !privileged && writes ? markDraw(this, name, args) : check;
      if (!finish) return original.apply(this, args);
      let success = false;
      try {
        const result = original.apply(this, args);
        success = true;
        return result;
      } finally { finish(success); }
    };
  };
  if (prototype.getQuery) {
    const {getQuery, getQueryParameter} = prototype;
    prototype.getQuery = function(this: WebGL2RenderingContext, ...args: any[]) {
      const current = getQuery.apply(this, args);
      return queryOwners.get(current) ?? current;
    };
    prototype.getQueryParameter = function(this: WebGL2RenderingContext, ...args: any[]) {
      const [query, pname] = args;
      const group = segments.get(query);
      if (!group || group.gl !== this) return getQueryParameter.apply(this, args);
      const {parts} = group;
      // The last segment carries native active-query errors and becomes
      // available after all earlier segments in the same command stream.
      const last = parts[parts.length - 1].query;
      const value = getQueryParameter.call(this, last, pname);
      if (pname !== this.QUERY_RESULT || value !== 0 ||
          !getQueryParameter.call(this, last, this.QUERY_RESULT_AVAILABLE)) return value;
      return getQueryParameter.call(this, query, pname) ||
        Number(parts.some(part => getQueryParameter.call(this, part.query, pname)));
    };
    for (const name of ['beginQuery', 'deleteQuery']) {
      wrap(name, (gl, args) => {
        const query = args[name === 'beginQuery' ? 1 : 0];
        const group = segments.get(query);
        if (group?.gl !== gl) return;
        return onSuccess(gl, () => {
          segments.delete(query);
          releaseCoverage(group.gl, group.parts);
        });
      });
    }
  }
  for (const name of ['framebufferTexture2D', 'framebufferRenderbuffer', 'framebufferTextureLayer', 'getFramebufferAttachmentParameter']) {
    wrap(name, (gl, args) => {
      const framebuffer = binding(gl, targetRead(gl, args[0]));
      if (owners.has(framebuffer)) return gl.INVALID_OPERATION;
      if (framebuffer && name !== 'getFramebufferAttachmentParameter' && projections.has(gl) && gl instanceof WebGL2RenderingContext) {
        if (args[1] < gl.COLOR_ATTACHMENT0 || args[1] > gl.COLOR_ATTACHMENT15) return;
        const index = args[1] - gl.COLOR_ATTACHMENT0;
        const target = name === 'framebufferTexture2D' && args[4] === 0 && projections.get(gl)?.get(args[3]);
        let colors = targets.get(framebuffer);
        if (!target && !colors?.has(index)) return;
        return onSuccess(gl, () => {
          if (target) {
            if (!colors) targets.set(framebuffer, colors = new Map());
            colors.set(index, args[3]);
          } else colors?.delete(index);
        });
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
  for (const name of ['readPixels', 'copyTexSubImage3D']) {
    wrap(name, gl => unavailable(bound(gl, true)) ? gl.INVALID_FRAMEBUFFER_OPERATION : undefined);
  }
  // Index of the width argument for each allocation or texture update.
  for (const [name, index] of [
    ['renderbufferStorage', 2], ['renderbufferStorageMultisample', 3], ['texStorage2D', 3], ['texStorage3D', 3],
    ['texImage2D', 3], ['texImage3D', 3], ['copyTexImage2D', 5], ['texSubImage2D', 4], ['copyTexSubImage2D', 6],
  ] as const) {
    const allocate = !name.includes('SubImage');
    wrap(name, (gl, args) => {
      if (name.startsWith('copy') && unavailable(bound(gl, true))) return gl.INVALID_FRAMEBUFFER_OPERATION;
      if (!(gl instanceof WebGL2RenderingContext) || (!allocate && !projections.has(gl))) return;
      const target = args[0];
      const key = target === gl.RENDERBUFFER ? gl.RENDERBUFFER_BINDING :
        target === gl.TEXTURE_2D ? gl.TEXTURE_BINDING_2D :
        target === gl.TEXTURE_2D_ARRAY ? gl.TEXTURE_BINDING_2D_ARRAY :
        target === gl.TEXTURE_3D ? gl.TEXTURE_BINDING_3D :
        target === gl.TEXTURE_CUBE_MAP || (target >= gl.TEXTURE_CUBE_MAP_POSITIVE_X && target <= gl.TEXTURE_CUBE_MAP_NEGATIVE_Z)
          ? gl.TEXTURE_BINDING_CUBE_MAP : undefined;
      if (!key) return;
      const object = nativeGetParameter.call(gl, key);
      if (!object) return;
      // The short TexImageSource overloads have no explicit width/height.
      const source = name === 'texImage2D' && args.length === 6 ? args[5] :
        name === 'texSubImage2D' && args.length === 7 ? args[6] : undefined;
      const width = source ? source.videoWidth ?? source.naturalWidth ?? source.displayWidth ?? source.width : args[index];
      const height = source ? source.videoHeight ?? source.naturalHeight ?? source.displayHeight ?? source.height : args[index + 1];
      const level = name.includes('Image') ? args[1] : 0;
      const projection = level === 0 && width > 0 && height > 0 ? projections.get(gl)?.get(object) : undefined;
      if (!allocate && !projection) return;
      if (projection && name === 'copyTexSubImage2D') {
        // WebGL can accept a copy whose entire source rectangle is clipped.
        // For unknown read attachments fall back to observing actual changes.
        const size = readSize(gl);
        const x = args[4], y = args[5];
        if (!size || x >= size.width || y >= size.height || x + width <= 0 || y + height <= 0) {
          projection.beforeWrite();
          return;
        }
      }
      return onSuccess(gl, () => {
        if (allocate) {
          let levels = storage.get(object);
          if (!levels) storage.set(object, levels = new Map());
          levels.set(level, {width, height});
        }
        if (projection) projection.dirty = true;
      });
    });
  }
  wrap('blitFramebuffer', gl => unavailable(bound(gl)) || unavailable(bound(gl, true)) ? gl.INVALID_FRAMEBUFFER_OPERATION : undefined, undefined, true);
  const getExtension = prototype.getExtension;
  const patched = new WeakSet<object>();
  prototype.getExtension = function(this: GL, name: string) {
    const extension = getExtension.call(this, name);
    if (extension?.colorMaskiOES) rememberIndexedBuffers(this, extension);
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
          try { return original.apply(extension, args); } finally { finish?.(true); }
        };
      }
    }
    return extension;
  };
}
