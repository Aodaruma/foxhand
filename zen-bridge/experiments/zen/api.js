'use strict';

var { ExtensionCommon } = ChromeUtils.importESModule('resource://gre/modules/ExtensionCommon.sys.mjs');
var { AppConstants } = ChromeUtils.importESModule('resource://gre/modules/AppConstants.sys.mjs');

var foxhandZen = class extends ExtensionCommon.ExtensionAPI {
  getAPI(context) {
    const scope = {};
    Services.scriptloader.loadSubScriptWithOptions(this.extension.rootURI.resolve('experiments/zen/core.js'), { target: scope, allowUnsafeURL: true });
    const extension = this.extension;
    const operations = new Map();
    let queue = Promise.resolve();
    const core = scope.FoxhandZenCore({
      appName: AppConstants.MOZ_APP_NAME,
      zenVersion: AppConstants.MOZ_APP_VERSION_DISPLAY,
      getWindow(id) {
        const win = id === undefined
          ? Services.wm.getMostRecentWindow('navigator:browser')
          : extension.windowManager.get(id, context)?.window;
        if (!win || !context.canAccessWindow(win)) throw Object.assign(new Error('Browser window is not accessible.'), { code: 'INVALID_PARAMS' });
        return win;
      },
      getWindowId: win => extension.windowManager.getWrapper(win).id,
      getTab(id) { return extension.tabManager.get(id).nativeTab; },
      getTabId: tab => extension.tabManager.getWrapper(tab).id,
      maxFolderDepth: () => Services.prefs.getIntPref('zen.folders.max-subfolders', 5),
    });
    context.callOnClose({ close() {
      for (const operation of operations.values()) operation.cancelled = true;
      operations.clear();
    } });
    return {
      foxhandZen: {
        async invoke(method, params, requestId) {
          if (operations.has(requestId)) return { ok: false, error: { code: 'INVALID_PARAMS', message: 'Duplicate request id.' } };
          const operation = { cancelled: false };
          operations.set(requestId, operation);
          const checkpoint = () => {
            if (operation.cancelled || context.unloaded) throw Object.assign(new Error('Zen operation was cancelled.'), { code: 'CANCELLED' });
          };
          const result = queue.then(async () => {
            try {
              checkpoint();
              return { ok: true, result: await core.invoke(method, params, checkpoint) };
            } catch (error) {
              return { ok: false, error: { code: error.code || 'INTERNAL', message: String(error.message || error) } };
            } finally {
              operations.delete(requestId);
            }
          });
          queue = result.then(() => {}, () => {});
          return result;
        },
        async cancel(requestId) {
          const operation = operations.get(requestId);
          if (operation) operation.cancelled = true;
        },
      },
    };
  }
};
