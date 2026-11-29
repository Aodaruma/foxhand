# ブラウザ別のタブ整理機能

Foxhandにコンテナ、Firefox標準タブグループ、Zenのフォルダー・ワークスペース操作を追加しました。repo名、通常拡張ID、既存のNative Messagingホスト名は変更していません。

## 配置とブランチ

repo直下は既存の `main/` と `worktrees/` の配置を維持しています。`main/` は従来版のままで、今回の統合版は `worktrees/feat-browser-organization/`、ブランチ `feat/browser-organization` にあります。

個別の実装は `feat/container-support`、`feat/tab-group-support`、`feat/zen-organization` の各ブランチ・worktreeで保持しています。統合版には共通判定、実機検証で見つかった修正、CI用の回帰テストを含めています。

## 利用可否の切り替え

| 接続先 | コンテナ | 標準タブグループ | Zenフォルダー・workspace |
|---|---|---|---|
| 対応APIのあるFirefox | 有効 | 有効 | 無効 |
| Zen・補助拡張なし | 有効 | 無効 | 無効 |
| Zen・対応する補助拡張あり | 有効 | 無効 | 有効 |

APIや権限が無効な場合は、該当機能も無効になります。Zen判定は `runtime.getBrowserInfo()` の `zen.version` を優先します。Zen 1.24.3bはブラウザ名としてFirefoxを返すため、名前だけでは判定しません。

`browser_info` は `browser`、`features`、`capabilities` を返します。各featureには `supported` と利用不可の `reason` があります。利用できない新規ツールはMCPの一覧から除外し、拡張側でも未対応の操作を拒否します。補助拡張の有効・無効を変えた場合は `browser_info` でホストの情報を更新できます。クライアントがツール一覧をキャッシュしている場合はMCP接続を再読み込みしてください。

## 操作

- [コンテナ](containers.md): 一覧・作成・変更・削除、`tab_create` の `cookieStoreId` 指定、`tab_query` のストア絞り込み。Cookieやログイン状態のコピーはしません。
- [標準タブグループ](tab-groups.md): 一覧・作成・所属変更・名前／色／折りたたみ・移動・解除。Zenではピン留めや階層の意味が異なるため公開しません。
- [Zen固有操作](zen.md): フォルダー階層・workspace・タブ所属を操作。通常拡張と別の任意導入の補助拡張を使います。

コンテナ削除やグループ解除には既存の確認ガードを適用します。Pause AIは新機能にも適用します。コンテナ・グループ・workspaceの区分自体は、AIが閲覧できるタブを制限する機能ではありません。

## 検証

2026-11-29、Windows上で次を確認しました。

| 対象 | 結果 |
|---|---|
| build・型検査・バージョン整合・翻訳整合 | 成功 |
| 通常拡張のweb-ext lint | エラー・警告とも0 |
| ブラウザ識別・コンテナ・グループ・Zenの回帰テスト | 成功 |
| 既存のe2e・ホスト未導入・ホスト・ページ操作・設定画面・通知・Cloudflare | 成功 |
| Firefox 160.0.1のコンテナ | 実MCP経由で22項目成功 |
| Firefox 160.0.1の標準グループ | 実MCP経由で17項目成功 |
| Zen 1.24.3bのコンテナ | 実MCP経由で22項目成功 |
| Zenの機能切り替え・フォルダー・workspace | 補助拡張の有無を含め、実MCP経由で23項目成功 |
| Codex CLI 0.161.0 | Firefoxの3種類、Zenの4種類の取得ツールを実際に呼び出して成功 |

実機テストはプロジェクト内の `.task/` に新規プロファイルを作り、専用のNative Messagingホスト名・loopbackポート・認証トークンを使います。終了時はテスト用ブラウザを閉じ、専用ホスト登録を解除します。普段のプロファイル・ホスト登録・共通config.tomlは変更しません。

```powershell
npm run build
npm run typecheck
npm run test:organization
node test/containers-live.mjs
node test/tab-groups-live.mjs
node test/zen-live.mjs
node test/cli-organization.mjs
node test/cli-organization.mjs --zen
```

実機テストはWindows向けです。Firefox/Zenのexe位置が既定と異なる場合は各スクリプトの引数、または `FIREFOX` / `ZEN` を設定してください。CLI検証にはログイン済みのCodex CLIが必要です。CLIの承認設定は、その呼び出しに限り取得ツールを列挙して許可し、永続設定には書き込みません。ブラウザ更新による初回起動時の再起動がある場合は、同じ検証を再実行してください。

## 導入と未検証の範囲

今回の変更はソースと検証用の開発版です。日常利用中の署名付き拡張・helperは置き換えていません。通常拡張は `experiment_apis` を含まない構成を維持していますが、実際の更新導入には新バージョンのビルドと署名が必要です。

Zen用補助拡張は通常のAMO署名を受けられない特権拡張で、現時点では開発用の一時読み込みです。再起動すると再読み込みが必要になります。常用するための永続導入方法は別途決める必要があります。日常利用プロファイルの署名設定は変更していません。

Zen固有操作は内部APIに依存するため、Zen更新後には互換性確認が必要です。通常の `tab_query` が非アクティブworkspaceのタブを列挙しない制限があります。再起動を挟んだフォルダー・グループの保存／復元は、今回の実機テストには含めていません。
