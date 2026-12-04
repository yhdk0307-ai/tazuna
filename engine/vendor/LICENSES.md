# Vendored / 取込ライブラリのライセンス

本パッケージが同梱・取込している第三者ライブラリと帰属表記。いずれも MIT License。

| ライブラリ | バージョン | 用途 | ライセンス |
|---|---|---|---|
| [Three.js](https://threejs.org) | r166 | webgl レンダラ（`vendor/three.module.min.js`、dist にはインライン） | MIT © 2010-2024 Three.js Authors |
| [Tabler Icons](https://tabler.io/icons) | 3.44.0 | アイコンカタログ（`src/icons_catalog.js` に選択取込。icons_build.mjs で生成） | MIT © Paweł Kuna |

- native アイコン（`src/icons.js` の NATIVE_ICONS 32種）は本プロジェクトの自前オーサリング（MIT）
- 新たな外部アイコン・ライブラリを取り込む場合は MIT/Apache-2.0 等の許容ライセンスに限り、本ファイルへ追記すること
