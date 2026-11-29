# 標準タブグループ

Firefox の標準 WebExtension API を使う機能です。Zen では既存フォルダーの読み取り専用フォールバックとしても利用できます。

| MCP ツール | 操作 |
| --- | --- |
| `tab_group_query` | グループの一覧取得、ID・ウィンドウ・名前・色・折りたたみ状態で絞り込み |
| `tab_group` | 明示したタブからグループを作成、または既存グループへ追加 |
| `tab_group_update` | 名前・色・折りたたみ状態を変更 |
| `tab_group_move` | グループを移動。`index: -1` は末尾 |
| `tab_ungroup` | タブを閉じずにグループから外す |

`tab_query` の返却値には対応ブラウザで `groupId` が含まれます。`groupId` で絞り込むと所属タブを取得でき、`-1` はグループに属さないタブです。グループの ID は再起動後に変わる場合があるため、保存した ID を使い回さず再取得してください。

## 利用可否

`tabGroups` 権限と必要な標準 API の存在を調べ、対応している場合だけ hello の capabilities に対応操作を追加します。API や権限が不足すると `NOT_SUPPORTED` を返します。

Zen は `getBrowserInfo()` の `zen.version` または明示されたブラウザ名から識別し、`tab_group_query` と `tab_query.groupId` の読み取りだけを有効にします。補助拡張は不要です。`browser_info.features.tabGroups` は `supported: true, readOnly: true` になります。作成・名前変更・折りたたみ変更・移動・解除の標準ツールは公開せず、Native Messaging 経由で直接要求しても拒否します。

Zen 1.24.3b では、標準 API の一覧に既存のネストしたフォルダーも含まれます。ただし返却値は平坦で、親フォルダー・所属ワークスペース・ライブフォルダーかどうかは取得できません。数値の `groupId` と Zen 専用ツールの文字列 `folderId` は別の ID です。`tab_query` は現在のワークスペースに限られるため、一覧にある別ワークスペースのフォルダーへ同じ ID で問い合わせてもタブが返らない場合があります。標準 API のグループ作成は Zen フォルダー作成とは異なる動作をするため、変更操作には補助拡張を使います。

## 操作時の保護

- グループ化するタブはすべて同じウィンドウに所属している必要があります。別ウィンドウへの移動は `tab_group_move` で行います。
- Firefox はグループ化の際にピン留めを解除します。通常は拒否し、`allowUnpin: true` を明示した場合だけ許可します。
- `allowUnpin: true`、既存グループから別グループへの移動、グループ解除には、破壊的操作の確認設定が有効なら `confirm: true` も必要です。空になったグループの名前・色が失われるためです。
- Split View は片方のタブだけ指定しても両方が操作されます。意図しないタブ操作を避けるため、両方のタブ ID の明示を必須にします。
- 通常・プライベートウィンドウの境界を越える移動や、通常以外のウィンドウ間の移動は拒否します。
- 全タブの事前検証後、変更 API を一度だけ呼びます。事前検証中の Pause AI・キャンセルも変更直前に再確認します。ブラウザ自身や他の拡張による同時変更までは排他制御しません。

## 検証

`npm run build` の後に `npm run test:tab-groups` を実行します。実際の MCP HTTP サーバーと `background.js` を使い、ブラウザ API を模した環境で操作・入力検証・権限不足・Zen 判定・Pause AI を確認します。

Windows では `node test/tab-groups-live.mjs` で Firefox 実機検証もできます。既定の実行ファイルは `C:/Program Files/Mozilla Firefox/firefox.exe`、別の場所は第1引数で指定します。専用プロファイルと一時的な native host 登録を作り、終了時にプロセス・登録を片付けます。日常利用プロファイルは変更しません。Firefox 160.0.1 で、作成・名前／色／折りたたみ変更・追加・ピン留め保護・ウィンドウ間移動・解除・Pause／Resume の17項目を確認しました。再起動を挟んだ保存動作と Zen の見た目はこのテストの対象外です。

参照: [Mozilla の標準グループ API](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/tabGroups)、[グループ化時のピン留め・Split View の仕様](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/tabs/group)。
