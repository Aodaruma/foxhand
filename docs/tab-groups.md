# 標準タブグループ

Firefox の標準 WebExtension API を使う機能です。Zen のフォルダー・ワークスペースとは別に扱います。

| MCP ツール | 操作 |
| --- | --- |
| `tab_group_query` | グループの一覧取得、ID・ウィンドウ・名前・色・折りたたみ状態で絞り込み |
| `tab_group` | 明示したタブからグループを作成、または既存グループへ追加 |
| `tab_group_update` | 名前・色・折りたたみ状態を変更 |
| `tab_group_move` | グループを移動。`index: -1` は末尾 |
| `tab_ungroup` | タブを閉じずにグループから外す |

`tab_query` の返却値には対応ブラウザで `groupId` が含まれます。`groupId` で絞り込むと所属タブを取得でき、`-1` はグループに属さないタブです。グループの ID は再起動後に変わる場合があるため、保存した ID を使い回さず再取得してください。

## 利用可否

`tabGroups` 権限と必要な標準 API の存在を調べ、対応している場合だけ hello の capabilities に `tabGroups.*` を追加します。API や権限が不足すると `NOT_SUPPORTED` を返します。Zen は `getBrowserInfo()` の `zen.version` または明示されたブラウザ名から識別し、標準グループ操作を無効にします。Zen のフォルダーはピン留め・階層・ワークスペースに独自の規則があり、標準 API と同一視できないためです。

## 操作時の保護

- グループ化するタブはすべて同じウィンドウに所属している必要があります。別ウィンドウへの移動は `tab_group_move` で行います。
- Firefox はグループ化の際にピン留めを解除します。通常は拒否し、`allowUnpin: true` を明示した場合だけ許可します。
- `allowUnpin: true`、既存グループから別グループへの移動、グループ解除には、破壊的操作の確認設定が有効なら `confirm: true` も必要です。空になったグループの名前・色が失われるためです。
- Split View は片方のタブだけ指定しても両方が操作されます。意図しないタブ操作を避けるため、両方のタブ ID の明示を必須にします。
- 通常・プライベートウィンドウの境界を越える移動や、通常以外のウィンドウ間の移動は拒否します。
- 全タブの事前検証後、変更 API を一度だけ呼びます。事前検証中の Pause AI・キャンセルも変更直前に再確認します。ブラウザ自身や他の拡張による同時変更までは排他制御しません。

## 検証

`npm run build` の後に `npm run test:tab-groups` を実行します。実際の MCP HTTP サーバーと `background.js` を使い、ブラウザ API を模した環境で操作・入力検証・権限不足・Zen 判定・Pause AI を確認します。Firefox / Zen の実ブラウザでの見た目・保存動作は別途確認が必要です。

参照: [Mozilla の標準グループ API](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/tabGroups)、[グループ化時のピン留め・Split View の仕様](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/tabs/group)。
