# Android AR integration evidence

[Issue #79](https://github.com/takahirox/WebXR-emulator-extension/issues/79) · 2026-12-21 JST · Refs [#71](https://github.com/takahirox/WebXR-emulator-extension/issues/71)

## Tested revision and prerequisites

The tested extension matched [dev at 2280201](https://github.com/takahirox/WebXR-emulator-extension/tree/2280201ee6341c42237a63d4427f69b094dbbdd3). This change extends the [application runner](../tests/hit-test-applications.ts) and records the results. The extension sources, lockfile and tracked build outputs stayed unchanged.

I checked GitHub issue states, completion comments, closing references, PR bases, merge SHAs and the validation records linked below against the [implementation sequence](ar-architecture.md#implementation-sequence). All six issues were closed as completed. All six PRs were merged into `dev` and recorded passing mandatory checks. After `git fetch origin dev`, `git merge-base --is-ancestor <sha> origin/dev` returned 0 for every row.

| Issue | Merged PR and pre-merge evidence | Merge SHA |
| --- | --- | --- |
| [#73](https://github.com/takahirox/WebXR-emulator-extension/issues/73) | [#80 · Projection and realm boundary](https://github.com/takahirox/WebXR-emulator-extension/pull/80) | `94e53d464f09c320d34693b9ad4060251326a99f` |
| [#74](https://github.com/takahirox/WebXR-emulator-extension/issues/74) | [#82 · Frame and input simulation](https://github.com/takahirox/WebXR-emulator-extension/pull/82) | `0495c4be61b5e8bd8878ce6da0e3a53d5a3d08d1` |
| [#75](https://github.com/takahirox/WebXR-emulator-extension/issues/75) | [#81 · Shared room geometry](https://github.com/takahirox/WebXR-emulator-extension/pull/81) | `d46581957f25fd92f5869cd25f8f98d9218bc7dd` |
| [#76](https://github.com/takahirox/WebXR-emulator-extension/issues/76) | [#83 · Session-scoped bridge](https://github.com/takahirox/WebXR-emulator-extension/pull/83) | `cf4e8240a35266bbde9afbc9f6c86fcc9469b1ce` |
| [#77](https://github.com/takahirox/WebXR-emulator-extension/issues/77) | [#84 · Device and Scene](https://github.com/takahirox/WebXR-emulator-extension/pull/84) | `ec7c13b2e8301919dc670b363d216b48245c4e60` |
| [#78](https://github.com/takahirox/WebXR-emulator-extension/issues/78) | [#85 · DevTools and Device / Touch default](https://github.com/takahirox/WebXR-emulator-extension/pull/85) | `2280201ee6341c42237a63d4427f69b094dbbdd3` |

## Reproduction

The host ran macOS 27.2 on arm64, Node 26.12.1, npm 11.20.0, TypeScript 5.9.3 and Playwright 1.64.0. Use [desktop Chromium](../README.md#browser-regression-checks) and the [official Firefox setup](firefox-runtime.md#reproduce) with WebGL2 and a desktop display. Export `WEBXR_FIREFOX_EXECUTABLE` and `WEBXR_GECKODRIVER` as absolute paths. Leave the Chromium executable override and application filters unset.

| Executable | Version | SHA-256 |
| --- | --- | --- |
| Playwright Chromium | 156.0.8078.4 | `c8509aee32abd6977968e9999769980b7a420dea05402d90042d9e5b41db15ef` |
| Firefox | 157.0 build 20260924084938 | `729e0ae83fca74cf143bbef68836c195b340fcc09566461243a075be9e6b959a` |
| geckodriver | 0.37.1 (300705c65d1b) | `5d82307edc8549124bd4e7b6f275e1228e0a530e5abbfb294be3f310486561a4` |

The runners used fresh profiles, an unpacked Chromium extension and a temporary Firefox add-on. Both opened the browser's WebXR DevTools panel. Browser suites ran serially against one build. The [fixture server](../tests/firefox-upstream.ts) reused downloads in `test-results/firefox-cache/`. Run from the repository root.

```sh
npm ci --no-audit --no-fund
npm run test:view-math
npm run test:simulation
npm run test:session-bridge
npm run test:environment
npm run test:haptics
npm run build:firefox
npm run test:extension-lifetime
npm run test:browser
npm run test:firefox
npm run test:samples
npm run test:wpt
for suite in hit-test-applications hit-test pose-view visibility hands haptics meshes planes mesh-applications plane-applications reference-space transform tracking hand-applications
do
  for browser in chromium firefox
  do
    case "$suite" in
      planes|plane-applications) npx tsx tests/reference-space-browser.ts "$browser" "$suite" ;;
      *) npm run "test:$suite:$browser" ;;
    esac
  done
done
git diff --check
```

The Node suites passed 10, 7, 8, 41 and 3 tests respectively (69 total). The build included typecheck, Chromium bundling and Firefox packaging. Rollup reported two top-level `this` rewrites and three existing circular imports through geometry, interface-brand and the mesh, plane and hand allocators. I also ran `npm run typecheck` after editing the test.

## Fixtures

The two pinned pages ran unchanged. Test observers recorded the original XR calls, reticles, placements and rendered output. The test-only child frame checks cross-realm accessors. The app and its GL context stay in the inspected document.

| Input | Revision or path | SHA-256 |
| --- | --- | --- |
| [Immersive Web Hit Test](https://github.com/immersive-web/webxr-samples/blob/fb41c3416496974672e2c766a41c6febcba2d07e/hit-test.html) | `fb41c3416496974672e2c766a41c6febcba2d07e` | `a9cc4b49b9b5e31dde1a84957fded74580d1ea9578212b062f87b1ea9fefcfaa` |
| [Three.js webxr_ar_hittest](https://github.com/mrdoob/three.js/blob/9b4a2ac29c63ccb43fd51c5661f2f873ac2c39b8/examples/webxr_ar_hittest.html) | `9b4a2ac29c63ccb43fd51c5661f2f873ac2c39b8` | `27dce6b4854c673e4ee2c794b7567383058b504a6b43fce3377d38a28a536351` |
| Three.js module at the same pin | `build/three.module.js` | `9052042d676cb0fdc1ddfefe193053f34b7ac0513a616fdac4535d49987812ea` |
| Three.js core at the same pin | `build/three.core.js` | `9edde002b066a9a05676a6127f67735b62baf399bdea529f2f7e31657da769e6` |
| Hall | `assets/hall_empty.glb` | `6015b860cbe8fc2cf777bc3a20bc1ce69a2f639b84aa9b3de2c0039dc6a29e40` |
| Color fixture | `tests/handheld-views.ts` | `5c3cd99c74739ec34471df10fed75f9a337547ded6942d938f35bf83ad574a6f` |
| Application runner | `tests/hit-test-applications.ts` | `21920b16a03c3468754d70b26cd3b5f5181011e53ae50e8b8dda8d21d96baccb` |

The [WPT runner](../tests/wpt.ts) used `e1859580b5fcf74940a18d2f783296b4961035e3` and the [vendored hashes](../tests/vendor/wpt/manifest.json). The separate `test:samples` suite uses the live published Samples site. Its results are specific to this run.

## Installed view contract

Both [Chromium](../tests/browser-smoke.ts) and [Firefox](../tests/firefox.ts) passed the same [handheld fixture](../tests/handheld-views.ts) and [panel interactions](../tests/panel-controls.ts).

| Check | Observed passing condition |
| --- | --- |
| Default and layout | Android started in Device / Touch with one screen-space view. The real panel reported the active mode and ready hall. At 320 × 720 and 900 × 260 CSS pixels, at least 20 visible controls were reachable by scrolling, labeled and focusable with visible outlines. No horizontal overflow. One column at the narrow size and multiple columns at the wide size. |
| Panel state | Pointer and keyboard commands changed tools, views and profiles. Setting x to 1 m survived panel reload. Reset returned it to zero while frames advanced. Inspector showed features, observer and screen input. Exit ended the session and disabled idle actions. |
| Final pixels | The test read the default framebuffer during the final render with an offset canvas and a 540 × 960 app layer. Upper red and lower green were exact RGBA (255,0,0,255) and (0,255,0,255). Transparent pixels matched the room. Half-red compositing differed by less than 0.02 per linear channel. The unused bar was (0,0,0,255) and ignored a click. |
| Projection | [Numeric tests](../tests/view-math.ts) reprojected hits on x = 0 within one output pixel for 18 samples, including center and corners with a rotated phone, both bar directions, fractional offsets, odd sizes, DPR 1/2/1.25 and scales 1/0.5/0.317. Both installed routes picked the marker at (0.75, 0.75). Ray origin, direction and transient mesh hit reprojected within one pixel of the actual pointer. |
| Input and motion | Device primary and Scene right-button picks produced addition → selectstart → select → selectend → removal on one generic-touchscreen source with no gamepad. A cancelled touch omitted select. Blur, invalid projection and tool changes retired input. Move drag, wheel and keyboard changed the phone pose. Observer navigation changed its camera while the XR pose stayed fixed. Switching back retained the Move tool, pose, anchor and live layer. |
| Live HTML | The original projected root and fixed-descendant flat fallback retained ancestry, focus, typed `vtm`, checkbox state and exactly one change through the switch. The projected scroller moved. Neither route emitted an XR action. Chromium also covered body fallback, opt-out and Quest MR. This is the [opt-in preview](dom-overlay-preview.md). |
| Exit and recovery | Explicit exit, app context loss, preview context loss and navigation detached presentation and disposed the renderer once. The fixture observed disposal of app texture, screen geometry and render target, restoration of popover/style attributes and the 127 × 73 app canvas. A restored app context worked on restart. Losing the preview released bindings and color/depth textures while the original app GL still returned a red pixel with zero GL error. |

The [room tests](../tests/room-frame.ts) covered late load after disposal, replacement, cancelled first load, edits, detach and reattach. All 1,024 hall depth rays agreed with source raycasting (maximum error 0 m). The environment suite measured 100 source triangles, 85 plane regions and a maximum reconstructed mesh error below 0.00000044 m.

## Application results

Both browsers passed all four [hit-test application cases](../tests/hit-test-applications.ts) with no skips or runtime errors. Immersive Web used a base layer and Three.js a projection layer. In the first session, moving the simulated pose moved the measured reticle by more than 5 cm. Selection through the panel on Quest or the projected phone on Android placed the original object within 0.0001 m of the reticle. Both Quest eyes matched the sampled foreground exactly. Android showed positive image correlation and foreground contrast of at least 33 against a required 12. Transparent pixels revealed the room.

Each Android restart opened in Device / Touch without selecting a tool. One primary click added one visible flower or cylinder with a single screen-mode selectstart → select → selectend. The new marker matched both the selection reticle and hit pose within 0.0001 m. The measured hit differed from independent room raycasting by less than 0.00000009 m. The panel switched to Scene and back. Both transitions kept the full pose matrix, placements, session, layer, hit subscription, renderer and context with no further input or end events.

| Android application | Chromium frame counts | Firefox frame counts | Chromium / Firefox transient assertions |
| --- | --- | --- | --- |
| Immersive Web | 350 → 352 → 354 | 400 → 402 → 404 | 1,085 / 1,509 |
| Three.js | 316 → 318 → 320 | 367 → 369 → 371 | 993 / 1,263 |

Frame counts are cumulative hit-probe callbacks at placement, Scene and Device. Counts vary with frame timing. The first session also checked moving transient hits, fresh input identity on reacquisition, cancellation and cross-realm access. All eight cases ended twice across two sessions. First exit stopped callbacks, disconnected the presentation canvas and cleared regular/transient sources. Both exits left zero backend sources, result maps, callbacks and WebGL layers. Restart used a fresh session and sources.

The first Chromium run failed because the new assertion compared the sample's clone before and after its children attached. The initial Firefox run passed. The final test waits for the flower and shadow, then compares the completed placement after a new frame in each view. Both complete application suites passed on rerun.

The [recorded results](validation/issue-79/hit-test-applications.json) retain the fixture hashes and selected measurements from `test-results/hit-test-applications-{chromium,firefox}.json`. The `deviceTouch` entries give the initial tool, placement and frame counts. All served hashes matched cached bytes (41 Chromium, 42 Firefox, 42 distinct URLs). The two external dependency hashes come from browser cache rereads.

## Broader regressions

| Command | Result |
| --- | --- |
| `npm run test:extension-lifetime` | Chromium worker suspension preserved presentation and unload stopped it for Quest VR, Quest MR and Android AR (351, 347 and 197 frames). |
| `npm run test:browser` | Passed MV3 startup under restrictive CSP, delayed configuration, worker recovery in both directions, same-origin and cross-origin frames, tab isolation, malformed messages, inline and immersive behavior, input, stereo MR, room sensing, overlay and restart. |
| `npm run test:firefox` | Passed 27 focused checks, the shared panel and handheld tests, six application scenarios and unload. Initial/restart callbacks for Sample and Three.js were 176/40 and 187/38 in Quest VR, 93/32 and 89/32 in Quest MR, 150/36 and 130/37 on Android. Zero application errors. Uninstall stopped callbacks. Temporary add-on removal, session deletion, browser exit, driver exit and profile removal all succeeded. |
| `npm run test:samples` | All 11 Chromium scenarios reached at least 120 frames with zero application errors, including opt-in preview and the original Barebones AR exit control. |
| `npm run test:wpt` | Five Chromium files passed, covering rigid transform construction, inverse, matrix and SameObject plus navigator.xr SameObject. |

The paired selectors below used the commands in [Reproduction](#reproduction). Counts are per browser. Each numeric contract ran five scenarios across Quest VR, Quest MR, Android AR and the two inline profiles.

| Selector | Chromium | Firefox |
| --- | ---: | ---: |
| hit-test | 3,175 assertions | 3,175 assertions |
| pose-view | 31,662 assertions | 31,662 assertions |
| visibility | 1,062 assertions | 1,062 assertions |
| hands | 7,328 assertions | 7,328 assertions |
| haptics | 249 assertions | 249 assertions |
| meshes | 22,440 assertions | 22,440 assertions |
| planes | 21,111 assertions | 21,111 assertions |
| hit-test-applications | 4 cases | 4 cases |
| mesh-applications | 2 cases | 2 cases |
| plane-applications | 4 cases | 4 cases |
| reference-space | 1,160 assertions | 1,160 assertions |
| transform | 3,015 assertions | 3,015 assertions |
| tracking | 2 apps × 2 cycles | 2 apps × 2 cycles |
| hand-applications | 2 cycles | 2 cycles |

All paired runs passed with no recorded skips, runtime errors or cleanup failures. The nine contract selectors totaled 91,202 assertions per browser. Initial application alignment matched all 100 meshes and 85 planes. For reference-space only, the [runner](../tests/reference-space-browser.ts) wraps the MAIN bootstrap in a temporary package copy to observe the original timer at installation. The built scripts remain unchanged.

## Package and lifetime comparison

Against the [design baseline](ar-architecture.md#package-baseline) at `074a53583e94df3b3a41693af24fe4c3c90e6e32`, only test scripts changed in `package.json`. The lockfile, [entry configuration](../build.ts), [Firefox packager](../build-firefox.ts), [Chromium manifest](../manifest.json) and MAIN bootstrap were unchanged. Direct runtime dependencies resolved to gl-matrix 3.4.4 and Three.js 0.186.1.

| Uncompressed JS | Baseline bytes | Tested bytes | WebGLRenderer definitions per package |
| --- | ---: | ---: | ---: |
| Page polyfill | 1,452,904 | 1,516,265 | 1 |
| DevTools panel | 1,223,979 | 1,249,278 | 1 |
| Background | 3,483 | 11,624 | 0 |
| Isolated content script | 11,771 | 23,173 | 0 |
| DevTools registration | 124 | 124 | 0 |
| MAIN bootstrap | 1,098 | 1,098 | 0 |

All six JS files matched byte for byte between packages. Page SHA-256 was `525c9bd95f91399e78ce073ba85e55eb5d2354815d48ca960620d5f0319f0216` and panel SHA-256 was `7841560c2fd5d3b98bf77ec959dae665c50de318a7eacabc2e11c3c9564cedeb`.

Both MV3 manifests run the polyfill followed by MAIN and a separate ISOLATED script at document start in matching frames. Firefox uses the event page and Gecko settings in place of Chrome's worker and minimum version. DevTools loads its own [panel bundle](../src/app/panel.html). New Three.js import sites in session controls, handheld controls and the virtual room resolve inside the existing bundles. Rollup deduplicates Three.js per bundle. There is no new injected script, app host or stream to DevTools.

[Session entry](../src/polyfill/EmulatedXRDevice.ts) constructs [ARScene](../src/polyfill/ARScene.ts) for immersive AR. Device and Scene render the same room target and app texture through one page renderer. The fixture tracked real Three.js renderer observations and WebGL2 contexts after creating the app's context. It asserted one of each across repeated switches, with zero additional renderers, contexts or session ends. The panel's pose editor remains separate. Disposal aborts listeners, cancels controls, releases the room and renderer and drops the owned canvas.

```sh
npm ls --omit=dev --depth=0
git diff 074a535 HEAD -- package.json package-lock.json build.ts build-firefox.ts manifest.json src/extension/main-world.ts
git ls-tree -rl 074a535 -- polyfill/webxr-polyfill.js dist/extension dist/app/panel.js
wc -c polyfill/webxr-polyfill.js dist/app/panel.js dist/extension/*.js
rg -c 'class WebGLRenderer' polyfill dist build/firefox/polyfill build/firefox/dist
rg -l "from ['\"]three" src
rg 'new .*WebGLRenderer|new ARScene|\.getContext\(.webgl2' src
diff -u manifest.json build/firefox/manifest.json
for file in polyfill/webxr-polyfill.js dist/app/panel.js dist/extension/*.js
do
  cmp "$file" "build/firefox/$file" && shasum -a 256 "$file"
done
```

The manifest diff intentionally lists the browser-specific settings. No post-merge verification is required.
