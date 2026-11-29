'use strict';

// Kept independent of XPCOM so the same adapter logic can be exercised without a profile.
var FoxhandZenCore = function (env) {
  const methods = new Set([
    'zen.status',
    'zen.folders.query', 'zen.folders.create', 'zen.folders.update', 'zen.folders.move',
    'zen.workspaces.query', 'zen.workspaces.create', 'zen.workspaces.update', 'zen.workspaces.activate',
    'zen.tabs.move',
  ]);
  const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
  const string = (value, name) => {
    if (typeof value !== 'string' || !value.trim() || value.length > 200) fail('INVALID_PARAMS', `${name} must be a non-empty string of at most 200 characters.`);
    return value;
  };
  const id = (value, name) => {
    if (!Number.isSafeInteger(value) || value <= 0) fail('INVALID_PARAMS', `${name} must be a positive integer.`);
    return value;
  };
  const workspaceId = folder => folder.getAttribute('zen-workspace-id');
  const parentOf = folder => folder.group?.isZenFolder ? folder.group : null;
  const realTabs = folder => [...folder.tabs].filter(tab => !tab.hasAttribute('zen-empty-tab'));
  const allFolders = win => [...win.gBrowser.tabContainer.querySelectorAll('zen-folder')];
  const getWorkspace = (win, value) => {
    const key = string(value, 'workspaceId');
    const workspace = win.gZenWorkspaces.getWorkspaces().find(space => space.uuid === key);
    if (!workspace || !win.gZenWorkspaces.workspaceElement(key)) fail('INVALID_PARAMS', 'Workspace does not exist or is not ready in this window.');
    return workspace;
  };
  const getFolder = (win, value) => {
    const key = string(value, 'folderId');
    const folder = allFolders(win).find(item => item.id === key);
    if (!folder) fail('INVALID_PARAMS', 'Folder does not exist in this window.');
    return folder;
  };
  const editable = folder => {
    if (folder.isLiveFolder || [...folder.querySelectorAll('zen-folder')].some(child => child.isLiveFolder)) fail('NOT_SUPPORTED', 'Live folders and their parent folders are read-only through Foxhand.');
    for (let parent = parentOf(folder); parent; parent = parentOf(parent)) {
      if (parent.isLiveFolder) fail('NOT_SUPPORTED', 'Folders inside live folders are read-only through Foxhand.');
    }
  };
  function folderInfo(win, folder) {
    return {
      id: folder.id, windowId: env.getWindowId(win), name: folder.label,
      workspaceId: workspaceId(folder), parentId: parentOf(folder)?.id || null,
      collapsed: !!folder.collapsed, live: !!folder.isLiveFolder,
      tabIds: realTabs(folder).map(env.getTabId),
    };
  }
  function workspaceInfo(win, space) {
    return {
      id: space.uuid, windowId: env.getWindowId(win), name: space.name,
      icon: typeof space.icon === 'string' ? space.icon : null,
      cookieStoreId: space.containerTabId ? `firefox-container-${space.containerTabId}` : 'firefox-default',
      active: space.uuid === win.gZenWorkspaces.activeWorkspace,
      ready: !!win.gZenWorkspaces.workspaceElement(space.uuid),
    };
  }
  function status(win) {
    const isZen = env.appName === 'zen';
    const spaces = win?.gZenWorkspaces;
    const folders = win?.gZenFolders;
    const available = !!(isZen && spaces && !spaces.privateWindowOrDisabled &&
      typeof spaces.getWorkspaces === 'function' && typeof spaces.workspaceElement === 'function' &&
      typeof spaces.createAndSaveWorkspace === 'function' && typeof spaces.saveWorkspace === 'function' &&
      typeof spaces.changeWorkspaceWithID === 'function' && typeof spaces.moveTabsToWorkspace === 'function' &&
      typeof folders?.createFolder === 'function' && typeof win.gBrowser?.zenHandleTabMove === 'function');
    return {
      protocol: 1, available, isZen, zenVersion: isZen ? env.zenVersion : null,
      features: { folders: available, workspaces: available },
      methods: available ? [...methods].filter(method => method !== 'zen.status') : [],
      reason: available ? null : 'Zen folder/workspace internals are unavailable in this window or browser build.',
    };
  }
  function tabs(win, values, allowEmpty = false) {
    if (!Array.isArray(values) || values.length > 100 || (!allowEmpty && values.length === 0) ||
        new Set(values).size !== values.length) fail('INVALID_PARAMS', 'tabIds must contain 1 to 100 distinct tab IDs (an empty list is allowed only when creating a folder).');
    return values.map(value => {
      let tab;
      try { tab = env.getTab(id(value, 'tabId')); } catch (error) {
        if (error.code === 'INVALID_PARAMS') throw error;
        fail('TAB_NOT_FOUND', `Tab ${value} was not found.`);
      }
      // Current Gecko uses documentGlobal; window IDs also survive compartment wrappers.
      const tabWindow = tab?.ownerDocument?.defaultView || tab?.documentGlobal || tab?.ownerGlobal;
      if (!tab || !tabWindow || env.getWindowId(tabWindow) !== env.getWindowId(win) || tab.closing) fail('INVALID_PARAMS', 'Every tab must belong to the selected window.');
      if (tab.hasAttribute('zen-essential') || tab.hasAttribute('zen-empty-tab') || tab.hasAttribute('zen-glance-tab') ||
          tab.splitview || tab.group?.hasAttribute('split-view-group')) {
        fail('NOT_SUPPORTED', 'Essentials, placeholder, Glance and split-view tabs are not supported by these operations.');
      }
      for (let parent = tab.group; parent?.isZenFolder; parent = parentOf(parent)) {
        if (parent.isLiveFolder) fail('NOT_SUPPORTED', 'Tabs in live folders are read-only through Foxhand.');
      }
      return tab;
    });
  }
  function checkParent(folder, parent) {
    if (parent) editable(parent);
    if (folder && parent && (folder === parent || folder.contains(parent))) fail('INVALID_PARAMS', 'A folder cannot be moved into itself or its descendants.');
    let targetDepth = 0;
    for (let item = parent; item; item = parentOf(item)) targetDepth++;
    const height = item => Math.max(0, ...[...item.groupContainer.children].filter(child => child.isZenFolder).map(child => 1 + height(child)));
    if (targetDepth + (folder ? height(folder) : 0) >= env.maxFolderDepth()) fail('INVALID_PARAMS', 'The move would exceed Zen\'s configured folder depth limit.');
  }
  function moveFolder(win, folder, parent, targetWorkspace) {
    const container = parent?.groupContainer || win.gZenWorkspaces.workspaceElement(targetWorkspace).pinnedTabsContainer;
    const separator = [...container.children].find(item => item.classList.contains('pinned-tabs-container-separator')) || null;
    // Zen's move wrapper maintains tab caches, tab/group events and session state.
    win.gBrowser.zenHandleTabMove(folder, () => {
      for (const item of [folder, ...folder.querySelectorAll('zen-folder'), ...folder.tabs]) item.setAttribute('zen-workspace-id', targetWorkspace);
      container.insertBefore(folder, separator);
    });
    folder.dispatchEvent(new win.CustomEvent('ZenFolderChangedWorkspace', { bubbles: true }));
    for (const tab of folder.tabs) win.gBrowser.TabStateFlusher.flush(tab.linkedBrowser);
  }
  return {
    async invoke(method, params, checkpoint = () => {}) {
      if (!methods.has(method)) fail('UNKNOWN_METHOD', 'Unknown Zen bridge operation.');
      if (!params || typeof params !== 'object' || Array.isArray(params)) fail('INVALID_PARAMS', 'Parameters must be an object.');
      if (params.windowId !== undefined) id(params.windowId, 'windowId');
      let win;
      try { win = env.getWindow(params.windowId); } catch (error) {
        if (method !== 'zen.status') throw error;
      }
      const info = status(win);
      if (method === 'zen.status') return info;
      if (!info.available) fail('NOT_SUPPORTED', info.reason);
      checkpoint();
      const spaces = win.gZenWorkspaces;
      switch (method) {
        case 'zen.workspaces.query':
          return spaces.getWorkspaces().map(space => workspaceInfo(win, space));
        case 'zen.workspaces.create': {
          const name = string(params.name, 'name');
          const created = await spaces.createAndSaveWorkspace(name, undefined, true);
          if (!created?.uuid) fail('INTERNAL', 'Zen could not create the workspace.');
          return workspaceInfo(win, created);
        }
        case 'zen.workspaces.update': {
          const workspace = getWorkspace(win, params.workspaceId);
          const name = string(params.name, 'name');
          checkpoint();
          await spaces.saveWorkspace({ ...workspace, name });
          return workspaceInfo(win, { ...workspace, name });
        }
        case 'zen.workspaces.activate': {
          const workspace = getWorkspace(win, params.workspaceId);
          await spaces.changeWorkspaceWithID(workspace.uuid);
          return workspaceInfo(win, workspace);
        }
        case 'zen.folders.query': {
          if (params.workspaceId !== undefined) getWorkspace(win, params.workspaceId);
          return allFolders(win).filter(folder => params.workspaceId === undefined || workspaceId(folder) === params.workspaceId).map(folder => folderInfo(win, folder));
        }
        case 'zen.folders.create': {
          const name = string(params.name, 'name');
          const parent = params.parentId === undefined ? null : getFolder(win, params.parentId);
          const targetWorkspace = params.workspaceId ?? (parent ? workspaceId(parent) : spaces.activeWorkspace);
          getWorkspace(win, targetWorkspace);
          if (parent && workspaceId(parent) !== targetWorkspace) fail('INVALID_PARAMS', 'Parent folder and workspace must match.');
          checkParent(null, parent);
          const selected = tabs(win, params.tabIds ?? [], true);
          if (selected.some(tab => tab.getAttribute('zen-workspace-id') !== targetWorkspace)) fail('INVALID_PARAMS', 'Move tabs into the target workspace before creating its folder.');
          if (params.collapsed !== undefined && typeof params.collapsed !== 'boolean') fail('INVALID_PARAMS', 'collapsed must be a boolean.');
          checkpoint();
          const folder = win.gZenFolders.createFolder(selected, {
            label: name, workspaceId: targetWorkspace, collapsed: params.collapsed === true,
            ...(parent ? { insertAfter: parent.groupContainer.lastElementChild } : {}),
          });
          return folderInfo(win, folder);
        }
        case 'zen.folders.update': {
          const folder = getFolder(win, params.folderId);
          editable(folder);
          if (params.name === undefined && params.collapsed === undefined) fail('INVALID_PARAMS', 'Provide name or collapsed.');
          if (params.name !== undefined) string(params.name, 'name');
          if (params.collapsed !== undefined && typeof params.collapsed !== 'boolean') fail('INVALID_PARAMS', 'collapsed must be a boolean.');
          checkpoint();
          if (params.name !== undefined) folder.label = params.name;
          if (params.collapsed !== undefined) folder.collapsed = params.collapsed;
          return folderInfo(win, folder);
        }
        case 'zen.folders.move': {
          const folder = getFolder(win, params.folderId);
          editable(folder);
          const parent = params.parentId == null ? null : getFolder(win, params.parentId);
          const targetWorkspace = params.workspaceId ?? (parent ? workspaceId(parent) : workspaceId(folder));
          getWorkspace(win, targetWorkspace);
          if (parent && workspaceId(parent) !== targetWorkspace) fail('INVALID_PARAMS', 'Parent folder and workspace must match.');
          checkParent(folder, parent);
          checkpoint();
          moveFolder(win, folder, parent, targetWorkspace);
          return folderInfo(win, folder);
        }
        case 'zen.tabs.move': {
          const folder = params.folderId === undefined ? null : getFolder(win, params.folderId);
          if (folder) editable(folder);
          const targetWorkspace = params.workspaceId ?? (folder ? workspaceId(folder) : undefined);
          getWorkspace(win, targetWorkspace);
          if (folder && workspaceId(folder) !== targetWorkspace) fail('INVALID_PARAMS', 'Folder and workspace must match.');
          const selected = tabs(win, params.tabIds);
          checkpoint();
          spaces.moveTabsToWorkspace([...selected], targetWorkspace);
          if (folder) folder.addTabs(selected);
          else {
            // Zen treats a tab inside a folder as already contained by its workspace.
            for (const tab of selected) if (tab.group?.isZenFolder) {
              const container = spaces.workspaceElement(targetWorkspace)[tab.pinned ? 'pinnedTabsContainer' : 'tabsContainer'];
              const separator = [...container.children].find(item => item.classList.contains('pinned-tabs-container-separator')) || null;
              win.gBrowser.zenHandleTabMove(tab, () => container.insertBefore(tab, separator));
            }
          }
          return selected.map(tab => ({ id: env.getTabId(tab), windowId: env.getWindowId(win), workspaceId: tab.getAttribute('zen-workspace-id'), folderId: tab.group?.isZenFolder ? tab.group.id : null, pinned: !!tab.pinned }));
        }
      }
    },
  };
};
