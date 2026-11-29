/** Firefox contextual identities; cookies and logins stay in their own store. */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ExtensionBridge } from "../bridge/bridge.js";
import type { ServerConfig } from "../config.js";
import { callBridge, confirmField, refusal, requireConfirm, text } from "./helpers.js";

const cookieStoreId = z.string().regex(/^firefox-container-[1-9]\d*$/).describe("Container id from container_query; default and private stores cannot be modified");
const name = z.string().trim().min(1).max(250).describe("Container name");
const color = z.string().min(1).max(64).describe("Color identifier; container_query returns supportedColors when available");
const icon = z.string().min(1).max(64).describe("Icon identifier; container_query returns supportedIcons when available");

export function registerContainerTools(server: McpServer, bridge: ExtensionBridge, config: ServerConfig): void {
  server.registerTool("container_query", {
    description: "List Firefox containers and their cookieStoreIds, names, colors and icons. Also returns supported color/icon identifiers when the browser exposes them. Default/private cookie stores are not containers.",
    inputSchema: { name: name.optional().describe("Only containers with this name (browser matching rules)") },
  }, async (args) => text(await callBridge(bridge, "containers.query", { name: args.name })));

  server.registerTool("container_create", {
    description: "Create a Firefox container. Its cookie/login store starts empty; existing cookies are never copied. Use tab_create with its cookieStoreId to open a tab in it.",
    inputSchema: { name, color, icon },
  }, async (args) => text(await callBridge(bridge, "containers.create", { ...args })));

  server.registerTool("container_update", {
    description: "Rename a Firefox container or change its color/icon, preserving its cookie store and tabs.",
    inputSchema: { cookieStoreId, name: name.optional(), color: color.optional(), icon: icon.optional() },
  }, async (args) => {
    if (args.name === undefined && args.color === undefined && args.icon === undefined) return refusal("ERROR [INVALID_PARAMS]: container_update needs name, color or icon.");
    return text(await callBridge(bridge, "containers.update", { ...args }));
  });

  server.registerTool("container_remove", {
    description: "Delete a Firefox container and its cookies/logins, affecting any open tabs using that store. Does not close tabs itself. Destructive: requires confirm:true unless the user disabled the guard.",
    inputSchema: { cookieStoreId, confirm: confirmField },
  }, async (args) => {
    const denied = requireConfirm(config, args.confirm, "container_remove (deletes its cookies/logins and affects its open tabs)");
    if (denied) return refusal(denied);
    return text(await callBridge(bridge, "containers.remove", { cookieStoreId: args.cookieStoreId, confirm: args.confirm }));
  });
}
