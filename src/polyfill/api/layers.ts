import {XRFramebuffer, convertWebGLLayerOptions} from '../xr-framebuffer';
import {compositorColorMask, compositorOperation, releaseProjection, trackProjection, type SubmittedView} from '../opaque-framebuffer';
import {mat4} from 'gl-matrix';
import {eyeViewport, quadProjection} from '../math/views';
import {XRReferenceSpace, XRSpace, XRRigidTransform, transformMatrix, transformObjects, XRView, XRViewport, viewState, projectionData, geometryAllocation, enumerableMembers, sessionObjects, frameObjects, compatibleContexts, invalidState, unsupported} from './geometry';
import type {XRSession, XRFrame} from './runtime';
import type {BaseLayer} from '../../types/polyfill';
import type {XRLightProbe} from './sensing';
import {interfaceBrands, layerBrands} from './interface-brand';

function convertNullableFloat(value: unknown) {
  if (value === null || value === undefined) return;
  // Unary plus implements ToNumber (including rejection of BigInt), once.
  // A finite double can still overflow when rounded to an IDL float.
  if (!Number.isFinite(Math.fround(+(value as number)))) throw new TypeError('Expected a finite float.');
}

export class XRLayer extends EventTarget {}
const webglStorage = new WeakMap<XRWebGLLayer, XRFramebuffer>();
export class XRWebGLLayer extends XRLayer implements BaseLayer {
  declare readonly _session: XRSession;
  declare readonly context: WebGLRenderingContext | WebGL2RenderingContext;
  constructor(_session: XRSession, context: WebGLRenderingContext | WebGL2RenderingContext, init?: unknown) {
    super();
    if (!sessionObjects.has(_session)) throw new TypeError('Expected XRSession.');
    if (!(context instanceof WebGLRenderingContext) && !(typeof WebGL2RenderingContext !== 'undefined' && context instanceof WebGL2RenderingContext)) throw new TypeError('Expected WebGL context.');
    const options = convertWebGLLayerOptions(init);
    _session._assertLive();
    if (context.isContextLost() || (_session._mode !== 'inline' && !compatibleContexts.has(context) && !(context.getContextAttributes() as (WebGLContextAttributes & {xrCompatible?: boolean}) | null)?.xrCompatible)) invalidState('WebGL context is lost or not XR compatible.');
    const storage = _session._mode === 'inline' ? null : new XRFramebuffer(context, _session._device.getRecommendedFramebufferSize(_session._id), options, !_session._device.handheld);
    const layer = Reflect.construct(layerBrands.WebGLLayerAllocation, [_session, context, storage], new.target) as unknown as XRWebGLLayer;
    if (storage) webglStorage.set(layer, storage);
    const viewports = new Map<string, {viewport: XRViewport; frame: XRFrame}>();
    interfaceBrands.layerViewports.set(layer, view => {
      const {eye, frame} = viewState(view);
      const cached = viewports.get(eye);
      // The first query locks a view's viewport for the entire frame, including
      // fresh view snapshots and inline canvas resizes during that callback.
      if (cached?.frame === frame) return cached.viewport;
      const target = {x: 0, y: 0, width: 0, height: 0};
      _session._device.getViewport(_session._id, eye, layer, target);
      let viewport = cached?.viewport;
      if (!viewport || (['x', 'y', 'width', 'height'] as const).some(key => viewport![key] !== target[key])) {
        viewport = new XRViewport(target.x, target.y, target.width, target.height, geometryAllocation);
      }
      viewports.set(eye, {viewport, frame});
      return viewport;
    });
    return layer;
  }
  declare private readonly lost: () => void;
  get antialias() { return webglStorage.get(this)?.antialias ?? this.context.getContextAttributes()?.antialias ?? false; }
  get ignoreDepthValues() { return true; }
  get framebuffer() { return webglStorage.get(this)?.framebuffer ?? null; }
  get fixedFoveation() {
    if (!layerBrands.webgl.has(this)) throw new TypeError('Expected XRWebGLLayer.');
    return null;
  }
  set fixedFoveation(value: unknown) {
    if (!layerBrands.webgl.has(this)) throw new TypeError('Expected XRWebGLLayer.');
    convertNullableFloat(value);
  }
  get framebufferWidth() { return webglStorage.get(this)?.width ?? this.context.drawingBufferWidth; }
  get framebufferHeight() { return webglStorage.get(this)?.height ?? this.context.drawingBufferHeight; }
  get _presentationCanvas() { return webglStorage.get(this)?.canvas ?? this.context.canvas; }
  _clear() { webglStorage.get(this)?.clear(); }
  _activate(active: boolean) { const storage = webglStorage.get(this); if (storage) storage.active = active && storage.alive; }
  _present(force = false) { return webglStorage.get(this)?.present(this._session._device.handheld || this._session._device.stereoEffectEnabled, force); }
  _dispose() {
    webglStorage.get(this)?.dispose(); this._session._webglLayers.delete(this);
    this.context.canvas.removeEventListener('webglcontextlost', this.lost, true);
    this.context.canvas.removeEventListener('webglcontextrestored', this.lost, true);
  }
  getViewport(view: XRView) {
    const allocate = interfaceBrands.layerViewports.get(this);
    if (!allocate) throw new TypeError('Expected XRWebGLLayer.');
    if (arguments.length < 1) throw new TypeError('Expected XRView.');
    const {frame} = viewState(view);
    frame._assertActive(true);
    if (frame.session !== this._session || this._session._currentAnimationFrame !== frame) invalidState('View does not belong to the current animation frame of this session.');
    return allocate(view);
  }
  static getNativeFramebufferScaleFactor(session: XRSession) { if (!sessionObjects.has(session)) throw new TypeError('Expected XRSession.'); return session.ended ? 0 : 1; }
}

