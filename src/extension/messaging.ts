import type { RuntimeMessage } from '../types/contracts';

export function fromBackground(sender: chrome.runtime.MessageSender) {
  return sender.id === chrome.runtime.id && !sender.tab &&
    (!sender.url || sender.url === chrome.runtime.getURL('dist/extension/background.js') ||
      sender.url === chrome.runtime.getURL('_generated_background_page.html'));
}

export function sendRuntimeMessage(envelope: RuntimeMessage, complete?: (delivered: boolean) => void): void {
  if (!chrome.runtime?.id) return complete?.(false);
  chrome.runtime.sendMessage(envelope, response => {
    // A receiver can disappear during navigation/extension reload.
    const delivered = !chrome.runtime.lastError && response === true;
    complete?.(delivered);
  });
}
