import type { RuntimeMessage } from '../types/contracts';
import { isDeviceMessage, isPanelMessage } from '../types/contracts';
import {isIndex} from '../types/session-bridge';

// Register synchronously on every worker start. Routing has no connection or
// tab registry to lose when Chrome suspends the worker or a frame goes away.
chrome.runtime.onMessage.addListener((envelope: RuntimeMessage, sender, respond) => {
  if (sender.id !== chrome.runtime.id || !envelope?.message) return;
  const message = envelope.message;
  const complete = (delivered?: unknown) => {
    // No open panel / navigated or closed tab is an ordinary lifecycle event.
    respond(!chrome.runtime.lastError && delivered === true);
  };
  if (envelope.source === 'content' && isIndex(sender.tab?.id) && isIndex(sender.frameId) && isDeviceMessage(message)) {
    // Never accept routing information from the inspected page.
    chrome.runtime.sendMessage({source: 'background', message: {...message, tabId: sender.tab.id, frameId: sender.frameId}}, complete);
    return true;
  }
  if (envelope.source === 'panel' && !sender.tab &&
      sender.url === chrome.runtime.getURL('src/app/panel.html') &&
      isIndex(message.tabId) && isPanelMessage(message)) {
    const delivery = {source: 'background', message};
    if (message.action === 'webxr-session-command' ||
        ((message.action === 'webxr-pose' || message.action === 'webxr-input-pose') && message.frameId !== undefined)) {
      chrome.tabs.sendMessage(message.tabId, delivery, {frameId: message.frameId}, complete);
    } else {
      // Discovery and existing configuration/input broadcasts reach all frames.
      chrome.tabs.sendMessage(message.tabId, delivery, complete);
    }
    return true;
  }
});

// An already open panel can rediscover live frames after worker suspension.
chrome.runtime.sendMessage({source: 'background', message: {action: 'webxr-router-ready'}},
  () => { void chrome.runtime.lastError; });
