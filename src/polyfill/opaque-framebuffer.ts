type GL = WebGLRenderingContext | WebGL2RenderingContext;
export interface OpaqueFramebuffer { active: boolean; alive: boolean; dirty: boolean }
const owners = new WeakMap<WebGLFramebuffer, OpaqueFramebuffer>();
// Projection textures are written through ordinary app framebuffers. Track the
// attachment without giving those framebuffers opaque XR access restrictions.
type ColorWrites = {dirty: boolean; width: number; height: number};
const projections = new WeakMap<GL, Map<WebGLTexture, ColorWrites>>();
const targets = new WeakMap<WebGLFramebuffer, Map<number, ColorWrites>>();
export function trackProjection(gl: GL, texture: WebGLTexture, width: number, height: number) {
  let textures = projections.get(gl);
  if (!textures) projections.set(gl, textures = new Map());
  const writes = {dirty: false, width, height};
  textures.set(texture, writes);
  return writes;
}
export function releaseProjection(gl: GL, texture: WebGLTexture) {
  const textures = projections.get(gl);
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
    if (name.startsWith('draw')) {
      const arrays = name.startsWith('drawArrays');
      const count = arrays ? args[2] : name === 'drawRangeElements' ? args[3] : args[1];
      if (count === 0 || (name.includes('Instanced') && args[arrays ? 3 : 4] === 0)) return;
    }
    for (const [index, target] of colors) {
      if (target.dirty) continue;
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
      target.dirty = true;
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
          colors.set(index, target);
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
      if (name !== 'readPixels' && args[0] === gl.TEXTURE_2D && args[1] === 0) {
        const target = projections.get(gl)?.get(nativeGetParameter.call(gl, gl.TEXTURE_BINDING_2D));
        if (target) target.dirty = true;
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
