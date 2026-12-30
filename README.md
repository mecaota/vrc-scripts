# vrc-scripts

VRChat ワールド向けの汎用 UdonSharp スクリプトをまとめたモノレポです。パッケージごとに別々のバージョンで配布しています。

## パッケージ

| パッケージ | 内容 | ライセンス |
| --- | --- | --- |
| [Gunner](Packages/com.mecaota.gunner/README.md)（`com.mecaota.gunner`） | 汎用プロジェクタイル発射ライブラリ | [MIT](Packages/com.mecaota.gunner/LICENSE) |
| [Player Restraint Scripts](Website/restraint/README.md)（`com.mecaota.restraint`） | 拘束ギミック用スクリプト集 | [MIT-0](Packages/com.mecaota.restraint/LICENSE) |

## 導入方法

1. [配布ページ](https://github.pito.run/vrc-scripts/) の **Add to VCC** を押します。反応しない場合は、VCC の `Settings` → `Packages` → `Add Repository` に `https://github.pito.run/vrc-scripts/index.json` を追加してください。
2. `Manage Project` から使いたいパッケージを追加します。

## 開発

```text
Packages/<パッケージ名>/   配布するパッケージ本体
Website/                   配布ページの雛形と、パッケージごとの追加ページ
.github/scripts/           検証と配布ページ生成
```

コミット前の確認: `node .github/scripts/packages.mjs verify`

### リリース

1. Actions の **Bump Version** を、パッケージ名とバージョンを指定して実行します。
2. できた PR をマージします。`CHANGELOG.md` があるパッケージは、同じ PR でそのバージョンの節を追加してください。
3. `<パッケージ名>-<バージョン>` のタグで Release が作られ、配布ページに載ります。

各パッケージが 1.0.0 になるまでは、元のリポジトリ（[vrc-gunner-scripts](https://github.com/mecaota/vrc-gunner-scripts)、[vrc-restraint-scripts](https://github.com/mecaota/vrc-restraint-scripts)）も並行して更新します。どちらで出したバージョンも、両方の配布 URL に載ります（反映は最長 1 日。急ぐときは **Build Repo Listing** を実行）。同じバージョン番号は片方だけで出してください。過去のバージョンの配布元でもあるため、2 つのリポジトリと Releases は削除しないでください。

### パッケージの追加

1. `Packages/com.mecaota.<名前>/` を作り、スクリプトを `.meta` ごと入れます。既存ワールドの参照が切れないよう、`.meta` は作り直さず元のものを使ってください。
2. `package.json` を置きます。`name` はフォルダ名と同じにし、`vpmDependencies` に `com.vrchat.worlds` を書きます。同じリポジトリのパッケージに依存する場合もここに書きます。
3. Runtime 用の `.asmdef` と、それを指す U# Assembly Definition（`.asset`）を置きます。`Packages/com.mecaota.restraint/com.mecaota.restraint.asmdef` と `.asset` が見本です。
4. `README.md` と `LICENSE` を置き、Unity で一度開いて `.meta` を作ります。
5. `node .github/scripts/packages.mjs verify` を通し、上のパッケージ表に行を足します。

ワークフローの変更は不要です。main に入ると、`package.json` のバージョンで初回リリースされます。
