import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {BackSide, BufferGeometry, DoubleSide, Float32BufferAttribute, Group, InterleavedBuffer, InterleavedBufferAttribute, Mesh, MeshBasicMaterial, Raycaster, Vector3} from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {VirtualRoom} from '../src/polyfill/VirtualRoom';

function triangle(z: number) {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute([-3,-2,0, 3,-2,0, -1,3,0], 3));
  const mesh = new Mesh(geometry, new MeshBasicMaterial());
  mesh.position.z = z;
  return mesh;
}

const origin = [0, 0, 0], forward = [0, 0, -1];

test('one revision shares rendering, nearest hits and depth across late load, edits and removal', () => {
  const room = new VirtualRoom(), hall = new Group(), parent = new Group();
  assert.equal(room.frame(1), null);
  const near = triangle(-2), far = triangle(-5);
  hall.add(far, parent); parent.add(near);
  room.hall = hall;
  assert.equal(hall.parent, room.root);
  const first = room.frame(1)!;
  assert.equal(room.frame(1), first);
  assert.deepEqual(first.hitTest(origin, forward, ['point']), []);
  assert.deepEqual(first.hitTest(origin, forward, ['mesh']).map(h => h.distance), [2, 5]);
  assert.deepEqual(first.hitTest(origin, forward, ['plane']).map(h => h.distance), [2, 5]);
  assert.equal(first.depthDistance(origin, forward), 2);
  assert.equal(first.meshes, room.frame(1)!.meshes);
  assert.equal(first.planes, room.frame(1)!.planes);
  parent.position.z = -1;
  const moved = room.frame(2)!;
  assert.notEqual(moved.meshes, first.meshes);
  assert.equal(moved.depthDistance(origin, forward), 3);
  const positions = near.geometry.getAttribute('position');
  for (let i = 0; i < 3; i++) positions.setZ(i, -1);
  assert.equal(moved.hitTest(origin, forward, ['plane'])[0].distance, 3, 'lazy plane uses captured vertices');
  const edited = room.frame(3)!;
  assert.equal(edited.depthDistance(origin, forward), 4);
  assert.deepEqual(edited.hitTest(origin, forward, ['mesh', 'plane']).map(h => h.distance), [4, 4, 5, 5]);
  parent.remove(near);
  assert.equal(room.frame(4)!.depthDistance(origin, forward), 5);
  assert.equal(room.frame(4)!.planes.length, first.planes.length / 2);
  room.hall = null;
  assert.equal(hall.parent, null);
  assert.equal(room.frame(4), null);
  room.hall = hall;
  let released = false;
  far.geometry.addEventListener('dispose', () => { released = true; });
  room.dispose();
  assert(released);
  assert.equal(room.frame(5), null);
  assert.equal(room.root.children.length, 0);
});

test('detaching the hall stops sensing and reattaching it samples its new transform', () => {
  const room = new VirtualRoom(), hall = triangle(-2);
  room.hall = hall;
  const first = room.frame(1)!;
  assert.equal(first.depthDistance(origin, forward), 2);

  room.root.remove(hall);
  assert.equal(room.frame(1), null, 'detachment invalidates the cached frame');
  assert.equal(room.frame(2), null);
  assert.deepEqual(room.raycastSource(origin, forward), []);

  hall.position.z = -4;
  room.root.add(hall);
  const restored = room.frame(2)!;
  assert.equal(restored.meshes.length, first.meshes.length);
  assert.equal(restored.planes.length, first.planes.length);
  assert.deepEqual(restored.hitTest(origin, forward, ['mesh', 'plane']).map(h => h.distance), [4, 4]);
  assert.equal(restored.depthDistance(origin, forward), 4);
  assert.equal(room.raycastSource(origin, forward)[0]?.distance, 4);
});

