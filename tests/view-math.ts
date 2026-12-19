import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {test} from 'node:test';
import {mat4, vec3} from 'gl-matrix';
import ts from 'typescript';
import {applyOffset, inverseRigidTransform, offsetBounds, relativeTransform, rigidTransform, transformComponents} from '../src/polyfill/math/transforms';
import {eyeProjection, eyeViewport, quadProjection, rayProjection, tabletCoordinates, tabletRay, viewerMatrices, viewTransforms, unprojectRay} from '../src/polyfill/math/views';

function near(actual: ArrayLike<number>, expected: ArrayLike<number>, tolerance = 1e-6) {
  assert.equal(actual.length, expected.length);
  for (let i = 0; i < expected.length; i++) {
    assert(Math.abs(actual[i] - expected[i]) < tolerance, `[${i}] ${actual[i]} != ${expected[i]}`);
  }
}

test('numeric modules only depend on each other and gl-matrix and compile without browser globals', () => {
  const files = ['math', 'simulation'].flatMap(name => {
    const directory = 'src/polyfill/' + name;
    return readdirSync(directory).filter(file => file.endsWith('.ts')).map(file => directory + '/' + file);
  });
  assert(files.length > 0);
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    for (const {fileName} of ts.preProcessFile(source, true, true).importedFiles) {
      assert(fileName === 'gl-matrix' || files.includes(path.posix.join(path.posix.dirname(file), fileName + '.ts')),
        `${file} imports ${fileName}`);
    }
  }
  const program = ts.createProgram(files, {
    target: ts.ScriptTarget.ES2018, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true, noEmit: true, lib: ['lib.es2018.d.ts'], types: [],
  });
  assert.deepEqual(ts.getPreEmitDiagnostics(program).map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n')), []);
});

const identity = mat4.create();
const rotation = [0, 0, 0, 1] as const;
const unit = [1, 1, 1] as const;

test('rigid transform normalizes without mutating inputs or rounding the private geometry', () => {
  const q = [0, 2, 0, 2] as const;
  const transform = rigidTransform([1 + 2 ** -30, -2, 3, 1], q)!;
  assert.deepEqual(q, [0, 2, 0, 2]);
  near(transform.rotation, [0, Math.SQRT1_2, 0, Math.SQRT1_2]);
  const {position, rotation} = transformComponents(transform.matrix);
  assert.equal(position[0], 1 + 2 ** -30);
  near(rotation, transform.rotation);
  const inverse = inverseRigidTransform(transform.matrix)!;
  near(mat4.multiply(new Array(16), inverse, transform.matrix), identity, 1e-14);
});

test('nested reference offsets compose in local axes and bounds use the inverse cumulative offset', () => {
  const parent = rigidTransform([1, 0, 3, 1], [0, 1, 0, 1])!.matrix;
  const child = mat4.fromTranslation(mat4.create(), [2, 0, 0]);
  const world = applyOffset(parent, child);
  near(mat4.getTranslation(vec3.create(), world), [1, 0, 1]);
  near(relativeTransform(world, parent)!, child);
  near(relativeTransform(parent, world)!, mat4.fromTranslation(mat4.create(), [-2, 0, 0]));
  const bounds = offsetBounds([[1, 0, 1], [2, 0, 1]], world)!;
  near(bounds[0], [0, 0, 0]);
  near(bounds[1], [0, 0, 1]);
});

test('mono and stereo projections match the existing frusta and odd viewport split', () => {
  assert.deepEqual(eyeViewport('none', 801, 400), {x: 0, y: 0, width: 801, height: 400});
  assert.deepEqual(eyeViewport('left', 801, 400), {x: 0, y: 0, width: 400, height: 400});
  assert.deepEqual(eyeViewport('right', 801, 400), {x: 400, y: 0, width: 401, height: 400});
  const mono = eyeProjection('none', 800, 400, Math.PI / 2, 1, 9);
  near(mono.matrix, [0.5, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1.25, -1, 0, 0, -2.25, 0]);
  for (const [eye, width] of [['left', 400], ['right', 401]] as const) {
    const projection = eyeProjection(eye, 801, 400, Math.PI / 2, 0.1, 1000);
    assert.equal(projection.aspect, width / 400);
    assert.deepEqual(projection.matrix, mat4.perspective(mat4.create(), Math.PI / 2, width / 400, 0.1, 1000));
  }
  // Inline render state permits reversed near/far and a custom vertical FOV.
  const inline = eyeProjection('none', 320, 480, Math.PI / 3, 10, 1);
  near([inline.matrix[0], inline.matrix[5], inline.matrix[10]], [1.5 * Math.sqrt(3), Math.sqrt(3), 11 / 9]);
});

