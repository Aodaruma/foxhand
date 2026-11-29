/* Optional extension-to-extension adapter. The ordinary add-on has no privileged APIs. */
(function () {
'use strict';
var B = typeof browser !== 'undefined' ? browser : chrome;
var BRIDGE_ID = 'foxhand-zen-bridge@aodaruma.github.io';
var METHODS = [
  'zen.folders.query', 'zen.folders.create', 'zen.folders.update', 'zen.folders.move',
  'zen.workspaces.query', 'zen.workspaces.create', 'zen.workspaces.update', 'zen.workspaces.activate',
  'zen.tabs.move'
];
function failure(code, message) { var error = new Error(message); error.code = code; return error; }
async function request(method, params, signal) {
  if (signal && signal.aborted) throw failure('CANCELLED', 'Zen operation was cancelled.');
  var id = crypto.randomUUID();
  var message = { type: 'foxhand-zen', protocol: 1, id: id, method: method, params: params || {} };
  var notifyCancel = function () {
    try { B.runtime.sendMessage(BRIDGE_ID, { type: 'foxhand-zen', protocol: 1, id: id, cancel: true }).catch(function () {}); } catch (e) {}
  };
  var rejectStopped;
  var stopped = new Promise(function (resolve, reject) { rejectStopped = reject; });
  var cancel = function () {
    notifyCancel();
    rejectStopped(failure('CANCELLED', 'Zen operation was cancelled.'));
  };
  var timer = setTimeout(function () {
    notifyCancel();
    rejectStopped(failure('TIMEOUT', 'The optional Foxhand Zen Bridge did not respond in time.'));
  }, method === 'zen.status' ? 5000 : 30000);
  if (signal) signal.addEventListener('abort', cancel, { once: true });
  try {
    var reply;
    var sent;
    try { sent = Promise.resolve(B.runtime.sendMessage(BRIDGE_ID, message)).catch(function () { throw failure('NOT_SUPPORTED', 'The optional Foxhand Zen Bridge is not installed or enabled.'); }); }
    catch (e) { throw failure('NOT_SUPPORTED', 'The optional Foxhand Zen Bridge is not installed or enabled.'); }
    reply = await Promise.race([sent, stopped]);
    if (signal && signal.aborted) throw failure('CANCELLED', 'Zen operation was cancelled.');
    if (!reply || typeof reply.ok !== 'boolean') throw failure('NOT_SUPPORTED', 'The Foxhand Zen Bridge returned an invalid response.');
    if (!reply.ok) throw failure(reply.error && reply.error.code || 'INTERNAL', reply.error && reply.error.message || 'Zen bridge request failed.');
    return reply.result;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', cancel);
  }
}
var api = {
  methods: METHODS,
  async status(signal) {
    try {
      var status = await request('zen.status', {}, signal);
      if (!status || status.protocol !== 1 || typeof status.isZen !== 'boolean' ||
          typeof status.available !== 'boolean' || !status.features ||
          !Array.isArray(status.methods)) throw failure('NOT_SUPPORTED', 'Unsupported Zen bridge protocol.');
      if (status.available && (!status.isZen || !status.features.folders || !status.features.workspaces ||
          METHODS.some(function (method) { return status.methods.indexOf(method) < 0; }))) {
        throw failure('NOT_SUPPORTED', 'The Zen bridge does not support the required operations.');
      }
      return status;
    } catch (error) {
      if (error.code === 'CANCELLED') throw error;
      return { protocol: 1, available: false, isZen: false, features: { folders: false, workspaces: false }, methods: [], reason: error.message };
    }
  },
  async invoke(method, params, signal) {
    if (METHODS.indexOf(method) < 0) throw failure('UNKNOWN_METHOD', 'Unknown Zen operation.');
    var status = await api.status(signal);
    if (!status.available) throw failure('NOT_SUPPORTED', status.reason || 'Zen operations are unavailable.');
    return request(method, params, signal);
  }
};
globalThis.FoxhandZen = api;
})();
