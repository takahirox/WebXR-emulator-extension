import type {SceneTool} from '../types/session-bridge';
import {
  BoxGeometry,
  CanvasTexture,
  Color,
  DirectionalLight,
  OrthographicCamera,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  WebGLRenderer,
  WebGLRenderTarget,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  SRGBColorSpace,
  SphereGeometry
} from 'three';
import {TransformControls} from 'three/addons/controls/TransformControls.js';
import MyControls from './MyControls';
import type DOMOverlay from './DOMOverlay';
import type {VirtualRoom} from './VirtualRoom';
import {fitView} from './math/views';
import type {ReadonlyMat4} from 'gl-matrix';
import HandheldControls from './HandheldControls';
import type {PolyfillGlobal} from '../types/polyfill';
import type {DeviceSize} from '../types/contracts';

// @TODO: These default values should be imported from somewhere common place
const DEFAULT_CAMERA_POSITION = [0, 1.6, 0];
const DEFAULT_TABLET_POSITION = [0, 1.6, -0.2];
const DEFAULT_POINTER_POSITION = [0, 1.6, -0.15];

export default class ARScene {
  renderer!: WebGLRenderer;
  scene!: Scene;
  camera!: PerspectiveCamera;
  tablet!: Mesh & {material: MeshStandardMaterial};
  pointer!: Mesh & {material: MeshBasicMaterial};
  screen!: Mesh & {material: MeshBasicMaterial};
  tabletCamera!: PerspectiveCamera;
  stereoEffectEnabled = true;
  domOverlay: DOMOverlay | null = null;
  controls?: HandheldControls;
  get sceneTool() { return this.controls?.sceneTool ?? 'disabled'; }
  setSceneTool(tool: SceneTool) { this.controls?.setSceneTool(tool); }
  onControlsUpdate?: () => void;
  onCameraPoseUpdate?: (position: number[], quaternion: number[]) => void;
  onDeviceMove?: (position: number[], quaternion: number[]) => void;
  onTabletPoseUpdate?: (position: number[], quaternion: number[]) => void;
  onTouch?: (u: number, v: number) => void;
  onRelease?: (cancel?: boolean) => void;
  private disposed = false;
  private events = new this.realm.AbortController();
  private cleanup: (() => void)[] = [];
  private readonly appTexture: {value: CanvasTexture<HTMLCanvasElement | OffscreenCanvas> | null} = {value: null};
  private render!: () => void;
  private observer!: MyControls;

  constructor(readonly room: VirtualRoom, private deviceSize: DeviceSize, private handheld = true,
    private realm: PolyfillGlobal = window) {
    this._init(deviceSize);
  }

  _init(deviceSize: DeviceSize) {
    const window = this.realm, document = window.document;
    const width = window.innerWidth;
    const height = window.innerHeight;

    const canvas = document.createElement('canvas');
    // Modern Three.js requires WebGL2 for both render passes.
    const context = canvas.getContext('webgl2', {antialias: true});

    if (!context) throw new Error('WebXR Emulator AR rendering requires WebGL2.');
    const renderer = new WebGLRenderer({canvas, context});
    renderer.setClearColor(0x000000, 1);
    renderer.setSize(width, height);
    renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer = renderer;
    if (!this.handheld) canvas.addEventListener('contextmenu', event => event.preventDefault(), {signal: this.events.signal});

    const renderTarget = new WebGLRenderTarget(1, 1);

    const scene = new Scene();
    scene.add(this.room.root);
    scene.background = new Color(0x444444);

    const camera = new PerspectiveCamera(90, width / height, 0.001, 1000.0);
    camera.position.fromArray(DEFAULT_CAMERA_POSITION);

    const tabletCamera = new PerspectiveCamera(90, deviceSize.width / deviceSize.height, 0.1, 1000.0);

    // Convert the legacy light intensity to modern physical units.
    const light = new DirectionalLight(0xffffff, 4 * Math.PI);
    light.position.set(-1, 1, -1);
    scene.add(light);

    const screen = new Mesh(
      new PlaneGeometry(1, 1),
      new MeshBasicMaterial({color: 0xffffff, map: renderTarget.texture, toneMapped: false})
    ) as Mesh & {material: MeshBasicMaterial};
    screen.position.z = deviceSize.depth * 0.5 + 0.0001;  // 0.0001 is for not hiding the screen by the device
    if (this.handheld) tabletCamera.matrixAutoUpdate = false;

    // The render target contains linear light; CanvasTexture is tagged sRGB so
    // WebGL2 decodes it on sampling. Composite straight alpha in linear light,
    // then let the material's output chunk encode to the display exactly once.
    // CanvasTexture.flipY keeps the application's top at the tablet's top.
    screen.material.onBeforeCompile = shader => {
      shader.uniforms.appTexture = this.appTexture;
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <map_pars_fragment>',
          '#include <map_pars_fragment>\nuniform sampler2D appTexture;')
        .replace('#include <map_fragment>', `
          vec4 roomColor = texture2D(map, vMapUv);
          vec4 appColor = texture2D(appTexture, vMapUv);
          diffuseColor *= vec4(mix(roomColor.rgb, appColor.rgb, appColor.a), roomColor.a);
        `);
    };
    screen.material.customProgramCacheKey = () => 'ar-screen-composite-v1';

