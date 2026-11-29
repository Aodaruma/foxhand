'use strict';

const ALLOWED_SENDERS = new Set([
  'webmcp-controller@hamb1y.github.io',
  'foxhand@aodaruma.github.io',
]);

// This listener is extension-to-extension only; no content script or web-page bridge exists.
browser.runtime.onMessageExternal.addListener((message, sender) => {
  if (!ALLOWED_SENDERS.has(sender?.id) || !sender.url?.startsWith('moz-extension://')) {
    return Promise.resolve({ ok: false, error: { code: 'RESTRICTED_PAGE', message: 'Only Foxhand may use the Zen bridge.' } });
  }
  if (!message || message.type !== 'foxhand-zen' || message.protocol !== 1 ||
      typeof message.id !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(message.id)) {
    return Promise.resolve({ ok: false, error: { code: 'INVALID_PARAMS', message: 'Invalid Zen bridge request.' } });
  }
  if (message.cancel === true) return browser.foxhandZen.cancel(message.id).then(() => ({ ok: true }));
  if (typeof message.method !== 'string' || !message.params ||
      typeof message.params !== 'object' || Array.isArray(message.params)) {
    return Promise.resolve({ ok: false, error: { code: 'INVALID_PARAMS', message: 'Invalid Zen bridge method or parameters.' } });
  }
  return browser.foxhandZen.invoke(message.method, message.params, message.id);
});
