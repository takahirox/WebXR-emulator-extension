import ConfigurationManager from '../ConfigurationManager';
import type { ExtensionMessage, RuntimeMessage } from '../types/contracts';
import { dispatchCustomEvent, isDeviceMessage, isPanelMessage } from '../types/contracts';
import {advances, bridgeId, isIndex, readCommand, readPose, readState, type SessionProjection} from '../types/session-bridge';
import { fromBackground, sendRuntimeMessage } from './messaging';
const postMessage = (message: ExtensionMessage) => sendRuntimeMessage({source: 'content', message});

// receive message from panel via background
// and transfer to polyfill as event on window

// These identifiers stay in extension worlds. Even if a frame ID is reused
// after navigation, its replacement will reject commands for the old document.
const documentId = bridgeId();
let discovery: {tabId: number; requestId: string} | undefined;
let current: SessionProjection | undefined;
chrome.runtime.onMessage.addListener((envelope: RuntimeMessage, sender, respond) => {
  if (!fromBackground(sender) || envelope?.source !== 'background' || !isPanelMessage(envelope.message)) return;
  const message = envelope.message;
  switch (message.action) {
    case 'webxr-session-query':
      current = undefined;
      discovery = {tabId: message.tabId!, requestId: message.requestId};
      dispatchCustomEvent('webxr-session-query', {});
      break;

    case 'webxr-session-command': {
      if (discovery?.requestId !== message.requestId || discovery.tabId !== message.tabId ||
          message.documentId !== documentId || !current?.state.mode || message.sessionId !== current.state.sessionId) {
        respond(false);
        return;
      }
      const before = current;
      dispatchCustomEvent('webxr-session-command', {sessionId: message.sessionId, command: readCommand(message.command)!});
      respond(current !== before);
      break;
    }

    case 'webxr-device':
      dispatchCustomEvent('webxr-device', {
        deviceDefinition: message.deviceDefinition
      });
      break;

    case 'webxr-pose':
      dispatchCustomEvent('webxr-pose', {
        position: message.position,
        quaternion: message.quaternion
      });
      break;

    case 'webxr-input-pose':
      dispatchCustomEvent('webxr-input-pose', {
        objectName: message.objectName,
        position: message.position,
        quaternion: message.quaternion
      });
      break;

    case 'webxr-input-button':
      dispatchCustomEvent('webxr-input-button', {
        objectName: message.objectName,
        pressed: message.pressed,
        buttonIndex: message.buttonIndex
      });
      break;

    case 'webxr-stereo-effect':
      dispatchCustomEvent('webxr-stereo-effect', {
        enabled: message.enabled
      });
      break;

    case 'webxr-exit-immersive':
      dispatchCustomEvent('webxr-exit-immersive', {});
      break;
  }
});

// MAIN owns the active-session lifetime timer. Firefox destroys isolated-world
// timers/listeners on unload, so an isolated timer cannot detect its own removal.
// This synchronous reply uses no worker ping, port or background keepalive.
window.addEventListener('webxr-extension-check', () => {
  if (chrome.runtime?.id) dispatchCustomEvent('webxr-extension-alive', {});
});

// Set up listeners for events coming from EmulatedXRDevice.
// Transfer to panel via background.

window.addEventListener('device-session-state', event => {
  if (!discovery) return;
  const revision = event.detail?.revision;
  const state = readState(event.detail?.state);
  if (!state || !isIndex(revision) || !revision || !advances(current, {revision, state})) return;
  current = {revision, state};
  postMessage({action: 'device-session-state', requestId: discovery.requestId, documentId, revision, state});
});

const roomRequests = new Set<AbortController>();
function cancelRoomRequests() {
  for (const request of roomRequests) request.abort();
  roomRequests.clear();
}
window.addEventListener('pagehide', () => {
  cancelRoomRequests();
  if (discovery && current?.state.mode) {
    postMessage({action: 'device-session-state', requestId: discovery.requestId, documentId, revision: current.revision + 1,
      state: {sessionId: current.state.sessionId, mode: null}});
  }
  discovery = undefined;
  current = undefined;
});
window.addEventListener('pageshow', event => {
  if (event.persisted) postMessage({action: 'webxr-startup'});
});

window.addEventListener('device-haptics', event => {
  const detail = event.detail;
  if (!isDeviceMessage({...detail, action: 'device-haptics'})) return;
  // Copy only allowlisted primitive fields. Page data never selects tab/frame.
  postMessage({action: 'device-haptics', objectName: detail.objectName,
    sessionId: detail.sessionId, sourceId: detail.sourceId, state: detail.state,
    startDelay: detail.startDelay, duration: detail.duration,
    strongMagnitude: detail.strongMagnitude, weakMagnitude: detail.weakMagnitude});
}, false);

window.addEventListener('device-pose', event => {
  const pose = readPose(event.detail);
  if (pose) postMessage({action: 'device-pose', ...pose});
}, false);

window.addEventListener('device-input-pose', event => {
  const pose = readPose(event.detail);
  const objectName = event.detail?.objectName;
  if (pose && (objectName === 'leftController' || objectName === 'rightController')) {
    postMessage({action: 'device-input-pose', objectName, ...pose});
  }
}, false);

window.addEventListener('device-enter-immersive', event => {
  postMessage({
    action: 'device-enter-immersive'
  });
}, false);

window.addEventListener('device-leave-immersive', event => {
  cancelRoomRequests();
  postMessage({
    action: 'device-leave-immersive'
  });
}, false);

// Set up listeners for requests coming from EmulatedXRDevice.
// Send back the response with the result.

window.addEventListener('webxr-virtual-room-request', event => {
  const sessionId = event.detail?.sessionId;
  if (!isIndex(sessionId) || !sessionId) return;
  const request = new AbortController();
  roomRequests.add(request);
  fetch(chrome.runtime.getURL('assets/hall_empty.glb'), {signal: request.signal})
    .then(response => {
      if (!response.ok) throw Error('Unable to load the virtual hall');
      return response.arrayBuffer();
    })
    .then(buffer => {
      if (!request.signal.aborted) dispatchCustomEvent('webxr-virtual-room-response', {sessionId, buffer});
    })
    .catch(() => {
      if (!request.signal.aborted) dispatchCustomEvent('webxr-virtual-room-response', {sessionId, buffer: new ArrayBuffer(0)});
    })
    .finally(() => roomRequests.delete(request));
}, false);

// No synchronous storage and fetch APIs so reluctantly
// reflecting configuration asynchronously

ConfigurationManager.createFromJsonFile('src/devices.json').then(manager => {
  manager.loadFromStorage().then(() => {
    // send the configuration parameters to the polyfill as an event
    dispatchCustomEvent('webxr-device-init', {
      deviceDefinition: manager.deviceDefinition,
      stereoEffect: manager.stereoEffect
    });
    postMessage({
      action: 'webxr-startup'
    });
  });
}).catch(error => {
  console.error(error);
});
