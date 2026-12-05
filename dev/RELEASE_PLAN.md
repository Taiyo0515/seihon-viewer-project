# 製本ビューア 公開準備の記録(RELEASE_PLAN.md)

> このファイルは作業記録です。**公開用のパッケージ(zip)に含めないこと。**
> GitHub に反映するときは `src/` の外(`dev/` など)に置く。`dev/make_dist.py` の除外にも入れる(未対応→段階1の最後に記載)。

## 進行

| 段階 | 内容 | 状態 |
|---|---|---|
| 1 | 主要機能の確認と重い不具合の修正 | 完了(2026-12-04。対象 0.20.1)。続けて軽い不具合 B2〜B8 も修正(0.20.2) |
| 2 | 使いやすさと設定の見直し(提案のみ) | 完了(2026-12-04。対象 0.20.2。提案 P1〜P23、コードは変えていない) |
| 3 | 選んだ提案の実装 | 完了(0.22.0) |
| 4 | 全機能デバッグ | 完了(2026-12-05。対象 0.22.0 → 0.22.2)。拡張機能としてしか動かない所などは未確認(下の「段階4で残った未確認」) |

## 確認の方法と記号

- **確認OK**: 実際に操作して確かめた
- **不具合あり**: 実際に操作して不具合が出た(番号は「不具合」の表)
- **未確認(理由)**: 操作できなかった・コードを読んだだけ

試験環境: 拡張機能の画面(viewer.html・options.html など)を、chrome.* の代わり(スタブ)を差し込んだローカルサーバーで動かし、内蔵ブラウザ(Chromium 156)で操作する。
拡張機能としてしか動かない部分(右クリックメニュー、ダウンロードの横取り、ツールバーのアイコン、実際の保存先ダイアログ・印刷、補助プログラム)は「未確認」とし、手順を「あなたに確かめてほしいこと」にまとめる。

バックアップ: `C:\extention\seihon-viewer-backups\`(プロジェクトの外)
- `seihon-viewer-0.20.1-before-stage1.tar.gz` … 段階1の開始前の全体
- `seihon-viewer-0.20.1-before-B2-B8.tar.gz` … 軽い不具合 B2〜B8 を直す前の全体
- `seihon-viewer-0.20.3-before-scan-fixes.tar.gz` … スキャンを整える機能の見直し(0.21.0)の前の全体
- `RELEASE_PLAN-0.20.3-before-scan-fixes.md` … 0.21.0 の記録を書き足す前のこのファイル
- `RELEASE_PLAN-0.20.2-before-stage2.md` … 段階2で書き足す前のこのファイル(段階2で変えたのはこのファイルだけ)
- `RELEASE_PLAN-0.20.2-before-scan-debug.md` … 「スキャンを整える」のデバッグ結果を書き足す前のこのファイル(このデバッグで変えたのはこのファイルだけ)
- `0.20.2-before-booklet-split/` … B18 を直す前の scan-analysis.js・scan-arranger.js・manifest.json・README.md・このファイル。scan-arranger.js は、バックアップの前に1行(`SCAN_CACHE_SCHEMA = 8` → `9`)を直してしまったため、その1行を元に戻して作ったもの(ほかの行は直す前と同じ)

## 機能一覧

作成: 2026-12-04(Sonnet がコードと README から作成し、私が一部を画面と照らし合わせて確認)。
表の「(未確認)」や「気づいた点」はコードを読んだだけの内容。実際に操作した結果は「確認結果(段階1)」を見ること。
対象: `C:\extention\seihon-viewer`(manifest 0.20.1 / MV3 / ビルド無しの ES modules)
方針: コードに実在するものだけを記載。UI の日本語名は `_locales/ja/messages.json` を引いて確認済み。
「(未確認)」は、コードを読んだだけで実機では動かしていない、の意味。

---

### 1. 概要

| 画面 | 入口 | 主なファイル |
|---|---|---|
| ビューア(本体) | PDF/電子書籍のリンク・URL を開くと自動で切り替わる(DNR ルール)/ 拡張アイコン / 右クリックメニュー / `file://` | `viewer/viewer.html` `viewer/main.js` |
| 電子書籍リーダー | EPUB・MOBI・AZW・AZW3・FB2 を開くと、ビューアが `reader/reader.html?h=…` へ切り替える | `reader/reader.html` `reader/reader.js` |
| 文書ビューア(Markdown・TeX 等) | md/markdown/mmd/mermaid/adoc/asciidoc/txt/csv/tsv/svg/tex を開くと `reader/document.html?h=…` へ切り替える | `reader/document.html` `reader/document.js` |
| 詳細設定(options) | 拡張の「オプション」/ ビューアの「その他の操作 → 設定」/ 電子書籍リーダーの「その他 → 詳細設定」 | `options/options.html` `options/options.js` |
| 初回案内(welcome) | インストール直後に自動で開く(`?first=1`)/ 拡張アイコン右クリック「使い方と初期設定の確認」/ 詳細設定の「使い方と初期設定の確認」 | `welcome/welcome.html` |
| プライバシーポリシー | 詳細設定・案内画面のリンク | `privacy.html` |
| ポップアップ | **無い**(manifest に `default_popup` も `commands` も無い。アイコンのクリック = `action.onClicked`) | `background/service-worker.js` |
| 裏方 | Service Worker(DNR ルール・コンテキストメニュー・ダウンロード監視)、content script(link-guard)、offscreen(PDF 判定)、sandbox(`reader/markup-engine.html`) | `background/*` `content/link-guard.js` `offscreen/*` |
| 補助プログラム | Windows/Mac/Linux のクリップボード補助、Windows の TeX 組版補助(任意・Native Messaging) | `helper/*` |

権限: storage / declarativeNetRequestWithHostAccess / webNavigation / webRequest / scripting / contextMenus / downloads / clipboardWrite / unlimitedStorage / offscreen。任意権限: nativeMessaging(補助プログラム・TeX 連携の許可時のみ要求)。ホスト権限は http/https/file 全域。

---

### 2. 機能一覧(領域別)

#### 2.1 開く・起動(19 件)

