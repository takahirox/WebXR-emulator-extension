import {BackSide, DoubleSide, Group, Matrix3, Mesh, Object3D, Ray, Raycaster, Texture, TextureLoader, Vector3} from 'three';
import type {BufferAttribute, BufferGeometry, InterleavedBuffer, InterleavedBufferAttribute, TypedArray} from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {meshSource, meshSurfaces, roomMeshes, worldTriangles, type MeshSource, type Surface} from './api/room-surfaces';
import {planeRegions} from './api/plane-regions';
import {intersectHitTestGeometry} from './api/hit-test-geometry';

interface PositionView {
  attribute: BufferAttribute | InterleavedBufferAttribute;
  contents: TypedArray;
  itemSize: number;
  count: number;
  normalized: boolean;
  stride: number;
  offset: number;
}

class RenderBuffers {
  // Three.js retains GPU buffers across detachment. Track the backing buffer
  // independently of whichever geometry currently references it.
  private readonly contents = new WeakMap<BufferAttribute | InterleavedBuffer, TypedArray>();
  private readonly positions = new WeakMap<BufferGeometry, PositionView>();

  private syncBuffer(buffer: BufferAttribute | InterleavedBuffer) {
    const previous = this.contents.get(buffer);
    const array = buffer.array;
    if (previous && previous.length === array.length && array.every((value, i) => value === previous[i])) return previous;
    if (previous) {
      // Setters and direct array writes do not bump the upload version.
      buffer.clearUpdateRanges();
      buffer.needsUpdate = true;
    }
    const contents = array.slice();
    this.contents.set(buffer, contents);
    return contents;
  }

  syncGeometry(geometry: BufferGeometry) {
    if (geometry.index) this.syncBuffer(geometry.index);
    const attribute = geometry.getAttribute('position');
    if (attribute) {
      const {itemSize, count, normalized} = attribute;
      const stride = 'data' in attribute ? attribute.data.stride : itemSize;
      const offset = 'data' in attribute ? attribute.offset : 0;
      const contents = this.syncBuffer('data' in attribute ? attribute.data : attribute);
      // Bounds belong to the geometry's view of the data, not just its bytes.
      const previous = this.positions.get(geometry);
      if (previous?.attribute === attribute) {
        const layoutChanged = previous.itemSize !== itemSize || previous.normalized !== normalized ||
          previous.stride !== stride || previous.offset !== offset;
        // Three.js caches vertex bindings by attribute identity. Release the
        // geometry's GPU state so the next draw rebinds the same attribute.
        if (layoutChanged) geometry.dispose();
        else if (previous.contents === contents && previous.count === count) return;
      }
      this.positions.set(geometry, {attribute, contents, itemSize, count, normalized, stride, offset});
    } else if (!this.positions.delete(geometry)) return;

    if (geometry.boundingSphere) geometry.computeBoundingSphere();
    if (geometry.boundingBox) geometry.computeBoundingBox();
  }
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
      buffers?.syncGeometry(mesh.geometry);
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

// A parsed Mesh may have no positions, invalid indices or only degenerate
// triangles. Only a surface the room can actually sense satisfies startup.
function hasUsableSurface(hall: Object3D) {
  return new RoomFrame(hall).meshes.some(surface =>
    Array.from(surface.matrix).every(Number.isFinite) && surface.vertices.every(Number.isFinite));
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
  private readonly buffers = new RenderBuffers();
  private asset: Object3D | null = null;
  private generation = 0;
  private revision?: {time: number; frame: RoomFrame};
  private disposed = false;

  get hall() { return this.asset; }
  set hall(value: Object3D | null) {
    if (this.disposed || (value !== null && value === this.mountedHall)) return;
    // An explicit clear also cancels a load before the first hall mounts.
    this.generation++;
    this.revision = undefined;
    this.asset?.removeFromParent();
    this.asset = value;
    if (value) this.root.add(value);
  }

  // Keep ownership across temporary detachment, but only sense the rendered tree.
  private get mountedHall() {
    for (let parent = this.asset?.parent; parent; parent = parent.parent) {
      if (parent === this.root) return this.asset;
    }
    return null;
  }

  // Presentation and XR callbacks use the same document's animation timestamp.
  // Always resample on the next frame, even for unversioned buffer edits.
  frame(time: number) {
    const hall = this.mountedHall;
    if (!hall) {
      this.revision = undefined;
      return null;
    }
    if (this.revision?.time !== time) this.revision = {time, frame: new RoomFrame(hall, this.buffers)};
    return this.revision.frame;
  }

  // Independent source-mesh oracle for the browser contract and application probes.
  raycastSource(origin: ArrayLike<number>, direction: ArrayLike<number>) {
    const hall = this.mountedHall;
    if (!hall) return [];
    const raycaster = new Raycaster(new Vector3().fromArray(origin), new Vector3().fromArray(direction).normalize());
    hall.updateWorldMatrix(true, true);
    return raycaster.intersectObjects(roomMeshes(hall), false).map(hit => ({...hit,
      normal: hit.face!.normal.clone().applyMatrix3(new Matrix3().getNormalMatrix(hit.object.matrixWorld)).normalize()}));
  }

  async load(buffer: ArrayBuffer, mode: 'initial' | 'replace' = 'replace') {
    if (this.disposed || (mode === 'initial' && this.asset)) return false;
    // Responses to one pending request race to mount the first usable hall.
    // A failed parse must not cancel a valid response already being parsed.
    const generation = mode === 'initial' ? this.generation : ++this.generation;
    const loader = new GLTFLoader();
    loader.register(parser => {
      // ImageBitmapLoader fetches embedded blob URLs under connect-src. Use
      // image elements so the room retains its existing img-src CSP contract.
      parser.textureLoader = new TextureLoader(parser.options.manager)
        .setCrossOrigin(parser.options.crossOrigin)
        .setRequestHeader(parser.options.requestHeader);
      return {name: 'WEBXR_emulator_image_textures'};
    });
    let gltf;
    try {
      // Copy into this realm and handle both synchronous and deferred parse failures.
      gltf = await loader.parseAsync(new Uint8Array(buffer).slice().buffer, '');
    } catch {
      return false;
    }
    if (!gltf.scene) return false;
    if (generation !== this.generation || (mode === 'initial' && !hasUsableSurface(gltf.scene))) {
      releaseHall(gltf.scene);
      return false;
    }
    if (this.asset) releaseHall(this.asset);
    this.hall = gltf.scene;
    return true;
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
