import {BackSide, DoubleSide, Group, Matrix3, Mesh, Object3D, Ray, Raycaster, Texture, TextureLoader, Vector3} from 'three';
import type {BufferAttribute, BufferGeometry, InterleavedBufferAttribute, TypedArray} from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {meshSource, meshSurfaces, roomMeshes, worldTriangles, type MeshSource, type Surface} from './api/room-surfaces';
import {planeRegions} from './api/plane-regions';
import {intersectHitTestGeometry} from './api/hit-test-geometry';

type RenderBuffers = WeakMap<BufferGeometry, {position?: TypedArray; index?: TypedArray}>;

// Three.js uploads by version, but BufferAttribute setters and direct array
// writes do not bump it. Keep only the last buffer contents across frames.
function syncBuffer(attribute: BufferAttribute | InterleavedBufferAttribute, previous?: TypedArray) {
  const buffer = 'data' in attribute ? attribute.data : attribute;
  const array = buffer.array;
  if (previous && previous.length === array.length && array.every((value, i) => value === previous[i])) return previous;
  if (previous) {
    buffer.clearUpdateRanges();
    buffer.needsUpdate = true;
  }
  return array.slice();
}

function syncGeometry(geometry: BufferGeometry, buffers: RenderBuffers) {
  const previous = buffers.get(geometry);
  const attribute = geometry.getAttribute('position');
  const position = attribute && syncBuffer(attribute, previous?.position);
  const index = geometry.index ? syncBuffer(geometry.index, previous?.index) : undefined;
  if (position !== previous?.position) {
    if (geometry.boundingSphere) geometry.computeBoundingSphere();
    if (geometry.boundingBox) geometry.computeBoundingBox();
  }
  buffers.set(geometry, {position, index});
}

/** Numeric geometry for one animation frame. No session objects or tracking state. */
export class RoomFrame {
  private readonly sources: MeshSource[];
  private world?: ReturnType<typeof worldTriangles>;
  private meshRegions?: Surface[];
  private planeRegions?: Surface[];

  constructor(hall: Object3D, buffers?: RenderBuffers) {
    hall.updateWorldMatrix(true, true);
    this.sources = roomMeshes(hall).map(mesh => {
      if (buffers) syncGeometry(mesh.geometry, buffers);
      return meshSource(mesh);
    });
  }

  private get triangles() { return this.world ??= this.sources.flatMap(worldTriangles); }
  get meshes() { return this.meshRegions ??= meshSurfaces(this.triangles); }
  get planes() { return this.planeRegions ??= this.sources.flatMap(planeRegions); }

  hitTest(origin: ArrayLike<number>, direction: ArrayLike<number>, types: readonly string[]) {
    return intersectHitTestGeometry(origin, direction, this, types);
  }

  // Return ray length. The view's projection supplies the camera-plane scale.
  depthDistance(origin: ArrayLike<number>, direction: ArrayLike<number>) {
    const ray = new Ray(new Vector3().fromArray(origin), new Vector3().fromArray(direction).normalize());
    const point = new Vector3();
    let nearest = Infinity;
    for (const {points, depthSide} of this.triangles) {
      if (depthSide === undefined) continue;
      const [a, b, c] = points;
      const hit = depthSide === BackSide ? ray.intersectTriangle(c, b, a, true, point)
        : ray.intersectTriangle(a, b, c, depthSide !== DoubleSide, point);
      if (hit) nearest = Math.min(nearest, hit.distanceToSquared(ray.origin));
    }
    return nearest === Infinity ? null : Math.sqrt(nearest);
  }
}

function releaseHall(hall: Object3D) {
  hall.removeFromParent();
  const resources = new Set<{dispose(): void}>();
  hall.traverse(object => {
    const mesh = object as Mesh;
    if (!mesh.isMesh) return;
    resources.add(mesh.geometry);
    for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      resources.add(material);
      for (const value of Object.values(material)) if (value instanceof Texture) resources.add(value);
    }
  });
  for (const resource of resources) resource.dispose();
}

export class VirtualRoom {
  readonly root = new Group();
  private readonly buffers: RenderBuffers = new WeakMap();
  private asset: Object3D | null = null;
  private generation = 0;
  private revision?: {time: number; frame: RoomFrame};
  private disposed = false;

  get hall() { return this.asset; }
  set hall(value: Object3D | null) {
    if (this.disposed || value === this.asset) return;
    this.generation++;
    this.revision = undefined;
    this.asset?.removeFromParent();
    this.asset = value;
    if (value) this.root.add(value);
  }

  // Presentation and XR callbacks use the same document's animation timestamp.
  // Always resample on the next frame, even for unversioned buffer edits.
  frame(time: number) {
    if (!this.asset) return null;
    if (this.revision?.time !== time) this.revision = {time, frame: new RoomFrame(this.asset, this.buffers)};
    return this.revision.frame;
  }

  // Independent source-mesh oracle for the browser contract and application probes.
  raycastSource(origin: ArrayLike<number>, direction: ArrayLike<number>) {
    const raycaster = new Raycaster(new Vector3().fromArray(origin), new Vector3().fromArray(direction).normalize());
    this.asset?.updateWorldMatrix(true, true);
    return raycaster.intersectObjects(roomMeshes(this.asset), false).map(hit => ({...hit,
      normal: hit.face!.normal.clone().applyMatrix3(new Matrix3().getNormalMatrix(hit.object.matrixWorld)).normalize()}));
  }

  load(buffer: ArrayBuffer) {
    if (this.disposed) return;
    const generation = ++this.generation;
    const loader = new GLTFLoader();
    loader.register(parser => {
      // ImageBitmapLoader fetches embedded blob URLs under connect-src. Use
      // image elements so the room retains its existing img-src CSP contract.
      parser.textureLoader = new TextureLoader(parser.options.manager)
        .setCrossOrigin(parser.options.crossOrigin)
        .setRequestHeader(parser.options.requestHeader);
      return {name: 'WEBXR_emulator_image_textures'};
    });
    // The extension bridge can supply a buffer from another realm.
    loader.parse(new Uint8Array(buffer).slice().buffer, '', gltf => {
      if (generation !== this.generation) return releaseHall(gltf.scene);
      if (this.asset) releaseHall(this.asset);
      this.hall = gltf.scene;
    }, error => {
      if (generation === this.generation) console.error(error);
    });
  }

  dispose() {
    this.disposed = true;
    this.generation++;
    this.root.removeFromParent();
    if (this.asset) releaseHall(this.asset);
    this.asset = null;
    this.revision = undefined;
  }
}
