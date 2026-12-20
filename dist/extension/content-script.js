(function () {
    'use strict';

    class ConfigurationManager {
        constructor(deviceDefinitions) {
            this._domOverlayPreview = false;
            this._domOverlayPreviewFlat = false;
            this._questMode = 'immersive-vr';
            this._deviceDefinitions = deviceDefinitions;
            this._deviceKey = this.defaultDeviceKey;
            this._stereoEffect = this.defaultStereoEffect;
            this._storageKey = 'webxr-extension';
        }
        static createFromJsonFile(path) {
            return new Promise((resolve, reject) => {
                fetch(chrome.runtime.getURL(path))
                    .then(response => response.json())
                    .then(json => {
                    resolve(new ConfigurationManager(json));
                }).catch(reject);
            });
        }
        get deviceKey() {
            return this._deviceKey;
        }
        get deviceDefinition() {
            return { ...this._deviceDefinitions.devices[this.deviceKey], emulationMode: this.emulationMode, domOverlayPreview: this.domOverlayPreview, domOverlayPreviewFlat: this.domOverlayPreviewFlat };
        }
        get domOverlayPreviewFlat() { return this._domOverlayPreviewFlat; }
        updateDOMOverlayPreviewFlat(enabled) {
            if (enabled === this._domOverlayPreviewFlat)
                return false;
            this._domOverlayPreviewFlat = enabled;
            return true;
        }
        get domOverlayPreview() { return this._domOverlayPreview; }
        updateDOMOverlayPreview(enabled) {
            if (enabled === this._domOverlayPreview)
                return false;
            this._domOverlayPreview = enabled;
            return true;
        }
        get questMode() { return this._questMode; }
        get emulationMode() {
            return this._deviceDefinitions.devices[this.deviceKey].formFactor === 'handheld'
                ? 'immersive-ar' : this.questMode;
        }
        updateQuestMode(mode) {
            if (mode !== 'immersive-vr' && mode !== 'immersive-ar')
                return false;
            if (mode === this._questMode)
                return false;
            this._questMode = mode;
            return true;
        }
        get stereoEffect() {
            return this._stereoEffect;
        }
        get defaultDeviceKey() {
            return this._deviceDefinitions.default.deviceKey;
        }
        get defaultStereoEffect() {
            return this._deviceDefinitions.default.stereoEffect;
        }
        get devices() {
            return this._deviceDefinitions.devices;
        }
        serialize() {
            return JSON.stringify({
                deviceKey: this.deviceKey,
                stereoEffect: this.stereoEffect,
                questMode: this.questMode,
                domOverlayPreview: this.domOverlayPreview,
                domOverlayPreviewFlat: this.domOverlayPreviewFlat
            });
        }
        deserialize(str) {
            if (!str) {
                str = '{}';
            }
            let json;
            try {
                json = JSON.parse(str) || {};
            }
            catch (_a) {
                json = {};
            }
            if (json.deviceKey === 'Samsung Galaxy S8+ (AR)')
                json.deviceKey = 'Generic Android Phone (ARCore)';
            const deviceKey = this._validDeviceKey(json.deviceKey)
                ? json.deviceKey : this.defaultDeviceKey;
            const stereoEffect = typeof json.stereoEffect === 'boolean'
                ? json.stereoEffect : this.defaultStereoEffect;
            this.updateDOMOverlayPreview(json.domOverlayPreview === true);
            this.updateDOMOverlayPreviewFlat(json.domOverlayPreviewFlat === true);
            this.updateQuestMode(json.questMode === 'immersive-ar' ? 'immersive-ar' : 'immersive-vr');
            this.updateDeviceKey(deviceKey);
            this.updateStereoEffect(stereoEffect);
        }
        updateDeviceKey(key) {
            if (!this._validDeviceKey(key)) {
                return false;
            }
            if (this._deviceKey !== key) {
                this._deviceKey = key;
                return true;
            }
            return false;
        }
        updateStereoEffect(enabled) {
            if (this._stereoEffect !== enabled) {
                this._stereoEffect = enabled;
                return true;
            }
            return false;
        }
        loadFromStorage() {
            return new Promise((resolve, reject) => {
                chrome.storage.local.get(this._storageKey, result => {
                    const value = result[this._storageKey];
                    this.deserialize(typeof value === 'string' ? value : '');
                    resolve(result);
                });
            });
        }
        storePreference(update) {
            return navigator.locks.request(this._storageKey, async () => {
                const saved = new ConfigurationManager(this._deviceDefinitions);
                await saved.loadFromStorage();
                if (update(saved)) {
                    await new Promise(resolve => chrome.storage.local.set({ [this._storageKey]: saved.serialize() }, resolve));
                }
            });
        }
        _validDeviceKey(key) {
            return key !== undefined && Object.prototype.hasOwnProperty.call(this._deviceDefinitions.devices, key);
        }
    }

    function advances(previous, next) {
        if (!previous)
            return true;
        if (next.revision <= previous.revision)
            return false;
        const before = previous.state, after = next.state;
        if (after.sessionId !== before.sessionId)
            return after.sessionId > before.sessionId;
        return !after.mode || (before.mode === after.mode && before.handheld === after.handheld);
    }
    function isIndex(value) {
        return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
    }
    function bridgeId() {
        return Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8, '0')).join('');
    }
    function isBridgeId(value) {
        return typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
    }
    function record(value) {
        return !!value && typeof value === 'object';
    }
    function vector(value, size) {
        if (!Array.isArray(value) && !ArrayBuffer.isView(value))
            return;
        const input = value;
        if (input.length !== size)
            return;
        const result = [];
        for (let i = 0; i < size; i++) {
            const n = input[i];
            if (typeof n !== 'number' || !Number.isFinite(Math.fround(n)))
                return;
            result.push(n);
        }
        return result;
    }
    function validPose(position, quaternion) {
        return Math.abs(Math.hypot(...quaternion) - 1) < 0.001 &&
            Number.isFinite(Math.fround(2 * Math.hypot(...position)));
    }
    function readPose(value) {
        if (!record(value))
            return;
        const position = vector(value.position, 3), quaternion = vector(value.quaternion, 4);
        if (!position || !quaternion || !validPose(position, quaternion) ||
            !validPose(position.map(Math.fround), quaternion.map(Math.fround)))
            return;
        return { position, quaternion };
    }
    function isView(value) { return value === 'scene' || value === 'device'; }
    function isDeviceTool(value) { return value === 'touch' || value === 'move'; }
    function isSceneTool(value) { return value === 'translate' || value === 'rotate' || value === 'disabled'; }
    function readCommand(value) {
        if (!record(value))
            return;
        const { kind, view, tool, target } = value;
        if (kind === 'inspect' || kind === 'end-session')
            return { kind };
        if (kind === 'view' && isView(view))
            return { kind, view };
        if (kind === 'device-tool' && isDeviceTool(tool))
            return { kind, tool };
        if (kind === 'scene-tool' && isSceneTool(tool))
            return { kind, tool };
        if (target !== 'device' && target !== 'observer')
            return;
        if (kind === 'reset')
            return { kind, target };
        if (kind === 'pose') {
            const pose = readPose(value.pose);
            if (pose)
                return { kind, target, pose };
        }
    }
    function inRange(value, maximum) {
        return typeof value === 'number' && value >= 0 && value <= maximum;
    }
    function readHaptic(value) {
        if (!record(value))
            return;
        const { objectName, sessionId, sourceId, state, startDelay, duration, strongMagnitude, weakMagnitude } = value;
        if ((objectName !== 'leftController' && objectName !== 'rightController') ||
            !isIndex(sessionId) || !sessionId || !isIndex(sourceId) || !sourceId ||
            (state !== 'idle' && state !== 'delayed' && state !== 'playing') ||
            !inRange(startDelay, 5000) || !inRange(duration, 5000 - startDelay) ||
            !inRange(strongMagnitude, 1) || !inRange(weakMagnitude, 1))
            return;
        return { objectName, sessionId, sourceId, state, startDelay, duration, strongMagnitude, weakMagnitude };
    }
    function readDiagnostics(value, sessionId) {
        if (!record(value))
            return;
        const { frame, hall, features, inputs, buttons } = value;
        if (!isIndex(frame) || !isIndex(inputs) || inputs > 2 || !isIndex(buttons) || buttons > 15 ||
            (hall !== 'loading' && hall !== 'ready' && hall !== 'error' && hall !== 'off') || !Array.isArray(features))
            return;
        const count = features.length;
        if (!isIndex(count) || count > 32)
            return;
        const names = [];
        for (let index = 0; index < count; index++) {
            const name = features[index];
            if (typeof name !== 'string' || !/^[a-z0-9-]{1,48}$/.test(name))
                return;
            names.push(name);
        }
        const diagnostics = { frame, hall, features: names, inputs, buttons };
        const effects = value.haptics;
        if (effects !== undefined) {
            if (!Array.isArray(effects))
                return;
            const count = effects.length;
            if (!isIndex(count) || count > 2)
                return;
            diagnostics.haptics = [];
            for (let i = 0; i < count; i++) {
                const entry = effects[i];
                const effect = readHaptic(entry);
                if (!effect || effect.sessionId !== sessionId || effect.state === 'idle')
                    return;
                const remaining = entry.remaining;
                if (!inRange(remaining, effect.startDelay + effect.duration) || !remaining)
                    return;
                diagnostics.haptics.push({ ...effect, remaining });
            }
        }
        return diagnostics;
    }
    function readOverlay(value) {
        const { domOverlayPreview, domOverlayPreviewFlat } = value;
        if (typeof domOverlayPreview === 'boolean' && typeof domOverlayPreviewFlat === 'boolean') {
            return { domOverlayPreview, domOverlayPreviewFlat };
        }
    }
    function readState(value) {
        if (!record(value))
            return;
        const { sessionId, mode, handheld } = value;
        if (!isIndex(sessionId))
            return;
        if (mode === null) {
            const profile = value.profile;
            if (profile === undefined)
                return { sessionId, mode };
            if (!record(profile))
                return;
            const { handheld, mode: configuredMode, stereoEffect } = profile;
            const overlay = readOverlay(profile);
            if (!overlay || typeof handheld !== 'boolean' || typeof stereoEffect !== 'boolean' ||
                (configuredMode !== 'immersive-ar' && (handheld || configuredMode !== 'immersive-vr')))
                return;
            return { sessionId, mode, profile: { ...overlay, handheld, mode: configuredMode, stereoEffect } };
        }
        if (!sessionId || (mode !== 'immersive-ar' && mode !== 'immersive-vr'))
            return;
        const raw = value.diagnostics;
        const diagnostics = readDiagnostics(raw, sessionId);
        if (raw !== undefined && !diagnostics)
            return;
        const overlay = readOverlay(value);
        if (!overlay)
            return;
        const info = diagnostics ? { ...overlay, diagnostics } : overlay;
        const device = readPose(value.device);
        if (!device)
            return;
        if (handheld === false) {
            const inputs = value.controllers, stereoEffect = value.stereoEffect;
            if (!Array.isArray(inputs) || typeof stereoEffect !== 'boolean')
                return;
            const count = inputs.length;
            if (!isIndex(count) || count > 2)
                return;
            const controllers = [];
            for (let slot = 0; slot < count; slot++) {
                const pose = readPose(inputs[slot]);
                if (!pose)
                    return;
                controllers.push(pose);
            }
            return { ...info, sessionId, mode, handheld, stereoEffect, device, controllers };
        }
        const { view, deviceTool, sceneTool } = value;
        const observer = readPose(value.observer);
        if (mode === 'immersive-ar' && handheld === true && observer &&
            isView(view) && isDeviceTool(deviceTool) && isSceneTool(sceneTool)) {
            return { ...info, sessionId, mode, handheld, device, observer, view, deviceTool, sceneTool };
        }
    }

    function dispatchCustomEvent(type, detail) {
        window.dispatchEvent(new CustomEvent(type, {
            detail: typeof cloneInto !== 'undefined' ? cloneInto(detail, window) : detail,
        }));
    }
    function isRecord(value) {
        return typeof value === 'object' && value !== null;
    }
    function isController(value) {
        return value === 'rightController' || value === 'leftController';
    }
    function isPanelMessage(value) {
        if (!isRecord(value))
            return false;
        switch (value.action) {
            case 'webxr-session-query': return isBridgeId(value.requestId) && isIndex(value.tabId);
            case 'webxr-session-command':
                return isBridgeId(value.requestId) && isBridgeId(value.documentId) &&
                    isIndex(value.tabId) && isIndex(value.frameId) && isIndex(value.sessionId) && value.sessionId > 0 &&
                    !!readCommand(value.command);
            case 'webxr-device': return isRecord(value.deviceDefinition);
            case 'webxr-pose':
            case 'webxr-input-pose':
                return (value.frameId === undefined || isIndex(value.frameId)) && !!readPose(value) &&
                    (value.action === 'webxr-pose' || isController(value.objectName));
            case 'webxr-input-button': return isController(value.objectName) &&
                typeof value.pressed === 'boolean' && Number.isInteger(value.buttonIndex) &&
                value.buttonIndex >= 0;
            case 'webxr-stereo-effect': return typeof value.enabled === 'boolean';
            case 'webxr-exit-immersive': return true;
            default: return false;
        }
    }

    function fromBackground(sender) {
        return sender.id === chrome.runtime.id && !sender.tab &&
            (!sender.url || sender.url === chrome.runtime.getURL('dist/extension/background.js') ||
                sender.url === chrome.runtime.getURL('_generated_background_page.html'));
    }
    function sendRuntimeMessage(envelope, complete) {
        var _a;
        if (!((_a = chrome.runtime) === null || _a === void 0 ? void 0 : _a.id))
            return void 0 ;
        chrome.runtime.sendMessage(envelope, response => {
            !chrome.runtime.lastError && response === true;
        });
    }

    const postMessage = (message) => sendRuntimeMessage({ source: 'content', message });
    const documentId = bridgeId();
    let discovery;
    let current;
    chrome.runtime.onMessage.addListener((envelope, sender, respond) => {
        if (!fromBackground(sender) || (envelope === null || envelope === void 0 ? void 0 : envelope.source) !== 'background' || !isPanelMessage(envelope.message))
            return;
        const message = envelope.message;
        switch (message.action) {
            case 'webxr-session-query':
                current = undefined;
                discovery = { tabId: message.tabId, requestId: message.requestId };
                dispatchCustomEvent('webxr-session-query', {});
                break;
            case 'webxr-session-command': {
                if ((discovery === null || discovery === void 0 ? void 0 : discovery.requestId) !== message.requestId || discovery.tabId !== message.tabId ||
                    message.documentId !== documentId || !(current === null || current === void 0 ? void 0 : current.state.mode) || message.sessionId !== current.state.sessionId) {
                    respond(false);
                    return;
                }
                const before = current;
                dispatchCustomEvent('webxr-session-command', { sessionId: message.sessionId, command: readCommand(message.command) });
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
    window.addEventListener('webxr-extension-check', () => {
        var _a;
        if ((_a = chrome.runtime) === null || _a === void 0 ? void 0 : _a.id)
            dispatchCustomEvent('webxr-extension-alive', {});
    });
    window.addEventListener('device-session-state', event => {
        var _a, _b;
        if (!discovery)
            return;
        const revision = (_a = event.detail) === null || _a === void 0 ? void 0 : _a.revision;
        const state = readState((_b = event.detail) === null || _b === void 0 ? void 0 : _b.state);
        if (!state || !isIndex(revision) || !revision || !advances(current, { revision, state }))
            return;
        current = { revision, state };
        postMessage({ action: 'device-session-state', requestId: discovery.requestId, documentId, revision, state });
    });
    const roomRequests = new Set();
    function cancelRoomRequests() {
        for (const request of roomRequests)
            request.abort();
        roomRequests.clear();
    }
    window.addEventListener('pagehide', () => {
        cancelRoomRequests();
        if (discovery && (current === null || current === void 0 ? void 0 : current.state.mode)) {
            postMessage({ action: 'device-session-state', requestId: discovery.requestId, documentId, revision: current.revision + 1,
                state: { sessionId: current.state.sessionId, mode: null } });
        }
        discovery = undefined;
        current = undefined;
    });
    window.addEventListener('pageshow', event => {
        if (event.persisted)
            postMessage({ action: 'webxr-startup' });
    });
    window.addEventListener('device-haptics', event => {
        const detail = readHaptic(event.detail);
        if (detail)
            postMessage({ action: 'device-haptics', ...detail });
    }, false);
    window.addEventListener('device-pose', event => {
        const pose = readPose(event.detail);
        if (pose)
            postMessage({ action: 'device-pose', ...pose });
    }, false);
    window.addEventListener('device-input-pose', event => {
        var _a;
        const pose = readPose(event.detail);
        const objectName = (_a = event.detail) === null || _a === void 0 ? void 0 : _a.objectName;
        if (pose && (objectName === 'leftController' || objectName === 'rightController')) {
            postMessage({ action: 'device-input-pose', objectName, ...pose });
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
    window.addEventListener('webxr-virtual-room-request', event => {
        var _a;
        const sessionId = (_a = event.detail) === null || _a === void 0 ? void 0 : _a.sessionId;
        if (!isIndex(sessionId) || !sessionId)
            return;
        const request = new AbortController();
        roomRequests.add(request);
        fetch(chrome.runtime.getURL('assets/hall_empty.glb'), { signal: request.signal })
            .then(response => {
            if (!response.ok)
                throw Error('Unable to load the virtual hall');
            return response.arrayBuffer();
        })
            .then(buffer => {
            if (!request.signal.aborted)
                dispatchCustomEvent('webxr-virtual-room-response', { sessionId, buffer });
        })
            .catch(() => {
            if (!request.signal.aborted)
                dispatchCustomEvent('webxr-virtual-room-response', { sessionId, buffer: new ArrayBuffer(0) });
        })
            .finally(() => roomRequests.delete(request));
    }, false);
    ConfigurationManager.createFromJsonFile('src/devices.json').then(manager => {
        manager.loadFromStorage().then(() => {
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

})();