test('rotated viewer keeps local eye separation and independent world and reference snapshots', () => {
  const viewer = viewerMatrices([1, 2, 3], [0, Math.SQRT1_2, 0, Math.SQRT1_2], unit)!;
  const relative = mat4.fromTranslation(mat4.create(), [0, 1, 0]);
  for (const [view, x] of [[viewer.left, -0.02], [viewer.view, 0], [viewer.right, 0.02]] as const) {
    const snapshot = viewTransforms(relative, viewer.view, view)!;
    near(mat4.getTranslation(vec3.create(), snapshot.world), [1, 2, 3 - x]);
    near(mat4.getTranslation(vec3.create(), snapshot.relative), [x, 1, 0]);
    snapshot.world[12] = 100;
    near(mat4.getTranslation(vec3.create(), viewTransforms(relative, viewer.view, view)!.world), [1, 2, 3 - x]);
  }
});

test('inverse projection maps top-left UV to world rays and back through a translated, rotated view', () => {
  const viewer = viewerMatrices([2, 1, -1], [0, Math.SQRT1_2, 0, Math.SQRT1_2], unit)!;
  const projection = eyeProjection('none', 600, 400, Math.PI / 2, 0.1, 100).matrix;
  const camera = rayProjection(projection, viewer.world)!;
  near(camera.origin, [2, 1, -1]);
  near(unprojectRay(camera, 0.5, 0.5)!.direction, [-1, 0, 0]);
  for (const [u, v] of [[0, 0], [0.5, 0.5], [0.25, 0.75], [0.99, 0.01]]) {
    const {direction, depthScale} = unprojectRay(camera, u, v)!;
    const point = vec3.scaleAndAdd(vec3.create(), camera.origin, direction, 2 / depthScale);
    vec3.transformMat4(point, point, viewer.view);
    near([point[2]], [-2]);
    vec3.transformMat4(point, point, projection);
    near([(point[0] + 1) / 2, (1 - point[1]) / 2], [u, v]);
  }
});

test('quad projection applies the space, layer size and view before perspective division', () => {
  const projection = eyeProjection('none', 800, 400, Math.PI / 2, 1, 9).matrix;
  const viewer = mat4.fromTranslation(mat4.create(), [1, 0, 0]);
  const space = mat4.fromTranslation(mat4.create(), [1, 2, -3]);
  const layer = mat4.fromTranslation(mat4.create(), [0, -2, 0]);
  const matrix = quadProjection(projection, viewer, space, layer, 4, 2);
  near(vec3.transformMat4(vec3.create(), [1, 1, 0], matrix), [1 / 3, 1 / 3, 0.5]);
});

test('legacy handheld contact, axis sign, physical aspect and ray origin remain unchanged', () => {
  const contact = tabletCoordinates(identity, [0.0125, -0.025, 0.005], rotation, 0.05, 0.1);
  assert(contact.touching);
  near([contact.x, contact.y], [0.5, -0.5]);
  assert(!tabletCoordinates(identity, [0, 0, 0.011], rotation, 0.05, 0.1).touching);
  const tablet = mat4.fromTranslation(mat4.create(), [0, 1.6, -0.2]);
  const ray = tabletRay(tablet, contact.x, -contact.y, 0.05, 0.1);
  near(mat4.getTranslation(vec3.create(), ray), [0.025, 1.55, -0.3]);
  near([-ray[8], -ray[9], -ray[10]], vec3.normalize(vec3.create(), [0.25, -0.5, -1]));
});

test('degenerate transforms, non-invertible projections and invalid ray coordinates have no numeric result', () => {
  for (const n of [0, NaN, Infinity, 1e308, 1e-300]) assert.equal(rigidTransform(rotation, [0, n, 0, 0]), null);
  const singular = new Float32Array(16);
  assert.equal(relativeTransform(identity, singular), null);
  assert.equal(viewerMatrices(unit, rotation, [1, 0, 1]), null);
  assert.equal(viewTransforms(identity, identity, singular), null);
  assert.equal(rayProjection(singular, identity), null);
  assert.equal(rayProjection(eyeProjection('none', 0, 400, Math.PI / 2, 1, 9).matrix, identity), null);
  const camera = rayProjection(eyeProjection('none', 400, 400, Math.PI / 2, 1, 9).matrix, identity)!;
  for (const n of [-1, 1, Infinity, NaN]) {
    assert.equal(unprojectRay(camera, n, 0), null);
    assert.equal(unprojectRay(camera, 0, n), null);
  }
});
