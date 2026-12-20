type GL = WebGLRenderingContext | WebGL2RenderingContext;
type Size = {width: number; height: number};
export interface OpaqueFramebuffer extends Size { active: boolean; alive: boolean; dirty: boolean }
const owners = new WeakMap<WebGLFramebuffer, OpaqueFramebuffer>();
// Projection textures are written through ordinary app framebuffers. Track the
// attachment without giving those framebuffers opaque XR access restrictions.
class ColorWrites {
  dirty = false;
  pending = false;
  private before?: Uint32Array;
  private after?: Uint32Array;
  private cached = false;
  private framebuffer: WebGLFramebuffer | null = null;
  constructor(private gl: WebGL2RenderingContext, private texture: WebGLTexture,
              readonly width: number, readonly height: number) {}
  dispose() { this.gl.deleteFramebuffer(this.framebuffer); }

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

  // A draw can pass the state checks yet produce no fragments. Query results
  // aren't available in the same task, when composition needs the camera.
  // Compare once per batch of draws, only until a definite write occurs.
  beforeDraw() {
    this.before ??= new Uint32Array(this.width * this.height);
    if (!this.cached) this.read(this.before);
    this.pending = true;
  }
  consume() {
    const {dirty, pending} = this;
    this.dirty = this.pending = false;
    if (dirty) this.cached = false;
    if (dirty || !pending) return dirty;
    this.after ??= new Uint32Array(this.width * this.height);
    this.read(this.after);
    // Reuse this readback as the baseline for consecutive draw-only frames.
    const before = this.before!, after = this.after;
    this.before = after;
    this.after = before;
    this.cached = true;
    for (let i = 0; i < before.length; i++) if (before[i] !== after[i]) return true;
    return false;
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

// Map the clipped destination back through the original blit, including flips.
// Touching the source boundary alone doesn't transfer any pixels.
function overlapsBlitSource(src0: number, src1: number, dst0: number, dst1: number,
                            low: number, high: number, size = Infinity) {
  const sourceAt = (d: number) => src0 + (d - dst0) * (src1 - src0) / (dst1 - dst0);
  const a = sourceAt(low), b = sourceAt(high);
  return Math.max(a, b) > 0 && Math.min(a, b) < size;
}

export function installOpaqueFramebufferGuards(Context: typeof WebGLRenderingContext | typeof WebGL2RenderingContext) {
  const prototype = Context.prototype as unknown as Record<string, (...args: any[]) => any>;
  const nativeGetError = prototype.getError;
  const nativeGetParameter = prototype.getParameter;
  const nativeAttachment = prototype.getFramebufferAttachmentParameter;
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
  // WebGL2 doesn't expose texture dimensions through the framebuffer. Remember
  // storage sizes even if the app allocates its blit source before starting XR.
  const storage = new WeakMap<WebGLTexture | WebGLRenderbuffer, Size>();
  const readSize = (gl: WebGL2RenderingContext): Size | undefined => {
    const framebuffer = binding(gl, true);
    if (!framebuffer) return {width: gl.drawingBufferWidth, height: gl.drawingBufferHeight};
    const owner = owners.get(framebuffer);
    if (owner) return owner;
    const attachment = nativeGetParameter.call(gl, gl.READ_BUFFER);
    if (attachment === gl.NONE) return;
    const object = nativeAttachment.call(gl, gl.READ_FRAMEBUFFER, attachment, gl.FRAMEBUFFER_ATTACHMENT_OBJECT_NAME);
    const size = storage.get(object);
    if (!size || !(object instanceof WebGLTexture)) return size;
    const level = nativeAttachment.call(gl, gl.READ_FRAMEBUFFER, attachment, gl.FRAMEBUFFER_ATTACHMENT_TEXTURE_LEVEL);
    return {width: Math.max(1, size.width >> level), height: Math.max(1, size.height >> level)};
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
    const draw = name.startsWith('draw') || name.startsWith('multiDraw');
    const triangles = draw &&
      (args[0] === gl.TRIANGLES || args[0] === gl.TRIANGLE_STRIP || args[0] === gl.TRIANGLE_FAN);
    if (name.startsWith('draw')) {
      const arrays = name.startsWith('drawArrays');
      const count = arrays ? args[2] : name === 'drawRangeElements' ? args[3] : args[1];
      if (count === 0 || (name.includes('Instanced') && args[arrays ? 3 : 4] === 0)) return;
    }
    for (const [index, texture] of colors) {
      const target = projections.get(gl)?.get(texture);
      if (!target || target.dirty || (draw && target.pending)) continue;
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
      if (blit && (!overlapsBlitSource(args[0], args[2], args[4], args[6], left, right, source?.width) ||
                   !overlapsBlitSource(args[1], args[3], args[5], args[7], bottom, top, source?.height))) continue;
      if (draw) target.beforeDraw();
      else target.dirty = true;
    }
  };
  const wrap = (name: string, guard: (gl: GL, args: any[]) => number | undefined, fallback?: unknown, writes = false) => {
    const original = prototype[name]; if (!original) return;
    prototype[name] = function(this: GL, ...args: any[]) {
      const error = privileged ? undefined : guard(this, args);
      if (error !== undefined) { queueError(this, error); return fallback; }
      if (!privileged && writes) markDraw(this, name, args);
      return original.apply(this, args);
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
  for (const name of ['renderbufferStorage', 'renderbufferStorageMultisample', 'texStorage2D']) {
    wrap(name, (gl, args) => {
      if (!(gl instanceof WebGL2RenderingContext)) return;
      const texture = name === 'texStorage2D';
      if (texture && args[0] !== gl.TEXTURE_2D) return;
      const object = nativeGetParameter.call(gl, texture ? gl.TEXTURE_BINDING_2D : gl.RENDERBUFFER_BINDING);
      const index = name === 'renderbufferStorage' ? 2 : 3;
      if (object) storage.set(object, {width: args[index], height: args[index + 1]});
      return undefined;
    });
  }
  for (const name of ['clear', 'drawArrays', 'drawElements', 'drawRangeElements', 'drawArraysInstanced', 'drawElementsInstanced', 'clearBufferfv', 'clearBufferiv', 'clearBufferuiv', 'clearBufferfi']) {
    wrap(name, gl => unavailable(bound(gl)) ? gl.INVALID_FRAMEBUFFER_OPERATION : undefined, undefined, true);
  }
  for (const name of ['readPixels', 'copyTexImage2D', 'copyTexSubImage2D', 'copyTexSubImage3D', 'texImage2D', 'texSubImage2D']) {
    wrap(name, (gl, args) => {
      if (!name.startsWith('tex') && unavailable(bound(gl, true))) return gl.INVALID_FRAMEBUFFER_OPERATION;
      if (name !== 'readPixels' && args[0] === gl.TEXTURE_2D && args[1] === 0 && gl instanceof WebGL2RenderingContext) {
        const allocate = name === 'texImage2D' || name === 'copyTexImage2D';
        if (!allocate && !projections.has(gl)) return;
        const texture = nativeGetParameter.call(gl, gl.TEXTURE_BINDING_2D);
        if (!texture) return;
        // The short TexImageSource overloads have no explicit width/height.
        const source = name === 'texImage2D' && args.length === 6 ? args[5] :
          name === 'texSubImage2D' && args.length === 7 ? args[6] : undefined;
        const index = name === 'texImage2D' ? 3 : name === 'texSubImage2D' ? 4 : name === 'copyTexImage2D' ? 5 : 6;
        const width = source ? source.videoWidth ?? source.naturalWidth ?? source.displayWidth ?? source.width : args[index];
        const height = source ? source.videoHeight ?? source.naturalHeight ?? source.displayHeight ?? source.height : args[index + 1];
        if (allocate) storage.set(texture, {width, height});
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
          if (!privileged && !attachment) markDraw(gl, key, args);
          return original.apply(extension, args);
        };
      }
    }
    return extension;
  };
}