test('only edited buffers require uploads and position edits refresh both cached bounds', () => {
  const room = new VirtualRoom(), geometry = new BufferGeometry();
  const data = new InterleavedBuffer(new Float32Array([-1,-1,-2,0, 1,-1,-2,0, 0,1,-2,0]), 4);
  const position = new InterleavedBufferAttribute(data, 3, 0);
  geometry.setAttribute('position', position);
  geometry.setIndex([0, 1, 2]);
  const index = geometry.index!;
  room.hall = new Mesh(geometry, new MeshBasicMaterial());
  room.frame(1);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  const versions = () => [data.version, index.version];
  const [p, i] = versions();
  room.frame(2);
  assert.deepEqual(versions(), [p, i]);
  for (let v = 0; v < position.count; v++) position.setX(v, position.getX(v) + 6);
  room.frame(3);
  assert.deepEqual(versions(), [p + 1, i]);
  assert.equal(geometry.boundingBox!.min.x, 5);
  assert.equal(geometry.boundingSphere!.center.x, 6);
  index.array[2] = 0;
  room.frame(4);
  assert.deepEqual(versions(), [p + 1, i + 1]);
});

test('switching position offsets in the same interleaved buffer refreshes cached bounds', () => {
  const room = new VirtualRoom(), geometry = new BufferGeometry();
  const data = new InterleavedBuffer(new Float32Array([
    5,-1,-2, -1,-1,-2,
    7,-1,-2,  1,-1,-2,
    6, 1,-2,  0, 1,-2,
  ]), 6);
  geometry.setAttribute('position', new InterleavedBufferAttribute(data, 3, 0));
  room.hall = new Mesh(geometry, new MeshBasicMaterial());
  room.frame(1);
  geometry.computeBoundingBox();
  assert.equal(room.raycastSource(origin, forward).length, 0); // Also caches the sphere.

  geometry.setAttribute('position', new InterleavedBufferAttribute(data, 3, 3));
  const frame = room.frame(2)!;
  assert.equal(room.raycastSource(origin, forward)[0]?.distance, 2);
  assert.equal(frame.hitTest(origin, forward, ['mesh'])[0]?.distance, 2);
  assert.equal(frame.depthDistance(origin, forward), 2);
  assert.equal(geometry.boundingBox!.min.x, -1);
  assert.equal(geometry.boundingSphere!.center.x, 0);
  assert.equal(data.version, 0, 'changing the view does not require uploading unchanged data');
});

test('decorative and editing subtrees never produce sensing candidates', () => {
  const room = new VirtualRoom(), hall = new Group();
  room.root.add(triangle(-1)); // A presentation sibling.
  for (const name of ['sky', 'gizmo', 'helper']) {
    const group = new Group(); group.name = name; group.add(triangle(-1)); hall.add(group);
  }
  const helper = triangle(-1); helper.userData.helper = true; hall.add(helper);
  room.hall = hall;
  const frame = room.frame(0)!;
  assert.equal(frame.depthDistance(origin, forward), null);
  assert.deepEqual(frame.hitTest(origin, forward, ['plane', 'mesh']), []);
  assert.equal(frame.meshes.length + frame.planes.length, 0);
});

test('depth matches Three.js raycasting under reflection, oblique transforms and material culling', () => {
  const room = new VirtualRoom(), hall = new Group(), mesh = triangle(-2);
  room.hall = hall; hall.add(mesh);
  mesh.rotation.y = 0.35; mesh.scale.set(-1.2, 0.9, 1.1);
  function compare(time: number, expected: number | null) {
    const distance = new Raycaster(new Vector3(), new Vector3(0,0,-1)).intersectObject(mesh)[0]?.distance ?? null;
    assert(Math.abs((distance ?? -1) - (expected ?? -1)) < 1e-8);
    const frame = room.frame(time)!;
    assert(Math.abs((frame.depthDistance(origin, forward) ?? -1) - (distance ?? -1)) < 1e-8);
    assert.equal(frame.hitTest(origin, forward, ['mesh']).length, 1, 'mesh hits stay double-sided');
  }
  hall.updateMatrixWorld(true);
  compare(1, 2);
  mesh.material.side = BackSide; compare(2, null);
  mesh.material.side = DoubleSide; compare(3, 2);
  mesh.geometry.setDrawRange(0, 0); compare(4, null);
});

