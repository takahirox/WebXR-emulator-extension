# Hit-test subscriptions and virtual-room placement

Issue [#53](https://github.com/takahirox/WebXR-emulator-extension/issues/53) completes subscriptions, rays, results and their lifetime for Quest MR and Android AR. It keeps `hit-test` enabled for these `immersive-ar` profiles. Required-feature rejection and optional omission in Quest VR/inline are emulator policy. The room is simulated environmental data; feature-point generation remains deferred.

The normative baseline remains [Hit Test WD 2025-12-11](https://www.w3.org/TR/2025/WD-webxr-hit-test-1-20251211/), [Device CRD 2026-06-09](https://www.w3.org/TR/2026/CRD-webxr-20260609/) and [WebIDL 622910c](https://raw.githubusercontent.com/whatwg/webidl/622910c67c724e362f71e8255a0380bade261acb/index.bs). No specification revision was advanced.

Request methods return Promises, including binding failures. They validate the receiver, then convert dictionary members in IDL order (`entityTypes`, `offsetRay`, `space`/`profile`), including inherited members, iterable values, enum coercion and DOMString profiles. Conversion captures the iterator and its `next` once; conversion failure propagates without IteratorClose. Genuine spaces and rays work across separately injected same-origin realms. Forged objects and proxies reject. After conversion, an absent feature rejects with `NotSupportedError`, then an enabled ended session rejects with `InvalidStateError`. Conversion failures install no subscriptions. Foreign subscription spaces reject as an explicit emulator policy, not a request step attributed to the draft.

Rays distinguish the one-argument genuine-transform overload from dictionary arguments. Origin coordinates use unrestricted double; direction coordinates use restricted double. Both dictionaries finish conversion before homogeneous-coordinate and zero-direction validation. Normalization scales very large finite vectors safely. Public points retain identity and readonly data. Matrices retain identity until transfer detaches the buffer, then regenerate from geometric data; mutable exported arrays never drive subscription geometry. This follows the pinned ray algorithm and [Chromium f842f52's detachment handling](https://github.com/chromium/chromium/blob/f842f52ef39fd97b449eb27cff414bf05a98ddce/third_party/blink/renderer/modules/xr/xr_ray.cc).

## Shared hall geometry

[VirtualRoom](../src/polyfill/VirtualRoom.ts) owns the loaded hall and mounts it under the existing presentation scene. The renderer and the XR session use the same document animation timestamp to select a room revision. It captures mesh coordinates and world transforms before input events. Each new frame resamples the hall so edits to positions or indices, rigid motion, scaling and removal take effect even without a buffer version change. A late load replaces the previous hall in both rendering and sensing. Superseded loads and callbacks after disposal cannot attach another hall.

[Source triangles](../src/polyfill/api/room-surfaces.ts) and [convex plane regions](../src/polyfill/api/plane-regions.ts) are derived on demand. Regular and transient subscriptions filter these collections independently and sort hits nearest first. A convex region contributes at most one hit. Coincident plane and mesh hits retain their respective types. Point requests have no candidates. Poses use the surface normal as +Y. Rotation about that normal remains unspecified. Each session owns its detected objects, change timestamps and frame membership snapshots.

Hit testing now intersects the original world coordinates directly, avoiding rounding through the published Float32 pose at triangle edges. CPU depth uses the nearest source triangle with the source material's face culling and the existing per-view camera-plane scaling. The [numeric comparison](../tests/room-frame.ts) checks all 1,024 rays of a hall view against Three.js mesh raycasting. Browser probes retain the source raycaster as an independent reference. The decorative sky and editing helpers are excluded. The [authored play area](../src/polyfill/virtual-play-area.ts) is unchanged.

## Subscription lifetime

Sources and results cannot be constructed by applications. Public operations/accessors use shared private brands, enumerable configurable prototype descriptors and readonly attributes. Transient results expose a stable frozen array retaining the original input source and hit objects; frame operations return fresh outer arrays. Cancelling removes backend subscriptions immediately while preserving the computed current-frame map. Later frames reject missing entries. Shutdown deactivates all sources and releases backend maps, including across restart. Hit-result pose and anchor operations still require the originating frame to be active.

## Requirement corrections retained for downstream Issue/PR work

The original AI implementation assumed empty `entityTypes` and any list containing `point` must reject with `NotSupportedError`. The correction is to accept and retain supplied lists: empty lists produce no hits, point-only lists have no candidates without point data, and mixed lists still return plane/mesh results. Primary evidence is the pinned Hit Test §§3–7 effective-list and candidate-filtering algorithms; there is no explicit unsupported-type exception establishing the earlier assumption. The legacy conformance assertion now tests an accepted point subscription with no hits.

The original ray implementation treated all coordinates as already numeric and finite. WebIDL's pinned numeric conversions and Hit Test §9 instead distinguish unrestricted-double DOMPointInit origin members from restricted-double XRRayDirectionInit members. Nonfinite origin coordinates are legal (and have no finite virtual-room intersection); nonfinite direction members fail binding conversion. Null dictionaries use defaults; null numeric members convert to zero. These corrections preserve the compatibility goal and require no approval or independent AI review. This node does not edit the Issue or author a PR, per its execution instructions; downstream authors should retain these corrections.

An early documentation draft incorrectly attributed source removal at shutdown to an explicit Hit Test WD shutdown rule. The corrected explanation separates the emulator's required cleanup policy from Hit Test §4's inactive-cancel rule; the pinned WPT `source_cancel` comment explicitly leaves post-end behavior unspecified. Cleanup and the adapted inactive-source assertion remain required. A fixture also initially assumed `XRInputSourceArray` exposed Array's `includes`; the pinned Device CRD's iterable/indexed collection IDL instead requires consuming its iterator. The observer now uses `Array.from`, without changing production input behavior or weakening touch acceptance.

## Reproduce

Install locked dependencies and obtain desktop Chromium plus the official Firefox/geckodriver described in [Firefox reproduction](firefox-runtime.md#reproduce). The actual extension and genuine DevTools panel routes are required.

```sh
npm ci
npm run build:firefox
npm run test:environment
npm run test:hit-test:chromium
WEBXR_FIREFOX_EXECUTABLE="$PWD/test-results/browser-tools/Firefox.app/Contents/MacOS/firefox" \
WEBXR_GECKODRIVER="$PWD/test-results/browser-tools/geckodriver" \
npm run test:hit-test:firefox
npm run test:hit-test-applications:chromium
WEBXR_FIREFOX_EXECUTABLE="$PWD/test-results/browser-tools/Firefox.app/Contents/MacOS/firefox" \
WEBXR_GECKODRIVER="$PWD/test-results/browser-tools/geckodriver" \
npm run test:hit-test-applications:firefox
npx tsx tests/reference-space-browser.ts chromium planes
WEBXR_FIREFOX_EXECUTABLE="$PWD/test-results/browser-tools/Firefox.app/Contents/MacOS/firefox" \
WEBXR_GECKODRIVER="$PWD/test-results/browser-tools/geckodriver" \
npx tsx tests/reference-space-browser.ts firefox planes
git diff --check
```

`WEBXR_CHROMIUM_EXECUTABLE` optionally selects an absolute Chromium executable. `WEBXR_HIT_TEST_APP=android:sample` selects one application/profile for diagnosis; accepted values are `quest:sample`, `quest:three`, `android:sample` and `android:three`. Omit it to run all four combinations per browser. Browser runs execute sequentially because desktop focus is part of the real panel/pointer route. Reports and screenshots are saved in ignored `test-results/`; the versioned [execution record](webxr-hit-test-validation-2026-10-24.json) identifies preserved evidence and exact tested source/bundle/browser hashes. No generic verification rerun or independent AI re-review is required.

## WPT adaptations and observation

WPT revision `e1859580b5fcf74940a18d2f783296b4961035e3` is preserved. `test:wpt` does not select hit-test cases. The focused selector explicitly serves and executes `xrRay_constructor.https.html` and `xrRay_matrix.https.html` unchanged in genuinely injected frames with the upstream testharness and helper assertions. Their exact bytes and hashes are vendored in `tests/vendor/wpt/`. Additional ray cases cover coercion, inherited access order, opposite direction, readonly identities, cross-realm transforms, matrix writes and transfer.

The vendored `ar_hittest_subscription_states_regular`, `states_transient`, `refSpaces`, `transientInputSources`, `unlocalizable` and `source_cancel` cases guide adapted contract assertions in `tests/hit-test.ts`. Their WebXR Test API fake-device setup is replaced by real extension sessions, WebGL layers, frame callbacks and the packaged room. A temporary unavailable matrix provider is restored synchronously. These six files are inspected/adapted evidence, not six unchanged passing WPT executions. The pinned cancellation test explicitly leaves post-end behavior unspecified and calls cancel without an exception assertion. The emulator's shutdown policy deactivates and releases sources, so adapted tests assert `InvalidStateError` for the subsequent inactive cancellation; this is not attributed to an explicit draft post-end cleanup step. The fixed fake-room expected transforms are replaced by independently checked positions and +Y normals, without imposing an unspecified orientation around the normal. Other WPT cases/full native WPT conformance remain unrun.

Application validation serves unchanged [Samples `hit-test.html` at fb41c34](https://github.com/immersive-web/webxr-samples/blob/fb41c3416496974672e2c766a41c6febcba2d07e/hit-test.html) and [Three.js r186 `webxr_ar_hittest.html` at 9b4a2ac](https://github.com/mrdoob/three.js/blob/9b4a2ac29c63ccb43fd51c5661f2f873ac2c39b8/examples/webxr_ar_hittest.html), with their unchanged dependency requests and capability exposure. Observers retain original calls, returned objects/Promises and exceptions. Three.js's existing scene-observation hook and Sample's original `Scene.drawXRFrame`/`Node.clone` module instances expose rendered reticles and placed objects. No application logic, geometry, feature requests, GL calls or timers are replaced. Source-mesh raycasts independently check plane-region hit and placement positions in world coordinates.

Panel TransformControls move the real viewer/phone. Quest selection uses the actual panel button. Android selection uses real right-button pointer events projected onto the rendered phone screen. Additional observer-owned transient subscriptions on the same Android sessions exercise matched/unmatched profiles, press, movement, release, reacquisition, frozen retained groups, cross-realm accessors and cancellation snapshots. The additional same-origin iframe is positioned outside the input target. Two real left-button phone clicks cycle its editor control from translation through rotation to disabled before pixel capture, so the gizmo cannot occlude the application texel; the application, input ray and display texture are untouched. Pixel evidence reads the actual presentation texture and next natural final renderer pass for Quest stereo and Android mono. Sessions end and restart through the unchanged applications, then release sources, frame maps, callbacks and presentation resources. Fresh browser profiles and temporary Firefox add-on installation are removed by the existing drivers on completion/failure.

## Execution evidence

Final focused contracts execute 1,519 assertions per browser across five mode/profile scenarios. Both unchanged pinned applications demonstrate moving reticles, independently checked selection placement, visible objects, correct stereo/mono pixels and clean restart on both AR profiles in each browser. The execution record separates final passing results from earlier fixture/compiler failures, identifies exact commands and served hashes, and records skips and instrumentation. Historical R37/R51 observations and inspected WPT source are not counted as this task's eight application combinations. No post-merge verification is required.

## Review-fix validation

The [review-fix record](validation/issue-53/review-fixes-2026-10-24.json) separately identifies execution after the two blocking findings. Ray matrix generation now normalizes its rotation axis and uses `atan2`, preserving near-opposite and near-forward directions before and after transfer. Hit-test brand maps are private to shared allocation constructors; the registry exposes frozen readers and frozen retained records. Page code cannot copy a brand onto a proxy or replace retained source/result data. Source activity follows session membership, preserving cancellation snapshots and shutdown behavior across realms.

`npm run build:firefox`, all 14 environment tests, and 3,175 focused assertions in each browser passed. The unchanged Android Sample additionally passed in Chromium and Firefox, including attempted registry writes against actual transient groups, input identity, movement/release/reacquisition, placement pixels, cancellation, restart and cleanup. Reproduce with the existing commands above, setting `WEBXR_HIT_TEST_APP=android:sample` for the two application commands. The other six application combinations were not rerun for these fixes; the original eight-combination evidence remains separate. No requirement or pinned specification changed.
