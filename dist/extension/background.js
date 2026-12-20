(function () {
    'use strict';

    function isIndex(value) {
        return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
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

    function isRecord(value) {
        return typeof value === 'object' && value !== null;
    }
    function isController(value) {
        return value === 'rightController' || value === 'leftController';
    }
    function isDeviceMessage(value) {
        if (!isRecord(value))
            return false;
        switch (value.action) {
            case 'device-session-state':
                return isBridgeId(value.requestId) && isBridgeId(value.documentId) &&
                    isIndex(value.revision) && value.revision > 0 && !!readState(value.state);
            case 'webxr-startup':
            case 'device-enter-immersive':
            case 'device-leave-immersive': return true;
            case 'device-haptics': return !!readHaptic(value);
            case 'device-pose': return !!readPose(value);
            case 'device-input-pose': return !!readPose(value) && isController(value.objectName);
            default: return false;
        }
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

    chrome.runtime.onMessage.addListener((envelope, sender, respond) => {
        var _a;
        if (sender.id !== chrome.runtime.id || !(envelope === null || envelope === void 0 ? void 0 : envelope.message))
            return;
        const message = envelope.message;
        const complete = (delivered) => {
            respond(!chrome.runtime.lastError && delivered === true);
        };
        if (envelope.source === 'content' && isIndex((_a = sender.tab) === null || _a === void 0 ? void 0 : _a.id) && isIndex(sender.frameId) && isDeviceMessage(message)) {
            chrome.runtime.sendMessage({ source: 'background', message: { ...message, tabId: sender.tab.id, frameId: sender.frameId } }, complete);
            return true;
        }
        if (envelope.source === 'panel' && !sender.tab &&
            sender.url === chrome.runtime.getURL('src/app/panel.html') &&
            isIndex(message.tabId) && isPanelMessage(message)) {
            const delivery = { source: 'background', message };
            if (message.action === 'webxr-session-command' ||
                ((message.action === 'webxr-pose' || message.action === 'webxr-input-pose') && message.frameId !== undefined)) {
                chrome.tabs.sendMessage(message.tabId, delivery, { frameId: message.frameId }, complete);
            }
            else {
                chrome.tabs.sendMessage(message.tabId, delivery, complete);
            }
            return true;
        }
    });
    chrome.runtime.sendMessage({ source: 'background', message: { action: 'webxr-router-ready' } }, () => { void chrome.runtime.lastError; });

})();
