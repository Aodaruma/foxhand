# コンテナ対応

Firefox標準の `contextualIdentities` APIを使用します。Zen専用ではなく、対応するFirefoxでも利用できます。拡張機能に `contextualIdentities` 権限が必要です。APIが存在しない・無効なブラウザでは、コンテナ機能を利用可能として通知しません。

| MCPツール | 用途 |
| --- | --- |
| `container_query` | コンテナ一覧と `cookieStoreId` を取得。対応ブラウザでは使用可能な色・アイコン識別子も返す |
| `container_create` | 名前・色・アイコンを指定して作成 |
| `container_update` | 名前・色・アイコンの一部を変更 |
| `container_remove` | コンテナを削除。原則 `confirm:true` が必要 |

`tab_create` に一覧で取得した `cookieStoreId` を渡すと、そのコンテナの既存ログイン状態で開きます。`tab_query` に渡すと、そのCookieストアのタブだけを取得できます。タブ情報にも `cookieStoreId` を含めます。

```json
{"name":"tab_create","arguments":{"url":"https://example.com","cookieStoreId":"firefox-container-2","active":false}}
```

- 新しいコンテナは空のCookieストアを使います。既存のログイン情報をコピーしたり、既存タブのコンテナを変更したりしません。
- 複製タブは元のコンテナを保持するため、`duplicateOf` と `cookieStoreId` は併用できません。
- `firefox-default` と `firefox-private` はタブの取得・作成では扱えますが、コンテナとして名前変更・削除できません。プライベートストアで作成する場合はプライベートウィンドウの `windowId` を指定してください。
- コンテナ削除では、Cookieとログイン状態も削除され、そのストアで開いているタブも影響を受けます。ツール自体はタブを閉じません。必要なタブは削除前に整理してください。確認ガードはMCP側と拡張側の両方で適用します。
- コンテナはログイン状態の分離機能です。AIが閲覧・操作できるタブのアクセス制限にはなりません。
- Firefox更新による色・アイコンの変更に対応するため、可能なら `container_query` の `supportedColors` / `supportedIcons` から選択してください。古いブラウザではこれらの項目を省略し、ブラウザ自身の検証に従います。

検証は `npm run build` 後に `node test/containers.mjs` を実行します。実際のMCP SDK・ツール・拡張の背景スクリプトを接続し、ブラウザAPIだけをVM内の模擬実装に置き換えます。実ユーザープロファイルやネイティブホスト登録は変更しません。
