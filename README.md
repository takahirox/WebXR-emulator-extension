# WebXR emulator extension

WebXR emulator extension is a browser extension which helps your WebXR content creation. It enables you to responsively run [WebXR](https://www.w3.org/TR/webxr/) applications on your **desktop** browser without the need of any XR devices. 

[Blog post](https://blog.mozvr.com/webxr-emulator-extension/) / [YouTube](https://www.youtube.com/watch?v=Twnzp-LEMkU) / [Slides (in Japanese)](https://docs.google.com/presentation/d/1J-QDpm27eGzHi0vsPEqZSd5aun-GSWUm-FQC19qjSRA/edit#slide=id.g4775d037d5_0_0)

![Screenshot](./screenshots/screenshot.gif)

## Features

- Maintained TypeScript WebXR emulation with [versioned API inventory and conformance tests](docs/webxr-conformance.md)
- Two development profiles: Meta Quest 3 and Generic Android Phone (ARCore)
- Both VR and AR support
- Graphical device emulator control with [Three.js](https://threejs.org/)
- Cross browsers support with [WebExtensions API](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions)
<!-- - [Virtual controller (WIP)](./screenshots/virtual-controller.gif) -->

## UI/UX

Apply these principles to the WebXR DevTools panel, toolbar popup, AR and DOM Overlay previews, and user-facing messages and examples.

1. **Keep it simple.** Show only necessary information and actions; avoid unnecessary UI elements.
2. **Show, don't tell.** Prefer layout, spacing and visual hierarchy over explanatory labels or prose to communicate structure.
3. **Intuitive and predictable.** Keep appearance and behavior consistent with user expectations; don't interrupt the user's work.

Preserve necessary control labels, accessible names and accessibility information, error messages, and information needed to use the interface. Simplification must preserve meaningful consent, necessary user decisions, destructive-action safeguards, and necessary warnings.

## Status

- Standards work targets the [9 June 2026 WebXR Device API draft](https://www.w3.org/TR/2026/CRD-webxr-20260609/) and pinned module drafts. See the [capability matrix, test evidence and remaining scope](docs/webxr-conformance.md); full standards conformance is not claimed.
- Quest VR/MR and Android AR simulate a virtual environment. No camera, physical tracking, or environmental sensor access is provided.
- The panel controls controller trigger/squeeze and pose; requesting hand tracking produces reproducible joint skeletons controlled by those same inputs.

## Browsers

The development build uses Manifest V3 on current desktop Chrome/Chromium (minimum Chrome 111 for manifest-declared MAIN-world scripts). Firefox 128 or newer uses a separate MV3 package with an event page; see the installation instructions below and [compatibility/validation notes](docs/manifest-v3.md). Other Chromium browsers are not individually verified. Mobile browsers are outside the supported desktop emulation scope.

## How to use

1. Go to the addon stores to install ([Firefox](https://addons.mozilla.org/firefox/addon/webxr-api-emulator), [Chrome](https://chrome.google.com/webstore/detail/webxr-api-emulator/mjddjgeghkdijejnciaefnkjmkafnnje))

2. Go to WebXR application page (for example [WebXR examples](#WebXR-examples)). You will notice that the application detects that you have a XR device (emulated) and it will let you enter the immersive (VR、AR) mode.

3. Open "WebXR" tab in the browser developer tool ([Firefox](https://developer.mozilla.org/en-US/docs/Tools), [Chrome](https://developers.google.com/web/tools/chrome-devtools/)) to controll the emulated devices. You can move the headset and controllers, and trigger the controller buttons. You will see their transforms reflected in the WebXR application.

![WebXR tab](./screenshots/tab.png)

## How to control the emulated devices

By clicking a device in the devtool panel, you can select gizmo mode of the device. By dragging a gizmo, you can rotate or translate the device.

## Configuration

You can configure some settings from the top in the WebXR tab.

### Device

The device picker exposes exactly two profiles. **Meta Quest 3** is the default.

| Device | Emulated behavior |
| ---- | ---- |
| Meta Quest 3 | 6DoF headset and two tracked 6DoF controllers with select/squeeze; VR or MR in one profile; simulated bounded-floor region |
| Generic Android Phone (ARCore) | 6DoF handheld AR camera, virtual phone screen, transient touch input, virtual-room hit tests, and a simulated bounded-floor region |

These profiles represent development targets, not physical-device fidelity or a claim of complete Quest 3/ARCore API support. Quest sessions can request simulated hand tracking. AR/MR sessions can request hit tests, room-backed plane/mesh detection, session anchors, CPU depth (float32 or 16-bit) and virtual lighting. Immersive sessions can request a simulated `bounded-floor` region or a fixed-origin `unbounded` space and use WebGL2 projection and quad layers with depth or packed depth/stencil textures. Feature availability and unsupported combinations are listed in the [versioned inventory](docs/webxr-conformance.md).

### Quest mode

Select **VR** (`immersive-vr`) or **MR (immersive AR)** (`immersive-ar`) in the separate **Quest mode** control, then start that session in the application. Only the selected immersive mode is available to the page. Both modes retain tracked controllers and headset pose controls. MR composites the application over the packaged virtual room with headset views; it does not provide a real camera passthrough feed. Use transparent application pixels to see the room.

Changing the profile or Quest mode ends the current immersive session. Start a new session in the application afterward. The profile, Quest mode, and stereo preference persist across panel/page reloads. Switching to the phone preserves the Quest mode preference for the next switch back. Removed headset profiles (including None) fall back to Quest VR; the old Samsung AR selection migrates to the generic phone. Inline sessions remain available in either profile.

### Stereo Effect

Stereo effect enables two side-by-side headset views in both Quest VR and MR. Disabling it draws one full-width view while retaining the two-eye session structure. The phone uses one monoscopic `none` view regardless of this preference.

### Simulated controller haptics

Quest VR and MR tracked controllers expose a stable `inputSource.gamepad.vibrationActuator`. Applications can inspect vibration requests in DevTools → **WebXR** → **Inspector**. Each controller has its own highlighted haptics readout with delayed/playing state, independent strong/weak magnitudes and duration.

```js
// After sources appear in an active Quest immersive-vr or immersive-ar session:
const source = [...session.inputSources].find(input => input.handedness === 'left');
const actuator = source.gamepad.vibrationActuator;
console.log(actuator.effects); // ['dual-rumble'] (frozen)
const outcome = await actuator.playEffect('dual-rumble', {
  startDelay: 0, duration: 250, strongMagnitude: 0.8, weakMagnitude: 0.4
}); // 'complete', or 'preempted' if stopped/replaced
await actuator.reset(); // 'complete', including when already idle
```

This is desktop visualization with browser timers, without physical force or hardware timing fidelity. Delay plus duration is capped at 5,000 ms. Replacement, reset, hidden documents, source retirement and session shutdown stop the old effect; its Promise resolves to `preempted`. Disconnected actuators permanently reject new requests. Phone screen inputs have no Gamepad; inline sessions have no controllers. No `haptics` WebXR feature descriptor is needed or supported. `trigger-rumble` is unsupported; legacy `hapticActuators` remains empty and `pulse()` is absent. See the [precise contract and reproduction steps](docs/webxr-haptics.md).

## AR mode

WebXR emulator extension also supports AR. You can test WebXR AR application on an emulated device in a virtual room, on your desktop browser.

![Screenshot AR](./screenshots/screenshot_ar.gif)

### How to use

1. [Download and manually install the newest extension from dev branch](#how-to-install-the-newest-version)

2. Select "Generic Android Phone (ARCore)" from the device list on the top of WebXR devtool panel

3. Go to WebXR application page, for example [Three.js WebXR AR examples](https://threejs.org/examples/?q=webxr#webxr_ar_paint)

4. You will notice that the application detects that you have a XR device (emulated) and it will let you enter the immersive (AR) mode

5. AR application starts on the emulated device in a virtual room

### How to control

Android AR starts in **Device** with **Touch** selected. The WebXR viewer pose follows the phone. The observer camera lets you inspect it from outside. Focus the preview canvas and press **V** to switch between Scene and Device without leaving the XR session.

Press **T** for Touch or **M** for Move device. Either shortcut opens Device. Switching back with **V** restores the previous Device tool. Shortcuts require focus on the preview canvas and ignore text entry, composition, browser modifiers and native overlay controls.

- **Touch** sends a primary click or drag inside the fitted image to the app. Arrow keys position a contact and Space presses or releases it.
- **Move device** turns the phone on drag. Shift-drag translates it and the wheel moves it forward or back. Use the arrow keys to turn, W/S to move forward or back, A/D to strafe and Q/E to lower or raise the phone. Hold Shift for slower keyboard movement.

**Scene controls**

| user action | camera/phone control |
|----|----|
| Left mouse button drag | Camera rotation |
| Right mouse button drag | Camera pan |
| Middle mouse button drag or wheel | Move camera forward/backward |
| Mouse click on the phone | Change the phone gizmo mode |
| Gizmo on the phone | Phone rotation/translation |
| Right mouse button click on the phone screen | touch input |

### How to control in the devtool panel

Choose a profile at the top of **WebXR**. Start the session in the application. The panel shows the live mode and an **Exit immersive** button. When several frames are presenting, choose a frame for session controls.

- **Device** switches Android views and tools, including the Scene phone gizmo. Choose Phone, Observer or the Quest headset as appropriate. Edit position in metres and XYZ rotation in radians, then use **Apply pose** or **Reset selected**. These changes last for the selected session. Quest also has stereo and controller controls.
- **Environment** shows hall loading and enabled sensing features in Android AR and Quest MR. The optional [DOM Overlay Preview](#interactive-dom-overlay-preview-opt-in) uses native desktop input.
- **3D pose editor** lets you drag models or reset all poses. These edits are shared across the inspected tab and set starting poses for later sessions while the panel is open.
- Expand **Inspector** to check the selected frame, features, input and poses. Use **Refresh snapshot** for a new XR frame count and input sample. Quest haptic effects appear as they arrive, labeled by frame.

Session controls are disabled without a live session. Reopening the panel retrieves the current view, tools and pose from the page. In narrow docks, scroll down to reach the other groups.

## For development

For contributions and AI-assisted work, follow the [development flow](docs/development-flow.md) and [review and merge guidelines](docs/review-guidelines.md). The default integration branch is `dev`; newly authored collaboration content uses [English](docs/development-flow.md#collaboration-language).

The [Android AR architecture decision](docs/ar-architecture.md) describes the view contract, shared renderer and implementation sequence.

Use the [Issue template](.github/ISSUE_TEMPLATE/issue.md) and [PR template](.github/pull_request_template.md). AI contributors should start with [AGENTS.md](AGENTS.md).

Choose checks using the [testing and CI performance principles](docs/development-flow.md#testing-and-ci-performance-principles).

### How to install the newest version

Download this repository and run the build below. In Chrome/Chromium, open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select the repository root containing `manifest.json`. Reload any existing WebXR pages, then open DevTools → **WebXR**. The toolbar popup explains where to find the controls. Enable **Allow access to file URLs** in the extension's details if you use local `file:` pages; ordinary browser restrictions on file pages still apply.

For Firefox 128+, run `npm run build:firefox`, open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**, and select `build/firefox/manifest.json`. Grant the extension access to the sites you want to emulate. This package uses the same scripts and assets with a Firefox MV3 event-page manifest. Temporary installations last until Firefox exits; rerun the build and reload the extension and page after changes. Store releases linked above may lag the development build.

### How to build the extension and polyfill

Use Node.js 22 or newer and npm. All maintained source and build tooling is TypeScript. The build emits the `polyfill/webxr-polyfill.js` bundle, its synchronous MAIN-world initializer, and classic browser scripts in `dist/extension/` and `dist/app/`; the manifest and HTML already reference those outputs. Build before loading the repository root as an unpacked extension.

```sh
$ git clone https://github.com/takahirox/WebXR-emulator-extension.git
$ cd WebXR-emulator-extension
$ git checkout dev
$ npm install
$ npm run typecheck
$ npm run build
```

Run `npm run build` after editing TypeScript, then reload the extension and inspected page. Commit the regenerated `dist/` scripts, polyfill bundle, and `package-lock.json` with source changes. `.build/` is temporary compiler output and is removed after a successful build. `npm ci` reproduces the locked dependencies.

`npm run typecheck` checks every maintained source, build script, and test with strict TypeScript settings. Both the DevTools panel and AR scene use **Three.js 0.186.1 (r186)** and its matching npm addons, bundled locally by Rollup. The old `src/app/three/` scripts and `window.THREE` global have been removed. Declarations use `@types/three` 0.186.0. The panel and AR renderer require **WebGL2**; applications emulated by the extension may still use WebGL1. Modern sRGB color management and lighting can change shading from the legacy renderer. See [Three.js migration and validation](docs/threejs-migration.md) for the texture compositing contract and [TypeScript development notes](docs/typescript-migration.md) for other dependency contracts.

Chrome uses a service worker and two manifest-declared `document_start` content scripts: the polyfill runs in the page's MAIN world and configuration/extension messaging runs in the isolated world. HTTP, HTTPS, and permitted file pages and their matching frames receive WebXR before their first page script. Broad site access is needed for this synchronous startup; injection after a toolbar click would be too late. No remote code, inline script insertion, or unsafe evaluation is used. Configuration is still applied asynchronously from extension storage. See [MV3 architecture and security decisions](docs/manifest-v3.md).

### Browser regression checks

`npm run test:browser` loads the actual unpacked extension in a fresh, temporary desktop Chromium profile, opens its real DevTools panel, and checks legacy profile migration, Quest VR/MR selection and persistence, session switching/restart, stereo and monoscopic views, configuration persistence, synchronous injection under a restrictive script CSP, service-worker shutdown/recovery, matching same-origin and cross-origin frames, tab isolation, VR pose messages and select/squeeze, AR room rendering, persistent/transient hit testing, and mouse input. It serves a local TypeScript regression sample and deletes the profile afterward; no personal browser profile is used.

`npm run test:firefox` validates the generated Firefox package using explicitly selected **official Firefox 157.0 / geckodriver 0.37.1**, a fresh profile, temporary installation and the genuine WebXR DevTools panel. It runs pinned Samples and official Three.js applications on Quest VR, Quest MR and Android AR, including presented pixels, tracked/screen input and cleanup. See [Firefox runtime setup and evidence](docs/firefox-runtime.md) for executable selection, downloads, observations and remaining coverage. `npm run test:extension-lifetime` is the focused Chromium background-suspension/unload regression.

`npm run test:tracking:chromium` and `npm run test:tracking:firefox` select the four pinned Quest VR Input Selection/Three.js dragging scenarios. The recorded runs pass all four reconciled scenarios, with both commands exiting 0. See [tracking reproduction, measured results and source reconciliation](docs/webxr-tracking.md), which retains the original Input Tracking cursor/grip failures as historical evidence.

### Simulated room geometry and navigation

Quest MR and Android AR can request `plane-detection` and `mesh-detection` together or separately. On active XR frames, iterate `frame.detectedPlanes` / `frame.detectedMeshes` and use `frame.getPose(plane.planeSpace, referenceSpace)` / `frame.getPose(mesh.meshSpace, referenceSpace)`. They expose real indexed triangular patches from the same hall used by Hit Test and depth, with stable identities, change timestamps, transforms and removal tracking. The decorative sky is excluded. No extra panel setup, camera, sensor, permission or browser flag is needed. Patches are not merged/recognized walls; semantic labels are null. Sets start empty while the asset loads. `session.initiateRoomCapture()` completes automatically once; it does not scan a room.

All immersive modes can explicitly request `unbounded`: a fixed virtual local origin with unrestricted pose movement and offset reference spaces. The virtual hall remains finite.

Quest VR, Quest MR and Android AR also support explicit `bounded-floor` requests. The emulator authors a **2 × 2 meter virtual play area** on the clear central floor of `assets/hall_empty.glb`, independent of its sensed/collision triangles. Its clockwise vertices, viewed from above, are `(-1, 0, -1)`, `(1, 0, -1)`, `(1, 0, 1)`, `(-1, 0, 1)` in meters, each with W=1. Native Y=0 is the same floor as `local-floor`; `local`/`unbounded` retain their Y=1.6 m origin. This boundary is for **developer testing only, not real guardian/chaperone safety limits**. No physical floor, guardian or tracking data is accessed, and movement outside the polygon is allowed.

```js
// Select the matching immersive mode in the WebXR DevTools panel first.
const session = await navigator.xr.requestSession('immersive-vr', {
  requiredFeatures: ['bounded-floor'] // optionalFeatures also works
});
const space = await session.requestReferenceSpace('bounded-floor');
console.log(space instanceof XRBoundedReferenceSpace, space.boundsGeometry);
const shifted = space.getOffsetReferenceSpace(new XRRigidTransform({x: 0.5}));
// shifted.boundsGeometry reports the same world border in shifted coordinates.
```

`boundsGeometry` is a stable frozen array of immutable `DOMPointReadOnly` vertices. Offset spaces remain bounded and apply the inverse cumulative offset to the native polygon, including rotations, without changing the source. Inline sessions and configurations without an authored region reject required requests and omit optional requests. The region is deterministic across viewer movement, restarts and these profile/mode changes. If the room is replaced, revalidate/author its matching boundary or disable `bounded-floor` in `src/devices.json`.

For a developer visualization, serve the repository root over localhost (for example `python3 -m http.server 8000` after `npm ci`) and open [the floor-outline demo](http://localhost:8000/examples/bounded-floor.html) with the unpacked extension installed. Start the matching mode; move the Quest headset or Android phone pose to look down at the green outline. Exit with the panel's immersive-session control. The browser suite exercises this demo's renderer in all three immersive combinations, compares its vertices with the returned polygon and checks visible green pixels. `npm run test:environment` verifies complete floor coverage and a clear 1.8 m-high prism against the actual hall asset; this is a virtual geometry check only.

CPU `depth-sensing` accepts `float32`, `unsigned-short` and `luminance-alpha`, choosing the first supported requested format. Sixteen-bit buffers contain millimeters (`rawValueToMeters=0.001`); zero means unknown, including distances outside the 16-bit range. GPU depth, marker/image tracking, persistent anchors, reflections, extra layer/texture variants, camera access, secondary views and WebGPU XR rendering remain unsupported. See the [status matrix and concrete blockers](docs/webxr-conformance.md#consolidated-triage-and-decisions-issue-19) for exact rejection/omission behavior and future prerequisites. `npm run test:environment` checks deterministic room fixtures; the browser and external sample suites exercise the new APIs through the unpacked extension.

### Interactive DOM Overlay Preview (opt-in)

In the WebXR DevTools panel, select **Generic Android Phone (ARCore)** or **Meta Quest 3 → MR**, then enable **Interactive DOM Overlay Preview**. It is **disabled by default**, saved in local extension storage, and restored after panel/page/extension reload. Changing the option, profile or Quest mode ends the active immersive session. Opt-in alone does not create an overlay: your application must request it using its normal API calls, for example:

```js
const session = await navigator.xr.requestSession('immersive-ar', {
  optionalFeatures: ['dom-overlay'], // requiredFeatures is also supported
  domOverlay: { root: document.getElementById('overlay') }
});
console.log(session.enabledFeatures, session.domOverlayState); // preview: {type: 'screen'}
```

The emulator displays the **original live root**, retaining its DOM parent, listeners, control values and ordinary event propagation. Use native desktop mouse/keyboard actions for buttons, checkboxes, input, focus and scrolling. Android fits suitable roots to the Device image or projects them onto the moving phone in Scene. Roots containing fixed-position descendants and `document.body` use a readable **flat desktop fallback**. For small UI or other complex layouts, choose **Android layout → Flat desktop panel** in DevTools; this also persists locally and ends an active session when changed. Quest MR always shows one flat foreground panel over its desktop preview. This panel is not placed separately in each eye. Root percentages use the preview's dimensions; viewport units/media queries and native control popups still use the desktop viewport.

This is an **emulator-only preview, not native WebXR DOM Overlay conformance**. There is no `:xr-overlay` matching, UA overlay stylesheet/isolation, `beforexrselect`, XR-derived DOM event, controller/hand ray targeting, or headset-accurate stereo/depth composition. Existing XR input outside the panel keeps its normal emulator behavior; DOM actions do not create XR input sources. Browser iframe/sandbox/shadow boundaries remain in force: no origin access, synthetic events or privileged forwarding is added. Arbitrary custom elements, closed shadows and iframe controls are not validated preview targets. Complex CSS, custom popover backdrops and apps showing UI only with `:xr-overlay` can need app-side layout changes; full CSS semantics are not promised.

Only connected HTML roots in the current document's body/light tree are eligible. Document-element, SVG, embedded/replaced-control roots, roots inside shadow trees, existing popovers, inert roots/ancestors, and documents with an active modal dialog are declined. Roots that still have no layout box after preview styling, such as those under a `display:none` ancestor, are restored and declined. A browser with native popovers is required. With opt-in off, unsupported mode/root, or canceled presentation, optional requests omit the feature with null state; required requests reject with `NotSupportedError`. Malformed `domOverlay.root` values still reject with `TypeError` even when optional. No request means no presentation. Enabled preview sessions report a frozen `{type: 'screen'}` (retained after end), including the projected Android preview: this describes the desktop preview, not native UA conformance.

End, root removal/reparenting, popover dismissal, page navigation, profile/mode/option changes and extension reload clean up the presentation. Hiding the page temporarily hides its preview; pagehide ends it. Root styles/popover attributes are restored without moving or resurrecting application content. Extension invalidation is checked locally during immersive presentation (within about one second); worker suspension does not end a session. After extension reload, reload the inspected page to restart with the new code. Root inline styles are restored from the startup snapshot, so app edits to those same properties during presentation are not retained.

`test:browser` tests the public opt-in API for both profiles, native form events and scrolling, original-root identity, visible screenshot pixels/geometry, phone movement, resizing/DPR, opt-out, lifecycle and persistence. It also retains the existing API and non-overlay VR/AR regressions and separately labeled research prototypes. `npm run test:wpt` runs five pinned upstream geometry/identity files; **neither these nor the preview tests are full DOM Overlay conformance**. `npm run test:samples` checks published Immersive Web samples, including Barebones AR with preview off/on and its original exit-button listener. See [preview implementation and validation](docs/dom-overlay-preview.md) and [standards limitations](docs/webxr-conformance.md). Issues #13 and #15 were administratively closed with unfinished standards scope; this limited preview does not retroactively complete them. The [earlier implementation report](docs/dom-overlay-implementation.md) is historical evidence.

Install the current Playwright desktop Chromium with `npx playwright install chromium`, then run `npm run test:browser`. To test a specific current stable build, set `WEBXR_CHROMIUM_EXECUTABLE` to a desktop Chromium / Chrome for Testing executable (not its headless shell). The original MV3 acceptance run used stable **Chrome for Testing 155.0.8059.79**; the two-profile regression passed on Playwright desktop **Chromium 156.0.8078.4**. No MV2 compatibility flags are used. Branded Chrome/Edge no longer accept the automation sideloading flags; use Chrome for Testing or Playwright Chromium for automation and Load unpacked in Chrome's UI for manual installation.

```sh
$ npm run build
$ npx playwright install chromium
$ npm run test:browser
# Optional stable browser override:
$ WEBXR_CHROMIUM_EXECUTABLE=/absolute/path/to/Chrome-for-Testing npm run test:browser
```

The check requires a desktop display and WebGL (software rendering is enabled for this test profile). It writes local screenshots to ignored `test-results/`. See [device-profile implementation and validation](docs/device-profiles.md) for current behavior, results, screenshots, and limitations, and [recorded MV3 validation](docs/manifest-v3.md#validation) for the original migration checks.

## Note

- Even if native WebXR API is available the extension overrides it with WebXR polyfill

## WebXR examples

- [WebXR Samples](https://immersive-web.github.io/webxr-samples/)
- [Three.js WebXR VR examples](https://threejs.org/examples/?q=WebXR#webxr_vr_ballshooter)
- [Babylon.js WebXR examples](https://doc.babylonjs.com/how_to/webxr_demos_and_examples)
- [A-Frame](https://aframe.io/)

## Kudos

Thanks to [WebVR-Extension project](https://github.com/spite/WebVR-Extension), it was a true inspiration for us when building this one.

## License

Mozilla Public License Version 2.0