for (const indexed of [false, true]) {
  test(`depth starts at the effective draw or group offset (${indexed ? 'indexed' : 'nonindexed'})`, () => {
    const room = new VirtualRoom(), geometry = new BufferGeometry();
    // Only the triple starting at offset 1 covers the ray.
    const vertices = [[-2,-1,-2], [-1,-1,-2], [1,-1,-2], [0,1,-2]];
    if (indexed) {
      vertices.reverse();
      geometry.setIndex([3, 2, 1, 0]);
    }
    geometry.setAttribute('position', new Float32BufferAttribute(vertices.flat(), 3));
    const front = new MeshBasicMaterial(), back = new MeshBasicMaterial({side: BackSide});
    const mesh = new Mesh(geometry, front);
    room.hall = mesh;
    function compare(time: number, expected: number | null) {
      const frame = room.frame(time)!;
      const source = room.raycastSource(origin, forward)[0]?.distance ?? null;
      assert.equal(source, expected);
      assert.equal(frame.depthDistance(origin, forward), source);
      assert.equal(frame.meshes.length, 0, 'depth-only triangles stay out of mesh detection');
      assert.equal(frame.planes.length, 0, 'depth-only triangles stay out of plane detection');
    }
    geometry.setDrawRange(1, 3);
    compare(1, 2);
    room.hall = new Mesh(geometry, [back, front]);
    geometry.setDrawRange(0, 4);
    geometry.addGroup(1, 3, 1);
    compare(2, 2);
    geometry.groups[0].materialIndex = 0;
    compare(3, null);
    geometry.clearGroups();
    geometry.addGroup(0, 4, 1);
    geometry.setDrawRange(1, 3);
    compare(4, 2);
  });
}

test('packaged hall depth agrees with the independent source raycaster over a full 32 × 32 view', async () => {
  const data = await readFile(new URL('../assets/hall_empty.glb', import.meta.url));
  const loader = new GLTFLoader().register(() => ({name: 'test_material', loadMaterial: async () => new MeshBasicMaterial({side: DoubleSide})}));
  const {scene} = await loader.parseAsync(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), '');
  const room = new VirtualRoom();
  room.hall = scene;
  const frame = room.frame(1)!, camera = new Vector3(0, 1.6, 0);
  const meshes: Mesh[] = [];
  scene.traverse(object => { if (object instanceof Mesh && object.name !== 'sky') meshes.push(object); });
  let hits = 0, maxError = 0;
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
    const direction = new Vector3((x + 0.5) / 16 - 1, 1 - (y + 0.5) / 16, -1).normalize();
    const expected = new Raycaster(camera, direction).intersectObjects(meshes, false)[0];
    const distance = frame.depthDistance(camera.toArray(), direction.toArray());
    if (!expected) { assert.equal(distance, null); continue; }
    assert.notEqual(distance, null);
    hits++;
    maxError = Math.max(maxError, Math.abs(distance! - expected.distance));
  }
  assert(hits > 0);
  assert(maxError < 1e-6, `maximum ray distance error ${maxError} m`);
  console.log('hall depth comparison', {hits, maxError});
});

function asset(name: string) {
  return new TextEncoder().encode(JSON.stringify({
    asset: {version: '2.0'}, scenes: [{name, nodes: []}], scene: 0
  })).buffer;
}

test('clearing the hall cancels the first pending load', async () => {
  const room = new VirtualRoom();
  room.load(asset('pending'));
  room.hall = null;
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(room.root.children.length, 0);
  assert.equal(room.hall, null);
  assert.equal(room.frame(1), null);
});

test('late loader callbacks cannot replace a newer hall or revive a disposed room', async () => {
  const room = new VirtualRoom();
  room.load(asset('old'));
  room.load(asset('current'));
  assert.equal(room.frame(0), null);
  // Embedded, texture-free glTF parsing completes in the promise queue.
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(room.hall?.name, 'current');
  assert.equal(room.root.children.length, 1);
  const frame = room.frame(0);
  assert(frame);
  room.load(asset('replacement'));
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(room.hall?.name, 'replacement');
  assert.equal(room.root.children.length, 1);
  assert.notEqual(room.frame(0), frame);
  room.load(asset('late'));
  room.dispose();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(room.frame(1), null);
  assert.equal(room.root.children.length, 0);
});