    const tablet = new Mesh(
      new BoxGeometry(deviceSize.width, deviceSize.height, deviceSize.depth),
      new MeshStandardMaterial({color: 0x000000})
    ) as Mesh & {material: MeshStandardMaterial};
    tablet.position.fromArray(DEFAULT_TABLET_POSITION);
    tablet.add(screen);
    scene.add(tablet);

    const pointer = new Mesh(
      new SphereGeometry(0.01),
      new MeshBasicMaterial({color: 0xff8888, transparent: true, opacity: 0.6})
    ) as Mesh & {material: MeshBasicMaterial};
    pointer.visible = false;
    pointer.position.fromArray(DEFAULT_POINTER_POSITION);
    scene.add(pointer);

    // Controls

    const cameraControls = new MyControls(camera, renderer.domElement);
    this.observer = cameraControls;
    cameraControls.addEventListener('change', () => {
      if (this.onCameraPoseUpdate) {
        this.onCameraPoseUpdate(camera.position.toArray(), camera.quaternion.toArray());
      }
    });

    const transformControls = new TransformControls(camera, renderer.domElement);
    transformControls.setMode('translate');
    transformControls.attach(tablet);
    // Hover and tool switches also fire 'change'. Only an object edit should
    // publish the phone pose to the panel's shared startup transform.
    transformControls.addEventListener('objectChange', () => {
      if (this.onTabletPoseUpdate) {
        this.onTabletPoseUpdate(tablet.position.toArray(), tablet.quaternion.toArray());
      }
    });
    const helper = transformControls.getHelper();
    scene.add(helper);
    if (!this.handheld) {
      transformControls.enabled = helper.visible = tablet.visible = false;
    } else {
      this.controls = new HandheldControls(this, cameraControls, transformControls, this.events.signal);
    }
    this.cleanup.push(() => {
      cameraControls.dispose();
      helper.removeFromParent();
      transformControls.dispose();
      renderTarget.dispose();
    });

    // MR composites the same application texture over a stereo virtual room,
    // without the handheld phone or its touch gizmo in the headset view.
    const compositeScene = new Scene();
    const compositeCamera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const composite = new Mesh(new PlaneGeometry(2, 2), screen.material.clone());
    composite.material.depthTest = false;
    composite.material.depthWrite = false;
    composite.material.onBeforeCompile = screen.material.onBeforeCompile;
    composite.material.customProgramCacheKey = screen.material.customProgramCacheKey;
    compositeScene.add(composite);
    this.cleanup.push(() => { composite.geometry.dispose(); composite.material.dispose(); });

    this.render = () => {
      if (this.disposed || !canvas.isConnected || context.isContextLost()) return;
      if (renderer.getPixelRatio() !== window.devicePixelRatio) onResize();
      const {drawingBufferWidth: width, drawingBufferHeight: height} = context;
      if (!width || !height) return;
      if (!this.handheld) {
        if (renderTarget.width !== width || renderTarget.height !== height) renderTarget.setSize(width, height);
        const eyes = this.stereoEffectEnabled ? [-0.02, 0.02] : [-0.02];
        const eyeCamera = tabletCamera;
        eyeCamera.fov = 90;
        renderTarget.scissorTest = true;
        for (let i = 0; i < eyes.length; i++) {
          const leftWidth = Math.floor(width / eyes.length);
          const eyeWidth = eyes.length === 1 ? width : i === 0 ? leftWidth : width - leftWidth;
          eyeCamera.aspect = this.applicationAspects?.[i] ?? eyeWidth / height;
          eyeCamera.updateProjectionMatrix();
          eyeCamera.position.copy(camera.position);
          eyeCamera.quaternion.copy(camera.quaternion);
          eyeCamera.translateX(eyes[i]);
          // Render target rectangles use physical pixels. Renderer setters use
          // logical pixels and would apply the display pixel ratio a second time.
          renderTarget.viewport.set(i === 0 ? 0 : leftWidth, 0, eyeWidth, height);
          renderTarget.scissor.copy(renderTarget.viewport);
          renderer.setRenderTarget(renderTarget);
          renderer.render(scene, eyeCamera);
        }
        renderer.setRenderTarget(null);
        renderer.setViewport(0, 0, window.innerWidth, window.innerHeight);
        renderer.render(compositeScene, compositeCamera);
        this.domOverlay?.update();
        return;
      }

      const rect = this.contentRect();
      if (!rect) {
        this.domOverlay?.update();
        return;
      }
      const device = this.controls!.view === 'device';
      // The optical camera is independent of both the model and its bezel.
      const pointerVisible = pointer.visible, helperVisible = helper.visible;
      tablet.visible = pointer.visible = helper.visible = false;
      const image = this.appTexture.value!.image;
      renderTarget.setSize(image.width, image.height);
      renderer.setRenderTarget(renderTarget);
      renderer.render(scene, tabletCamera);
      renderer.setRenderTarget(null);
      tablet.visible = true;
      pointer.visible = pointerVisible;
      helper.visible = helperVisible;
      const ratio = renderer.getPixelRatio();
      if (device) {
        const {x, y, width, height} = rect.viewport;
        // Three's viewport setter takes logical units. The GL clear covers
        // the whole buffer, leaving opaque black bars outside this viewport.
        renderer.setViewport(x / ratio, y / ratio, width / ratio, height / ratio);
        renderer.render(compositeScene, compositeCamera);
      } else {
        renderer.setViewport(0, 0, width / ratio, height / ratio);
        renderer.render(scene, camera);
      }
      this.domOverlay?.update();
    };