| 機能名 | どこから使うか | 関係する設定 | 主なファイル |
|---|---|---|---|
| PDF を自動で製本ビューアで開く | 自動(PDF のページ読み込みを DNR で viewer.html へリダイレクト) | launchMode「自動で製本ビューアで開く / ボタンを押したときだけ開く」 | background/dnr-rules.js, service-worker.js |
| 自動で開かないサイト | 詳細設定 → 開き方・表示 → 起動 / 読み込みエラー画面の「このサイトでは自動で切り替えない」 | autoExcludeSites | options.html, main.js(`auto-exclude-site` メッセージ) |
| パソコン内の PDF(file://)も開く | 自動(DNR、許可が無い場合は onBeforeNavigate で viewer へ) | openLocalFiles | service-worker.js |
| 拡張機能アイコンで開く | ツールバーの拡張アイコン(PDF タブなら開き直し、それ以外は空のビューア) | なし | service-worker.js(`openTabInViewer`) |
| リンク先のPDFを製本ビューアで開く | ページ上のリンクの右クリック(Chrome の右クリックメニュー) | なし | service-worker.js |
| 製本ビューアで開く | PDF を表示中のタブのページ/フレームの右クリック(PDF タブでだけ表示) | なし | service-worker.js |
| リンク先の本・コミックを製本ビューアで開く | epub/mobi/azw/azw3/cbz/cbr/cb7/fb2 へのリンクの右クリック | なし | service-worker.js |
| ファイルを開く…(PDF・電子書籍・コミック) | 拡張アイコンの右クリック | なし | service-worker.js(`?open=file`) |
| 使い方と初期設定の確認 | 拡張アイコンの右クリック | なし | service-worker.js |
| ファイルを開く | ビューアの空画面の「ファイルを開く」ボタン / Ctrl+O(PDF.js 標準) | なし(受け付け形式は ebook-formats.js の OPEN_ACCEPT) | panels.js(EmptyState), main.js |
| ファイルをドロップして開く | ビューア/電子書籍リーダー/文書ビューアにドラッグ&ドロップ(「ここにドロップして PDF を開く」) | なし | panels.js(`setupDropZone`) |
| 空のビューア(ホーム) | ファイル未指定で開いたとき。PDF ツールの一覧とファイルを開くボタン | なし | tool-home.js, panels.js |
| 同じ PDF は前回のページから開く | 自動 | restorePosition | main.js(`viewOnLoad`) |
| 開いたときの表示(製本/見開き/単ページ)・綴じ方向 | 自動 | initialView, bindingDirection | book-layout.js |
| 読み込み状況の表示(インターネットから取得中 / ローカルファイルを読み込み中 + 速度) | 自動(900ms 以上かかるときだけ) | なし | main.js(shLoadBegin 他) |
| 読み込みエラー画面 | 自動(再読み込み / ファイルを選んで開く / Chrome標準で開く / このサイトでは自動で切り替えない) | なし | main.js(`showLoadError`) |
| ファイルアクセス許可の案内画面 | 自動(file:// で許可が無いとき) | openLocalFiles | main.js(`showFileAccessHelp`) |
| パソコン内の電子書籍・コミックも製本ビューアで開く | 自動(file:// の epub 等を viewer へ。ダウンロード開始も取り消す) | openLocalEbooks | service-worker.js |
| 作ったものを新しいタブのビューアで開く(ビューアで開く) | 収集パネル/収集の編集画面/PDF ツールの結果 | なし | main.js(`openPdfInViewer`), common/handoff.js |

#### 2.2 表示・移動(20 件)

| 機能名 | どこから使うか | 関係する設定 | 主なファイル |
|---|---|---|---|
| サイドバー(サムネイル / しおり(目次) / 添付ファイル / レイヤー) | ツールバー左の「サイドバー」(☰)。右側の縦タブで切り替え | なし | sidebar.js, viewer.html |
| 文書名の表示と名前変更 | ツールバー左のタイトルをクリック(Enter で決定。保存時に PDF の題名になる) | なし | toolbar.js(`startRename`) |
| 元のリンク・ファイルの場所をコピー | タイトル横の鎖ボタン / その他の操作(狭い幅のときのみ) | なし | source-menu.js |
| ページ番号の入力 | ツールバー中央。ページラベル(i, ii…)も可 | なし | toolbar.js |
| 縮小 / 倍率 / 拡大 | ツールバー中央(狭い幅では「その他の操作 → 表示」) | なし | toolbar.js |
| ページに合わせる / 幅に合わせる | ツールバー中央(押すたび切替)/ Ctrl+\ | なし | toolbar.js, book-layout.js(`fitPageCentered`) |
| 回転(左に回転) | ツールバー中央。右クリックで向きと角度(90/180/270°)を選べ「既定の設定を上書きする」 / Ctrl+[ ・ Ctrl+] | rotateStep「回転ボタン」 | rotate-menu.js, main.js |
| 表示モード(単ページ / 製本表示 / 見開き) | ツールバー中央の本のアイコン(一覧から選択) | initialView | book-layout.js, main.js |
| 綴じ方向(左綴じ/右綴じ) | ツールバー中央の綴じ目アイコン(押すと切替。設定へ保存) | bindingDirection | main.js(`changeDirection`) |
| 右綴じのとき ←/→ を入れ替え | 自動 | bindingDirection | main.js(keydown 捕捉) |
| 検索バー(すべて強調表示/大文字小文字/発音区別符号/単語単位) | Ctrl+F(PDF.js)/ 検索バーの「検索オプション」 | なし | viewer.html(#findbar), main.js |
| 手のひらツール / テキスト選択に戻す | その他の操作 → 表示 / PDF.js キー H・S | なし | main.js |
| プレゼンテーション | その他の操作 → 表示 / Ctrl+Alt+P | なし | main.js |
| 最初のページ / 最後のページ | その他の操作 → 表示 / Home・End | なし | main.js |
| 文書のプロパティ | その他の操作 → 情報・設定 | なし | main.js(PDF.js の `pdfDocumentProperties`) |
| Chrome標準で開く | ツールバー右の「Chrome標準で開く」(狭い幅ではその他の操作 → 出力) | なし | main.js(`openNative`), service-worker.js(`open-native`) |
| 画面デザイン(レッド / クラシック / Claude) | 詳細設定 → 開き方・表示 → 表示 | uiTheme | common/ui-theme.js, common/claude-theme.css |
| 明るさ(システム / ライト / ダーク) | 詳細設定 → 開き方・表示 → 表示 | theme | viewer/theme.js |
| ツールバーの自動詰め(1〜7段階で文字・ボタンを省略) | 自動 | なし | toolbar.js(`fitToWidth`) |
| 速度ログ(最初のページが出るまでの時間を右下に表示・保存) | 詳細設定 → 上級者向け / その他の操作 → 速度ログを表示 | perfLog | perf.js |
| 描画メモリ上限(描画済みページを古い順に捨てる) | 自動 | なし | render-budget.js |

#### 2.3 書き込み(PDF への注釈・フォーム)(8 件)

| 機能名 | どこから使うか | 関係する設定 | 主なファイル |
|---|---|---|---|
| テキストを追加 | ツールバー中央(ボタン)/ PDF ツール「PDFに書き込む」 | なし | annotate.js(PDF.js の FreeText) |
| 描画(ペン / 蛍光ペン / 消しゴム) | ツールバー中央「描画」。色・太さは右側パネル | なし | annotate.js, pen-stroke.js |
| ページをまたいで描けるペン | 描画中に自動(見開き・製本表示の隣ページへ) | なし | pen-stroke.js |
| 消しゴム(なぞった注釈を1つずつ削除) | 描画パネルの「消しゴム」 | なし | annotate.js |
| 元に戻す / やり直す | ツールバー中央 / Ctrl+Z(書き込みとページ削除の新しい方から戻す) | なし | annotate.js |
| 書き込みをページ外へ動かしたら元に戻す | 自動 | なし | annotate.js(`guardDrop`) |
| テキスト注釈の外観を字形入りフォントで保存 | 保存時に自動 | なし | free-text-appearance.js |
| フォームに記入 | フォーム入力欄をそのまま入力 / PDF ツール「フォームに記入」 | なし | main.js(openViewerTool "forms") |

#### 2.4 ページの編集と保存(12 件)

| 機能名 | どこから使うか | 関係する設定 | 主なファイル |
|---|---|---|---|
| ページの削除 | サムネイル右上の「✕」/ ページ・サムネイルの右クリック「このページを削除」/ サムネイルで Delete | なし | page-edit.js, thumb-select.js, context-menu.js |
| ページ削除の元に戻す(何回でも) | サイドバー上部の「元に戻す」/ ツールバーの「元に戻す」/ Ctrl+Z | なし | page-edit.js, annotate.js |
| ページを選ぶ(サイドバー「選択」/ Ctrl+クリック / Shift+クリック / すべて選択 / 完了) | サイドバーのサムネイル | なし | thumb-select.js |
| 選んだページの操作バー(削除 / コピー / 収集に追加 / 選択を解除) | サイドバー下部(複数選択時) | aiCopyMulti(コピーの形式) | thumb-select.js, viewer.html |
| 保存(編集内容を含めて) | ツールバー右の「保存」(編集時のみ表示)/ Ctrl+S / ダウンロード → 編集内容を含めて保存… | なし | page-edit.js, main.js |
| 保存していない変更の確認(別 PDF を開く・Chrome標準へ切替の前) | 自動 | なし | page-edit.js(`guard`) |
| 元の PDF をそのまま保存 | ツールバー右の「保存」(ダウンロード)ボタン / Ctrl+S(未編集時) | なし | main.js(`app.download`) |
| 整えた PDF / 元のスキャンの保存 | ダウンロードボタンのメニュー(スキャン整え後) | なし | scan-arranger.js |
| PDF として保存(コミック等から作った PDF) / 元のファイルを保存 | ダウンロードボタンのメニュー(電子書籍・コミックを開いたとき) | なし | main.js, ebook-router.js |
| 保存先を選ぶ準備ボタン(時間がかかるとき「保存の準備ができました」) | 自動(トースト) | なし | main.js(`setSaveGestureAsker`) |
| 文書名の付け直し | タイトルをクリック | なし | toolbar.js, page-edit.js |
| 保存名・保存ファイル名の重複回避 | 自動(`名前 (1).pdf`) | なし | common/files.js |

#### 2.5 印刷・PDF 保存(6 件)

| 機能名 | どこから使うか | 関係する設定 | 主なファイル |
|---|---|---|---|
| 印刷・PDF保存(対象ページ指定 / 出力品質 / PDFを保存… / 印刷へ進む…) | ツールバー右の「印刷・PDF保存」/ Ctrl+P / その他の操作 → 出力(狭い幅のみ) | printQuality, printButtonVisible | output-dialog.js, main.js |
| 元の PDF で印刷(Chrome の印刷機能を iframe 経由で呼ぶ) | 印刷・PDF保存ダイアログ「元の PDF を使用」 | printQuality = max | print-native.js |
| 画像として作成して印刷(150/300dpi/自動) | 印刷・PDF保存ダイアログ / ブラウザメニューからの印刷 | printQuality | main.js(`updatePrintResolution`) |
| Chrome標準ビューアで開いて印刷 | その他の操作 → 出力(狭い幅のみ)/ PDF.js の印刷準備ダイアログのボタン | なし | main.js(`openNativeForPrint`) |
| 編集内容を反映した PDF を Chrome 標準で開く | 上記の印刷経路(編集あり時)で自動 | なし | main.js(`openEditedInNative`) |
| 電子書籍リーダーの印刷・PDF保存(紙サイズ・文字サイズ・余白・章ごと改ページ) | 電子書籍リーダー「印刷・PDF保存」/ Ctrl+P | なし | reader/print-book.js, reader.js |

#### 2.6 コピー・範囲選択(10 件)

| 機能名 | どこから使うか | 関係する設定 | 主なファイル |
|---|---|---|---|
| コピー(ページを画像/PDFにしてコピー・保存) | ページの右クリック「コピー」(設定で名称が「PDFを保存…」「画像を保存…」に変わる)/ Ctrl+Shift+C | aiCopySingle, aiCopyMulti, copyImagesAs, imageQuality, imageDpi, aiCopyShortcut | page-copy.js, context-menu.js, main.js |
| 画像を保存… | ページの右クリック | imageQuality, imageDpi | page-copy.js |
| 選択した文字をコピー | 文字選択後のページ右クリック | なし | context-menu.js |
| リンクを新しいタブで開く / リンクのアドレスをコピー | リンク上のページ右クリック | なし | context-menu.js |
| Chrome のメニューを出す | Shift+右クリック(入力欄上でも通常メニュー) | なし | context-menu.js |
| 選んだページを PDF / 画像としてコピー・保存 | サムネイル複数選択 → 右クリック / 操作バー | aiCopyMulti, copyImagesAs | context-menu.js, page-copy.js |
| ページの一部分を選択… | ページの右クリック / 収集パネルのボタン / その他の操作 → 「範囲を選んでコピー・保存…」/ PDF ツール「ページの一部分を選択」 | collectLimitMB, imageQuality | region-capture.js, spread-image.js |
| 範囲の出力(収集に追加 / PNGを保存… / 画像をコピー) | 範囲選択バー(内側ドラッグで移動、辺・角でサイズ、矢印キー/Shift+矢印で微調整、Esc で終了、ページ・見開きをまたげる) | imageQuality | region-capture.js |
| 画像の画質(元データ優先 / 高画質300dpi / 標準150dpi / 指定dpi) | 詳細設定 → コピー・収集 → コピー | imageQuality, imageDpi | image-export.js |
| ファイルとしてクリップボードに入れる(PDF/画像) | 上記コピー・収集パネルのコピー(補助プログラムがあるとき) | なし | file-clipboard.js, helper/* |

#### 2.7 ページ収集(12 件)

| 機能名 | どこから使うか | 関係する設定 | 主なファイル |
|---|---|---|---|
| ページ収集パネル(件数バッジ付き) | ツールバー右の「ページ収集」/ その他の操作 → 「ページ収集を開く」(狭い幅のみ) | なし | collect-panel.js, collection.js |
| 収集に追加 / 収集から外す | ページ・サムネイルの右クリック / その他の操作 → 「このページを収集に追加」 | なし | context-menu.js, collection.js |
| この PDF から追加(範囲指定 例: 3-7, 10)/ この PDF をすべて追加 | 収集パネル上部 | なし | collect-panel.js |
| 収集したページの一覧(並べ替え・上へ/下へ・右に回転・トリミング・収集から外す) | 収集パネル | なし | collect-panel.js |
| すべて消す | 収集パネル / 詳細設定「収集を空にする」 | なし | collect-panel.js, options.js |
| 編集・拡大表示(回転 / トリミング / 複製 / 削除 / 画像を追加 / 挿入位置・ページサイズ) | 収集パネルの「編集・拡大表示」/ PDF ツール「収集したページを編集」 | なし | collection-editor.js, collection-edit.js |
| PDFとしてコピー / 画像としてコピー | 収集パネル「コピー」/ 編集画面「その他の出力」 | aiCopyMulti, copyImagesAs, imageQuality | collect-panel.js |
| PDFを保存… / 画像ZIPを保存… | 収集パネル「保存」/ 編集画面 | imageQuality | collect-panel.js |
| ビューアで開く(新しいタブ) | 収集パネル / 編集画面 | なし | collect-panel.js, main.js |
| 保存容量 / 上限の表示と超過確認 | 収集パネル下部 | collectLimitMB | collect-panel.js, doc-source.js |
| 保存・コピー後に収集を自動で空にする | 自動 | collectClearAfterExport | collection.js |
| 収集の永続化(IndexedDB。全タブ同期) | 自動 | collectLimitMB | common/db.js, collection.js |

#### 2.8 ページ役割・製本用 PDF 出力(16 件)

製本機能は `bindingEnabled`(初期値 オフ)がオンのときだけ UI に出る。

| 機能名 | どこから使うか | 関係する設定 | 主なファイル |
|---|---|---|---|
| 製本機能を使う(スイッチ) | 詳細設定 → 印刷・製本 → 使う機能 | bindingEnabled | options.html, main.js(`applyFeatureButtons`) |
| ページ役割(カバーの表紙/カバーの裏表紙/表紙/裏表紙/帯/表紙の折り返し/裏表紙の折り返し/しおり) | ページ役割パネル(その他の操作 → ページ役割の一覧)/ 製本用PDF出力の画面 | bindRoleItems | roles.js, roles-panel.js |
| ページ役割の一覧パネル(表示中のページに付ける/外す) | その他の操作 → ページ→「ページ役割の一覧」 | bindingEnabled | roles-panel.js |
| 役割の項目の編集(追加・名前・表示・複数・使い道) | 詳細設定 → 印刷・製本 → 役割の項目 | bindRoleItems | role-items-editor.js, common/role-items.js |
| 製本用PDF出力ダイアログ | ツールバー右「製本用PDF出力」/ 印刷・PDF保存ダイアログの「製本用PDF出力へ…」/ ページ役割パネルのボタン | bindingEnabled | bookbinding-dialog.js |
| ページのめくり方(左へ/右へ) | 同ダイアログ | bindingDirection | bookbinding-dialog.js |
| 印刷する紙(自動/A3/A4/A5/B4/B5/レター/タブロイド/元のページ2枚分) | 同ダイアログ・詳細設定 | bindPaper | bookbinding-dialog.js |
| プリンターの両面印刷(できる/できない=手で裏返す)、裏面を逆の順で出す、2回目「裏面を印刷…」、「1枚だけ試す…」 | 同ダイアログ | bindManualDuplex, bindReverseBacks | bookbinding-dialog.js |
| 紙への収め方(収める/紙いっぱい/元の大きさ) | 同ダイアログ(余白が出るときだけ) | bindFit | bookbinding.js |
| 面付け(折って本にできる並べ方)/ 分冊 / 折る位置の目印 / 折り目側の余白 | 同ダイアログ「詳細設定」・詳細設定 | bindImpose, bindSignatureSheets, bindFoldMarks, bindGutterMm | bookbinding.js, bookbinding-export.js |
| 白紙の位置(裏表紙の前/表紙の後ろ)と白紙4枚ふやす/へらす・ドラッグで移動 | 同ダイアログ・詳細設定 | bindBlankPosition | bookbinding.js |
| 大きさの基準(最も多い/最初のページ/ページ指定) | 同ダイアログ・詳細設定 | bindSizeRef | bookbinding-dialog.js |
| 出力品質(通常 / 印刷互換性重視=面を画像化)+ dpi + 文字の濃さ(補正なし/標準/濃い) | 同ダイアログ | bindPrintQuality, bindRasterDpi, bindRasterTone | bookbinding-export.js, raster-tone.js |
| プレビュー(できあがり(見開き)/ 紙で見る / 紙ごとの配置) | 同ダイアログ | bindPreviewSheets(bindPreviewSequence は未使用)、bindHidePreview(廃止) | bookbinding-dialog.js |
| 付属の出力(別PDF/本体の後ろ/出力しない)と付属の使い道(6 役割 × 付属として出力/最初の候補/最後の候補/出力しない) | 詳細設定 → 印刷・製本 → 付属・ファイル名 / 同ダイアログ | bindObiOutput, bindUseObiFront, bindUseObiBack, bindUseObi, bindUseFlapFront, bindUseFlapBack, bindUseBookmark | bookbinding.js |
| 出力ファイル名(元の名前 + 語)/ 保存して結果表示 | 同ダイアログ・詳細設定 | bindNameSuffix, bindObiSuffix | bookbinding-dialog.js |

#### 2.9 スキャンの整え(8 件)

| 機能名 | どこから使うか | 関係する設定 | 主なファイル |
|---|---|---|---|
| 見開きを1ページずつに分ける | ツールバー右のチップ(「見開きを分ける」等。検出されたときだけ表示)/ その他の操作 → ツール → 「スキャンを整える…」 | scanDirection, scanFirstPage, scanTrim | scan-arranger.js, scan-ui.js |
| 冊子の順に並べ替える(中綴じ冊子の両面スキャン) | 同上 | scanDirection | scan-arranger.js |
| 余白を除く | 同上(ダイアログの「補正」) | scanTrim | scan-arranger.js |
| 傾きを補正する(角度指定可) | 同上 | scanDeskew | scan-arranger.js, scan-analysis.js |
| スキャンを整えるダイアログ(ページの構成/補正/条件/プレビュー) | チップのメニュー「整え方を選ぶ…」/ その他の操作 | scanArrange(実質「手動のみ」固定) | scan-ui.js, viewer.html |
| 整えた状態のチップ(元のスキャンに戻す / 整え方を変える… / ページの順を逆にする / 整えた PDF を保存…) | ツールバー右のチップ | なし | scan-ui.js |
| 記憶した整え方・検査結果(PDF ごとに保存) | 自動 / 詳細設定 → スキャン → 覚えた整え方「記憶した整え方を削除」 | なし | scan-arranger.js, common/db.js |
| スキャン処理の様子の表示(開発者向け) | 詳細設定 → 上級者向け | scanDebugShow | scan-log-view.js |

#### 2.10 変換(PDF ⇄ 他形式。ビューア内のもの)(5 件)

| 機能名 | どこから使うか | 関係する設定 | 主なファイル |
|---|---|---|---|
| ほかの形式に変換して保存(画像ZIP / CBZ / EPUB / テキスト) | ダウンロードボタンのメニュー / その他の操作 → ツール「ほかの形式で保存…」 | imageQuality, imageDpi, comicDirection(CBZ の向き) | convert-dialog.js, ebook/pdf-convert.js |
| 画像だけの EPUB・コミック(CBZ/CBR/CB7/zip/rar/7z)を PDF にして表示 | ファイルを開く/ドロップ(自動) | comicDirection, comicSplitSpreads | ebook-router.js, comic-build.js, ebook-open.js |
| コミックの見開き画像を2ページに分けて表示 | 自動(綴じ方向変更で作り直し) | comicSplitSpreads, comicDirection | ebook-router.js |
| KFX・DRM 付きの本は「表示できない」理由を表示 | 自動 | なし | common/ebook-formats.js |
| 画像(JPEG・複数ページ TIFF)の PDF 化 | PDF ツール「変換」(2.11) | なし | image-input.js, tiff-worker.js |

#### 2.11 PDF ツール(ツール一覧に出るもの 33 種 + 端末内 AI)

入口はすべて同じ: 空のビューア(ホーム)のカード一覧、または「その他の操作 → ツール → PDF ツール…」(`#shToolCatalogDialog`)。ツール名で検索可(旧名・形式名のキーワードも検索対象)。一覧の見出し・並びは `viewer/ui/tool-home.js` の GROUPS。設定との関係は特に無い(imageQuality 等は一部で参照)。

| ID | UI の名前 | 分類 | 説明(UI) | 主なファイル |
|---|---|---|---|---|
| organize | ページ整理 | ページを整える | サムネイルで並べ替え・回転・削除・抜き出し(複製・白紙挿入・結合も) | ui/page-organizer.js, pdf-ops/organize.js |
| merge | 結合 | ページを整える | 複数の PDF を1つに(交互結合・しおり付き) | ui/pdf-tools-layout.js, pdf-ops/layout.js |
| split | 分割 | ページを整える | ページ数・範囲・しおり・ファイルサイズで分ける | 同上 |
| crop | 余白の切り取り | ページを整える | 上下左右の余白を切り取る(自動も可) | 同上 |
| resize | ページサイズの統一 | ページを整える | 全ページを同じ用紙サイズに | 同上 |
| nup | 1枚に複数ページ | ページを整える | 2・4・6・8・9・16 ページを1枚に | 同上 |
| remove-blank | 白紙ページの削除 | ページを整える | 白紙のページを見つけて取り除く | ui/pdf-tools-content.js, pdf-ops/content.js |
| convert | 変換 | 変換する | PDF⇔Word/PowerPoint/Excel/画像/テキスト/Markdown/EPUB/CBZ/PDF/A-2b/埋め込み画像/添付ファイル。画像・Word・PowerPoint・Excel・テキスト・HTML から PDF。カメラで追加 | ui/convert-hub.js, office-export.js, office-print.js, extract-assets.js, archive-tool.js, scan-camera.js |
| ocr | 文字認識(OCR) | 変換する | スキャンを検索できる PDF・テキストに(日本語+英語、同梱 Tesseract) | ui/document-tools.js, vendor/ocr |
| annotate | PDFに書き込む | 書き込む・加える | 文字・ペン・蛍光ペンで書き込む(ビューアの書き込みモードを開く) | main.js(openViewerTool) |
| forms | フォームに記入 | 書き込む・加える | 入力欄に記入して保存 | main.js |
| form-designer | 入力フォームを作成 | 書き込む・加える | ドラッグでテキスト欄・チェック欄を配置 | ui/form-designer.js |
| sign | 手書きサイン | 書き込む・加える | 手書きのサインをページに配置 | ui/review-tools.js, pdf-review.js |
| stamp | ページ番号・ヘッダー・フッター | 書き込む・加える | ページ番号・日付・通し番号(ベイツ) | pdf-tools-content.js |
| watermark | 透かし | 書き込む・加える | 文字・画像の透かし(位置・傾き・タイル) | 同上 |
| overlay | 重ね合わせ | 書き込む・加える | 別の PDF(レターヘッド等)を重ねる | pdf-tools-layout.js |
| bookmarks | しおりの編集 | 書き込む・加える | しおり(目次)を追加・修正・並べ替え | pdf-tools-content.js |
| compress | PDF を圧縮 | 軽くする・整える | 画像を縮小・再圧縮(文字を残す/画像化) | 同上 |
| grayscale | 白黒にする | 軽くする・整える | カラーを白黒に | 同上 |
| flatten | 平坦化 | 軽くする・整える | 入力内容・注釈をページに描き込む | 同上 |
| remove-annots | 注釈の削除 | 軽くする・整える | コメント・リンク・フォームを一括削除 | 同上 |
| repair | PDFの構造を修復 | 軽くする・整える | 壊れた PDF を読める形に(qpdf-wasm) | ui/document-tools.js, qpdf-worker.js |
| protect | パスワードで保護 | 守る・隠す | 開くときのパスワード(AES-256)・印刷/編集/コピー制限 | document-tools.js, vendor/qpdf |
| unlock | パスワード保護を解除 | 守る・隠す | パスワードで開き、保護を外した写しを保存 | 同上 |
| redact | 墨消し | 守る・隠す | 範囲を黒く塗り、中身も消す(指定ページのみ画像化) | review-tools.js |
| sanitize | 公開前の情報除去 | 守る・隠す | 作成者・スクリプト・添付を取り除く | pdf-tools-content.js |
| metadata | 文書のプロパティ | 守る・隠す | タイトル・作成者・キーワード等を編集・消去(XMP 除去) | 同上 |
| compare | PDFを比較 | 調べる・読む | 2つの PDF の違いを色で表示 | review-tools.js |
| summarize | PDFの本文を要約 | 調べる・読む | ページごとに日本語で要点(Chrome 内蔵 AI「Summarizer」。使える環境のみ表示) | ui/local-language.js |
| translate-ja | 英語のPDFを和訳 | 調べる・読む | Chrome 内蔵 Translator(同上) | 同上 |
| translate-en | 日本語のPDFを英訳 | 調べる・読む | 同上 | 同上 |
| region | ページの一部分を選択 | 集める | 囲んだ範囲をコピー・保存・収集 | region-capture.js |
| collection | 収集したページを編集 | 集める | 集めたページを並べ替え・回転・切り取り | collection-editor.js |

(合計 33。要約・翻訳 3 件は `availableLanguageTools()`(3 秒で打ち切り)が返したものだけが出るので、実際の表示は 30〜33 件。)

#### 2.12 電子書籍・コミック(電子書籍リーダー)(14 件)

| 機能名 | どこから使うか | 関係する設定 | 主なファイル |
|---|---|---|---|
| EPUB・MOBI・AZW・AZW3・FB2・PRC を電子書籍リーダーで表示(縦書き/右から左) | ファイルを開く(自動で reader/reader.html へ) | openLocalEbooks | ebook-router.js, reader.js, lib/foliate |
| ファイルを選ぶ / ドロップ / 他のファイルを選んで開く | リーダー空画面・メニュー「ファイルを開く…(Ctrl+O)」 | なし | reader.js |
| 目次 | リーダーの「目次」(サイドパネル) | なし | reader.js |
| 本の中を検索 | 「本の中を検索」/ Ctrl+F | なし | reader.js |
| 本の情報 | サイドパネルのタブ | なし | reader.js |
| 前後のページへ(左へ/右へ。右綴じで向きが入れ替わる) | ボタン / ←・→ / PageUp・PageDown / Space(Shift+Space で戻る)/ Home・End | なし | reader.js |
| 見開きで表示(単ページ・見開きの切替) | ツールバー | なし | reader.js |
| 文字を小さく/大きく | ツールバー | なし(storage `readerPrefs`) | reader.js |
| 背景の色(白/セピア/黒) | ツールバー / その他メニュー | なし(storage `readerPrefs`) | reader.js |
| 読んだ位置の表示と記憶 | 下部バー(自動) | なし(storage `readerPositions`) | reader.js |
| 印刷・PDF保存(文庫/新書・単行本ほか紙サイズ、文字の大きさ、余白、章ごとに改ページ) | ツールバー / Ctrl+P | なし | print-book.js |
| 元のファイルを保存 | その他メニュー | なし | reader.js |
| 詳細設定を開く | その他メニュー | なし | reader.js |
| コミック設定(読む向き・見開き分割) | 詳細設定 → 開き方・表示 → 電子書籍・コミック | comicDirection, comicSplitSpreads | ebook-router.js |

#### 2.13 文書(Markdown・TeX 等)(11 件)

対応拡張子: md / markdown / mmd / mermaid / adoc / asciidoc / txt / csv / tsv / svg / tex(`common/ebook-formats.js` の DOCUMENT_EXTENSIONS)。

| 機能名 | どこから使うか | 関係する設定 | 主なファイル |
|---|---|---|---|
| 文書の表示(Markdown(markdown-it・KaTeX・Mermaid・DOMPurify)/ AsciiDoc / SVG / テキスト / CSV・TSV 表) | ファイルを開く(ビューアが reader/document.html へ切り替え) | なし | document.js, document-formats.mjs, markup-engine.js(sandbox) |
| 編集(原文とプレビューを並べる)/ 原稿を保存… / Ctrl+S | 「編集」ボタン | なし | document.js |
| 自動更新(形式ごとに記憶)/ プレビュー更新 | 「自動更新」チェック(storage `documentLive.<形式>`) | なし | document.js |
| 原文を表示 / プレビューを表示(狭い画面で切替) | ボタン(700px 以下) | なし | document.js |
| 編集欄の幅の変更 | 中央の境目をドラッグ/ ←→ キー | なし | document.js |
| 青空文庫表示(縦書き・ルビ・傍点)(txt) | 「青空文庫表示」チェック | なし | document-formats.mjs |
| 画像フォルダーを選ぶ…(相対パス画像)(md/adoc) | ボタン | なし | document.js(`showDirectoryPicker`) |
| CSV・TSV のセル編集・範囲コピー | 表のセル | なし | document-formats.mjs |
| SVG の範囲を PNG 保存・コピー | 図をドラッグ | なし | document-formats.mjs |
| TeX 組版(upLaTeX。Windows の TeX Live)+「TeX Liveと接続」「連携手順」「連携を解除」「PDFを保存…」 | TeX を開いて接続 / 詳細設定 → データ・連携 → TeX Live連携 | (storage `texLiveLinked`) | document.js, viewer/tex-live.js, tex-preview.js, helper/tex-windows |
| ホームに戻る | ボタン | なし | document.html |

#### 2.14 ダウンロード対策(5 件)

| 機能名 | どこから使うか | 関係する設定 | 主なファイル |
|---|---|---|---|
| 第1層: 応答ヘッダー書き換え(Content-Disposition: attachment や octet-stream でも PDF ならビューアへ) | 自動(DNR 動的ルール) | guardEnabled, guardExcludeSites, launchMode | background/dnr-rules.js |
| 第2層: PDF リンクの download 属性を無効化して新しいタブで開く(Alt+クリックは従来どおり保存) | 自動(content script `link-guard.js`) | guardEnabled, guardExcludeSites | content/link-guard.js |
| 第3層: 保存済みの PDF を検出してビューアで開く | 自動(downloads.onChanged → 先頭1KB を offscreen で確認) | guardEnabled, guardExcludeSites, launchMode | service-worker.js, offscreen/sniff.js |
| 元のファイルを残す / 削除する | 詳細設定 → 開き方・表示 → ダウンロードされるPDF | guardOriginalFile | main.js(`afterDownloadedFileOpened`) |
| 対策の対象外サイト | 同上 | guardExcludeSites | options.html |

#### 2.15 補助プログラム(4 件)

| 機能名 | どこから使うか | 関係する設定 | 主なファイル |
|---|---|---|---|
| ファイルのコピー補助(PDF/画像を「ファイル」としてクリップボードへ) | 詳細設定 → コピー・収集 → ファイルのコピー補助(使えるようにする… / もう一度確かめる / 使うのをやめる) | (storage `clipboardHelperEnabled`)(権限 nativeMessaging) | viewer/file-clipboard.js, helper/windows・mac・linux |
| 補助プログラムの導入・削除 | `helper/windows/install.bat`(Mac: install.command / Linux: install.sh)・uninstall | なし | helper/* |
| 補助が無いときの代替(ダウンロードして保存先パスをテキストでコピー) | 自動 | なし | file-clipboard.js |
| TeX 組版補助(TexHost.exe: uplatex+dvipdfmx。原稿 4MB / PDF 64MB / 30 秒の上限) | 詳細設定 → データ・連携 / 文書ビューア | (storage `texLiveLinked`) | helper/tex-windows |

#### 2.16 設定・データ管理(詳細設定画面)(13 件)

分類(トップ): 開き方・表示 / コピー・収集 / スキャン / 印刷・製本 / データ・連携 / 上級者向け。

| 機能名 | どこから使うか | 関係する設定 | 主なファイル |
|---|---|---|---|
| 設定の自動保存(変更は即保存、次に開く PDF から反映) | 詳細設定 | 全項目 | options.js |
| コピーのショートカット変更(キー入力で登録。予約済みは拒否) | 詳細設定 → コピー・収集 → ショートカット | aiCopyShortcut | options.js, common/shortcut.js |
| ページ役割の一覧と削除(PDF ごと・全削除) | 詳細設定 → データ・連携 → データ管理 | なし(IndexedDB `roles`) | options.js, common/db.js |
| 収集の使用量と「収集を空にする」 | 詳細設定 → コピー・収集 → ページ収集 | collectLimitMB | options.js |
| バックアップ(設定+ページ役割を JSON 保存) | 詳細設定 → データ・連携 → バックアップ「ファイルに保存…」 | 全項目 | common/backup.js |
| バックアップの読み込み(変更内容をプレビューして適用) | 同上「ファイルを選んで読み込む…」 | 全項目 | common/backup.js |
| 記憶したスキャン整え方の削除 | 詳細設定 → スキャン | なし(storage `scanChoices`) | options.js |
| 速度ログの一覧・コピー・削除 | 詳細設定 → 上級者向け | perfLog | options.js |
| すべて初期値に戻す | 詳細設定 → データ・連携 → この拡張について | 全項目 | options.js |
| この拡張について(バージョン・使用ライブラリ・保存場所・通信・状態) | 同上 | なし | options.js |
| 使い方と初期設定の確認 / ライセンス表記 | 同上 | なし | welcome |
| 設定の移行(旧設定の引き継ぎ) | 拡張更新時に自動 | printBindVisible 等 | common/settings.js(`migrateSettings`) |
| 設定変更の全画面への即時反映 | 自動 | 全項目 | common/settings.js(`onSettingsChanged`) |

#### 2.17 初回案内画面(welcome)(5 件)

| 機能名 | どこから使うか | 関係する設定 | 主なファイル |
|---|---|---|---|
| Chrome バージョン(128 以降)確認 | welcome(自動) | なし | welcome.js |
| 「ファイルの URL へのアクセスを許可」確認と「拡張機能の設定を開く」 | welcome | openLocalFiles(関連) | welcome.js |
| Chrome の PDF 設定を開く(目視確認の案内) | welcome | なし | welcome.js |
| サンプル PDF を開く(同梱 samples/sample-book.pdf) | welcome | なし | welcome.js |
| 使い方の説明 / 詳細設定を開く | welcome | なし | welcome.html |

#### 2.18 その他(6 件)

| 機能名 | どこから使うか | 関係する設定 | 主なファイル |
|---|---|---|---|
| 権限・ポップアップ・ショートカット(manifest commands)は**持たない**(参考) | — | — | manifest.json |
| 日本語/英語 UI(chrome.i18n) | 自動 | なし | _locales/ja, _locales/en, common/i18n.js |
| シークレットウィンドウ分離(`incognito: split`) | 自動 | なし | manifest.json |
| 画面間の受け渡し(handoff。IndexedDB 経由の `?h=`) | 自動 | なし | common/handoff.js |
| 同じ PDF の指紋識別(サイズ + SHA-256)でページ役割・収集を紐付け | 自動 | なし | page-export.js, doc-source.js |
| 開発用テストサーバー | 開発時のみ(拡張には含めない想定) | なし | tools/test-server |

#### 件数まとめ

| 領域 | 件数 |
|---|---|
| 開く・起動 | 19 |
| 表示・移動 | 20 |
| 書き込み | 8 |
| ページの編集と保存 | 12 |
| 印刷・PDF保存 | 6 |
| コピー・範囲選択 | 10 |
| ページ収集 | 12 |
| ページ役割・製本 | 16 |
| スキャンの整え | 8 |
| 変換(ビューア内) | 5 |
| PDF ツール | 33(+端末内 AI は上記 33 のうち 3) |
| 電子書籍・コミック | 14 |
| 文書(Markdown・TeX 等) | 11 |
| ダウンロード対策 | 5 |
| 補助プログラム | 4 |
| 設定・データ管理 | 13 |
| 初回案内 | 5 |
| その他 | 6(うち実機能 5) |

---

### 3. キーボードショートカット

manifest の `commands` は無い。すべてページ内(ビューア等)のキー処理。

#### 3.1 ビューア(製本ビューア自前)

| キー | 動作 | 定義場所 |
|---|---|---|
| Ctrl+Shift+C(設定 aiCopyShortcut で変更可。Ctrl/Alt 付きか F キー) | コピー(マウス下のページ/サムネイル選択中は選択ページ/無ければ表示中ページ) | viewer/main.js(`matchesShortcut`), common/shortcut.js |
| Ctrl+S | 編集していれば保存先を選んで保存 / 整え・変換後は保存メニュー / それ以外は元の PDF を保存 | viewer/main.js |
| Ctrl+P | 印刷・PDF保存ダイアログ(PDF.js より先に捕捉) | viewer/boot.js, main.js |
| Ctrl+[ / Ctrl+] | 左に回転 / 右に回転(90°固定) | viewer/main.js |
| Ctrl+\ | ページに合わせる ⇔ 幅に合わせる(日本語キーボードの IntlYen/IntlRo も可) | viewer/main.js |
| Ctrl+Z(Mac は ⌘Z) | 書き込み・ページ削除の新しい方を元に戻す(入力欄・ダイアログ内は除く) | viewer/ui/annotate.js |
| ← / →(右綴じのときのみ入れ替え。←=次、→=前) | ページ移動(拡大して横スクロールできるとき・書き込みモード中・パネル内は除く) | viewer/main.js |
| Esc | 書き込みモード終了 / 範囲選択の終了 / パネル・選択の解除 | annotate.js, region-capture.js, thumb-select.js, collect-panel.js, roles-panel.js |
| Delete / Backspace(サムネイル上) | 選んだページ(未選択ならフォーカス中)を削除 | viewer/ui/thumb-select.js |
| Space / Enter(サムネイル「選択」状態) | フォーカス中のページを選ぶ/外す | thumb-select.js |
| Ctrl+クリック / Shift+クリック(サムネイル) | 複数選択 / 範囲選択 | thumb-select.js |
| Shift+右クリック | Chrome の通常メニューを出す | context-menu.js |
| 矢印 / Shift+矢印(範囲選択中) | 範囲を1px / 10px 動かす(辺・角のハンドルは大きさ調整) | region-capture.js |
| ダイアログ内の Ctrl+±/0/S/O を無効化し Ctrl+ホイールもダイアログだけ拡大縮小 | 後ろの PDF を巻き込まないため | viewer/main.js |
| タイトル入力: Enter 決定 / Esc 取消 | 名前の付け直し | toolbar.js |
| ページ番号欄・倍率欄: Enter 決定 / Esc 取消 | — | toolbar.js |
| Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z / Ctrl+A / Ctrl+D | ページ整理: 元に戻す / やり直す / やり直す / すべて選択 / 複製 | viewer/ui/page-organizer.js |
| ページ整理: ←→↑↓ 移動、Shift+矢印で範囲選択、Alt+矢印で並べ替え、Alt+Home/End で端へ、Space 選択、Delete/Backspace 削除、R / Shift+R 右/左に回転、Esc 解除 | ページ整理の格子 | page-organizer.js |
| 収集の編集画面: ←/→ 前後のページ、Space 押しながらドラッグで移動、Ctrl+/−/0 で表示だけ拡大縮小 | 編集画面 | collection-editor.js |
| ビューア左右キー(スキャン整えダイアログ等)・製本プレビューの ←/→ | 製本の「紙で見る」で前後の紙 | bookbinding-dialog.js |

#### 3.2 PDF.js 標準(`pdfjs/web/viewer.mjs` の `onKeyDown`。製本ビューアは無効化していない)

Ctrl+F 検索 / Ctrl+G・Ctrl+Shift+G 次・前の検索結果 / Ctrl++ Ctrl+− Ctrl+0 拡大縮小 / Ctrl+O ファイルを開く / Ctrl+Alt+P プレゼンテーション / Ctrl+Alt+G ページ番号へ / PageUp・PageDown・Space・Shift+Space・K・P・J・N・←→(左綴じ)・Home・End / S テキスト選択 / H 手のひら / R・Shift+R 回転 / F3(検索)。(キーごとの動作は PDF.js 6.4.299 のコードから拾った。製本ビューアで実際にこれらが全て効くかは未確認)

#### 3.3 電子書籍リーダー(`reader/reader.js`)

| キー | 動作 |
|---|---|
| ← / → | 左へ / 右へ(綴じ方向に追従) |
| PageDown / Space / PageUp / Shift+Space | 次 / 前のページ |
| Home / End | 先頭 / 末尾 |
| Ctrl+F | 本の中を検索 |
| Ctrl+P | 印刷・PDF保存 |
| Ctrl+O | ファイルを開く |
| Esc | メニューを閉じる |

#### 3.4 文書ビューア・詳細設定

| キー | 動作 | 定義場所 |
|---|---|---|
| Ctrl+S(編集中) | 原稿を保存 | reader/document.js |
| ←/→(境目にフォーカス) | 編集欄の幅を ±3% | reader/document.js |
| (詳細設定のショートカット登録中)Esc | 登録をやめる | options/options.js |

---

### 4. 設定キー一覧(`common/settings.js` の DEFAULT_SETTINGS。64 個)

「使用」列はコード上の参照場所(settings.js・options 以外)。★=他のコードから参照されていない(options/ と settings.js だけ、または settings.js のみ)。

| キー | 既定値 | UI ラベル | 使っている機能 |
|---|---|---|---|
| launchMode | "auto" | 起動(PDFの開き方) | DNR ルール・onBeforeNavigate・ダウンロード第3層 |
| autoExcludeSites | [] | 自動で開かないサイト | DNR ルール |
| openLocalFiles | true | パソコン内のPDFも製本ビューアで開く | DNR・onBeforeNavigate |
| initialView | "book" | 開いたときの表示 | viewer/main.js |
| bindingDirection | "ltr" | 綴じ方向 | main.js, ebook-router, scan-arranger, bookbinding-dialog |
| rotateStep | -90 | 回転ボタン | main.js, rotate-menu.js |
| restorePosition | true | 同じPDFは前回のページから開く | main.js |
| uiTheme | "original" | 画面デザイン(レッド/クラシック/Claude) | common/ui-theme.js |
| theme | "system" | 明るさ | theme.js(全画面) |
| printQuality | "max" | 印刷の画質 | main.js, output-dialog.js |
| guardEnabled | true | ダウンロードを指示するサイトのPDFも開く | DNR・link-guard・第3層 |
| guardExcludeSites | [] | 対象外のサイト | DNR・link-guard・第3層 |
| guardOriginalFile | "keep" | ダウンロードしたファイル | main.js |
| aiCopySingle | "clipboard-png" | コピー(1ページ) | page-copy.js, context-menu.js |
| aiCopyMulti | "pdf-copy" | コピー(複数ページ) | page-copy.js, context-menu.js |
| copyImagesAs | "files" | 画像コピーの形式 | page-copy.js |
| imageQuality | "original" | 画像の画質 | image-export.js, page-copy, pdf-convert, office-export, spread-image |
| imageDpi | 300 | 指定dpi | image-export.js |
| pngMode | "longside" | (廃止) | ★ settings.js のみ(旧設定の引き継ぎ・ラベル) |
| pngLongSide | 2400 | (廃止) | ★ 同上 |
| pngScale | 3 | (廃止) | ★ 同上 |
| aiCopyShortcut | "Ctrl+Shift+C" | ショートカット | main.js, context-menu.js, options.js(options.html には直書き要素なし) |
| collectClearAfterExport | false | 収集を自動で空にする | collection.js |
| collectLimitMB | 1024 | 保存の上限 | doc-source.js, collect-panel.js, collection-editor.js, region-capture.js |
| bindBlankPosition | "beforeBack" | 白紙を入れる位置 | bookbinding-dialog.js |
| bindImpose | true | 面付け | bookbinding-dialog.js |
| bindPaper | "auto" | 用紙 | bookbinding-dialog.js |
| bindDuplex | "short" | 両面の綴じ方向 | bookbinding-dialog.js |
| bindSizeRef | "mode" | ページの大きさの基準 | bookbinding-dialog.js |
| bindHidePreview | true | (旧)プレビューを出さない | ★ settings.js のみ(新2設定へ移行用) |
| bindRoleItems | DEFAULT_ROLE_ITEMS(8 項目) | 役割の項目 | roles.js, bookbinding.js, bookbinding-dialog.js, role-items-editor.js |
| bindObiOutput | "separate" | 付属の出力 | bookbinding-dialog.js |
| bindUseObiFront | "obi" | 付属の使い道: 表紙 | bookbinding.js |
| bindUseObiBack | "obi" | 付属の使い道: 裏表紙 | bookbinding.js |
| bindUseObi | "obi" | 付属の使い道: 帯 | bookbinding.js |
| bindUseFlapFront | "obi" | 付属の使い道: 表紙の折り返し | bookbinding.js |
| bindUseFlapBack | "obi" | 付属の使い道: 裏表紙の折り返し | bookbinding.js |
| bindUseBookmark | "obi" | 付属の使い道: しおり | bookbinding.js |
| bindNameSuffix | t("settings_001")(日本語では「_製本」) | 本体の出力名の語 | bookbinding-dialog.js |
| bindObiSuffix | t("settings_002")(「_付属」) | 付属の出力名の語 | bookbinding-dialog.js |
| bindPrintQuality | "normal" | 出力品質 | bookbinding-dialog.js(設定画面には出ない。ダイアログから保存) |
| bindRasterDpi | 300 | 画像化のdpi | bookbinding-dialog.js(同上) |
| bindRasterTone | "standard" | 文字の濃さ | bookbinding-dialog.js(同上) |
| bindPreviewSequence | true | 読む順プレビュー | ★ **どこからも参照されない**(settings.js のみ。旧 bindHidePreview の移行先として書かれるだけ) |
| bindPreviewSheets | true | 配置(面付け)プレビュー | options + bookbinding-dialog.js |
| bindManualDuplex | false | プリンターの両面印刷(手で裏返す) | bookbinding-dialog.js(ダイアログのみ) |
| bindReverseBacks | false | 裏面を逆の順で | 同上 |
| bindSignatureSheets | 0 | 分冊 | 同上 |
| bindFoldMarks | false | 折る位置の目印 | 同上 |
| bindGutterMm | 0 | 折り目側の余白 | 同上 |
| bindFit | "fit" | 紙への収め方 | 同上 |
| scanArrange | "off" | 補正の開始 | scan-arranger.js(`normalizeSettings` が常に "off" に固定。"auto"/"ask" の分岐は到達不能) |
| scanTrim | true | 余白を除く(既定) | scan-arranger.js |
| scanDirection | "binding" | 本を読む向き | scan-arranger.js |
| scanFirstPage | "first" | PDFの1ページ目 | scan-arranger.js |
| scanDeskew | "auto" | 傾きを補正(既定) | scan-arranger.js |
| scanDebugShow | false | スキャン処理の表示 | scan-log-view.js |
| comicDirection | "auto" | コミックの読む向き | ebook-router.js |
| comicSplitSpreads | true | 見開き画像を2ページに分ける | ebook-router.js |
| openLocalEbooks | true | パソコン内の本も開く | service-worker.js |
| perfLog | false | 速度ログ | main.js |
| printBindVisible | false | (旧)印刷・製本ボタンを出す | ★ settings.js のみ(`bindingEnabled`・`printButtonVisible` への移行用) |
| bindingEnabled | false | 製本機能を使う | main.js, bookbinding-dialog, context-menu, output-dialog, roles-panel |
| printButtonVisible | true | ツールバーに印刷ボタンを表示 | main.js |

設定画面にもビューアにも**出ていない**キー(UI 経由で変えられない): pngMode / pngLongSide / pngScale / bindHidePreview / printBindVisible / bindPreviewSequence。その他、設定画面に無くビューア内ダイアログから保存されるもの: bindPrintQuality, bindRasterDpi, bindRasterTone, bindManualDuplex, bindReverseBacks, bindSignatureSheets, bindFoldMarks, bindGutterMm, bindFit。

settings 以外に保存しているもの(参考): chrome.storage.local = `perfLogs`, `scanChoices`, `texLiveLinked`, `clipboardHelperEnabled`, `documentLive.<形式>`, `readerPrefs`, `readerPositions`, `copyDownloadIds`, `downloadNameBrokenAt`。chrome.storage.session = ルール ID・PDF タブ等。IndexedDB `seihon` = pdfs / collection / roles / scanPlans / scanCache / scanAnalysis(+handoff)。localStorage = `pdfjs.history`, `seihon.convertPrefs`, `seihon.readerPrint`, テーマの控え。

---

### 5. 気づいた点(すべて「コードを読んだだけ(未確認)」)

#### 5.1 i18n の欠落チェック(自動集計)

- 走査範囲: viewer / reader / options / welcome / common / background / content / offscreen / helper と `privacy.html`(計 115 ファイル)。`t("…")`・`t('…')`・`` t(`…`) ``(固定)・`data-i18n`・`data-i18n-html`・`data-i18n-attr` から固定キー 2,145 件を収集。
- **ja にも en にも無いキー: 0 件**(誤検出 `"key"` は `common/i18n.js` のコメント内の例のみ)。ja と en のキー集合は完全一致(各 2,567 件、片側だけのキー 0)。
- 動的キー(テンプレート)のパターンと、展開後キーの存在確認(コード上の値を `locales` と突き合わせ、全て存在):
  `bind2_paper_${id}` / `cnt_${id}_title`・`_desc` / `cnt_${k}_suffix`・`_title`・`_help` / `cnt_cmp_*` `cnt_wm_kind_*` `cnt_pos_*` `cnt_blank_*`(`choices(prefix, values)` 経由)/ `cnt_md_${key}` `cnt_ra_${key}` `cnt_ra_count_*` `cnt_san_count_*` / `lay_${id}_help` `lay_side_${side}` / `cat2_${id}` `cat2_${gid}_d` `cat2_d_${id}`。
  例外: `cat2_d_summarize` / `cat2_d_translate_ja` / `cat2_d_translate_en` は無いが、コードが「無ければツールの説明にフォールバック」する作りなので問題なし。
- **参照されていない(死んだ)ロケールキー: 254 件**(ja・en とも)。内訳: `options_*` 183、`bookbindin_*` 30、`viewer_*` 20、camelCase 18(`cmShowCollectionN` `cmSetRoleNPages` `mmView` `mmPdfTools` `mmHandTool` `mmPresentation` `sbSetRole` `sbSetRoleTitle` など旧メニュー・旧サイドバー用)、`toolhome_*` 2、`locallangu_*` 1。旧版の詳細設定画面・旧メニューの文言が残っている。動作には影響しないが、翻訳の保守対象になっている。

#### 5.2 UI 文言が現行の動作とずれているもの(0.19.4〜0.20.0 での削除に文言が追従していない)

1. **ページ役割パネルの説明文(`viewer_037`)**: 「ページやサムネイルを右クリック →「ページ役割」でも設定できます」と出るが、右クリックメニューから「ページ役割」は 0.19.4 で外されている(`context-menu.js` のコメントにも明記)。
2. **サイドバー「選択」ボタンのツールチップ(`sbSelectTitle`)**: 「ページを選んで、まとめて削除・役割(カバー・表紙・帯など)の指定などをします」だが、選択バーの役割ボタンは 0.19.5 で外されている(viewer.html の選択バーは 削除/コピー/収集/解除 の4つだけ)。
3. **初回案内(`wP_bind`)**: 「カバー・表紙・帯などのページは、…サイドバーの「選択」から指定します」— 同上で不可。また「ツールバーの「製本PDF」」と書くが、ボタンの名前は「製本用PDF出力」。
4. **`ViewerContextMenu.openRoleMenu` / `openRoleMenuAt`(context-menu.js)は呼び出し元が無い**(grep で定義のみ)。デッドコード。
5. **補助プログラムの README(`helper/README.txt`)**: 手順が「詳細設定 →「コピー・画像」→「補助プログラム」→「補助プログラムを使えるようにする…」」だが、現行の詳細設定は「コピー・収集 → ファイルのコピー補助 →「使えるようにする…」」。
6. **README.md 本文**(6.2・6.5・6.7・6.9・6.12)が更新履歴(0.19.4/0.19.5/0.20.0)と矛盾: 右クリックの「収集を表示」「ページ役割」、サイドバー選択バーの「ラベル」ボタン、⋮ メニューの「ページを選ぶ」「ページ役割(カバー・表紙・帯など)の一覧」の名前、「ページの削除は直前の1回だけ戻せる」(現行は何回でも)、「⋮ → PDFツール一覧…」(現行は「PDF ツール…」)、詳細設定の分類名(現行は「開き方・表示/コピー・収集/スキャン/印刷・製本/データ・連携/上級者向け」)。

#### 5.3 コード上の不整合・疑わしい点

1. **`bindPreviewSequence` はどこからも読まれない**(settings.js のみ)。詳細設定には「配置(面付け)のプレビュー」(bindPreviewSheets)の項目だけがある。旧 `bindHidePreview` から移行する値を書くだけで、読み出し側が無い。(`SETTING_LABELS` に `settings_026` のラベルまである。)
2. **廃止設定 `pngMode`/`pngLongSide`/`pngScale`/`bindHidePreview`/`printBindVisible`** は設定として残り続け、`SETTING_LABELS` にも載る。バックアップの「変わる設定」に出る可能性がある(値は読み込み時に書かれるだけ)。
3. **`scanArrange` の "auto"/"ask" は到達不能**: `normalizeSettings` が常に "off" へ上書きするため、`scan-arranger.js` の `scanArrange === "auto"` の分岐(約 7 箇所)は動かない。ENUM にも `auto`/`ask` が残る。
4. **ツールバー幅詰め(`sh-fit-1`〜`7`)と「その他の操作」の `compact()` 判定**は「ボタンが hidden でなく、かつ getClientRects が空」で判断する作りで、CSS 側の隠し方に依存する(`toolbar.js` / `main.js`)。CSS を変えるとメニューに出る/出ないが変わる。(挙動確認は未実施)
5. **`welcome.html?first=1`** の `first` 引数は `welcome.js` で読まれていない(どこでも使われていない)。
6. **ビューアの「ほかの形式で保存…」(convert-dialog.js)と PDF ツール「変換」(convert-hub.js)が機能重複**(画像ZIP・CBZ・EPUB・テキストは両方にある)。設定・画面・保存名の決め方が別実装。
7. **要約・翻訳ツールは Chrome 内蔵 AI の有無で一覧から消える**(3 秒で打ち切る)。ツール数の表示(「全 N 種類」)が環境で変わる。
8. **Ctrl+Shift+C は `RESERVED_SHORTCUTS` に無い**が、他のキーは多数予約済み。既定値と予約リストの方針が一貫しているかは不明(Chrome DevTools のキーと衝突し得るのはビューア外のページ)。
9. **拡張 ID の固定**: `helper/windows/com.seihon_viewer.clipboard.json`・`helper/mac`・`helper/linux`・`helper/tex-windows` は `miiaicaobmegmjkmicojhmajnancjnjp` を直書き。manifest の `key` から計算した ID と**一致することを確認済み**(不整合ではない)。
10. **`web_accessible_resources` は `viewer/viewer.html` のみ**(http/https/file 全域に公開)。reader/document 等は拡張内から遷移するだけなので不要という作りだが、外部ページから `viewer.html?src=` を直接開けるのは仕様。
11. **存在しない要素 id を getElementById する箇所は無し**(viewer / options / welcome / reader を自動照合。`shBindCover`/`shBindBack` は動的生成で、`if ($(...))` ガード付き)。viewer.html 側で JS・CSS のどちらからも参照されない `sh*` id もなかった(PDF.js 由来の id と aria-labelledby 用の id を除く)。

#### 5.4 README にあってコードに見つからないもの

- README の機能説明(6.1〜6.17)はおおむねコードにある。見つからなかったのは、README が現行として書いている「右クリックの収集を表示/ページ役割」「サイドバー選択バーのラベルボタン」「⋮ メニューのページを選ぶ・PDFを閉じる」(後者2つは README 自身が 0.5 で外したと記載)。
- 逆に README 本文に載っていないが実装されているもの: 端末内 AI(要約・和訳・英訳)、ページ整理の独立ツール、PDF/A-2b 変換、カメラで追加、フォームデザイナー、墨消し、PDF 比較、手書きサイン、文書ビューア(Markdown・TeX・CSV・SVG)は 0.14.0〜0.17.0 の更新履歴にはあるが、「6. 使い方」の節には対応する小節が無い。

(以上、実機での動作確認はしていない。)


## 確認結果(段階1)

### 開く・表示
| 項目 | 結果 | メモ |
|---|---|---|
| URL の PDF を開く(?src=) | 確認OK | 12ページ・題名表示 |
| パスワード付き PDF | 確認OK | 違うパスワード→「もう一度」、正しいパスワード→開く |
| フォーム入り PDF の表示と入力 | 確認OK | 入力・チェックが保存用データ(注釈)に入る |
| リンク(ページ内・外部) | 確認OK | ページ内リンクで3ページ目へ移動。外部リンクは表示のみ確認 |
| ファイルのドロップで開く | 確認OK | |
| 表示モード(製本・見開き・単ページ) | 確認OK | 製本表示は表紙の隣に空き枠 |
| 綴じ方向の切り替え(ボタン) | 確認OK | 右綴じでページの左右が入れ替わる |
| 拡大・縮小・ページに合わせる・倍率の入力 | 確認OK | |
| 回転 | 確認OK | |
| ページ番号の入力・Home/End | 確認OK | |
| 検索(Ctrl+F) | 確認OK | 該当ページへ移動・閉じる |
| サイドバー(サムネイル・押して移動) | 確認OK | |
| 手のひらツール | 確認OK | |
| プレゼンテーション(全画面) | 未確認(試験用ブラウザで全画面にできない) | |
| 拡張機能としての自動起動(PDF を開くと製本ビューアになる) | 未確認(拡張機能としてしか動かない) | |
| パソコン内の PDF(file://)を開く | 未確認(拡張機能としてしか動かない) | |
| PDF.js の文字(パスワード画面・検索結果の件数など)が英語 | 未確認(試験環境では chrome.i18n が無いため英語になる。本物で日本語か要確認) | |

### 保存・印刷・書き込み・ページ削除
| 項目 | 結果 | メモ |
|---|---|---|
| ペン(ページをまたぐ線を含む) | 確認OK | 前回の作業で実マウス操作でも確認済み |
| 蛍光ペン | 確認OK | 実マウス操作。保存すると Ink 注釈になる |
| テキストの書き込み | 確認OK | 前回の作業で実マウス操作・日本語入力・移動まで確認 |
| ページの削除(右クリック・サイドバー)と元に戻す(複数回) | 確認OK | 前回の作業で確認。今回も削除→保存を確認 |
| 編集の保存(ツールバーの「編集した内容を保存」) | 確認OK | 11ページ・書き込み入りで保存、保存後は未保存の印が消える |
| 「保存」ボタンのメニュー | 確認OK(表示のみ) | 編集を含めて保存/元の PDF/ほかの形式 |
| 題名の付け直し | 確認OK | 保存した PDF の題名になる |
| 印刷・PDF保存の画面 → PDFを保存(元の PDF・ページ範囲) | 確認OK | 「2-3」で2ページ・書き込み入り |
| 印刷・PDF保存の画面 → PDFを保存(画像150dpi) | 確認OK | 文字が画像になる |
| 印刷・PDF保存の画面 → 印刷へ進む | 未確認(Chrome の印刷画面が試験用ブラウザを止めるため) | 0.20.1 で「Chrome の PDF 表示機能を使えませんでした」を修正済み。印刷画面が出るかは要確認 |
| 実際の保存先を選ぶ画面 | 未確認(試験では代わりの画面を差し込んだ) | |

### コピー・範囲選択・ページ収集
| 項目 | 結果 | メモ |
|---|---|---|
| 右クリック → コピー(1ページを画像で) | 確認OK | クリップボードに PNG |
| 右クリック → 画像を保存 | 確認OK | `<名前>_p2.png` |
| 範囲選択 → コピー/収集/保存/閉じる | 確認OK | 収集には画像として入る |
| ページ収集に追加・一覧表示 | 確認OK | |
| 収集 → PDF で保存 / 画像 ZIP | 確認OK | 収集した順の2ページ |
| 収集 → PDF としてコピー(補助プログラム無し) | 確認OK | 保存してファイルの場所をコピー、と案内が出る |
| 収集 → PDF としてコピー(補助プログラムあり) | 未確認(補助プログラムを試験環境に入れていない) | |
| 一覧の回転ボタン | 確認OK | 保存した PDF でも 90°回転 |
| 編集画面の切り取り(トリミング) | 確認OK | 実マウス操作。保存した PDF のページが切り取った大きさになる |
| ビューアで開く(新しいタブ) | 確認OK | `viewer.html?h=…` を新しいタブで開く |
| 収集の編集画面を閉じたときの PDF.js の警告「Page 3 is currently rendering」 | 軽い(記録のみ) | 動作への影響は見当たらない |

### 製本・スキャン・変換・PDFツール・電子書籍・文書・設定
| 項目 | 結果 | メモ |
|---|---|---|
| 製本用PDF出力 → PDFを保存 | 確認OK | 12ページ → A4横 6面。1面目が「裏表紙|表紙」。保存後の案内が出る |
| 製本の新しい機能(白紙のドラッグ・表紙の選択・手で裏返す両面・分冊・紙への収め方・紙で見る) | 確認OK(前回の作業) | 0.18.0〜0.19.0 の作業時に確認 |
| 製本 → 印刷する / 1枚だけ試す | 未確認(Chrome の印刷画面) | PDF の中身は前回確認 |
| スキャンを整える(見開きの分割) | 確認OK | 4ページ → 8ページ。題名が `_分割` に |
| ほかの形式で保存(画像ZIP・テキスト・EPUB) | 確認OK | CBZ は未確認(画像ZIPと同じ作り) |
| PDF ツール一覧(分類・よく使う・検索・絞り込み) | 確認OK | |
| PDF ツール「PDF を圧縮」(開いている PDF を使う → 保存) | 確認OK | 247KB → 185KB |
| PDF ツール「文字認識(OCR)」(英語・テキスト) | 確認OK(動作のみ) | 8ページを約1分で処理・保存。日本語での読み取り精度は未確認 |
| PDF ツール(結合・分割・ページ整理・透かし など、ほか約25種) | 確認OK(0.17.0 の作業時) | 今回は再確認していない |
| 要約・和訳・英訳(端末内 AI) | 未確認(Chrome 内蔵 AI が試験環境に無い) | |
| 電子書籍(縦書き EPUB)を開く・めくる | 確認OK | 電子書籍リーダーに切り替わり、縦書きの見開き |
| コミック(CBZ)を開く | 確認OK | PDF にして右綴じの製本表示。見開き画像は2ページに分割 |
| DRM 付き EPUB | 確認OK | 「表示できません」の説明が出て止まる |
| 文書(Markdown)を開く | 確認OK | 見出し・箇条書き・表・数式 |
| 初回案内の画面 | 確認OK(表示のみ) | |
| 詳細設定の画面(表示・保存) | 確認OK(0.20.0 の作業時) | |
| ダウンロード対策・右クリックメニュー・拡張アイコン・補助プログラム・TeX 連携 | 未確認(拡張機能としてしか動かない/補助プログラムが無い) | 「あなたに確かめてほしいこと」へ |

### 試験環境の問題(拡張機能の不具合ではない)
- 試験用サーバーが一斉の読み込みを受けきれず、ときどき接続を断った → 画面の文が読めずにビューアが起動途中で止まった。サーバーの受け付け数を増やして解消。本物の拡張機能は文を Chrome から直接読むので起きない。
- 試験用に作ったマウス操作は、PDF.js の一部(収集の編集画面の切り取り枠など)で受け付けられない → 実際のマウス操作で確認し直した。

### あなたに確かめてほしいこと(拡張機能を読み込み直してから)
1. Web 上の PDF のリンクを開く → 製本ビューアで開くこと。題名や検索の件数などが日本語で出ること。
2. パソコン内の PDF をドラッグして Chrome に落とす → 製本ビューアで開くこと。
3. 「印刷・PDF保存」→「印刷へ進む…」→ Chrome の印刷画面が出ること(0.20.1 で直した点)。
4. 製本用PDF出力 →「1枚だけ試す…」→ 印刷画面が出ること。
5. 何か書き込んでから「編集した内容を保存」→ 保存先を選ぶ画面が出て、保存したファイルを開くと書き込みが入っていること。
6. ページを右クリック →「コピー」→ ほかのアプリに画像として貼り付けられること。
7. 「Chrome標準で開く」で Chrome 標準のビューアに切り替わること。
8. PDF のリンクを右クリック →「リンク先の PDF を製本ビューアで開く」が出て、開けること。
9. (補助プログラムを入れている場合)ページ収集 →「PDF としてコピー」→ ファイルとして貼り付けられること。
10. (0.20.2)拡張機能のアイコンにマウスを乗せる → 「製本ビューアで開く」と出ること。
11. (スキャン)手元の本物のスキャン(見開き・冊子・傾いたもの)を開き、⋮ →「スキャンを整える…」で、分割・余白・傾きが正しく直るか。特に「分割・並べ替えをしない」+「余白を除く」(B13)。
12. (0.20.3)拡張機能を読み込み直し、D:\20261126184712.pdf を開く → ⋮ →「スキャンを整える…」→「冊子のページを読む順に並べ替え」・余白と傾きはオフ →「この方法で表示」。表紙の右半分が全部入り、裏表紙に表紙がはみ出さないこと。
13. (0.21.0)手元の縦長のスキャン(ふつうの本文)で「スキャンを整える…」を開き、初めの選択が「分割・並べ替えをしない」になること。黒いふちのあるスキャンで「分割・並べ替えをしない」+「余白を除く」にして、ふちが切れること。
14. (0.22.1)パスワード付きの PDF を開く → パスワードの入力欄の文が日本語で出ること(試験環境では英語のまま)。
15. (0.22.2)拡張機能を読み込み直し、⋮ →「PDF ツール…」で、「入力フォームを作成」で欄を置いて保存できること。「文字認識(OCR)」と「PDFの構造を修復」が終わること(試験環境と、拡張機能では読み込みの制限が違う)。
16. (0.22.2)「変換」で作った Word・PowerPoint・Excel を、Office などで開いて見た目を確かめる。文書(Word・テキストなど)→ PDF は、印刷画面で「PDF に保存」できることを確かめる。
17. D ドライブをつないだ状態で、本物の冊子のスキャン2件を「スキャンを整える」で開き、前と同じに分かれること(2026-12-05 は D ドライブが無く、自動試験の2件を実行できなかった)。

## 不具合

重さ: **重い**=落ちる・データが壊れる・使えない / **軽い**=動くが分かりにくい・文がずれている など

| No | 重さ | 内容 | 状態 |
|---|---|---|---|
| B1 | 重い | 「印刷・PDF保存」で「元の PDF を使用」を選ぶと、新しい Chrome で「Chrome の PDF 表示機能を使えませんでした」と出て印刷できない | 修正済み(0.20.1、段階1の前)。印刷画面が出るかは未確認 |
| B2 | 軽い | ページ役割パネルの説明文(`viewer_037`)に、外した右クリック「ページ役割」の案内が残っている | 修正済み(0.20.2) |
| B3 | 軽い | サイドバー「選択」の説明(`sbSelectTitle`)と初回案内(`wP_bind`)に、外した「役割の指定」が残っている。初回案内の「製本PDF」はボタン名「製本用PDF出力」とずれている | 修正済み(0.20.2)。初回案内の「ページの削除と保存」(`wP_del`)にも同じ問題があったので直した。「製本PDF」はツールバーのボタンの表示名なのでそのまま |
| B4 | 軽い | README の「使い方」の節(6.2・6.5・6.7・6.9・6.12)が現行の画面と合っていない。`helper/README.txt` の設定画面の場所が古い | 修正済み(0.20.2)。6.6・6.11・6.14・8 節も合わせた |
| B5 | 軽い | 製本の保存後の案内に「短辺とじ(短辺で綴じる)」と同じ言葉が重なる | 修正済み(0.20.2)。「印刷画面の両面の設定は「短辺で綴じる」」に |
| B6 | 軽い | 使われていない設定(`bindPreviewSequence`、`pngMode`・`pngLongSide`・`pngScale`・`bindHidePreview`・`printBindVisible`)が残っている。`scanArrange` の "auto"/"ask" の処理は到達しない | 修正済み(0.20.2)。7 個を設定の一覧から外した(旧版からの引き継ぎ処理は残す)。詳細設定の「補正の開始」(選べるのは「手動のみ」だけ)の行と、scan-arranger.js の届かない分岐を削除 |
| B7 | 軽い | 使われていない画面の文(ロケールのキー)が 254 件残っている。`openRoleMenu`/`openRoleMenuAt` は呼び出し元が無い | 修正済み(0.20.2)。B6 で使われなくなった分を含め 273 件を ja・en から削除(2,567 → 2,294 件)。2つの関数と、関係する引数も削除 |
| B8 | 軽い | 収集の編集画面を閉じると PDF.js の警告がコンソールに出る(動作への影響なし) | 修正済み(0.20.2)。原因: 製本ビューア側がページを描いている最中に、PDF.js の30秒ごとの片付けが走ってエラーになる。片付けを包み、このエラーだけ出さないようにした |
| B9 | 軽い | ウィンドウの幅が 900px 以下だと、ツールバーの「テキストを追加」「描画」「元に戻す」「やり直す」が消え、⋮ メニューにも出ない(PDF ツール「PDFに書き込む」と Ctrl+Z では使える) | 未対応(段階2で発見。幅 900px で操作して確認。提案 P5) |
| B10 | 軽い | 詳細設定で印刷ボタンを隠すと、説明「非表示でも、メニューとCtrl+Pから使えます」と違い、⋮ メニューに「印刷・PDF保存」が出ない(Ctrl+P は使える) | 未対応(段階2で発見。設定を変えて操作して確認。提案 P5) |
| B11 | 軽い | 「スキャンを整える」で、最初の確認(「スキャンを確認中(26/72)…」)の最中に選んだ「ページの構成」が、確認が終わると勝手に別の値に戻る。そのまま「この方法で表示」を押すと、選んでいない整え方で表示される | 修正済み(0.21.0)。調べている最中に選び直したら、調べ終わっても上書きしない。72ページの PDF で、実際のマウス操作で確認 |
| B12 | 軽い | 「覚えた整え方」が使われない。整えると PDF ごとに保存され、詳細設定に件数も出て、説明は「次に開いたときも同じにします」。しかし開き直しても縦長・横長とも自動では使われず、「スキャンを整える…」の初期値にもならない | 修正済み(0.21.0。提案 P23 の案A)。覚えた整え方を「スキャンを整える…」の初めの選択に使う(開いただけでは整えない)。整えて開き直し、初めから「右から左・最後の見開き」が選ばれ、4ページのまま(自動では整えない)ことを確認 |
| B13 | 軽い | 「分割・並べ替えをしない」+「余白を除く」が、紙が画像の大半を占めるスキャンで働かない。暗い台の上の見開き(紙が約7割)では「余白を除けるページが見つかりませんでした」と出る。縦長(紙が約8割)では上だけ切って、左右と下の黒いふちが残る | 修正済み(0.21.0)。画像の縁につながった暗い所を背景とみなす方法を足した。紙が約8割・約9割の縦長、黒いふちの見開きで、ふちが切れることを確認 |
| B14 | 軽い | 詳細設定の「記憶した整え方を削除」で消えるのは、PDF ごとの選択(`scanChoices`)だけ。IndexedDB の scanPlans・scanCache(整えた PDF そのもの。上限 1.2GB)・scanAnalysis は残り、画面から消す方法が無い | 修正済み(0.21.0)。削除で scanPlans・scanCache・scanAnalysis も消す。1・1・76件 → 0件、件数の表示もすぐ変わることを確認 |
| B15 | 軽い | 傾きが見つからないのに「傾きを補正する」がオンだと、要約に「元のスキャン 4ページのうち 0ページの傾きを補正します…」と出る | 修正済み(0.21.0)。傾いたページが無いときは余白だけのまとめを出す。画面で確認 |
| B16 | 軽い | 「冊子のページを読む順に並べ替え」を選ぶと「余白を除く」がオフになる。そのあと「見開きを1ページずつに分割」に戻しても、オフのまま(初期値はオン) | 修正済み(0.21.0)。冊子を選ぶ前の「余白を除く」を覚えて戻す。実際のクリックで確認 |
| B17 | 軽い | 暗いふちのある縦長1ページのスキャンを、「見開きを横向きにスキャンしたもの」と判定し、画面の初期値が「見開きを1ページずつに分割」になる(押すと1ページが半分に切られる) | 修正済み(0.21.0)。原因は、縦長の本文を回すと文字の行が綴じ目の線に見えること(線の濃さ 211)。離れた所に同じくらい濃い線がある・本文を横切る線は綴じ目とみなさない。縦長3種で初めの選択が「分割・並べ替えをしない」に、横向きの見開きは引き続き見つかることを確認 |
| B18 | 重い | 「冊子のページを読む順に並べ替え」で、折り目の上に印(黒い四角)がある紙(問題冊子の表紙)だけ、幅の 53.7% の位置で分けてしまう。表紙が細くなり、裏表紙に表紙の左の余白と印が入る(ほかの紙は 50%) | 修正済み(0.20.3。ユーザーの手元の冊子のスキャン2件で再現・確認。下の「B18 の修正」) |
| B19 | 軽い | 同じ冊子のスキャンを「見開きを1ページずつに分割」で整えると、表紙の紙だけ幅の 59% の位置で分ける(ノドの影ではないものを影と判定している) | 修正済み(0.21.0)。原因は、表紙の右上の表を上の端の「綴じ目の影」と判定していたこと。本文を横切る影は採らない。文書全体で真ん中が空いているなら、帯の途切れた紙も真ん中で分ける。本物の2件と印のある試験用の冊子で 50% を確認 |
| B20 | 軽い | 「スキャンを整える」で「この方法で表示」を押すと、コンソールに「Invalid or corrupted PDF file. The PDF file is empty」のエラーが出る(表示の結果は正しい) | 修正済み(0.22.1。2026-12-05 に確認)。原因: PDF.js に渡したデータは Worker に移って空になるのに、その空の入れ物を控えとして保存していた。次の回は空の控えを開こうとしてエラーになり、毎回作り直していた。写しを渡すようにし、保存の版を 11 にして空の控えを使わないようにした |
| B21 | 軽い | PDF を読み込めなかったとき・読み込み中にも、ツールバーに検索ボタンが出る(押しても何も起きない) | 修正済み(0.22.1。段階4で発見) |
| B22 | 重い(公開時) | ファイルのコピーの補助プログラムが、ウェブストア版では使えない/更新のたびに使えなくなる。(1) 補助プログラムの設定ファイル(helper/windows/com.seihon_viewer.clipboard.json など)の allowed_origins が、手元で読み込んだときの拡張機能の ID(miiaicao…)だけ。ウェブストアで公開すると ID が変わるので呼び出せない。(2) Windows の install.bat は、拡張機能のフォルダの中の設定ファイルの場所を登録する。ウェブストアから入れると更新のたびに版の名前のフォルダに変わり、古いフォルダは消えるので、登録が切れる | 未対応(段階4で発見。コードを読んで判断。拡張機能としてしか確かめられない)。直し方の案: 入れ方のスクリプトで、補助プログラムを版によらない場所(Windows は %LOCALAPPDATA%\seihon-viewer-helper など)へ写してから登録する。allowed_origins に、公開して決まった ID を足す(公開前に ID を確かめる必要がある)。mac・linux も同じ作りか確かめる |
| B23 | 軽い | 「スキャンを整える」の傾きの角度に、範囲(-8〜8度)の外の値(例: 20)を入れると、画面には 20 と出たまま、黙って自動の補正になる | 修正済み(0.22.2。段階4で発見)。範囲の端の値に直して見せる。実際に「20」と入力して Tab を押すと「8」になり、全ページが8度回ることを確認 |
| B24 | 重い | PDF ツール「PDFの構造を修復」が、壊れた PDF を直せない(参照表の位置ずれ・欠けなど、試した6種すべてで「この PDF を処理できませんでした」)。「パスワードで保護」も、ビューアでは開ける壊れ気味の PDF で失敗する。原因: 同梱の qpdf 11.0.0(WASM 版)は、壊れた参照表を読み直さない | 修正済み(0.22.2。段階4で発見)。qpdf が失敗したときは PDF.js で作り直してから続け、結果に「作り直しました(○ ページ)」と出す。壊れ方6種のうち5種が直せる(参照表も末尾の情報も無いものと、でたらめな中身は直せない)。しおりは残る。0.22.3(ユーザーの「全部作り直してもいいよ」による): 3段目を足した。① qpdf → ② PDF.js で作り直す → ③ ファイルの中の部品(n g obj)を探し、参照表と末尾の情報を付け直して(本の表紙の情報(Catalog)が無ければページの束やページから作る)、もう一度 PDF.js で作り直す(viewer/pdf-salvage.js)。試験の壊れ方6種(位置ずれ・参照表なし・末尾の情報なし・両方なし・最後が切れた・表紙の情報なし)はすべて5ページそろって直り、しおりも残る(表紙の情報が無いものだけ、しおりは戻らない)。ふつうの PDF は①のまま(作り直さない)。中身がでたらめなものは「処理できませんでした」。あわせて、修復の画面が壊れた PDF をはじいていた問題(B28)を直し、画面から直して保存できることを確認。制限: 部品を圧縮した形(PDF 1.5 以降のオブジェクトストリーム)で持ち、参照表も無い PDF は③でも部品を見つけられない |
| B25 | 軽い | 初回案内の「見本を開く」の PDF(samples/sample-book.pdf)の参照表がずれていた(改行コードが CRLF に変換されていた)。ビューアでは開けるが、パスワードの保護などに失敗する | 修正済み(0.22.2)。改行コードを元に戻し、全42オブジェクトの位置が合うこと・qpdf が警告なしで読むことを確認。GitHub に反映するときは、PDF を改行変換の対象外にする(.gitattributes の `*.pdf binary`) |
| B26 | 軽い | 「範囲を選んでコピー・保存」の最中に「テキストを追加」「描画」を押すと、範囲の選択と書き込みの両方が出たままになる | 修正済み(0.22.2。段階4で発見)。後から始めた方だけを残す。実際のクリックで両方の順を確認 |
| B27 | 重い | PDF ツール「入力フォームを作成」で、欄を1つも置けない(ドラッグしても「中央に追加」を押しても何も起きない)。原因: 欄を置く処理の中の変数 t が、画面の文を取り出す関数 t を隠していた | 修正済み(0.22.2。段階4で発見)。変数の名前を変えた。欄を2つ置き、保存した PDF に入力欄が入ることを確認。同じ形がほかに無いことを全ファイルで調べた |
| B28 | 重い | PDF ツール「PDFの構造を修復」で、壊れて読めない PDF を足すと「内容を読み込めませんでした」とはじかれ、修復を始められない(直すための道具なのに、直したいファイルを受け付けない) | 修正済み(0.22.3)。修復の画面では、足すときにページ数を数えないようにした。参照表も末尾の情報も無い PDF を画面から直して保存できることを確認 |

### 「スキャンを整える」の調査と見直し(0.21.0、2026-12-04)

ユーザーの指示「1. 類似の機能を持つソフトのアルゴリズムの調査 2. 今のプログラムと比べてより汎用性の高いアルゴリズムなどがあれば取り入れる 3. デバッグ」「整えモードは使いたいのでここだけデバッグ&修正を先に」による。

**調査(Sonnet 2体が公式のソースと説明書を読んだ。推測の所は区別した)**

| ソフト | ライセンス | 分ける位置 | 余白・ふち | 傾き | ページ間のそろえ方 |
|---|---|---|---|---|---|
| ScanTailor Advanced | GPL-3.0 | 縦の線を Hough 変換で探し(±7°)、中心から遠い線は捨て、いちばん中心に近い線。無ければ何も無い帯を、左右の中身の量の比で選ぶ。どれも無ければ真ん中 | 局所の二値化 → 縁に接する影を除く → 中身の箱。大きく削りすぎる案は拒む | 行の黒画素数の隣の行との差の二乗和を、粗→細で最大にする。信頼度が低ければ回さない | 出力の大きさは全ページの最大。外れたページは並べて人が直す。自動/手動の状態を持つ |
| unpaper | GPL-2.0 | 見開きの検出は無し(真ん中で分ける型) | 起点から外へ、黒さが平均より急に下がる所を縁とする(背景の色を決め打ちしない) | 辺ごとの角度を平均、ばらつきが大きければ回さない | 無し(型で位置をそろえる) |
| Leptonica | BSD-2 | ― | 画像の縁に接する成分を除いてから、中身の箱 | 差の二乗和、信頼度 3 以上・0.1° 以上のときだけ回す | ― |
| Briss・pdfCropMargins・k2pdfopt | GPL-3.0 | ― | 決まったしきい値、または人が箱を描く | ― | 同じ大きさのページをまとめて1つの箱を当てる・外れ値を除いて共通の大きさ |

- GPL のソフトのコードは、この拡張機能に移せない。考え方だけを、自分の書き方で取り入れた。
- 調べた範囲では、「いちばん多い明るさ=背景」とみなす主なソフトは無かった。

**取り入れたこと(scan-analysis.js・scan-arranger.js・scan-ui.js・options.js・common/db.js)**
1. 綴じ目の線は1本だけ。離れた所に同じくらい濃い線がいくつもあれば綴じ目とみなさない。綴じ目の線や影は本文を横切らない(ScanTailor の「中心から遠い線を捨てる」・線の質の考え方)。→ B17・B19
2. 紙のまわりの暗いふちは、画像の縁から暗い所をたどって背景とみなす(Leptonica・unpaper の考え方)。→ B13。何も無い帯も、紙の範囲の行だけで探す
3. 文書全体でそろえる。真ん中で分かれる紙が多ければ、帯の途切れた紙(折り目の上の印)も真ん中で。冊子の紙が台にずれていれば、紙の真ん中を折り目とする → B18・B19
4. ページが傾いているときは、その分だけ綴じ目の線の傾きを許す(ScanTailor の ±7° の線探し)
5. 「分割・並べ替えをしない」では、回して調べた結果を使わない
6. 画面: 選び直しを上書きしない(B11)、冊子から戻したら「余白を除く」を戻す(B16)、0ページの表示(B15)、覚えた整え方を初めの選択に(B12)、削除で控えも消す(B14)
7. 保存の版 `SCAN_CACHE_SCHEMA` を 10 に(前の解析・整えた表示を使わず、一度だけ調べ直す)

**取り入れなかったこと(公開後の候補)**
- 分ける位置・余白の箱を、プレビューで手で動かせるようにする(ScanTailor・Briss の考え方。判定を誤ったときの逃げ道)
- 傾きの信頼度を「最良 ÷ 平均」で測り、低ければ回さない(今の作りでも試験の傾きは正しく測れていた)
- 局所の二値化(Sauvola・Wolf)と、連結成分による中身の箱(今の作りを大きく変えるため)
- 外れたページを先に並べて見せる画面

**試験の仕組み(作業用フォルダ。プロジェクトには入れていない)**
- `harness.js`: 試験用のブラウザで、PDF を開いて全ページを調べ、7通りの整え方(見開き/+余白/+余白+傾き/冊子/冊子+傾き/余白だけ/傾きだけ)の分ける位置・切り取る範囲・傾きを数値で記録する
- `eval_scan.py`: 正解(折り目の位置・紙の範囲・切ってはいけない中身の範囲・傾き)と比べて合否を出す
- `mkscans4.py`: 本物のスキャンの特徴をまねた試験用の PDF(自作の図形だけ): 折り目の上の印・左右で違う余白・裏写りのある冊子、台にずらして置いた冊子、ふちの細い本、押さえて撮った本、傾いた本、横向きに置いた見開き、縦長の本文(ふち有り・無し)
- 本物のスキャン2件(ユーザーの手元の冊子。D ドライブ)は、コピーせずに試験用のサーバーから読んだ

**結果(18件)**

| | 直す前 | 直した後 |
|---|---|---|
| 合格 | 7件 | 18件 |
| 主な不合格 | 縦長の本文3種を見開きと判定、余白だけ除くでふちが残る(2種)、冊子を見開きで分けると表紙の紙だけ 54〜59%、ずらした冊子の折り目、傾いた本(補正なし)の1枚 | 無し |

- 直す前から合格していた見本(同梱の見開き・冊子・横置き・傾いた縦長・黒いふちの本など)は、分ける位置・切り取る範囲が変わらないことを数値で確認した。変わったのは、黒いふちの見開きで「余白だけ除く」ができるようになった所だけ。
- 実際の画面の操作で確認: B11・B12・B14・B15・B16、数学の PDF の冊子の並べ替え(16ページすべて 50%、表紙・バーコードが欠けない)。
- 未確認: 本物のスキャンは2件だけ(どちらも平らな紙の冊子)。本の見開き・写真で撮ったもの・縦書きの本の本物のスキャンは試せていない。拡張機能として読み込んだときの動き(あなたに確かめてほしいことの13)。

### B18 の修正(0.20.3、2026-12-04)

ユーザーの依頼「スキャンを整える」で表紙の切り方がおかしくなる不具合を直す」による。手元の冊子のスキャン2件(数学 8枚・化学 20枚。D ドライブ)は、プロジェクトにも作業用フォルダにもコピーせず、試験用のサーバーから読むだけにした。

**原因**
- 冊子の紙は、ふつう真ん中で分ける。ただし「真ん中あたりの何も書かれていない縦の帯」がどの紙でも真ん中から外れているときだけ、紙ごとに帯の中で分ける作り(`chooseSplits`)。
- 「外れているか」を、帯の両端の中点の中央値で見ていた。帯は探す範囲(幅の 35〜65%)で途中で切れるうえ、この冊子は左のページと右のページで余白の幅が違う。そのため中点はどの紙も 53.3〜53.7% になり、実際は2〜8枚目のどれも帯が真ん中(50%)を含んでいるのに、「外れている」と判じていた。
- そのうえで、表紙の紙だけは折り目の上の黒い四角2つ(幅の 48.9〜51.7%)で真ん中の帯が途切れていた。そのため四角の右の帯(51.6〜55.7%)の中点、53.7% で分けていた。

**直し方**(scan-analysis.js の `chooseSplits`。この PDF だけの条件は入れていない)
- 「外れているか」を、帯の中点ではなく、帯で分けるときの位置(帯が真ん中を含めば真ん中)の中央値で見るようにした。
- 前に保存された整えた表示(誤った位置で切ったもの)を使わないよう、保存の版(`SCAN_CACHE_SCHEMA`)を 8 → 9 に上げた。前の解析の控えも使われなくなり、一度だけ調べ直す。
- 版を 0.20.3 にし、README に更新履歴を書いた。

| 項目 | 結果 | メモ |
|---|---|---|
| 再現(数学。冊子の並べ替え、余白・傾きはオフ) | 確認OK(不具合を再現) | 直す前は、表紙の紙だけ 53.7%、ほかは 50.0%。表紙 478pt・裏表紙 554pt・ほか 516pt |
| 直したあと(数学。同じ手順を実際のクリックで) | 確認OK | 16ページすべて 50.0% で分け、すべて 516×728pt。表紙は右上の記入欄・右下のバーコードまで欠けない。左の端に見えるのは、折り目をまたいで印刷された四角の右半分だけ |
| 全ページの並び順(数学) | 確認OK | 1 表紙、2 表紙の裏、4〜13 ページ目に印刷のページ番号 1〜10 が順に並び、16 が裏表紙 |
| ほぼ白紙で裏写りだけのページ(数学の2ページ目など) | 確認OK | 真ん中で分かれる |
| 化学(20枚 → 40ページ) | 確認OK | 直す前は表紙の紙だけ 53.7%。直したあとは 40ページすべて 50.0%、すべて 516×728pt。表紙と裏表紙も欠けない |
| 冊子の並べ替え+傾きの補正 | 確認OK | 50.0% のまま。傾いた紙(1枚、約 -0.4°)だけ回す |
| 見開きを1ページずつに分割(数学) | 確認OK(修正の前後で同じ) | 表紙の紙だけ 59% で分ける(B19。別の処理で、今回の修正とは関係ない) |
| 見開きの分割+余白を除く(同梱の見本・テスト用の見開き) | 確認OK | 前のデバッグのときと同じ切り取り範囲 |
| 同梱の冊子の見本(scan-booklet) | 確認OK | すべて 50.0% |
| 分ける位置の決め方の比較(4つのパターンを直接計算) | 確認OK | 「どの紙も折り目が右へずれている」「帯が真ん中を含む」「ほとんどの紙がずれて1枚だけ真ん中」は修正の前後で同じ。変わるのは今回の「表紙だけ印で帯が途切れる」だけ |
| 拡張機能として読み込んだときの動き | 未確認(拡張機能としてしか動かない) | 下の「あなたに確かめてほしいこと」の12 |

### 「スキャンを整える」のデバッグ(0.20.2、2026-12-04)

ユーザーの指示「今始めて」で実施。コードは変えていない。試験用のブラウザで、同梱のスキャン見本(`tools/test-server/samples/scan-*.pdf`)と、テスト用に作った PDF(傾いた縦長・暗い台の上の見開き・右綴じの見開き・ページの多いもの)を使った。見本には隠れた文字(ページ番号)を入れ、整えたあとの順をその文字で確かめた。

| 項目 | 結果 | メモ |
|---|---|---|
| 見開きを1ページずつに分割(左から右) | 確認OK | 4 → 8ページ。順は16〜23。文字(OCR)も残る。題名に `_分割` |
| 見開きの分割(右から左に読む) | 確認OK | 右綴じの見本で 3 → 6ページ、順は1〜6。綴じ方向が右綴じに変わる |
| 「PDF の1ページ目」を「最後のほうの見開き」に | 確認OK | 右から左と合わせて、順が23〜16 |
| ページの順を逆にする / 元に戻す(チップのメニュー) | 確認OK | 見開きの順だけ逆になり、見開きの中の順はそのまま |
| 冊子のページを読む順に並べ替え | 確認OK | 8枚 → 16ページ、順は1〜16。題名に `_並べ替え`。「余白を除く」は自動でオフになり選べない |
| 冊子: 紙が奇数枚 | 確認OK | 「奇数のため並べ替えられません」と出て、表示ボタンが押せない |
| 見開きを横向きにスキャンしたもの | 確認OK | 2 → 4ページ。向きがまっすぐに直る |
| 見開きの分割+余白を除く(暗い台の上の見開き) | 確認OK | 黒いふちとノドの影が切れ、大きさがそろう |
| 余白だけ除く(分割・並べ替えをしない) | 不具合あり | B13。紙が約4割の画像では確認OK |
| 傾きを補正する(傾いた縦長) | 確認OK | 3°・-2°・4° をそのまま見つけて、まっすぐに。題名に `_傾き補正` |
| 整えた PDF を保存…(チップ・保存ボタンのメニュー) | 確認OK | 保存した PDF も8ページで同じ順 |
| 元の PDF を保存(整える前のスキャン) | 確認OK | 元と同じ大きさ(253,407 バイト) |
| 元のスキャンに戻す | 確認OK | 4ページ・元の題名に戻る |
| 文字の PDF で「スキャンを整える…」 | 確認OK | 開ける。「傾いたページは見つかりませんでした」の案内 |
| 調べている最中に選んだ構成が残るか | 不具合あり | B11 |
| 覚えた整え方(開き直したとき) | 不具合あり | B12。縦長・横長とも使われない |
| 開いただけでは案内しない(傾いた縦長も) | 確認OK | 初回案内の「自動で検査や補正はしません」と合っている。段階2で書いた「縦長は開いたときに調べて知らせる」は誤り(コードを読んだだけで書いたもの) |
| 詳細設定「記憶した整え方を削除」 | 確認OK | 確認の文が出て、0件になり、ボタンが押せなくなる(開き直して確認)。整えた PDF などの控えは残る(B14) |
| 削除のあと、件数の表示がその場で変わるか | 未確認(試験用の chrome の代わりが「変わった」の知らせを出さない作りのため) | 本物の Chrome では知らせが出るはず |
| 冊子の「内側の紙から」「内側の面を先に」「上下逆」、傾きの角度の手入力、狭い幅での「スキャンの操作…」、カメラ | 段階4で確認OK(カメラだけ未確認: 試験環境にカメラが無い) | |
| 本物のスキャン(写真・スキャナー)での精度、数百ページの速さ | 未確認(本物のスキャンの PDF が手元に無い) | 下の「あなたに確かめてほしいこと」の11 |

### B2〜B8 の修正の確認(0.20.2、2026-12-04)
| 項目 | 結果 | メモ |
|---|---|---|
| 初回案内の「製本」「ページの削除と保存」の文 | 確認OK | 新しい文で表示。キーの名前のまま出る所なし |
| サイドバー「選択」ボタンの説明 | 確認OK | 「まとめて削除・コピー・収集に追加します」 |
| ⋮ →「ページ役割の一覧」の説明文 | 確認OK | 「○ページ目を追加」の案内。ボタン名「1ページ目を追加」と一致 |
| 製本用PDF出力 → PDFを保存 → 保存後の案内 | 確認OK | 「A4 横 の紙に両面印刷します(印刷画面の両面の設定は「短辺で綴じる」)。」 |
| 詳細設定の画面(スキャンの欄) | 確認OK | 「補正の開始」の行が無い。チェックの変更が保存される |
| 古い設定の引き継ぎ(printBindVisible・bindHidePreview・pngMode) | 確認OK | 新しい設定に引き継がれ、古い項目は残らない(画面上で関数を呼んで確認) |
| 右クリックメニュー(ページの上) | 確認OK | 実際の右クリック。コピー・画像を保存・一部分を選択・収集に追加・削除 |
| スキャン: 横長・縦長のスキャンを開く / 見開きの分割 | 確認OK | 開いたときの動きは前と同じ(案内なし・エラーなし)。「スキャンを整える…」で 4 → 8 ページ |
| PDF.js の片付けのエラー(B8) | 確認OK | ページ3を描いている最中に片付けを走らせると、直す前の処理ではエラー、直した後は出ない |
| PDF ツール一覧・ビューア全体の文 | 確認OK | キーの名前のまま出る所なし |
| 使われているキーがすべて残っているか | 確認OK | 自動照合(t("…")・data-i18n・__MSG_…__・組み立てるキー)。一度 `actionTitle`(拡張機能のアイコンの説明)を誤って消したが、照合で見つけて戻した |
| 拡張機能のアイコンの説明(actionTitle)が実際に出るか | 未確認(拡張機能としてしか動かない) | 下の「あなたに確かめてほしいこと」の10 |

## 段階4(全機能デバッグ。2026-12-04〜)

開始: ユーザーの指示「トークン切れるまで業務を進めて、切れたら 2:31 に自動で業務再開」「権限関係で止まる場合は、権限の許可が不要なものから作業」。2:31 の再開は、デスクトップアプリの予定タスク「製本ビューア 段階4の続き」で行う(新しい会話で始まるので、この節を読んで続きから進める)。

**進め方**
- 調べて見つけた不具合は「不具合」の表に B20 から番号を付けて書く。軽くて、直し方がはっきりしていて、ほかに影響しないものは、バックアップを取ってから直し、実際に操作して確かめる。仕様の判断が要るもの・大きく作り変えるものは、直さずに記録し、「あなたに決めてほしいこと」に書く。
- 版: 直したら 0.22.x の y を上げ、README の更新履歴に書く。コミット・プッシュはしない。
- 試験の道具(プロジェクトの外): `C:\extention\seihon-viewer-devtools\`
  - `vh\serve2.py`: 拡張機能の画面を chrome.* の代わり付きで動かすサーバー(`python serve2.py 8769` → `http://127.0.0.1:8769/viewer/viewer.html?src=...`、`/_t/` は vh フォルダ)
  - `vh\helpers.js`(書き込み・保存の横取り)、`vh\harness.js` と `eval_scan.py`(スキャンを整える機能の自動試験 18件。`scanres\stage3.json` が 0.22.0 の正解の結果)
  - `dserve.py 8771`: ユーザーの D ドライブの冊子のスキャン2件(D:61126184712.pdf・D:61126190139.pdf)を、コピーせずに読ませる。他社の著作物なので、プロジェクトや試験用フォルダにコピーしない
  - `msgs.py`: 画面の文(_locales)を足す・変える道具(もうある名前は上書きしない)
- 拡張機能としてしか動かない所(右クリックメニュー、ダウンロードの横取り、ツールバーのアイコン、実際の保存先・印刷画面、補助プログラム)は「未確認」にして、ユーザーが確かめる手順をまとめる。

**段階4で確かめる項目**(終わったら結果を下の表に書く)
1. 試す条件: 巨大な PDF、壊れた PDF、パスワード付き、画面デザインと明るさ(ライト・ダーク)、狭いウィンドウ、ボタンの連打
2. 0.22.0 で作り変えた所をひととおり(変換の画面、印刷と保存の入口、⋮ メニュー、かんたん設定、PDF ごとの向き、最近開いたファイル、サムネイルの並べ替えと元に戻す、コピーの「自動」)
3. 電子書籍リーダーの「左へ」「右へ」が縦書きの本で正しい向きに動くか
4. スキャン: 冊子の「内側の紙から」「内側の面を先に」「上下逆」、傾きの角度の手入力、狭い幅での「スキャンの操作…」。自動試験 18件の再実行
5. コンソールの「VideoFrame が閉じられずに片付けられた」警告の出どころ
6. 整理: 使われていない `viewer/ui/convert-dialog.js` と `convertdia_*` の文、scan-arranger.js の `detect()`・`detectPortrait()`(消すときは参照が無いことを確かめてから)
7. 補助プログラムの登録場所(ウェブストアから入れて更新したときに使えなくなるか。コードと helper の install スクリプトを読んで判断し、直し方を提案)
8. PDF ツール 30 種のひととおりの動作(段階1では約25種を 0.17.0 の作業時に確認しただけ)

| 項目 | 結果 | メモ |
|---|---|---|
| 6. 整理: 使われていない変換の画面 | 確認OK | `viewer/ui/convert-dialog.js` と、その画面だけが使う文12件を削除(`convertdia_012` は変換の取り消しで使うので残した)。「ほかの形式で保存…」の画面が開くことを確認 |
| 6. 整理: 呼ばれていない自動検査 | 確認OK | scan-arranger.js の `detect()`・`detectPortrait()`(114行)と、それだけが使う定数2つ・文2件を削除。整える画面で見開きの分割・傾き補正ができることを確認 |
| 整える画面で「この方法で表示」を押したとき | 不具合あり(B20)→ 修正済み(0.22.1) | 保存した控えが空だった。0.21.0 を別に動かして、前からの不具合と確認 |
| 3. 電子書籍の「左へ」「右へ」 | 確認OK | 縦書きの本: 「左へ」で進む(4.2%→35%)・「右へ」で戻る。説明も「左へ(次のページ)」。横書きの本: 「右へ」で進む・「左へ」で戻る・→キーで進む |
| 1. 壊れた PDF(途中で切れた・中身がでたらめ) | 確認OK | 「PDF として読み込めませんでした。ファイルが壊れているか…」と出て、再読み込み・ファイルを選ぶボタンが出る。試験の PDF は devtools の `vh\cond` |
| 1. 読み込めなかった画面の検索ボタン | 不具合あり(B21)→ 修正済み(0.22.1) | 読み込めなかったとき・読み込み中にも、0.22.0 で足した検索ボタンが出ていた(押しても何も起きない)。ほかの文書用のボタンと同じ規則で隠した。壊れた PDF で消えることを確認 |
| 1. パスワード付き PDF | 確認OK(入力欄が出る)/未確認(日本語) | 入力欄の文が英語(PDF.js の文。試験環境では PDF.js の日本語の文が読み込まれない)。拡張機能として日本語になるかは「あなたに確かめてほしいこと」の14 |
| 1. 巨大な PDF(600ページ)と連打 | 確認OK | すぐ開き、599ページの文字も出る。ページ移動と表示モードの切り替えを20回すばやく繰り返してもエラー無し |
| 1. 明るさ(ライト)で 0.22.0 の画面 | 確認OK | 変換の画面(種類の見出し・選択肢)、空の画面の「最近開いたファイル」(12件で上限どおり)が読みやすく出る。ダークは段階3の作業中にずっとダークで確認済み |
| 7. 補助プログラムの登録場所 | 不具合あり(B22。コードを読んで判断) | 公開した ID では呼び出せない・更新のたびに登録が切れる。直し方は公開の ID が決まってから(あなたに決めてほしいこと) |
| 4. スキャンの自動試験(2026-12-05 に再実行) | 確認OK(16件)/未確認(本物のスキャン2件) | 実行できた16件は、数値がすべて段階3と同じ(正解のある14件は合格)。本物の2件は、D ドライブが見えず(PC に D: が無い状態)実行できなかった |
| 4. B20 の修正の確認 | 確認OK | 冊子の見本を「この方法で表示」→元に戻す→もう一度、を繰り返してエラー無し。控えは中身あり(約400KB) |
| 4. 冊子の「内側の紙から」「内側の面を先に」「上下逆」 | 確認OK | 同梱の冊子の見本(8面)に各指定をかけ、できた16ページの並びと上下の向きが、計算で出した正解とすべて一致 |
| 4. 傾きの角度の手入力 | 確認OK(範囲内)/不具合あり(B23、範囲外)→ 修正済み(0.22.2) | 2.5 を入れると全ページが2.5度回る |
| 4. 狭い幅(640px)の「スキャンの操作…」 | 確認OK | 整えた表示で ⋮ →「スキャンの操作…」に「元のスキャンに戻す」「整え方を変える…」「整えた PDF を保存…」が出る。「元のスキャンに戻す」で戻ることを確認 |
| 8. 結合・分割・余白の切り取り・サイズ統一・1枚に複数ページ・ページ番号・透かし・プロパティ・しおり・白黒・圧縮・白紙削除・重ね合わせ | 確認OK | 同梱の見本などで実行して保存し、ページ数・用紙の大きさ・文字・見た目を確認。分割は ZIP、1枚に4ページは3ページ |
| 8. 注釈の削除・情報除去・平坦化 | 確認OK | コメント・リンク・入力欄のある試験用 PDF で、指定したものだけ消えること。平坦化は入力欄を描き込む(見た目を持たないメモは対象外) |
| 8. パスワードで保護・解除 | 確認OK | 保護した PDF はパスワードが要る。違うパスワードは「パスワードが違います。」、正しいパスワードで解除 |
| 8. PDFの構造を修復 | 不具合あり(B24)→ 修正済み(0.22.2) | |
| 8. ページ整理・結合以外の編集 | 確認OK | ページ整理で奇数ページを削除して逆順にし、保存した順を確認 |
| 8. 墨消し・手書きサイン・比較 | 確認OK | 実際のドラッグで指定。墨消ししたページの文字は残らず、ほかのページは残る。比較は変えたページ(3ページ目)を見つけて色を付ける |
| 8. 入力フォームを作成 | 不具合あり(B27)→ 修正済み(0.22.2) | |
| 8. 範囲を選んでコピー・保存/収集の編集 | 確認OK(PNG の保存・収集に追加・収集の PDF 保存)/不具合あり(B26)→ 修正済み | 「画像をコピー」などクリップボードを使うものは未確認 |
| 8. 文字認識(OCR) | 確認OK | 英数字の試験ページで、テキストと検索できる PDF の両方。日本語の認識の精度は未確認 |
| 8. 変換 | 確認OK(出力できる)/一部未確認 | PDF → Word・PowerPoint・Excel・画像・EPUB・CBZ・テキスト・Markdown・PDF/A、画像 → PDF。埋め込み画像・添付ファイルは見本に無いので「取り出せるファイルがありません」と出ることを確認。作ったファイルを Office などで開いた見た目、文書 → PDF(印刷画面を使う)は未確認 |
| 8. 注釈を書き込む・フォームに入力 | 確認OK(書き込みの状態になる) | 入力欄の無い PDF では「テキストを追加」になる。書き込みと保存そのものは段階1・3で確認 |
| 8. 要約・翻訳 | 未確認(端末内 AI が試験環境に無く、一覧に出ない) | 一覧は30種 |
| 1. 画面デザイン3種 × ライト・ダーク | 確認OK | ツールバー・⋮ メニュー・PDF ツール一覧・スキャンを整える・製本の画面で、文字のコントラスト比が3未満の箇所が無いことを6通りで測った。見た目の好みは未評価 |
| 1. とても狭い幅(400px) | 確認OK | 隠れたツールバーの操作は ⋮ に出る。スキャン・製本・変換・ページ整理の画面が横にはみ出さない |
| 1. ボタンの連打 | 確認OK | スキャン・製本・印刷・収集・保存を6回ずつ、ツールの実行と保存を8回ずつ押しても、画面は1つだけで、保存は1回 |
| 2. 0.22.0 で作り変えた所(再確認) | 確認OK | 保存のメニューと印刷の画面、⋮ メニュー、かんたん設定(細かい設定にも同じ値)、手動起動のとき効かない項目が灰色、コピーの初期値「自動」、PDF ごとの綴じ方向(ツールバーで変えて開き直す)、最近開いたファイル、サムネイルのドラッグ並べ替えと Ctrl+Z。変換の画面は項目8で確認 |
| 5. 「VideoFrame が閉じられずに片付けられた」警告 | 未確認(再現しなかった) | スキャンの自動試験16件などの間、この警告は出なかった。製本ビューア側で画像を読む所(drawJpeg)は閉じている。コードを読んだかぎりでは、同梱の PDF.js の JPEG の読み込み(VideoFrame を作る)が出どころとして考えられるが、確かめていない。表示や保存への影響は見つかっていない |
| 4. スキャン: 冊子の「内側の紙から」 | 確認OK | 同梱の冊子の見本の紙の順を逆にした PDF で、1〜16 の順になる(試験の PDF は devtools の vh\condooklet-inner.pdf) |
| 4. スキャン: 冊子の「1枚ごとに内側の面を先に」 | 確認OK | 表と裏を入れ替えた PDF で、画面の項目を選んで 1〜16 の順 |
| 4. スキャン: 冊子の「後からスキャンした面が上下逆」 | 確認OK | 裏面を 180° 回した PDF で、1〜16 の順。裏面だったページの文字も上下まっすぐ |
| 4. スキャン: 傾きの角度の手入力 | 確認OK | 1.5 を入れると、3ページとも 1.5° で補正 |
| 4. スキャン: 狭い幅での「スキャンの操作…」 | 確認OK | 幅 380px でツールバーから消え、⋮ に「スキャンの操作…」。押すと戻す・整え方を変える・保存のメニュー。整える画面も幅 380px に収まる |
| 4. スキャンの自動試験(0.22.1 の B20 の直しのあと) | 確認OK(14件)/未確認(2件) | 正解のある16件のうち、試験用に作った14件はすべて合格。ユーザーの本物のスキャン2件(数学・化学の冊子)は、USB メモリ(D ドライブ)を外したため読めず未確認。分ける位置の判定は 0.22.0 から変えていない(B20 は控えの保存だけ)ので結果は変わらないはずだが、USB を挿し直したら devtools の dserve.py と harness.js で確かめる |
| 5. コンソールの「VideoFrame が閉じられずに片付けられた」警告 | 未確認(害は無いと推定) | 画像を読む所は scan-arranger.js の drawJpeg の1か所だけで、読んだ画像は必ず閉じている(finally)。警告はどれも「前のページ表示の分」と出ていて、スキャンを調べている最中にページを移ったときに、途中の画像が片付けられたものと考えられる。ページを移らない操作では一度も出ていない |

**段階4で見つけた不具合**(「不具合」の表): B20・B21・B23〜B27 は修正済み。B22(補助プログラムの登録場所)は未対応。

**段階4で残った未確認**
- 拡張機能としてしか動かない所(右クリックメニュー、ダウンロードの横取り、ツールバーのアイコン、実際の保存先・印刷画面、クリップボード、補助プログラム)
- 端末内 AI(要約・翻訳)、カメラ、本物のスキャン2件(D ドライブが無かった)、作った Office ファイルの見た目、日本語の OCR の精度、VideoFrame の警告の出どころ

**あなたに決めてほしいこと(段階4の後)**
1. B22(補助プログラム)の直し方。公開して拡張機能の ID が決まってから直す案でよいか。

**試験の道具の追加**(2026-12-05): `vh	ooltest.js`(PDF ツールの画面を順に動かして、保存した中身を調べる)。内蔵ブラウザの画面が隠れていると描画の合図(requestAnimationFrame)が止まるので、OCR などを試すときは試験側で代わりを入れる。ポート 8769 で動いていたサーバーは前の会話の作業用フォルダのものだったので、この回は `vh/serve2.py 8772` を使った。

## 段階3の実装(0.22.0 予定、2026-12-04〜)

決まりどおり「削る・まとめる → 配置と設定 → 新しい機能」の順。開始前の全体: `seihon-viewer-backups/seihon-viewer-0.21.0-before-stage3.tar.gz`。

| No | 内容 | 結果 | メモ |
|---|---|---|---|
| TeX | TeX 組版連携を画面から消す(処理は残し `viewer/tex-live.js` の `TEX_ENABLED = false` で止める) | 確認OK | 詳細設定の欄・見出しのリンクが消えた。.tex はテキストとして開いて編集できる |
| P15・P9 | 「ほかの形式で保存…」を PDF ツール「変換」の画面に1つにまとめる | 確認OK | 開いている PDF が入った状態で開く。変換先を「Office/画像/電子書籍/文書・その他」で分けた。初めは何も選ばない(CBZ の初期値をやめた)。画像・EPUB・CBZ は 150〜600dpi・PNG/JPEG・元の JPEG を使うを選べる。綴じ方向は本の向きに合わせる。前回の変換先と選択を覚える。CBZ(元の JPEG 4枚+ComicInfo)と Word を作れた。`ui/convert-dialog.js` は使わなくなった(段階4で消すか決める) |
| P16 | 印刷と保存の入口を分ける | 確認OK | ツールバーの「印刷」は印刷だけの画面。「保存」ボタンはいつもメニュー(PDF を保存/ページを選んで PDF に保存…/ほかの形式で保存…)。Ctrl+S はこれまでどおり。2〜3ページだけの PDF を保存できた |
| P5・P17 | 狭いときの書き込みのボタンと、隠した印刷ボタンを ⋮ に(B9・B10)。ツールバーに「スキャンを整える」ボタン。「Chrome標準で開く」を文字なしに | 確認OK | 幅 785px で ⋮ に「書き込み」の見出しと4つのボタン。⋮ の「描画」で描画モードになる。印刷ボタンを隠すと ⋮ に「印刷…」。スキャンのボタンは PDF を開いていればいつも出て、押すと整える画面 |
| P6 | ⋮ に「ファイルを開く…」「使い方」、ツールバーに検索ボタン | 確認OK | 検索ボタンで検索欄が開く。「使い方」は初回案内の画面を開く |
| P7 | 名前のゆれをそろえる | 確認OK | 「製本PDF」「範囲を選んでコピー・保存…」「PDF ツール」「裏面の向き」「保存ボタン」「印刷」に。製本の画面の折りたたみは「細かい設定」。画面に古い名前が残っていないことを確認。「設定/詳細設定」は P14 で決める。役割の「表紙」は本の用語として正しいので変えない(段階2の「帯の表紙」案は誤り) |
| P13 | 前回の選択の覚え方 | 確認OK | 印刷の画質は覚える。製本の「印刷互換性重視」は覚えない(詳細設定の値が初期値) |
| P21 | 「ボタンを押したときだけ開く」で効かない設定を灰色に | 確認OK | 6項目が押せなくなり、説明が出る。値は消さない |
| P22 | バックアップの範囲 | 確認OK | 詳細設定と一緒に、電子書籍の表示・読んだ位置・スキャンの覚えた整え方・文書の自動更新・変換の前回の選択を書き出し、読み込みで戻る。前の版のファイルも読める。「すべて初期値に戻す」で戻る範囲を画面に書いた |

| P14 | 簡単な設定と細かい設定に分ける | 確認OK | 設定のトップに「かんたん設定」(PDFの開き方・開いたときの表示・綴じ方向・明るさ・続きから開く・製本機能を使う)。下に分類を「細かい設定」として並べる。かんたん設定で変えると細かい設定にも同じ値が出る。画面の名前を「設定」にそろえた(P7 の残り。プライバシーポリシーの文は P2 のため変えていない) |
| (ついで) | 設定をすばやく続けて変えると、前の変更が消える(段階3で見つけた古い不具合) | 確認OK | `saveSettings` を1つずつ順に保存するようにした。3つ続けて変えて全部残ることを確認 |
| P4 | 初回案内に「製本機能を使う」のスイッチ | 確認OK | 押すと設定の値が変わる |
| P8 | コピーの「自動」と補助プログラムの案内 | 確認OK | 複数ページのコピーに「自動」(補助プログラムがあれば PDF としてコピー、なければ保存)を足し、新しく入れた人の初期値に(今の利用者の値は変えない。試験環境の「PDF としてコピー」がそのまま残ることを確認)。補助プログラムが無いと収集の目立つボタンが「PDFを保存…」。設定の案内はお使いの OS の手順だけを出し、今の段階を枠で示し、画面に戻ると確かめ直す。初回案内に状態と「入れ方を見る」 |
| P12 | 綴じ方向と表示モードを PDF ごとに覚える | 確認OK | A を右綴じ・単ページにしても、B は既定(左綴じ・製本表示)で開き、A を開き直すと右綴じ・単ページに戻る。設定の既定は変わらない。スキャンを整えた表示の向きは前と同じ。覚えた向きはバックアップにも入る |
| P19 | 空の画面に「最近開いたファイル」 | 確認OK | Web 上・パソコン内の PDF だけ(最大12件)。名前・場所・日付を出し、押すと開く。「履歴を消す」で消せる。開いたファイルの場所をこのパソコンに覚えるので、プライバシーポリシーに書く必要がある(P2 は指示で手を付けていない) |
| P18 | サイドバーのサムネイルをドラッグして並べ替え(すぐ戻せる) | 確認OK(案A) | PDF.js が持つドラッグの並べ替えを使えるようにし、並べ替えの前の並びを覚えて「元に戻す」・Ctrl+Z・知らせの「元に戻す」で戻せるようにした。同梱の PDF.js に関数を2つ足した(pdf.mjs の PagesMapper.seihonSetOrder、viewer.mjs の PDFThumbnailViewer.seihonSetOrder。どちらも「seihon-viewer patch」の印)。実際のマウス操作で確認: 1枚の移動、続けて2回動かして Ctrl+Z 2回で元の並び(変更ありの印も消える)、保存した PDF の順、描いた書き込みが移動後も同じページに付いて保存される、書き込みと並べ替えは新しい方から戻る、サムネイルを押すだけならページへ移動。制限: 削除の「元に戻す」が出ている間にドラッグすると、その削除は確定する(PDF.js の作り。知らせの文で伝える)。複数ページを選んでまとめて動かすのは未対応(1枚ずつ) |
| 全体 | スキャンの自動試験 18件 | 確認OK | 正解のある16件すべて合格。0.21.0 からの変化なし |

作業中の誤りと直し:
- 新しい画面の文を足すとき、もとからあった名前(main_063・main_064)を上書きし、main_065 を二重にしてしまった(文書の名前を付け直したときの案内などが変わっていた)。バックアップから元の文に戻し、新しい文は別の名前にした。以後は、もうある名前なら止まる道具(作業用フォルダの msgs.py)で足す。全部の文を段階3の前と比べ、変えたのは意図したものだけと確認した。

## 提案(段階2)

作成: 2026-12-04(対象 0.20.2)。提案だけで、コードは変えていない。

調べ方:
- 実際の画面を、幅 1280px と 900px で操作して見た。見たのは、ツールバー、⋮ メニュー、印刷・PDF保存、製本用PDF出力、詳細設定、初回案内。
- 画面の一覧(手順の数・名前のゆれ)と設定の一覧は、Sonnet がコードから作った。私が画面と照らし合わせた。
- 手順の数は、コードから数えたもの(一部を画面で確認)。
- ウェブストアの規約は、公式のページで確認した。

### 見立て

**初めて使う人**
- 「製本ビューア」という名前で入れても、製本の機能は初期値で隠れている。出すには、⋮ →「設定」→「印刷・製本」→「製本機能を使う」と進む必要がある。小冊子の印刷まで、約6クリックで画面を3回移る。
- ビューアの中に、使い方の案内を開く入口が無い。入口は、拡張機能のアイコンの右クリックと、詳細設定の奥だけ。
- 次のものは、ボタンが無くショートカットか右クリックでしか使えない。
  - 検索(Ctrl+F)
  - 別のファイルを開く(Ctrl+O・ドラッグ)
  - コピー(右クリック・Ctrl+Shift+C)
- 空の画面(ホーム)は PDF ツール 30 種の一覧が中心。「ページを削除して保存」「ページを集める」など、毎日の作業の入口は見えない。
- ツールバーのボタンは、ほぼすべて文字の無いアイコン。幅 1180px 以下では、「保存」「製本PDF」「Chrome標準で開く」の文字も消える。

**毎日使う人**
- 次の作業は 2〜6 クリックで済む。
  - 1ページを画像でコピーする: 2
  - 書き込んで保存する: 4
  - ページを削除して保存する: 約6
- 綴じ方向のボタンを押すと、全 PDF の既定が変わる。漫画を右綴じで読んだあとに開いた横書きの資料も、右綴じになる。
- 印刷は毎回「印刷・PDF保存」の画面を1枚はさむ。印刷の画質は、前回の選択を覚えない。製本の画面の選択は、覚えるものと覚えないものが混ざっている。
- 保存の入口が多い。
  - ツールバーの「保存」アイコンと、編集後に出る文字付きの「保存」
  - Ctrl+S
  - ⋮ の「ほかの形式で保存…」
  - 印刷の画面の「PDFを保存…」
  - 収集の「PDFを保存…」
- PDF を Word にしたい人がまず目にする「ほかの形式で保存…」には、Word が無い(画像ZIP・CBZ・EPUB・テキスト。初期値は CBZ)。Word は PDF ツールの「変換」にだけある。
- 収集パネルのいちばん目立つボタンは「PDF としてコピー」。補助プログラムが無いと、押したときの動きはコピーではなく保存になる。

### ウェブストアの規約から見た点

出典は Chrome Web Store の公式ページで、2026-12-04 に確認した。
- 品質の指針: https://developer.chrome.com/docs/webstore/program-policies/quality-guidelines と、その FAQ
- 権限: https://developer.chrome.com/docs/webstore/program-policies/permissions
- 申請画面の「Privacy practices」: https://developer.chrome.com/docs/webstore/cws-dashboard-privacy

**単一の目的**
- 1つの狭い主題に沿っていれば、多くの機能を持ってよい。主題と関係の薄い機能を一緒に入れることは認められない(違反すると掲載から外される)。
- 製本ビューアの主題は、「PDF などの本や文書を、本のように読み、整え、印刷・製本する」と書ける。
- 主題からの外れやすさ(私の判断):

| 機能 | 外れやすさ |
|---|---|
| PDF ツール(変換・OCR・結合など) | 低 |
| ダウンロードされる PDF をビューアで開く | 低 |
| 電子書籍・コミック | 中(「本として読む・印刷する」で説明はできる) |
| 端末内 AI(要約・翻訳) | 中 |
| 文書ビューア(Markdown・AsciiDoc・CSV・SVG・テキスト) | 中〜高 |
| TeX 組版連携(Windows の補助プログラムを使う) | 高 |

**権限**
- 10 個の権限は、どれもコードで使われていた。申請画面で1つずつ理由を書く必要がある。
- 審査で厳しく見られやすいのは、すべてのサイトへのアクセス、webRequest、scripting、webNavigation、downloads、unlimitedStorage。

**プライバシー**
- プライバシーポリシーの公開 URL が要る。`privacy.html` は拡張機能の中にしか無い。
- 文の中に「Google API から受け取った情報…」という、この拡張機能に当てはまらない決まり文句がある(`privacy_009`)。

**名前**
- 画面デザインの「Claude」は他社の名前。提携していると誤解されるおそれがある。
- 英語の拡張機能名 "Book PDF Viewer – Two-Page Spread, Merge & Edit" は、語を詰め込んだ名前に見えるおそれがある。

### 提案の一覧(優先順)

記号:
- 時期: 必須=公開前に必須 / 前=公開前に推奨 / 後=公開後でよい
- 効果・作業量: 大・中・小。作業量の小は約1時間まで、中は半日、大は1日以上

| No | 時期 | 種類 | 提案 | 理由 | 効果 | 作業量 |
|---|---|---|---|---|---|---|
| P1 | 必須 | 削る | 単一の目的に合わせて、ストア版に入れる機能を決める。私の案: TeX 組版連携を外す。文書ビューア(Markdown など)も外すか、別の拡張機能に分ける。電子書籍・コミックは残す | 「関係の薄い機能を一緒に入れている」とされると公開できない | 大 | 中 |
| P2 | 必須 | 追加 | 申請に書く内容を用意する(単一の目的の説明、権限 10 個それぞれの理由、データの扱い、リモートのコードを使わないこと)。プライバシーポリシーを公開の URL に置き、当てはまらない決まり文句(`privacy_009`)を直す | 申請画面で必ず書く。申告と実際の動きがずれると、公開停止になりうる | 大 | 小 |
| P3 | 必須 | 名前 | 画面デザイン「Claude」の名前を変える(例:「フロート」)。中の値はそのままにして、今の利用者の選択は変えない | 他社の名前。提携していると誤解されるおそれ | 中 | 小 |
| P4 | 前 | 追加 | 初回案内に「製本機能を使う」のスイッチを置く(設定の新設 S2) | 製本のために入れた人が、詳細設定の奥を探さずに済む。小冊子の印刷が約6クリック → 約3クリックに | 大 | 小 |
| P5 | 前 | 移動 | 隠れた操作を ⋮ メニューに出す。幅 900px 以下で消える書き込みのボタン(B9)と、印刷ボタンを隠したときの「印刷・PDF保存」(B10) | ノートパソコンで画面を左右に分けると書き込めない。設定の説明と動きが違う | 中 | 小 |
| P6 | 前 | 追加 | ビューアに入口を足す: ⋮ に「使い方」と「ファイルを開く」、ツールバーに検索のボタン | 初めての人が使い方に戻れない。検索と別のファイルを開くことに気づけない | 中 | 小 |
| P7 | 前 | 名前 | 同じ機能の名前をそろえる(下の「名前のゆれ」) | 案内の文と画面の名前が合わないと、探せない | 中 | 小 |
| P8 | 前 | 設定 | コピー(複数ページ)の初期値を「自動」にする(設定の新設 S3)。補助プログラムが無いときは、収集パネルの目立つボタンを「PDFを保存…」にする | 補助プログラムが無い人は、「コピー」を押すと保存になる | 中 | 小 |
| P9 | 前 | 名前 | 「ほかの形式で保存…」の画面に「Word・Excel・PowerPoint は PDF ツールの『変換』で」と案内を出す。初期値の形式を CBZ(コミック)から変える | Word にしたい人が最初に開く画面が行き止まりになっている | 中 | 小 |
| P10 | 前 | 名前 | 英語の拡張機能名を短くする(例: "Seihon – Book PDF Viewer") | 語の詰め込みに見えると、掲載の審査で指摘されうる | 中 | 小 |
| P11 | 前 | 削る | 開発者向けの設定(速度ログ・スキャン処理の表示)を画面から外す | 利用者には意味が分からず、設定が増えるだけ | 小 | 小 |
| P12 | 後 | 設定 | 綴じ方向と表示モードを PDF ごとに覚える(設定の新設 S1) | 毎日使う人ほど、PDF ごとに向きを直す手間が増える | 大 | 中 |
| P13 | 後 | 設定 | 「前回の選択を覚える・覚えない」をそろえる。印刷の画質は覚える。製本の「印刷互換性重視」は覚えない | 今は画面ごとにばらばら。製本は気づかずに画像のまま出し続けるおそれ | 中 | 小 |
| P14 | 後 | 設定 | 詳細設定の行を減らす(下の「設定項目の見直し」で「その場」「固定」にしたもの。48 → 24 行)。「保存・コピー後に空にする」は収集パネルに移す(新設 S4) | 初めての人が迷う。値は消さないので今の利用者は困らない | 中 | 中 |
| P15 | 後 | まとめる | 「ほかの形式で保存…」と PDF ツールの「変換」を1つにする | 同じ変換が2か所にあり、画質の選び方も別々 | 中 | 大 |
| P16 | 後 | 移動 | 印刷と保存の入口を分ける。ツールバーの「印刷・PDF保存」は印刷だけにする。ページ範囲・画像にして PDF を保存するのは「保存」のメニューへ。保存のボタンは1つにする(今はアイコンと、編集後に出る文字付きの2つ) | 保存の入口が多く、どれで保存するか迷う | 中 | 中 |
| P17 | 後 | 移動 | 「Chrome標準で開く」を文字の無いボタンにする。狭いときは書き込みのボタンより先に隠す | あまり使わないボタンが、いちばん目立っている | 小 | 小 |
| P18 | 後 | 追加 | サイドバーのサムネイルをドラッグして、ページを並べ替える | 今は PDF ツールの「ページ整理」を開く必要がある | 中 | 大 |
| P19 | 後 | 追加 | 空の画面(ホーム)に「最近開いたファイル」を出す | 毎日使う人が同じ資料をすぐ開ける | 中 | 中 |
| P20 | 後 | 削る | ⋮ の「最初のページ」「最後のページ」を外す | Home・End キーとページ番号の欄で足りる | 小 | 小 |
| P21 | 後 | 設定 | 「ボタンを押したときだけ開く」にしたとき、効かなくなる行(パソコン内のファイル・ダウンロード対策)を無効の表示にする | 今はオンのまま見えるのに効かない | 小 | 小 |
| P22 | 後 | 設定 | バックアップに、電子書籍リーダーの表示・スキャンの整え方・変換の前回の選択も入れる。「すべて初期値に戻す」で戻る範囲を画面に書く | 別のパソコンへ移したときに一部だけ戻らない | 小 | 中 |
| P23 | 後 | 設定 | スキャンの「覚えた整え方」を使うようにするか、外す(下の注。不具合 B12) | 保存するのに使っておらず、詳細設定の説明と合わない | 小 | 小 |

P23 の注(2026-12-04 のスキャンのデバッグで、実際に操作して書き直した。段階2の時点の「縦長は自動で使う」「縦長は開いたときに知らせる」は誤りだった):
- 縦長も横長も、整えると PDF ごとに整え方を保存する。しかし開き直しても使わず、「スキャンを整える…」の初期値にもならない(B12)。
- 開いたときは、縦長も横長も何も調べず、知らせも出さない。初回案内の文とは合っている。
- 詳細設定の「覚えた整え方」の説明「次に開いたときも同じにします」と合わない。
- 案A(おすすめ): 開いたときは何もしない。覚えた整え方は「スキャンを整える…」の初期値に使う。
- 案B: 覚えるのをやめ、詳細設定の「覚えた整え方」の欄を外す。
- どちらでも、「記憶した整え方を削除」で整えた PDF の控え(scanCache など)も消すようにする(B14)。

### 観点別の整理

#### 追加したほうがいい機能
- 公開前に必須: P2(申請に書く内容・公開のプライバシーポリシー)
- 公開前に推奨: P4(初回案内の製本スイッチ)、P6(使い方・ファイルを開く・検索の入口)、P8(コピーの「自動」)
- 公開後でよい: P12(PDF ごとの向き)、P18(サイドバーで並べ替え)、P19(最近開いたファイル)

#### 場所を移したほうがいい機能
| 機能 | 今の場所 | 移動先 | 理由 | No |
|---|---|---|---|---|
| テキストを追加・描画・元に戻す・やり直す | ツールバー(幅 900px 以下では消える) | 狭いときは ⋮ メニュー | 狭いと使えなくなる | P5 |
| 印刷・PDF保存 | ツールバー(設定で隠すと、どこにも出ない) | 隠したときは ⋮ メニュー | 設定の説明どおりにする | P5 |
| 使い方 | 拡張機能のアイコンの右クリック、詳細設定の「この拡張について」 | ⋮ メニュー | ビューアの中から戻れない | P6 |
| ファイルを開く | Ctrl+O・ドラッグ・アイコンの右クリック | ⋮ メニュー | 文書を開いている間はボタンが無い | P6 |
| 検索 | Ctrl+F のみ | ツールバー(虫眼鏡) | 見える入口が無い | P6 |
| 製本機能のオン・オフ | 詳細設定 →「印刷・製本」 | 初回案内にも置く | 名前のとおりの機能を最初に見つけられる | P4 |
| ページ範囲・画像にして PDF を保存 | 「印刷・PDF保存」の画面 | 「保存」のメニュー | 保存の入口をまとめる | P16 |
| Chrome標準で開く | ツールバーの文字付きボタン | 文字の無いボタン | 使う回数の割に目立ちすぎる | P17 |
| 保存・コピー後に収集を空にする | 詳細設定 | 収集パネル | 使う場所で切り替える | P14 |
| 印刷の画質・製本の初期値・スキャンの初期値など | 詳細設定 | それぞれの作業の画面だけ(前回の選択を覚える) | 作業のたびに選ぶもの | P13・P14 |

#### 分かりにくい名前・説明・アイコン

名前のゆれ(P7 でそろえる)
| 機能 | 今の名前(出る場所) | 案 |
|---|---|---|
| 製本 | 「製本PDF」(ツールバー・初回案内)/「製本用PDF出力」(画面の見出し・⋮・詳細設定)/「製本機能を使う」(スイッチ) | ボタンと見出しを「製本PDF」か「製本用PDF出力」の片方に |
| 設定の画面 | 「詳細設定」(画面の見出し・初回案内)/「設定」(⋮)。製本の画面の折りたたみも「詳細設定」 | 全体は「設定」。製本の画面の折りたたみは「細かい設定」など別の名前に |
| 範囲の選択 | 「範囲を選んでコピー・保存…」(⋮)/「ページの一部分を選択…」(右クリック・収集・PDF ツール) | どちらか1つに |
| 形式の変換 | 「ほかの形式で保存…」(⋮)/「ほかの形式に変換して保存…」(保存のメニュー・画面の見出し)/「変換」(PDF ツール) | P15 でまとめるまでは、前の2つを同じ名前に |
| PDF ツール | 「PDF ツール…」/「PDFツール」/「PDFツール一覧」 | 「PDF ツール」に |
| 両面 | 「両面の綴じ方向」(詳細設定)/「裏面の向き」(製本の画面) | 製本の画面の名前に |
| 表紙 | 役割の「表紙」(帯の表紙)と「カバーの表紙」(本の最初のページ)が別物 | 役割を「帯の表紙」「帯の裏表紙」に |
| 保存 | 「保存」アイコン(中の名前はダウンロード)/編集後の「保存」/案内の文の「ダウンロードボタン」 | 「保存」に(P16 でボタンも1つに) |

そのほか
- ツールバーは文字の無いアイコンがほとんど。説明はマウスを乗せたときだけ出る。初めての人向けには、P6 の「使い方」から各ボタンの意味が分かるようにする。
- 製本の画面の「詳細設定」の中には、専門語(面付け・付属・ノド・分冊・帯)が多い。最初の画面(めくり方・紙・両面印刷)は平易なので、中の専門語にだけ短い説明を足す。
- サムネイルの「✕」(削除)は、マウスを乗せるまで見えず、確認なしで消える。「元に戻す」はすぐ出るので、今のままでよい。

#### 手順が多すぎる操作
| 作業 | 今の手順 | 迷う所 | 直す提案 |
|---|---|---|---|
| Web 上の PDF を小冊子にして印刷 | 約6クリック・画面を3回移る(初回) | 製本が隠れている | P4 → 約3クリック |
| 2つの PDF からページを集めて1つに保存 | 約6クリック+入力2回+ファイルを開く・保存 | 2つ目を開く入口が無い。目立つボタンが「コピー」 | P6・P8 |
| ページを削除して保存 | 約6クリック+保存 | 保存のボタンが2つ | P16 |
| 1ページを画像でコピー | 2クリック | なし | — |
| 見開きのスキャンを分けて保存 | 約5クリック+保存 | 「整える」の名前で探しにくい。主ボタンが「この方法で表示」で、保存は別のボタン | P7(名前)・P16 |
| PDF を Word に変換 | 約6クリック+保存 | 目立つ「ほかの形式で保存…」に Word が無い | P9・P15 |
| 書き込んで保存 | 約4クリック+保存 | 狭いとボタンが消える | P5 |

#### 削る・まとめる機能
- P1: TeX 組版連携と文書ビューア(単一の目的の規約による)。
- P15: 「ほかの形式で保存…」と PDF ツール「変換」をまとめる。
- P11: 速度ログ・スキャン処理の表示を、画面から外す。
- P20: ⋮ の「最初のページ」「最後のページ」を外す。
- 設定の統合: 「パソコン内のPDF」と「パソコン内の本」を1つにする。「画像コピーの形式」は「コピー(複数ページ)」と重なるので外す。

### 設定項目の見直し

#### 基準(どこまで細かくするか)

1. **普段の画面に出す**: 1回の作業中に何度も切り替えるもの、結果がその場で見えるもの。ツールバーやパネルで切り替える。
2. **その場で選ばせる**: 作業のたびに答えが変わるもの(紙・両面・画質・形式など)。その作業の画面で選び、**前回の選択を覚える**。詳細設定には置かない。
3. **詳細の奥にしまう**: 一度決めたらほとんど変えないもの、使う環境で決まるもの(開き方、対象外のサイト、ショートカット、見た目など)。詳細設定に置く。
4. **固定値や自動判定にする**: 次のどれかに当たるもの。
   - 変えたい理由を、利用者が一文で言えない
   - 正解がほぼ1つ
   - ほかの設定と組み合わせないと意味がない
   - 開発者向け
5. **新設**: 今は無いが、上の基準から見て必要なもの。

あわせて次の2つをそろえる。
- 「その場で選ぶもの」は前回の選択を覚える。ただし「うまくいかないときだけ使うもの」は覚えない。
- 詳細設定の1行ごとに「既定のままだと困る人が誰か」を説明できること。

#### 全項目の分類(57 項目)

内訳: 普段 2 / その場 17 / 奥 23 / 固定 15。新設は 4。
分類の記号: 普段=普段の画面に出す / その場=その場で選ばせる / 奥=詳細の奥にしまう / 固定=固定値や自動判定にする

| キー | 画面の名前 | 今の場所 | 分類 | 今の初期値 → 提案 | 理由 |
|---|---|---|---|---|---|
| launchMode | PDFの開き方 | 詳細 | 奥 | 自動 → そのまま | 製品の目的そのもの。「ボタンのときだけ」にすると効かなくなる行を、無効の表示にする(P21) |
| autoExcludeSites | 自動で開かないサイト | 詳細・読み込みエラーの画面 | 奥 | 空 → そのまま | 使う環境で決まる |
| openLocalFiles | パソコン内のPDF | 詳細 | 奥(統合) | オン → そのまま | openLocalEbooks と1つの「パソコン内のファイルも開く」にまとめる |
| openLocalEbooks | パソコン内の本 | 詳細 | 奥(統合) | オン → そのまま | 同上 |
| initialView | 開いたときの表示 | 詳細・ツールバー | 普段 | 製本表示 → そのまま | ツールバーで切り替える。PDF ごとに覚える(S1)。詳細設定の値は初めて開くときの初期値 |
| bindingDirection | 綴じ方向 | 詳細・ツールバー | 普段 | 左綴じ → そのまま | 今はボタンを押すと全 PDF の既定が変わる。PDF ごとに覚える(S1) |
| rotateStep | 回転ボタン | 詳細・回転の右クリック | その場 | 左90° → 右90°(新しく入れた人だけ) | 右クリックでその場で選べる。6択のうち「左270°」と「右90°」は同じ結果。詳細設定の行は外す |
| restorePosition | 続きから開く | 詳細 | 奥 | オン → そのまま | |
| uiTheme | 画面デザイン | 詳細 | 奥 | レッド → そのまま | 「Claude」の名前を変える(P3) |
| theme | 明るさ | 詳細 | 奥 | システム → そのまま | |
| printQuality | 印刷の画質 | 詳細・印刷の画面 | その場 | 元のPDF → そのまま | 印刷の画面で毎回選べるのに、前回の選択を覚えない。覚えるようにして、詳細設定の行は外す |
| printButtonVisible | 印刷ボタンを表示 | 詳細 | 奥 | オン → そのまま | 隠したときは ⋮ に出す(B10・P5) |
| guardEnabled | ダウンロードを指示するサイトのPDFも開く | 詳細 | 奥 | オン → そのまま | 初回案内に一言説明を足す(サイトが保存させる PDF も開く理由が分かるように) |
| guardExcludeSites | 対象外のサイト | 詳細 | 奥 | 空 → そのまま | |
| guardOriginalFile | ダウンロードしたファイル | 詳細 | 奥 | 残す → そのまま | 安全側の初期値 |
| aiCopySingle | コピー(1ページ) | 詳細 | 奥 | 画像をクリップボードへ → そのまま | |
| aiCopyMulti | コピー(複数ページ) | 詳細 | 奥 | PDFとしてコピー → 「自動」(S3) | 補助プログラムが無いと、コピーではなく保存になる。名前と動きがずれる |
| copyImagesAs | 画像コピーの形式 | 詳細 | 固定 | ページごとの画像 → そのまま | aiCopyMulti の「画像をZIPで保存」と重なる。行は外す |
| imageQuality | 画像の画質 | 詳細 | 奥 | 元データ優先 → そのまま | |
| imageDpi | 指定dpi | 詳細 | 奥 | 300 → そのまま | 「指定する」のときだけ(今も無効の表示) |
| aiCopyShortcut | ショートカット | 詳細 | 奥 | Ctrl+Shift+C → そのまま | |
| collectClearAfterExport | 保存・コピー後に空にする | 詳細 | その場 | オフ → そのまま | 収集パネルに置いて覚える(S4) |
| collectLimitMB | 保存の上限 | 詳細 | 固定 | 1024MB → 自動(空き容量から決める) | MB の数値を初めての人は決められない。超えたときの確認は残す |
| bindingEnabled | 製本機能を使う | 詳細 | 奥 | オフ → 初回案内で選ぶ(S2) | 名前が「製本ビューア」なのに製本が見えない |
| bindImpose | 面付け | 詳細・製本の画面 | その場 | オン → そのまま | 製本の画面で選び、覚える。詳細設定の行は外す |
| bindPaper | 用紙 | 詳細・製本の画面 | その場 | 自動 → そのまま | 同上 |
| bindDuplex | 両面の綴じ方向 | 詳細・製本の画面 | その場 | 短辺 → そのまま | 同上。名前を製本の画面の「裏面の向き」にそろえる |
| bindBlankPosition | 白紙を入れる位置 | 詳細・製本の画面(ドラッグ) | 固定 | 裏表紙の前 → そのまま | プレビューで動かせる。詳細設定の行は外す |
| bindSizeRef | ページの大きさの基準 | 詳細・製本の画面 | 固定 | 最も多い大きさ → そのまま | ほぼこれで決まる。例外は製本の画面で選ぶ |
| bindRoleItems | 役割の項目 | 詳細・製本の画面 | 奥 | 8項目 → そのまま | 帯・折り返しを使う人向け。製本の画面からも編集できる |
| bindObiOutput | 付属の出力 | 詳細・製本の画面 | その場 | 別のPDF → そのまま | 製本の画面で選び、覚える |
| bindUseObiFront・bindUseObiBack・bindUseObi・bindUseFlapFront・bindUseFlapBack・bindUseBookmark(6 項目) | 付属の使い道 | 詳細・製本の画面 | 固定 | 付属として出力 → そのまま | 6個とも同じ4択で、使う人はほぼいない。製本の画面でその回だけ選べれば足りる |
| bindNameSuffix | 本体のファイル名の語 | 詳細・製本の画面 | 奥 | _製本 → そのまま | 製本の画面での変更も覚える |
| bindObiSuffix | 付属のファイル名の語 | 詳細・製本の画面 | 奥 | _付属 → そのまま | 同上 |
| bindPrintQuality | 出力品質 | 製本の画面のみ | その場 | 通常 → そのまま(覚えない) | 「うまく印刷できないときだけ」の選択。今は覚えるので、気づかずに画像のまま出し続けるおそれ(P13) |
| bindRasterDpi | 画像化のdpi | 製本の画面のみ | その場 | 300 → そのまま | |
| bindRasterTone | 文字の濃さ | 製本の画面のみ | その場 | 標準 → そのまま | |
| bindPreviewSheets | 配置のプレビュー | 詳細・製本の画面 | その場 | オン → そのまま | 詳細設定の行は外す |
| bindManualDuplex | プリンターの両面印刷 | 製本の画面のみ | その場 | できる → そのまま | 今のままでよい |
| bindReverseBacks | 裏面を逆の順で | 製本の画面のみ | その場 | オフ → そのまま | |
| bindSignatureSheets | 分冊 | 製本の画面のみ | その場 | 0 → そのまま | |
| bindFoldMarks | 折る位置の目印 | 製本の画面のみ | その場 | オフ → そのまま | |
| bindGutterMm | 折り目側の余白 | 製本の画面のみ | その場 | 0 → そのまま | |
| bindFit | 紙への収め方 | 製本の画面のみ | その場 | 収める → そのまま | |
| scanTrim | 余白を除く(既定) | 詳細・整える画面 | 固定 | オン → そのまま | 整える画面で選び、PDF ごとに覚える。詳細設定の行は外す |
| scanDirection | 本を読む向き | 詳細・整える画面 | 固定 | 綴じ方向に合わせる → そのまま | 同上 |
| scanFirstPage | PDFの1ページ目 | 詳細・整える画面 | 固定 | 最初の見開き → そのまま | 同上 |
| scanDeskew | 傾き(既定) | 詳細・整える画面 | 奥 | 入れる → そのまま | 「初期値」と「開いたときに傾きを調べて知らせる」の2役になっている。名前を「傾いたスキャンを開いたら知らせる」に変える |
| scanDebugShow | スキャン処理の表示 | 上級者向け | 固定 | オフ → そのまま | 開発者向け。画面から外す(P11) |
| comicDirection | コミックの読む向き | 詳細 | 奥 | 本の情報に従う(無ければ右綴じ) → そのまま | 日本の漫画が主。英語の画面では「無ければ左綴じ」も考える |
| comicSplitSpreads | 見開きの画像を分ける | 詳細 | 奥 | オン → そのまま | |
| perfLog | 速度ログ | 上級者向け | 固定 | オフ → そのまま | 開発者向け。画面から外す(P11) |

#### 新設
| No | 内容 | 理由 | 提案 |
|---|---|---|---|
| S1 | 綴じ方向と表示モードを PDF ごとに覚える(詳細設定の値は、初めて開くときの初期値) | 漫画を右綴じにすると、次に開いた横書きの資料も右綴じになる | P12 |
| S2 | 初回案内に「製本機能を使う」のスイッチ | 製本のために入れた人が、最初に詳細設定を探さずに済む | P4 |
| S3 | コピー(複数ページ)に「自動」を足す(補助プログラムがあればファイルとしてコピー、無ければ保存して場所をコピー) | 初期値の動きと名前を一致させる | P8 |
| S4 | 収集パネルに「保存・コピーしたら空にする」のチェック | 毎日使う人がその場で切り替えられる | P14 |

#### 提案どおりにした場合の数の変化
- 詳細設定の行: 48 → 24。
  - 外す: rotateStep・printQuality・copyImagesAs・collectLimitMB・collectClearAfterExport・bindImpose・bindPaper・bindDuplex・bindBlankPosition・bindSizeRef・bindObiOutput・bindUse* 6個・bindPreviewSheets・scanTrim・scanDirection・scanFirstPage・scanDebugShow・perfLog
  - 統合: openLocalFiles と openLocalEbooks
- 値は消さない。画面から外すだけなので、今の利用者の設定はそのまま読める。
- 初期値を変えるのは rotateStep・aiCopyMulti・collectLimitMB・bindingEnabled の4つ。新しく入れた人にだけ効くようにする(保存済みの値は変えない)。

### あなたに決めてほしいこと(段階3の前に)
1. 段階3で実装する提案の番号。私のおすすめは、公開前の P1〜P11。
2. P1: 文書ビューアと TeX 組版連携を「外す」「別の拡張機能に分ける」「残す(単一の目的を広く書く)」のどれにするか。
3. P4: 製本機能を「初回案内で選ぶ(おすすめ)」か「初期値をオンにする」か。
4. P3・P10: 新しい名前(画面デザイン「Claude」の代わり、英語の拡張機能名)。
5. P23: (0.21.0 で案A「『スキャンを整える…』の初めの選択に使う」にした。覚えるのをやめたい場合は指示を)

## 決定事項

- 2026-12-04: 作業記録はこのファイルに残す。公開用パッケージには含めない。
- 2026-12-04: 段階1では重い不具合は B1(段階1の前に修正済み)のみ。軽いもの(B2〜B8)は直さず記録した。
- 2026-12-04: 段階1の報告のあと「直して」との指示で、B2〜B8 をすべて修正した(0.20.2)。
- 2026-12-04: 「段階2に進めて」との指示で段階2を行った。提案だけで、コードは変えていない。見つけた B9・B10 は記録だけ。段階3はまだ始めていない(実装する提案の番号の指示を待つ)。
- 2026-12-04: 段階2の報告のあと「スキャンを整えるのデバッグはやりましたか?」→「今始めて」との指示で、スキャンを整える機能だけを先にデバッグした。コードは変えていない。見つけた B11〜B17 は記録だけ(直すかはユーザーの指示を待つ)。
- 2026-12-04: ユーザーの依頼で、冊子の並べ替えで表紙が細く切れる不具合(B18)を直した(0.20.3)。直したのは scan-analysis.js の分ける位置の判定1か所と、保存の版の数だけ。B11〜B17・B19 はまだ直していない。
- 2026-12-04: 「アルゴリズム自体に問題はないの?」との問いのあと、「1. 類似ソフトの調査 2. 汎用性の高いものを取り入れる 3. デバッグ」「整えモードだけ先に」との指示で、スキャンを整える機能を見直した(0.21.0)。B11〜B17・B19 を直した。B12 は提案 P23 の案A(初めの選択に使う)にした。段階3のほかの提案はまだ始めていない。

- 2026-12-04: 提案への回答(段階3の準備。実装はまだ)。
  - P1: 公開時は「製本ビューア」の名前をやめ、PDF・Markdown・HTML など人が読むファイルを拡張機能1つで気軽に閲覧・編集できるもの(気軽かつ上級者向け)を目指す。Office 系は除く。→ 単一の目的の書き方を見直す
  - 採用: P4、P5(+ツールバーに「スキャンを整える」のボタン)、P6、P7(名前のゆれは全部直す)、P8(+補助プログラムを入れるまでの案内)、P9、P12、P17、P18(+誤操作をすぐ戻せる)、P19
  - あとで: P10(P1 の後)、P11(最後に)。却下: P20
  - 説明を求められた: P13・P14・P15・P16・P21・P22・P23
  - 追加の回答: P13・P15・P16・P21・P22 を採用。P14 は「初心者用の簡単な設定」と「細かい設定」を分ける形で採用。P23 は今のまま(初めの選択に使う)
  - P2・P3: 「何もしないで」との指示。今は手を付けない(公開前に必須であることは変わらない)
  - TeX 組版連携: 画面からは消す(表面上の廃止)。プログラムは残すが、使えないようにする。理由: ユーザーが使ってみたら不具合で表示されずエラーだった
- 2026-12-05: B24 は「全部作り直してもいいよ」との指示で、修復に3段目(部品から参照表を付け直す)を足した(0.22.3)。
- 2026-12-04: P18 は「案Aで進めて」との指示で、同梱の PDF.js に関数を足す方法で作った。
- 2026-12-04: 「stage3開始!」の指示で段階3を始めた。順は TeX を消す → P15・P9 → P16 → P5・P17 → P6 → P7 → P13・P21・P22 → P14 → P4・P8 → P12 → P18・P19。

- 2026-12-05: 予定タスクで段階4の続きを行い、全項目を確かめた。軽くて直し方がはっきりしているもの(B23・B25・B26)と、機能が使えなくなっていて直し方が1か所に収まるもの(B24 修復、B27 フォーム作成)を直した(0.22.2)。コミット・プッシュはしていない。直す前の全体は `seihon-viewer-backups/seihon-viewer-0.22.1-before-stage4-resume.tar.gz`。

## 未対応・あとで

- PDF.js を新しい版にするときは、pdf.mjs と viewer.mjs の「seihon-viewer patch」(seihonSetOrder)を入れ直す(P18 の並べ替えの「元に戻す」に使う)。
- P18: 複数ページを選んでまとめてドラッグで動かす(今は1枚ずつ)。削除の「元に戻す」が出ている間のドラッグで、その削除が確定する。
- 補助プログラム(B22): 公開の ID が決まったら、allowed_origins と入れ方のスクリプトを直す。
- プライバシーポリシー(P2): 最近開いたファイル・PDF ごとの向き・整えた PDF の控えなど、端末内に覚えるものが増えた。P2 で書く。
- スキャン: 分ける位置・余白を手で動かせる画面、傾きの信頼度など、0.21.0 で取り入れなかった案(「スキャンを整える」の調査と見直しの節)。
- スキャン: 本物のスキャンでの精度(手元の冊子2件のほか)と、カメラで撮って足すのは未確認。「VideoFrame が閉じられずに片付けられた」警告は段階4で再現せず、出どころは未確認。
- README の 12.x「動作確認の手順」など過去の版の試験手順に、古い画面の名前が残っている(履歴として残した)。
- `tools/i18n-aliases.json`(開発用。パッケージには不要)に、削除したキーへの対応が残っている。
- 「ほかの形式で保存…」(ビューア)と PDF ツール「変換」が同じ機能を別々に持っている → 提案 P9・P15。
- PDF ツール一覧の「全 N 種類」が、端末内 AI の有無で変わる。
- RELEASE_PLAN.md をパッケージから外す仕組み: GitHub の `dev/make_dist.py` の除外に `RELEASE_PLAN.md` を足す(GitHub に反映するとき対応)。
- PDF ツール「修復」: 末尾の情報(trailer)も参照表も無いファイルは直せない。作り直したときは、しおり以外の一部の情報が失われる可能性がある(何が失われるかは調べていない)。

- GitHub に反映するとき: `.gitattributes` に `*.pdf binary` を足す(B25。改行コードの変換で見本が壊れないように)。