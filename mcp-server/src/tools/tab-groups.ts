/** Standard tab groups; Zen exposes a read-only folder inventory fallback. */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ExtensionBridge } from "../bridge/bridge.js";
import type { ServerConfig } from "../config.js";
import { callBridge, confirmField, refusal, requireConfirm, text } from "./helpers.js";

const groupId = z.number().int().nonnegative().describe("tab_group_query の数値ID。再起動後に変わる場合があり、Zen専用ツールの文字列folderIdとは別です");
const tabIds = z.array(z.number().int().positive()).min(1).max(500).describe("Explicit tab ids; include both tabs of any split view");
const windowId = z.number().int().positive().optional().describe("Firefox window id");
const color = z.enum(["grey", "blue", "red", "yellow", "green", "pink", "purple", "cyan", "orange"]);

export function registerTabGroupTools(server: McpServer, bridge: ExtensionBridge, config: ServerConfig): void {
  server.registerTool(
    "tab_group_query",
    {
      description: "Firefoxの標準タブグループを検索します。Zenでは補助拡張なしでも、標準APIが公開する既存フォルダーを読み取り専用で一覧取得できます。階層・所属workspace・live状態は含みません。返された数値groupIdをtab_queryへ渡すと所属タブを確認できますが、Zenのタブ一覧は現在のworkspaceに限られます。",
      inputSchema: { groupId: groupId.optional(), windowId, title: z.string().max(500).optional(), color: color.optional(), collapsed: z.boolean().optional() },
    },
    async (args) => text(await callBridge(bridge, "tabGroups.query", { ...args })),
  );
  server.registerTool(
    "tab_group",
    {
      description: "Put explicit tabs in a new standard group, or add them to groupId. Tabs must be in one window. Pinned tabs are refused unless allowUnpin:true; regrouping existing grouped tabs or allowing unpin needs confirm:true unless the guard is off. Does not operate Zen folders.",
      inputSchema: { tabIds, groupId: groupId.optional(), windowId, allowUnpin: z.boolean().optional(), confirm: confirmField },
    },
    async (args) => {
      if (args.groupId !== undefined && args.windowId !== undefined) return refusal("ERROR [INVALID_PARAMS]: pass groupId or windowId, not both");
      if (args.allowUnpin) {
        const denied = requireConfirm(config, args.confirm, "unpin tabs for tab_group");
        if (denied) return refusal(denied);
      }
      return text(await callBridge(bridge, "tabGroups.group", { ...args }));
    },
  );
  server.registerTool(
    "tab_group_update",
    {
      description: "Set the title, color or collapsed state of a standard tab group. Not Zen folders.",
      inputSchema: { groupId, title: z.string().max(500).optional(), color: color.optional(), collapsed: z.boolean().optional() },
    },
    async (args) => {
      if (args.title === undefined && args.color === undefined && args.collapsed === undefined) return refusal("ERROR [INVALID_PARAMS]: pass title, color or collapsed");
      return text(await callBridge(bridge, "tabGroups.update", { ...args }));
    },
  );
  server.registerTool(
    "tab_group_move",
    {
      description: "Move a standard tab group to index in its window, or to an explicitly named normal window. index:-1 appends. Cannot cross private/regular window boundaries or operate Zen folders.",
      inputSchema: { groupId, index: z.number().int().min(-1), windowId },
    },
    async (args) => text(await callBridge(bridge, "tabGroups.move", { ...args })),
  );
  server.registerTool(
    "tab_ungroup",
    {
      description: "Remove explicit tabs from standard groups while keeping tabs open. Empty groups disappear, including their names/colors. Requires confirm:true unless the guard is off. Not Zen folders.",
      inputSchema: { tabIds, confirm: confirmField },
    },
    async (args) => {
      const denied = requireConfirm(config, args.confirm, "tab_ungroup");
      if (denied) return refusal(denied);
      return text(await callBridge(bridge, "tabGroups.ungroup", { ...args }));
    },
  );
}