enumerableMembers(XRWebGLLayer.prototype, ['getViewport']);

type GL = WebGL2RenderingContext;
export interface LayerInit {
  colorFormat?: number; depthFormat?: number | null; textureType?: string; scaleFactor?: number;
  space?: XRSpace; transform?: XRRigidTransform; width?: number; height?: number;
  viewPixelWidth?: number; viewPixelHeight?: number; layout?: string; isStatic?: boolean;
  mipLevels?: number; clearOnAccess?: boolean;
}
function validateLayerSpace(session: XRSession, space: XRSpace) {
  if (!(space instanceof XRSpace) || space._session !== session) throw new TypeError('Layer space must belong to the same session.');
  return space;
}
const projectionAllocation = Symbol();
const projectionImages = new WeakMap<WebGLTexture, {writes: ReturnType<typeof trackProjection>; view?: SubmittedView}>();
export class XRCompositionLayer extends XRLayer {
  declare readonly layout: string;
  declare blendTextureSourceAlpha: boolean;
  declare readonly chromaticAberrationCorrection: null;
  declare forceMonoPresentation: boolean;
  declare readonly mipLevels: 1;
  declare readonly quality: 'default';
  declare opacity: number;
  declare readonly _color: WebGLTexture;
  declare readonly _depth: WebGLTexture | null;
  declare readonly _hasStencil: boolean;
  declare _width: number;
  declare _height: number;
  declare _destroyed: boolean;
  declare readonly _clearOnAccess: boolean;
  declare _needsClear: boolean;
  declare _lastClearFrame: XRFrame | null;
  declare _needsRedraw: boolean;
  declare readonly _binding: XRWebGLBinding;
  declare readonly _init: LayerInit;
  constructor(binding: XRWebGLBinding, init: LayerInit, allocation?: symbol) {
    super();
    const C = allocation === projectionAllocation ? layerBrands.ProjectionLayerAllocation : layerBrands.CompositionLayerAllocation;
    return Reflect.construct(C, [binding, init], new.target) as XRCompositionLayer;
  }
  get needsRedraw() { return this._needsRedraw; }
  get textureWidth() { return this._width; }
  get textureHeight() { return this._height; }
  get textureArrayLength() { return 1; }
  get textureType() { return 'texture'; }
  destroy() {
    if (this._destroyed) return;
    this._destroyed = true;
    const gl = this._binding._gl2();
    if (projectionImages.delete(this._color)) releaseProjection(gl, this._color);
    gl.deleteTexture(this._color); gl.deleteTexture(this._depth);
    this._binding._session._removeLayer(this);
  }
  _allocate(width: number, height: number) {
    const gl = this._binding._gl2();
    if (width === this._width && height === this._height) return;
    this._width = width; this._height = height; this._needsRedraw = true; this._needsClear = true;
    const texture = gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture | null;
    const unpackBuffer = gl.getParameter(gl.PIXEL_UNPACK_BUFFER_BINDING) as WebGLBuffer | null;
    gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null);
    try {
      gl.bindTexture(gl.TEXTURE_2D, this._color);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      for (const parameter of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, parameter, gl.LINEAR);
      for (const parameter of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, parameter, gl.CLAMP_TO_EDGE);
      if (this._depth) {
        gl.bindTexture(gl.TEXTURE_2D, this._depth);
        gl.texImage2D(gl.TEXTURE_2D, 0, this._hasStencil ? gl.DEPTH24_STENCIL8 : gl.DEPTH_COMPONENT24, width, height, 0, this._hasStencil ? gl.DEPTH_STENCIL : gl.DEPTH_COMPONENT, this._hasStencil ? gl.UNSIGNED_INT_24_8 : gl.UNSIGNED_INT, null);
        for (const parameter of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, parameter, gl.NEAREST);
      }
    } finally {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, unpackBuffer);
    }
  }
}
export class XRProjectionLayer extends XRCompositionLayer {
  constructor(binding: XRWebGLBinding, init: LayerInit) { super(binding, init, projectionAllocation); }
  get fixedFoveation() {
    if (!layerBrands.projection.has(this)) throw new TypeError('Expected XRProjectionLayer.');
    return null;
  }
  set fixedFoveation(value: unknown) {
    if (!layerBrands.projection.has(this)) throw new TypeError('Expected XRProjectionLayer.');
    convertNullableFloat(value);
  }
  declare readonly ignoreDepthValues: true;
  declare readonly deltaPose: null;
}
for (const prototype of [XRWebGLLayer.prototype, XRProjectionLayer.prototype]) {
  Object.defineProperty(prototype, 'fixedFoveation', {...Object.getOwnPropertyDescriptor(prototype, 'fixedFoveation'), enumerable: true});
}
export class XRQuadLayer extends XRCompositionLayer {
  private spaceValue: XRSpace;
  get space() { return this.spaceValue; }
  set space(value: XRSpace) { this.spaceValue = validateLayerSpace(this._binding._session, value); }
  transform: XRRigidTransform;
  width: number; height: number;
  constructor(binding: XRWebGLBinding, init: LayerInit & {space: XRSpace}) {
    super(binding, init); this.spaceValue = validateLayerSpace(binding._session, init.space); this.transform = init.transform ?? new XRRigidTransform();
    this.width = init.width ?? 1; this.height = init.height ?? 1;
  }
}
export class XRSubImage { constructor(readonly viewport: XRViewport) {} }
export class XRWebGLSubImage extends XRSubImage {
  readonly imageIndex = 0;
  readonly motionVectorTexture = null;
  readonly depthStencilTextureWidth: number | null;
  readonly depthStencilTextureHeight: number | null;
  constructor(viewport: XRViewport, readonly colorTexture: WebGLTexture, readonly depthStencilTexture: WebGLTexture | null,
    readonly colorTextureWidth: number, readonly colorTextureHeight: number) {
    super(viewport);
    this.depthStencilTextureWidth = depthStencilTexture ? colorTextureWidth : null;
    this.depthStencilTextureHeight = depthStencilTexture ? colorTextureHeight : null;
  }
}

