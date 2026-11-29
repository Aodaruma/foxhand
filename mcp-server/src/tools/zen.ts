/** Optional tools for the separately installed, narrowly scoped Zen adapter. */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ExtensionBridge } from "../bridge/bridge.js";
import { callBridge, text } from "./helpers.js";

const windowId = z.number().int().positive().optional().describe("Browser window id (default: the focused window); private/unsynced windows are unsupported");
const name = z.string().min(1).max(200).describe("Folder or workspace name");
const key = z.string().min(1).max(200);
const tabIds = z.array(z.number().int().positive()).min(1).max(100).describe("Distinct tab IDs in the selected window; Essentials, Glance and split-view tabs are unsupported");

export function registerZenTools(server: McpServer, bridge: ExtensionBridge): void {
  server.registerTool("zen_folder_query", {
    description: "List Zen folders, their parent/workspace IDs, collapsed state and descendant tab IDs. Requires Zen and the optional Foxhand Zen Bridge.",
    inputSchema: { windowId, workspaceId: key.optional() },
  }, async args => text(await callBridge(bridge, "zen.folders.query", { ...args })));
  server.registerTool("zen_folder_create", {
    description: "Create a Zen folder, optionally inside a parent folder. Included tabs are pinned and must already belong to the target workspace. Creates an empty folder when tabIds is omitted.",
    inputSchema: { windowId, name, workspaceId: key.optional(), parentId: key.optional(), tabIds: tabIds.optional(), collapsed: z.boolean().optional() },
  }, async args => text(await callBridge(bridge, "zen.folders.create", { ...args })));
  server.registerTool("zen_folder_update", {
    description: "Rename or collapse/expand a Zen folder. Live folders are read-only.",
    inputSchema: { windowId, folderId: key, name: name.optional(), collapsed: z.boolean().optional() },
  }, async args => text(await callBridge(bridge, "zen.folders.update", { ...args })));
  server.registerTool("zen_folder_move", {
    description: "Move a whole Zen folder and its descendants to another parent/workspace in the same window. Omit parentId (or pass null) to move to the workspace root. Live folders and hierarchy cycles are refused.",
    inputSchema: { windowId, folderId: key, parentId: key.nullable().optional(), workspaceId: key.optional() },
  }, async args => text(await callBridge(bridge, "zen.folders.move", { ...args })));
  server.registerTool("zen_workspace_query", {
    description: "List Zen workspaces with IDs, names, active state and default cookieStoreId. Requires the optional Foxhand Zen Bridge.",
    inputSchema: { windowId },
  }, async args => text(await callBridge(bridge, "zen.workspaces.query", { ...args })));
  server.registerTool("zen_workspace_create", {
    description: "Create a Zen workspace without activating it or moving existing tabs. The new workspace uses the default container.",
    inputSchema: { windowId, name },
  }, async args => text(await callBridge(bridge, "zen.workspaces.create", { ...args })));
  server.registerTool("zen_workspace_update", {
    description: "Rename a Zen workspace, preserving its container, theme and other settings.",
    inputSchema: { windowId, workspaceId: key, name },
  }, async args => text(await callBridge(bridge, "zen.workspaces.update", { ...args })));
  server.registerTool("zen_workspace_activate", {
    description: "Switch the selected Zen window to a workspace by ID.",
    inputSchema: { windowId, workspaceId: key },
  }, async args => text(await callBridge(bridge, "zen.workspaces.activate", { ...args })));
  server.registerTool("zen_tab_move", {
    description: "Move tabs into a Zen workspace or folder in the same window. A folder pins the tabs; their containers and login sessions are preserved. Without folderId, tabs are moved out of their folders to the workspace root.",
    inputSchema: { windowId, tabIds, workspaceId: key.optional(), folderId: key.optional() },
  }, async args => text(await callBridge(bridge, "zen.tabs.move", { ...args })));
}
