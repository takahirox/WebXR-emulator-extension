# Android AR interaction and emulator architecture

Decision record for [#71](https://github.com/takahirox/WebXR-emulator-extension/issues/71) against [dev at 074a535](https://github.com/takahirox/WebXR-emulator-extension/tree/074a53583e94df3b3a41693af24fe4c3c90e6e32). This first increment covers the design and an [isolated experiment](#projection-experiment). The extension still uses the [observer controls](../README.md#how-to-control). Keep the parent open through the [implementation work](#implementation-sequence).

**Decision.** Keep the owned WebXR bindings and framebuffer path. Extract simulation and sensing incrementally. Replace the handheld interaction code and final presentation pass together. Start Android AR looking through the phone, with primary pointer input going to the application. Make the external camera a separate editing view. A view change is local presentation state for the current session.

## Why this boundary

The app already renders into usable storage in its own frame. The problem is where the emulator puts those pixels and how it converts the user's click back to a ray. Today the app, simulated camera and pointer use three different rectangles.

| At the default Android settings | Source and consequence |
| --- | --- |
| App aspect 1080 / 1920 = 0.5625 at unit scale | [Profile](../src/devices.json) and [device frame start](../src/polyfill/EmulatedXRDevice.ts) use the actual layer dimensions for a 90° vertical perspective. |
| Room camera and maximum horizontal ray slope 0.075 / 0.15 = 0.5 | The camera uses the body aspect. Touch normalizes a virtual finger against the body. The ray starts at local z = −0.1 m. The screen plane sits 4.1 mm forward of the body origin, and the camera is its child. |
| Visible screen aspect 0.070 / 0.145 ≈ 0.483 | [ARScene](../src/polyfill/ARScene.ts) subtracts a bezel allowance. The observer ray hits this smaller plane, so even a hit at its right edge yields a slope of only 0.070 / 0.15 ≈ 0.467. |

At one metre forward, the right edge of the app corresponds to x = 0.5625 m. A 0.467 slope misses by about 9.6 cm even before considering camera translation. These are geometric predictions from source, independent of frame rate. Resizing the preview alone leaves the discrepancy intact.

### Baseline and ownership

| Path today | Responsibility and constraint to preserve |
| --- | --- |
| [Manifest](../manifest.json), [MAIN](../src/extension/main-world.ts), [installer](../src/polyfill/CustomWebXRPolyfill.ts) | Packaged scripts install constructors, WebGL compatibility and `navigator.xr` synchronously at document start in matching frames. Support and request promises await configuration. Keep apps, their GL contexts and their DOM in the inspected document. |
| [ISOLATED](../src/extension/content-script.ts), [router](../src/extension/background.ts), [contracts](../src/types/contracts.ts) | Storage, packaged asset fetch and extension APIs stay on the extension side. The stateless worker or Firefox event page verifies senders, derives content tab/frame IDs and broadcasts panel commands within the inspected tab. MAIN checks bridge lifetime during immersion. Page events are untrusted. See [MV3](manifest-v3.md). |
| [Runtime](../src/polyfill/api/runtime.ts), [brands](../src/polyfill/api/interface-brand.ts) | A per-document factory binds realm constructors, errors and promises. Same-origin brands support borrowed calls while private allocators protect identity. The factory also constructs the device. Session code negotiates features, owns callbacks, input wrappers, visibility, frame validity and shutdown. |
| [Device](../src/polyfill/EmulatedXRDevice.ts), [input adapter](../src/polyfill/device-adapter.ts), [haptics](../src/polyfill/api/haptics.ts) | Device listeners, session records, matrices, hit subscriptions and DOM attachment share one class. On Android, headset pose means observer, left input means phone, right input means finger. Transient sources and Quest controller/hand lifetimes have different rules. Haptics are simulated, with source-scoped cancellation. |
| [Environment](../src/polyfill/api/environment.ts), [intersections](../src/polyfill/api/hit-test-geometry.ts), [depth](../src/polyfill/api/sensing.ts) | The renderer owns the loaded hall. Trackers read through the device into that scene. Hit tests build candidate surfaces, detection derives them again, and CPU depth raycasts source meshes. They already share [mesh filtering](../src/polyfill/api/room-surfaces.ts). |
| [Layers](../src/polyfill/api/layers.ts), [framebuffer](../src/polyfill/xr-framebuffer.ts), ARScene | The runtime activates opaque framebuffer access during callbacks, resolves and reads back pixels, restores GL state, flips rows and converts premultiplied color into an owned 2D output. AR samples that canvas as sRGB and blends in linear light over the room. A separate animation loop renders the handheld room into a 1024² target and displays the composite on the phone. Quest MR already has a full-screen composite pass. |
| [Panel](../src/app/panel.ts), [configuration](../src/ConfigurationManager.ts) | Controls, storage, routing, haptic feedback and a separate Three.js pose editor share the panel. The editor camera, inspected-page observer and simulated device camera are three distinct things. |

Preserve the [capability matrix](webxr-conformance.md#negotiated-capability-matrix) and its linked evidence. Both profiles support mono inline. Quest VR/MR retain stereo views, mono preview, controllers, simulated hands and applicable haptics. Android keeps one `none` view and transient screen input without grip or gamepad. Retain reference spaces, layer limits and the AR feature gates for room detection, hit tests, session anchors, CPU depth, light estimation and opt-in overlay. Missing capabilities, including phone VR and hardware passthrough, stay outside scope.

### Alternatives

* Enlarging the observer's phone would preserve the current controls but still depend on the observer transform, bezel and gizmo hit order. It cannot resolve the measured projection error.
* A replacement runtime or separate viewer could isolate rendering. It would also have to reproduce private allocation, session scheduling, frame-local WebGL state and the live DOM relationship. Moving the app or streaming its pixels adds a second lifecycle and cannot recover arbitrary scene geometry from the submitted image.
* **Reuse the submitted image, hall and compositor.** The experiment below demonstrates the switch with a fitted output and the existing screen shader. A small mapping function and explicit gesture ownership can replace the handheld mouse logic without rewriting public interfaces. Keep TypeScript, gl-matrix for numeric transforms, Three.js for assets/rendering and ordinary DOM controls. Additional engines, stores, UI packages and Wasm have no demonstrated benefit here.

## Projection experiment

Run [the prototype](ar-view-prototype.mjs) from the repository root with the locked dependencies and Playwright Chromium. It uses the checked-in bundle and a locally fulfilled test origin. No extension installation, network fixture or application edits are needed for this experiment.

```sh
npm ci
npx playwright install chromium  # if missing
node docs/ar-view-prototype.mjs
```

The harness starts a real emulated session on a button click, supplies the packaged hall and draws a small green target in an XRWebGLLayer at half scale. It copies the XR projection to the room camera and substitutes a flat quad sharing the phone material for the observer pass in Device View. It feeds an unprojected contact into the current virtual finger callback. The production implementation should use the existing full-screen pass and accept normalized contacts directly. The test's renderer interception and private access belong only to this experiment.

The experiment ran against the baseline bundle with Node 26.12.1 and headless Chromium 156.0.8078.4 with software WebGL enabled.

| Assertion | Result |
| --- | --- |
| 800 × 640 CSS viewport, DPR 2, 540 × 960 app layer | 360 × 640 content at x = 220. Press in left bar produced no selection. At (490, 480) the final WebGL pixel passed the green threshold. |
| Press and release at that target | One `selectstart → select → selectend`. Viewer-relative screen ray scaled to z = −1 was (0.2812500, −0.5000003, −1). The first transient mesh hit reprojected to (0.75000001, 0.75000015) for expected (0.75, 0.75). |
| Move phone 2 cm right through the existing pose event, then Device → Scene → Device | The green target moved to the projected phone screen and back. Frames advanced with the same layer, AR scene, renderer and context. Phone x stayed at 0.02 m. Explicit exit produced one end and detached the canvas. |

This establishes feasibility at one interior point. The body proximity check still clips extreme horizontal contacts in this adapter. The fixed viewport, legacy camera offset, second animation loop and virtual finger are unsuitable as production mapping. The experiment does not exercise DevTools, an installed extension, pose gestures, overlay, arbitrary apps, exact background alignment or full disposal. Keep those checks in the linked work below.

## Target data flow

The page entry wires a document's bindings, browser services, simulation and presenter. Keep these as ordinary modules and functions. The dependency arrows describe imports or calls, with values returned to the caller.

```text
panel controls → panel state → validated extension messages → browser adapter
page WebXR calls → realm bindings → session coordinator ← validated page commands
                                    ├─ device poses + input transitions
                                    ├─ room snapshot → sensing queries
                                    └─ layer submission → page presenter → owned canvas
pointer / keyboard → page controls → pose or contact commands
```

* **Bindings** convert arguments once, perform brand and ownership checks, and allocate public objects, events, typed arrays and promises in the correct realm. Keep writers private. Never route allocators, page objects or mutable simulation buffers through extension messages.
* **Session coordinator** keeps the existing frame ordering. Apply pending render state, sample pose, projection, input and room revision, update source identities and deliver actions, compute animation-frame hit results, run callbacks with active layers, then compose, present and commit edges. Retain the guards for hidden/ended sessions, lost contexts and reentrant shutdown. Event frames retain their own validity rules. Bind each submitted image to the pose and projection used to draw it. An observer redraw can reuse the last submission.
* **Simulation** accepts numeric poses, projection parameters, time and input samples. Return stable per-frame transforms and transitions. Keep observer pose out of viewer space. Map legacy controller names once at the adapter. Input owns contact IDs, button edges and source retirement. The realm adapter owns actuator promises, time and visibility hooks. Keep deterministic haptic scheduling tests. Numeric code has no DOM, Three.js renderer or extension imports.
* **Room** owns the hall lifetime and world transforms. Keep the loader's realm copy and CSP-compatible image path. Use one revision per frame shared by rendering and queries. Derive world-space source triangles and convex plane regions lazily from the same meshes, excluding sky and editing helpers. Start with a frame-local cache so edits, transform changes, removal and late load cannot leave stale geometry. Preserve independent plane/mesh filters, nearest-first results, empty point candidates, depth sampling rules and the authored play area. Compare depth to the source mesh raycaster before replacing it. Session trackers alone own exposed identities, timestamps and set snapshots.
* **Presentation** consumes a submitted image, view matrices, layout and room. Use one AR WebGL2 renderer/context, room graph, loaded assets, render target and app texture per presentation. Render the hall from the XR device origin using the exact XR projection, excluding phone, pointer and helpers. Composite onto the existing full-screen quad in Device or a fitted screen region on the model in Scene. Clear unused bars. Keep app GL storage, owned transfer canvas and panel renderer distinct. No second page renderer, iframe, capture channel or injected library.
* **Lifetime** changes with the session. Today `eject()` detaches the canvas and the animation loop keeps scheduling until `dispose()`. Stop scheduling on exit, cancel gestures and pending loads, release listeners, overlay, textures, targets, controls, scene resources and renderer. Guard late loader results by session generation and release rejected assets. Never dispose the app context. View changes only change output and enabled controls.

### One projection and inverse

Let W,H be the active mono XR viewport dimensions. In the canvas client rectangle of width C and height D, use scale `s = min(C/W, D/H)`. Center the W·s by H·s content rectangle. Subtract its client origin and divide by its CSS dimensions to get u,v from the top left. Reject zero sizes and starts outside [0,1) on either axis. Scene screen picks use the fitted content UV, flipping the texture's vertical convention once. Ignore bezel, bars and occluded picks.

Convert to clip coordinates `(2u−1, 1−2v, −1, 1)`, multiply by the inverse XR projection and divide by w. Normalize the resulting view-space direction from the optical center. Preserve the existing screen ray origin on the z = −0.1 m plane along that direction. Transform the origin as a point and direction as a vector using the same device-to-world matrix. Apply the subscription offset in target-ray space. Use this ray for both target pose and transient hits. The physical phone size only shapes the external model.

Recompute layout on canvas resize, zoom/DPR or layer change. Convert CSS bounds to drawing-buffer edges once, using bottom-left coordinates for GL. Keep adjacent rounded edges consistent. The Three.js renderer viewport takes logical units while render targets use physical pixels. Never resize the app's canvas to fit DevTools.

## Interaction decisions

These are intentional changes to Android AR. Keep the current profile, Quest mode and preview configuration changes that end immersion separate from these session-local commands.

| State | Page controls | Invariant |
| --- | --- | --- |
| Device / Touch, initial | Primary pointer down, drag and release on the fitted preview. Capture one pointer, ignore other buttons and contacts. With canvas focus, arrows move a virtual contact and Space presses/releases it. | No observer movement, phone model or gizmo in the preview. One physical action has one owner. |
| Device / Move device | Primary drag turns the phone, Shift-drag translates in its view plane, wheel moves forward/back. With focus, arrows turn, W/S move forward/back, A/D strafe and Q/E lower/raise. Shift slows keyboard movement. | Change the simulated pose only. No screen source or select. |
| Scene | Use existing observer orbit/look, pan and dolly controls. Select Translate or Rotate for phone handles. Handle drag suspends navigation. Preserve right-button touch on the visible screen, with pan elsewhere. Offer numeric pose edits and separate resets for observer and phone. | Observer movement leaves XR matrices unchanged. Show the room, phone and its composited image. App geometry outside the submitted view is unavailable. |

Use native, labeled radio groups in DevTools. Returning to Device restores its last tool. Focused canvas shortcuts T, M and V choose Touch, Move and toggle views. Ignore shortcuts during text entry, composition, browser modifiers and native overlay interaction. Show shortcuts with the corresponding controls. No persistent toolbar over the app.

Consume only handled events. Queue both edges of a short tap between frames. On normal release preserve source addition before start, selection and end before removal. On cancellation, capture loss, blur, hidden document, tool/view change or exit, release capture, stop held movement and clear pending actions. For an already exposed contact in a live session emit `selectend` and retire it without a completed select. Suppress duplicate release and late events after shutdown. Preserve both poses, session, reference spaces, subscriptions, anchors, layer and app state on a switch. WebXR `interactionMode` stays `screen-space`.

**Live overlay.** Retain the [opt-in preview contract](dom-overlay-preview.md). For an eligible projected root, map the existing popover to Device content bounds or the four Scene screen corners. Update its transform in place. Retain the explicit flat option, automatic body/fixed fallback and single flat Quest MR preview. Preserve identity, ancestry, native focus, typing, clicks, scrolling and values. HTML wins hit testing. Never mirror a DOM action into XR or synthesize page events for controls. Restore styles, attributes and focus according to the existing lifecycle. This preview makes no native DOM Overlay conformance claim.

**DevTools.** Keep the profile, live session status and exit action reachable. Device shows only applicable tools, selected pose, reset and input hints. Environment shows hall loading/ready/error and relevant sensing state. Inspector discloses frame, active features, poses, input and haptic diagnostics on demand. Keep Quest-specific controls in Quest modes. Use a single scrollable column for narrow side docks and wrap groups into columns for wide bottom docks. Keep logical tab order, visible focus, text labels, units and a polite live status for transitions. Avoid announcing per-frame numbers.

Panel state projects validated status from the active inspected frame. Use bounded command enums, finite pose components and explicit tab/frame/session correlation. Target new session commands to the selected live frame. Keep existing tab-wide configuration separate. Refresh state on panel reopen or worker restart, ignore stale replies and disable session actions when disconnected. The page remains authoritative for live pose and tool state. Persist only existing configuration. No privileged action depends on a page claim.

## Implementation sequence

These are **local child issue drafts** for [#71](https://github.com/takahirox/WebXR-emulator-extension/issues/71). No GitHub children have been filed or linked by this change. Track each published issue beside its draft and in the parent. Each row is a separate reviewable change with the common acceptance rules below. Steps 1–4 keep current user-visible behavior. Step 5 depends on those boundaries and step 6 enables the new default. Keep the parent open until step 7 passes and all children are complete.

| Order and scope | Deliverable and pre-merge proof |
| --- | --- |
| 1. Runtime and realm boundary | Extract numeric view/projection calculations behind the existing factory. Keep installation and private allocation intact. Assert no browser or renderer imports in the extracted math. Exercise borrowed, forged and cross-frame receivers, promise realms, reference offsets and frame invalidation with `test:wpt`, `test:browser` and both browsers' `test:pose-view` selectors. |
| 2. Session, frame and input | Introduce sampled pose and contact transitions behind the current device adapter. Test short taps, cancelled gestures, simultaneous inline/immersive sessions, reentrant end and source identity/order. Preserve controller, hand and actuator lifetimes with `test:haptics`, input lifecycle in `test:browser` and both browsers' visibility, hands and haptics selectors. |
| 3. Shared environment | Move hall queries out of ARScene. Check load, transformed and removed meshes, independent plane and mesh identity, depth and hit agreement against known triangles. Run `test:environment`, both browsers' hit-test and meshes selectors and affected application cases. Can proceed alongside step 2. |
| 4. Browser bridge | Add typed, session-scoped commands and status before exposing controls. Test malformed values, spoofed sender/tab, stale sessions, two frames, two tabs, CSP, configuration delay, restart, unload and late asset response. Run `test:extension-lifetime`, `test:browser` and the Firefox runtime route. |
| 5. Handheld presentation | Integrate the two final passes, controls, inverse mapping, live overlay layout and cleanup behind the new commands. Retain Scene as the initial route during migration. Exercise the [view contract](#view-contract) on both browsers, including legacy Scene input and Quest MR composition. Retire the experiment once production coverage subsumes it. |
| 6. Panel and default | Wire Device, Environment and Inspector. Start Android in Device / Touch. Update user guidance and adapt existing observer tests to select Scene explicitly. Automate real panel keyboard and pointer use, state resync, profile switching and exit. At 320 × 720 and 900 × 260 CSS pixels assert no horizontal overflow, focusable actions reachable by scrolling, visible labels and correct disabled states. |
| 7. Integrated application evidence | Exercise the final default and the view contract on both actual extensions. Record revisions, browser versions, fixture hashes, assertions and cleanup outcomes. Run the applicable broader suites and repeat the package inspection below. Link the evidence and outstanding failures to the parent before considering completion. |

**Rollback.** Keep each extraction behind the current calling interface with equivalent fixtures. Revert a failing extraction independently before migrating its callers. Ship command consumers before senders. Unknown commands leave the last working view intact. If the new default fails, restore Scene startup and its existing controls first, then revert dependent integrations in reverse order. No stored view setting, data migration or alternate injection path is needed. Regenerate affected bundles and rerun the failing contract and affected regressions after rollback.

### View contract

Use the unpacked Chromium and [temporary Firefox extension](firefox-runtime.md#reproduce) with their genuine panels. Extend the existing [Chromium smoke](../tests/browser-smoke.ts) and [Firefox scenarios](../tests/firefox.ts) and the pinned [hit-test application checks](webxr-hit-test.md#reproduce). Run Immersive Web Hit Test and Three.js `webxr_ar_hittest` unchanged to cover base and projection layers. Use a deterministic colored fixture for exact pixels.

1. Sample final output during a natural render. Assert top/bottom orientation, opaque foreground, transparent room and alpha mix, aspect and bars. At center and near each corner, reproject a known plane intersection to within one output pixel. Cover both letterbox directions, a rotated phone, nonzero canvas offset, DPR 1 and 2, odd sizes, layer scale changes and outside taps with numeric tests. Use representative browser cases for CSS/GL conversion.
2. Drive Touch, Move and Scene. Check actual event order, identity, profile, ray, transient placement and cancellation. Assert device motion changes viewer pose, observer navigation changes only the external image, and Scene picks agree with Device. Compare session/layer identity, callback progress, pose, app marker state, subscriptions and renderer/context creation counts across repeated switches. Assert zero extra creation or end events.
3. Exercise the original live root, projected and flat fallback, typing, checkbox, scroll, focus and native event counts with no XR selection. Check exit, context loss, navigation, unload, delayed load and restart for detached presentation, restored DOM/app canvas, no pending work, released resources and fresh input. Retain Quest VR/MR, inline, cross-realm, isolation and legacy interaction assertions.

Use `npm run` with the [existing scripts](../package.json). Browser selectors take `:chromium` or `:firefox`, for example `npm run test:hit-test:firefox`. Build once with `npm run build:firefox` for shared changes. It includes the main build and typecheck. Reuse unchanged builds and pinned fixtures, keep browser runs sequential and run applicable broader `test:browser`, `test:firefox`, `test:samples` and `test:wpt` coverage per the [development flow](development-flow.md#testing-and-ci-performance-principles). Record unavailable checks as unperformed. No manual, hardware or external approval gate applies.

### Package baseline

The [build](../build.ts) resolves one Three.js release per bundle. [Firefox packaging](../build-firefox.ts) copies the same entries. On the baseline, `npm run build:firefox` passed including typecheck, with existing circular import warnings through geometry, interface-brand and mesh, plane and hand allocation. Tracked outputs were unchanged. The lockfile resolves only gl-matrix 3.4.4 and Three.js 0.186.1 as direct runtime dependencies.

```sh
npm ls --omit=dev --depth=0
wc -c polyfill/webxr-polyfill.js dist/app/panel.js dist/extension/*.js
rg -c 'class WebGLRenderer' polyfill dist build/firefox/polyfill build/firefox/dist
```

The page bundle measured 1,452,904 bytes and the panel 1,223,979 bytes uncompressed. Each contained one renderer definition in each package, with none in the four extension scripts. Compare the entry list, Three.js imports and both manifests as well as this marker. Keep one page injection through the polyfill and MAIN bootstrap, one separate panel bundle and the existing ISOLATED path. A text count alone cannot prove runtime reuse.

**Optional validation.** Profile frame costs, session startup, idle resources and bundle size in matched scenarios. Additional environments, visualization, replay and any measured kernel experiments can be separate work.

**Required post-merge verification.** None for this decision or the umbrella issue.