export class XRWebGLBinding {
  readonly nativeProjectionScaleFactor = 1;
  readonly _presentation: XRWebGLLayer;
  private layers = new Set<XRCompositionLayer>();
  private framebuffer: WebGLFramebuffer | null = null;
  private program: WebGLProgram | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  constructor(readonly _session: XRSession, readonly _context: WebGLRenderingContext | GL) {
    if (!sessionObjects.has(_session)) throw new TypeError('Expected XRSession.');
    _session._assertLive(); if (_session._mode === 'inline') invalidState('XRWebGLBinding requires an immersive session.');
    interfaceBrands.bindingSubImages.set(this, this.allocateViewSubImage.bind(this));
    this._presentation = new XRWebGLLayer(_session, _context, {antialias: false});
    _session._webglBindings.add(this);
  }
  _dispose() {
    for (const layer of this.layers) layer.destroy();
    this.layers.clear();
    const gl = this._context;
    if (gl instanceof WebGL2RenderingContext) {
      gl.deleteFramebuffer(this.framebuffer);
      gl.deleteProgram(this.program);
      gl.deleteVertexArray(this.vao);
    }
  }
  _gl2(): GL { if (!(this._context instanceof WebGL2RenderingContext)) unsupported('Simulated composition layers require WebGL2.'); return this._context as GL; }
  private assert() { this._session._assertLive(); if (this._context.isContextLost()) invalidState('WebGL context is lost.'); }
  private validate(init: LayerInit) {
    this.assert(); const gl = this._gl2();
    if (init.textureType && !['texture', 'texture-array'].includes(init.textureType)) throw new TypeError('Invalid XRTextureType.');
    if (init.textureType === 'texture-array') unsupported('Only 2D textures are implemented.');
    if (init.colorFormat !== undefined && !([gl.RGBA, gl.RGBA8] as number[]).includes(init.colorFormat)) unsupported('Only RGBA8 color textures are implemented.');
    if (init.depthFormat != null && ![0, gl.DEPTH_COMPONENT, gl.DEPTH_COMPONENT24, gl.DEPTH_STENCIL, gl.DEPTH24_STENCIL8].includes(init.depthFormat)) unsupported('Only DEPTH_COMPONENT24 and DEPTH24_STENCIL8 depth textures are implemented.');
    if (init.mipLevels !== undefined && init.mipLevels !== 1) unsupported('Mipmapped layers are not implemented.');
    if (init.isStatic) unsupported('Static layers are not implemented.');
  }
  createProjectionLayer(init: LayerInit = {}) {
    // XRProjectionLayerInit defaults to DEPTH_COMPONENT; its non-nullable
    // GLenum converts an explicit null to zero (no depth), as Three.js uses.
    init = {...init, depthFormat: init.depthFormat === undefined ? 0x1902 : Number(init.depthFormat)};
    this.validate(init);
    if (init.scaleFactor !== undefined && (!Number.isFinite(init.scaleFactor) || init.scaleFactor <= 0)) throw new TypeError('scaleFactor must be positive.');
    const layer = new XRProjectionLayer(this, {...init, layout: this._session._device.handheld ? 'mono' : 'stereo-left-right'});
    this.initialize(layer);
    if (this._session._device.handheld) projectionImages.set(layer._color, {writes: trackProjection(this._gl2(), layer._color, layer._width, layer._height)});
    return layer;
  }
  createQuadLayer(init: LayerInit & {space: XRSpace}) {
    // XRLayerInit has a nullable depthFormat with no default depth texture.
    init = {...init, depthFormat: Number(init.depthFormat ?? 0)};
    this._session._require('layers'); this.validate(init); validateLayerSpace(this._session, init.space);
    if (init.layout && init.layout !== 'mono') unsupported('Only mono quad layers are implemented.');
    for (const value of [init.viewPixelWidth, init.viewPixelHeight]) if (value === undefined || !Number.isInteger(value) || value <= 0) throw new TypeError('Quad pixel dimensions must be positive integers.');
    if (init.transform && !transformObjects.has(init.transform)) throw new TypeError('Expected XRRigidTransform.');
    if ((init.width ?? 1) <= 0 || (init.height ?? 1) <= 0) throw new TypeError('Quad physical dimensions must be positive.');
    const layer = new XRQuadLayer(this, init); this.initialize(layer); return layer;
  }
  private initialize(layer: XRCompositionLayer) {
    try { this.allocate(layer); this.layers.add(layer); }
    catch (error) { layer.destroy(); throw error; }
  }
  createCylinderLayer(): never { return unsupported('Cylinder layers are not implemented.'); }
  createEquirectLayer(): never { return unsupported('Equirectangular layers are not implemented.'); }
  createCubeLayer(): never { return unsupported('Cube layers are not implemented.'); }
  private check(layer: XRCompositionLayer, frame: XRFrame) {
    this.assert(); frame._assertActive(true);
    if (this._session._currentAnimationFrame !== frame) invalidState('Frame is not current for this session.');
    if (layer._binding._session !== this._session || layer._binding._context !== this._context || frame.session !== this._session || layer._destroyed) invalidState('Layer/frame is not usable with this binding.');
    if (!this._session.renderState.layers?.includes(layer)) invalidState('Layer is not in the active render state.');
    this.allocate(layer);
    if (layer._needsClear || (layer._clearOnAccess && layer._lastClearFrame !== frame)) {
      this.clear(layer); layer._needsClear = false; layer._lastClearFrame = frame;
      const image = projectionImages.get(layer._color);
      if (image) image.writes.dirty = true;
    }
  }
  private allocate(layer: XRCompositionLayer) {
    const gl = this._gl2(); const scale = Math.min(1, layer._init.scaleFactor ?? 1);
    const maximum = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    // Clients size render targets immediately. Tie projection textures to the
    // binding's fixed owned presentation target, independently of canvas writes.
    const size = {width: this._presentation.framebufferWidth, height: this._presentation.framebufferHeight};
    const width = layer instanceof XRProjectionLayer ? Math.max(2, Math.floor(size.width * scale)) : layer._init.viewPixelWidth!;
    const height = layer instanceof XRProjectionLayer ? Math.max(1, Math.floor(size.height * scale)) : layer._init.viewPixelHeight!;
    if (width > maximum || height > maximum) unsupported('Layer exceeds MAX_TEXTURE_SIZE.');
    layer._allocate(width, height);
  }
  getViewSubImage(layer: XRProjectionLayer, view: XRView) {
    const allocate = interfaceBrands.bindingSubImages.get(this);
    if (!allocate) throw new TypeError('Expected XRWebGLBinding.');
    if (arguments.length < 2) throw new TypeError('Expected projection layer and view.');
    if (!layerBrands.projection.has(layer)) throw new TypeError('Expected projection layer.');
    viewState(view);
    return allocate(layer, view);
  }
  private allocateViewSubImage(layer: XRProjectionLayer, view: XRView) {
    this.check(layer, view._frame);
    const {x, y, width, height} = eyeViewport(view.eye, layer._width, layer._height);
    const viewport = new XRViewport(x, y, width, height, geometryAllocation);
    layer._needsRedraw = false;
    return new XRWebGLSubImage(viewport, layer._color, layer._depth, layer._width, layer._height);
  }
  getSubImage(layer: XRQuadLayer, frame: XRFrame, eye = 'none') {
    if (!(layer instanceof XRQuadLayer) || !frameObjects.has(frame)) throw new TypeError('Expected quad layer and XRFrame.');
    if (!['none', 'left', 'right'].includes(eye)) throw new TypeError('Invalid XREye.'); this.check(layer, frame);
    // Unlike projection access, composition access clears the flag in a task.
    setTimeout(() => { layer._needsRedraw = false; }, 0);
    return new XRWebGLSubImage(new XRViewport(0, 0, layer._width, layer._height, geometryAllocation), layer._color, layer._depth, layer._width, layer._height);
  }
  getDepthInformation(view: XRView): never { this.assert(); view._frame._assertActive(true); return unsupported('GPU depth is not supported; request cpu-optimized depth.'); }
  getReflectionCubeMap(probe: XRLightProbe) { this.assert(); if (probe._session !== this._session) invalidState('Probe belongs to a different session.'); return null; }
  _prepare(layers: readonly XRCompositionLayer[]) {
    for (const layer of layers) if (!layer._destroyed) this.allocate(layer);
  }
  private clear(layer: XRCompositionLayer) {
    const gl = this._gl2();
    this.preserve(() => {
      this.framebuffer ??= gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
      gl.disable(gl.RASTERIZER_DISCARD); gl.disable(gl.SCISSOR_TEST); compositorColorMask(gl, true, true, true, true); gl.depthMask(true); gl.clearColor(0, 0, 0, 0); gl.clearDepth(1);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, layer._color, 0);
      // Detach both aspects when the shared FBO switches depth formats.
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.TEXTURE_2D, null, 0);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, layer._hasStencil ? gl.DEPTH_STENCIL_ATTACHMENT : gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, layer._depth, 0);
      gl.stencilMaskSeparate(gl.FRONT, 0xffffffff); gl.stencilMaskSeparate(gl.BACK, 0xffffffff); gl.clearStencil(0);
      gl.clear(gl.COLOR_BUFFER_BIT | (layer._depth ? gl.DEPTH_BUFFER_BIT : 0) | (layer._hasStencil ? gl.STENCIL_BUFFER_BIT : 0));
    });
  }
  _compose(frame: XRFrame, layers: readonly XRCompositionLayer[]) {
    const gl = this._gl2();
    const pose = frame.getViewerPose(this._session._viewer)!;
    // Resolve the handheld camera before drawing, even for quads underneath
    // the projection. Recomposition alone does not submit a new color image.
    let submitted: SubmittedView | undefined;
    if (this._session._device.handheld) for (const layer of layers) {
      if (layer._destroyed) continue;
      const image = projectionImages.get(layer._color);
      if (!image) continue;
      const world = this._session._device.getBasePoseMatrix(this._session._id);
      image.view = image.writes.consume({world, projection: projectionData(pose.views[0])}) ?? image.view;
      // Only inspect pixels when a blended foreground could displace a
      // retained camera. A transparent layer still has its own view for reuse.
      if (layer.opacity > 0 && image.view &&
          (!submitted || !layer.blendTextureSourceAlpha || image.writes.contributes())) submitted = image.view;
    }
    webglStorage.get(this._presentation)!.dirty = true;
    this.preserve(() => {
      this.setupProgram(); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this._presentation.framebuffer);
      const drawBuffer = gl.getParameter(gl.DRAW_BUFFER0) as number;
      gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
      try {
        gl.useProgram(this.program); gl.bindVertexArray(this.vao);
        gl.disable(gl.DEPTH_TEST); gl.disable(gl.SCISSOR_TEST); gl.disable(gl.CULL_FACE); compositorColorMask(gl, true, true, true, true);
        for (const cap of [gl.STENCIL_TEST, gl.RASTERIZER_DISCARD, gl.SAMPLE_ALPHA_TO_COVERAGE, gl.SAMPLE_COVERAGE]) gl.disable(cap);
        gl.enable(gl.BLEND); gl.blendEquation(gl.FUNC_ADD); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.activeTexture(gl.TEXTURE0); gl.bindSampler(0, null); gl.uniform1i(gl.getUniformLocation(this.program!, 'image'), 0);
        for (const layer of layers) {
          if (layer._destroyed) continue;
          gl.bindTexture(gl.TEXTURE_2D, layer._color);
          for (const view of pose.views) {
            const viewport = this._presentation.getViewport(view);
            gl.viewport(viewport.x, viewport.y, viewport.width, viewport.height);
            let matrix = mat4.create(); let uv = [0, 1];
            if (layer instanceof XRProjectionLayer) {
              gl.disable(gl.CULL_FACE);
              if (view.eye !== 'none') {
                const left = eyeViewport('left', layer._width, layer._height).width / layer._width;
                const right = view.eye === 'right' && !layer.forceMonoPresentation;
                uv = [right ? left : 0, right ? 1 - left : left];
              }
            } else if (layer instanceof XRQuadLayer) {
              gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK); gl.frontFace(gl.CCW);
              const world = frame._world(layer.space); if (!world) continue;
              // Viewer spaces already include the live viewer transform, so
              // cancel it to keep viewer-relative quads attached to the screen.
              const viewerRelative = layer.space instanceof XRReferenceSpace && layer.space._type === 'viewer';
              const camera = submitted && !viewerRelative ? submitted.world : view._worldMatrix;
              matrix = quadProjection(submitted?.projection ?? projectionData(view), camera, world, transformMatrix(layer.transform), layer.width, layer.height);
            }
            gl.uniform2f(gl.getUniformLocation(this.program!, 'alphaOptions'), layer.opacity, layer.blendTextureSourceAlpha ? 1 : 0);
            gl.uniformMatrix4fv(gl.getUniformLocation(this.program!, 'matrix'), false, matrix as Float32Array);
            gl.uniform2fv(gl.getUniformLocation(this.program!, 'uvRange'), uv);
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
          }
        }
      } finally { gl.drawBuffers([drawBuffer]); }
      // Keep a separate default-output observation for composition clients.
      // A draw also works when the default buffer itself is multisampled.
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
      const output = gl.getParameter(gl.DRAW_BUFFER0) as number;
      gl.drawBuffers([gl.BACK]); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      gl.bindTexture(gl.TEXTURE_2D, webglStorage.get(this._presentation)!.colorTexture);
      gl.uniformMatrix4fv(gl.getUniformLocation(this.program!, 'matrix'), false, mat4.create() as Float32Array);
      gl.uniform2f(gl.getUniformLocation(this.program!, 'uvRange'), 0, 1);
      gl.uniform2f(gl.getUniformLocation(this.program!, 'alphaOptions'), 1, 1);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); gl.drawBuffers([output]);
    });
    return submitted;
  }
  private setupProgram() {
    if (this.program) return; const gl = this._gl2();
    const compile = (type: number, source: string) => { const shader = gl.createShader(type)!; gl.shaderSource(shader, source); gl.compileShader(shader); if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader)!); return shader; };
    const vertex = compile(gl.VERTEX_SHADER, `#version 300 es
      uniform mat4 matrix; uniform vec2 uvRange; out vec2 uv;
      void main() { vec2 p = vec2((gl_VertexID & 1) == 1 ? 1.0 : -1.0, gl_VertexID >= 2 ? 1.0 : -1.0);
        uv = (p + 1.0) * 0.5; uv.x = uvRange.x + uv.x * uvRange.y; gl_Position = matrix * vec4(p,0,1); }`);
    const fragment = compile(gl.FRAGMENT_SHADER, `#version 300 es
      precision mediump float; uniform sampler2D image; uniform vec2 alphaOptions; in vec2 uv; out vec4 color; void main() { color = texture(image,uv); if (alphaOptions.y < 0.5) color.a = 1.0; color *= clamp(alphaOptions.x,0.0,1.0); }`);
    this.program = gl.createProgram()!; gl.attachShader(this.program, vertex); gl.attachShader(this.program, fragment); gl.linkProgram(this.program);
    gl.deleteShader(vertex); gl.deleteShader(fragment); if (!gl.getProgramParameter(this.program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(this.program)!);
    this.vao = gl.createVertexArray();
  }
  private preserve(action: () => void) {
    const gl = this._gl2();
    const saved = new Map<number, unknown>();
    for (const parameter of [gl.DRAW_FRAMEBUFFER_BINDING, gl.READ_FRAMEBUFFER_BINDING, gl.CURRENT_PROGRAM, gl.VERTEX_ARRAY_BINDING, gl.ACTIVE_TEXTURE,
      gl.VIEWPORT, gl.SCISSOR_BOX, gl.COLOR_WRITEMASK, gl.DEPTH_WRITEMASK, gl.COLOR_CLEAR_VALUE, gl.DEPTH_CLEAR_VALUE,
      gl.BLEND_SRC_RGB, gl.BLEND_DST_RGB, gl.BLEND_SRC_ALPHA, gl.BLEND_DST_ALPHA, gl.BLEND_EQUATION_RGB, gl.BLEND_EQUATION_ALPHA,
      gl.CULL_FACE_MODE, gl.FRONT_FACE, gl.STENCIL_WRITEMASK, gl.STENCIL_BACK_WRITEMASK, gl.STENCIL_CLEAR_VALUE]) saved.set(parameter, gl.getParameter(parameter));
    const enabled = [gl.BLEND, gl.DEPTH_TEST, gl.SCISSOR_TEST, gl.CULL_FACE, gl.STENCIL_TEST, gl.RASTERIZER_DISCARD, gl.SAMPLE_ALPHA_TO_COVERAGE, gl.SAMPLE_COVERAGE].map(cap => [cap, gl.isEnabled(cap)] as const);
    gl.activeTexture(gl.TEXTURE0); const texture = gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture | null;
    const sampler = gl.getParameter(gl.SAMPLER_BINDING) as WebGLSampler | null;
    try { compositorOperation(action, gl); } finally {
      gl.bindSampler(0, sampler); gl.bindTexture(gl.TEXTURE_2D, texture); gl.activeTexture(saved.get(gl.ACTIVE_TEXTURE) as number);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, saved.get(gl.DRAW_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, saved.get(gl.READ_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null);
      gl.useProgram(saved.get(gl.CURRENT_PROGRAM) as WebGLProgram | null); gl.bindVertexArray(saved.get(gl.VERTEX_ARRAY_BINDING) as WebGLVertexArrayObject | null);
      const viewport = saved.get(gl.VIEWPORT) as Int32Array; gl.viewport(viewport[0], viewport[1], viewport[2], viewport[3]);
      const scissor = saved.get(gl.SCISSOR_BOX) as Int32Array; gl.scissor(scissor[0], scissor[1], scissor[2], scissor[3]);
      const mask = saved.get(gl.COLOR_WRITEMASK) as boolean[]; compositorColorMask(gl, mask[0], mask[1], mask[2], mask[3]); gl.depthMask(saved.get(gl.DEPTH_WRITEMASK) as boolean);
      const color = saved.get(gl.COLOR_CLEAR_VALUE) as Float32Array; gl.clearColor(color[0], color[1], color[2], color[3]); gl.clearDepth(saved.get(gl.DEPTH_CLEAR_VALUE) as number);
      gl.blendFuncSeparate(saved.get(gl.BLEND_SRC_RGB) as number, saved.get(gl.BLEND_DST_RGB) as number, saved.get(gl.BLEND_SRC_ALPHA) as number, saved.get(gl.BLEND_DST_ALPHA) as number);
      gl.blendEquationSeparate(saved.get(gl.BLEND_EQUATION_RGB) as number, saved.get(gl.BLEND_EQUATION_ALPHA) as number);
      gl.stencilMaskSeparate(gl.FRONT, saved.get(gl.STENCIL_WRITEMASK) as number); gl.stencilMaskSeparate(gl.BACK, saved.get(gl.STENCIL_BACK_WRITEMASK) as number); gl.clearStencil(saved.get(gl.STENCIL_CLEAR_VALUE) as number);
      gl.cullFace(saved.get(gl.CULL_FACE_MODE) as number); gl.frontFace(saved.get(gl.FRONT_FACE) as number);
      for (const [cap, value] of enabled) value ? gl.enable(cap) : gl.disable(cap);
    }
  }
}