    const onResize = () => {
      const width = window.innerWidth;
      const height = window.innerHeight;
      renderer.setPixelRatio(window.devicePixelRatio);
      renderer.setSize(width, height);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    };
    window.addEventListener('resize', onResize, {signal: this.events.signal});

    this.scene = scene;
    this.camera = camera;
    this.screen = screen;
    this.tablet = tablet;
    this.pointer = pointer;
    this.tabletCamera = tabletCamera;
  }

  inject(div: HTMLElement, lost: () => void) {
    const canvas = this.renderer.domElement;
    canvas.addEventListener('webglcontextlost', lost, {signal: this.events.signal});
    div.appendChild(canvas);
  }

  contentRect() {
    // A live overlay may precede the first layer. Its starting dimensions
    // come from the profile until the app submits an actual viewport.
    const image = this.appTexture.value?.image ?? {width: this.screen.scale.x, height: this.screen.scale.y};
    const gl = this.renderer.getContext();
    return fitView(this.renderer.domElement.getBoundingClientRect(), image.width, image.height,
      gl.drawingBufferWidth, gl.drawingBufferHeight);
  }

  updateControls(time: number) {
    this.observer.update();
    this.controls?.update(time);
  }

  present(submitted: boolean, world: ReadonlyMat4, projection?: ReadonlyMat4) {
    if (submitted) {
      this.appTexture.value!.needsUpdate = true;
      if (projection) {
        const camera = this.tabletCamera;
        camera.matrix.fromArray(world);
        camera.matrix.decompose(camera.position, camera.quaternion, camera.scale);
        camera.matrixWorldNeedsUpdate = true;
        camera.projectionMatrix.fromArray(projection);
        camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
      }
    }
    this.render();
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.events.abort();
    this.controls?.cancel();
    this.domOverlay?.dispose();
    this.domOverlay = null;
    this.onTouch = this.onRelease = this.onControlsUpdate = undefined;
    this.onCameraPoseUpdate = this.onTabletPoseUpdate = this.onDeviceMove = undefined;
    this.renderer.domElement.remove();
    this.releaseCanvas();
    this.room.dispose();
    for (const cleanup of this.cleanup) cleanup();
    this.scene.traverse(object => {
      const mesh = object as Mesh;
      if (!mesh.isMesh) return;
      mesh.geometry.dispose();
      for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) material.dispose();
    });
    this.renderer.dispose();
    if (!this.renderer.getContext().isContextLost()) this.renderer.forceContextLoss();
  }

  applicationAspects: readonly number[] | null = null;

  setCanvas(canvas: HTMLCanvasElement | OffscreenCanvas) {
    this.releaseCanvas();
    const texture = new CanvasTexture(canvas);
    texture.colorSpace = SRGBColorSpace;
    this.appTexture.value = texture;
    this.fitScreen(canvas);
  }

  fitScreen(canvas: {width: number; height: number}) {
    const {width, height} = this.deviceSize;
    const scale = Math.min((width - 0.005) / canvas.width, (height - 0.005) / canvas.height);
    this.screen.scale.set(canvas.width * scale, canvas.height * scale, 1);
  }

  releaseCanvas() {
    this.appTexture.value?.dispose();
    this.appTexture.value = null;
  }

  updateCameraTransform(positionArray: ArrayLike<number>, quaternionArray: ArrayLike<number>) {
    this.camera.position.fromArray(positionArray);
    this.camera.quaternion.fromArray(quaternionArray);
  }

  updateTabletTransform(positionArray: ArrayLike<number>, quaternionArray: ArrayLike<number>) {
    this.tablet.position.fromArray(positionArray);
    this.tablet.quaternion.fromArray(quaternionArray);
  }

  updatePointerTransform(positionArray: ArrayLike<number>, quaternionArray: ArrayLike<number>) {
    this.pointer.position.fromArray(positionArray);
    this.pointer.quaternion.fromArray(quaternionArray);
  }

  touched() {
    this.pointer.material.color.setHex(0x8888ff);
    this.pointer.visible = true;
  }

  released() {
    this.pointer.material.color.setHex(0xff8888);
    this.pointer.visible = false;
  }
}
