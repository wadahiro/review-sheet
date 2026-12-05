import type { QualifyingMethod } from "../types.js";
// i18n message definitions for browser-side UI

export type Lang = "ja" | "en";

type Messages = {
  // WHICH language this table is. Carried on the messages rather than threaded
  // as a prop of its own: `t` already reaches every component that renders
  // text, and the few places that need the language itself (resolving a
  // product's own words through `pickLang`) are exactly those places.
  lang: Lang;
  // Default title
  defaultTitle: string;
  // Overview tab
  overview: string;
  generatedAt: string;
  changelog: string;
  changelogVersion: string;
  changelogDate: string;
  changelogAuthor: string;
  changelogDescription: string;
  sheetList: string;
  // Table headers
  paramName: string;
  defaultValue: string;
  // The word that keeps `prefill` from being read as a default. It names the
  // SCREEN, because that is the whole content of the claim: the product's form
  // offers this, and what the product applies when the key is absent is a
  // different question nobody here has answered.
  formShows: string;
  usesDefault: string;
  notInThisFile: string;
  scopeSharedHint: string;
  scopeThisEnv: (env: string) => string;
  scopeAllEnvs: string;
  setValue: string;
  descriptionHeader: string;
  remarksHeader: string;
  instanceHeader: string;
  // View toggle (Pattern B table orientation)
  viewToggleLabel: string;
  viewNormal: string;
  viewNormalTip: string;
  viewTranspose: string;
  viewTransposeTip: string;
  freezeColumnTip: string;
  unfreezeColumnTip: string;
  navOutline: string;
  // The chapter tree beside a document set (nav: book).
  // The legend that says which environment of one component answers which of
  // another — see Sheet.compare_instances.
  comparedWith: string;
  navFilter: string;
  navHere: string;
  navCollapse: string;
  navExpand: string;
  navNoMatch: string;
  navOutlineTip: string;
  // A folder of markdown, dropped on the page. The banner is what stops the
  // document from silently showing something other than what it was built
  // from — see app.ts's drop handler.
  saveSingle: string;
  saveSingleTip: string;
  pickFolder: string;
  pickFolderTip: string;
  dropNoSheets: string;
  // What the browser said when it refused to read the dropped folder.
  dropFailed: (reason: string) => string;
  droppedFolder: (sheets: number) => string;
  // NAMES THE SCOPE, NEVER THE FIELDS. The search index is the key, the
  // value(s), the default, the description, the remarks, every `extra`, the
  // sheet's names, the category path, and every line of a document sheet's
  // markdown down to its table cells and fenced blocks. A label listing three
  // of those is a list that goes stale the next time one is added — and had:
  // it said "headings, parameters, comments" while matching all of the above.
  navSearchTip: string;
  navSearchPlaceholder: string;
  navNoResults: string;
  // Versions & diff
  versionLabel: string;
  compareVersions: string;
  exitCompare: string;
  diffChangedOnly: string;
  // `unchanged` is the sentence an upgrade sign-off is actually made of ("3
  // moved, 1013 did not"), and `docOnly` is the share of `changed` that is
  // nothing but reworded prose — across two product versions that is most of
  // it, so leaving it folded in makes the headline read as a system that moved.
  diffSummary: (changed: number, docOnly: number, added: number, removed: number, unchanged: number) => string;
  diffFrom: string;
  diffTo: string;
  // Field labels (review modal)
  fieldKey: string;
  fieldValue: string;
  fieldDefault: string;
  fieldDescription: string;
  fieldRemarks: string;
  fieldComment: string;
  // Review modal
  valueLabelHint: string;
  commentLabel: string;
  commentPlaceholder: string;
  shortcutSave: string;
  shortcutClose: string;
  // Artifact preview panel (the file a row lives in, beside the sheet).
  //
  // `artifactTitle` was meant to stay neutral across all three kinds a panel
  // shows — a rendered artifact, a committed config file, an authored source —
  // and the word chosen for it does not: a PREVIEW is what a file will be once
  // it is deployed, and a Terraform module's `.tf` is never deployed at all. It
  // is the code the value was written in, which the plan was derived FROM. So
  // the word follows `ArtifactPreview.nature`, on the row's button and on the
  // panel alike; a row routes to exactly one document, so its kind is known
  // wherever the word is printed.
  artifactOpen: string;
  artifactTitle: string;
  // …and for a document nothing deploys. Not "preview": there is nothing to
  // preview, the file IS the subject.
  artifactTitleSource: string;
  // The heading on a row's file sub-line. Shown only where one group holds
  // rows from more than one file (`layout: categories`), so a reader can see
  // the mixture instead of reading two files' settings as one file's.
  rowFile: string;
  // What a row whose value is PRESENCE shows in the value cell when the product
  // has no word of its own for it. Neutral on purpose: a dictionary must never
  // have to invent wording, and this tool's spelling of presence (`true`) is an
  // internal a reviewer has no reason to meet.
  present: string;
  presentWhen: string;
  artifactRenderedFrom: string;
  artifactSourceFile: string;
  // `{host}` / `{at}` — where an OBSERVED document was read and when. Not
  // "rendered from": nothing rendered it, a host had it.
  artifactCollectedFrom: string;
  // …and for a document that belongs to no host, where naming a machine would
  // be a provenance claim nobody made.
  artifactCollectedAt: string;
  // What clicking an embedded image does. Only ever read by a screen reader —
  // the picture itself is the affordance for everyone else.
  imageZoom: string;
  // …and, on an observed document, how many verdicts were decided on a line.
  artifactCitedBy: string;
  artifactPickCiter: string;
  artifactDockRight: string;
  artifactDockBelow: string;
  artifactKindAbsent: string;
  artifactKindUnrendered: string;
  artifactKindDeployTime: string;
  artifactUnrendered: string;
  artifactJumpRow: string;
  save: string;
  update: string;
  delete: string;
  // Review actions
  validationEmpty: string;
  confirmDelete: string;
  // Toolbar
  filterMenu: string;
  filterMenuCount: (n: number) => string;
  reviewMenu: (n: number) => string;
  showCommentsToggle: string;
  importReviewMenu: string;
  clearAllMenu: string;
  showComments: string;
  showCommentedOnly: string;
  exportReview: string;
  aiPromptCopy: string;
  // Alerts
  unsupportedSchema: string;
  noNewReviews: string;
  importedReviews: (count: number) => string;
  jsonParseError: string;
  noPendingReviews: string;
  aiPromptCopied: string;
  aiPromptTitle: string;
  aiPromptHint: string;
  aiPromptHintEdits: string;
  confirmClearAll: (count: number) => string;
  // Tooltips
  copyTooltip: string;
  reviewTooltip: string;
  cellActions: string;
  suggest: string;
  suggestEdit: string;
  envManage: string;
  envAdd: string;
  envName: string;
  envRemove: string;
  envRename: string;
  envRemoveUnusedConfirm: (name: string) => string;
  envInUse: string;
  envSheetManage: string;
  envRemoveFromSheetConfirm: (name: string) => string;
  envNoneDefined: string;
  rowDeletedTip: string;
  originAdded: string;
  originAddedTip: string;
  comment: string;
  copyLabel: string;
  commentOnCategory: string;
  commentOnSheet: string;
  // Inline comments
  memo: string;
  // Out of scope
  outOfScope: string;
  outOfScopeOwner: string;
  hideOutOfScope: string;
  columnsShown: string;
  pivotAbsent: string;
  compareComponents: string;
  showDefaults: (n: number) => string;
  // Origin (viewer-only marker in the key cell). A `default` row says "not set
  // here" — deliberately not "default", which would collide with the sheet's
  // own デフォルト値/Default column and states the consequence rather than the
  // reviewable fact. Every other origin renders no marker: `embedded` carried
  // the name of the file its literal sits in until the row's own preview link
  // started opening that same file (see `originTag`), and overlay/common never
  // had one.
  originDefault: string;
  originDefaultTip: string;
  // …and what that default itself rests on, appended to the tip above for a
  // default nobody verified on a running product. On the TAG's tooltip because
  // the tag is where the claim is made ("the value in effect is the product's
  // default"): the qualification belongs with the claim, not in a column of its
  // own that every row would carry. Nothing is appended for a measured or
  // shipped default, nor for one whose basis the dictionary never stated — see
  // judge.ts for why the unstated case is counted once instead.
  // One tail per way a default can fall short of having been OBSERVED, plus
  // the case nobody stated — keyed off QualifyingMethod so a method added to
  // the enum fails to COMPILE here rather than quietly rendering no
  // qualification, which is the direction that goes wrong silently.
  originDefaultBasis: Record<QualifyingMethod, string>;
  // One control of the product's UI whose value is a tuple over several rows.
  // `compositeUnmatched` is what a combination the product's own screen cannot
  // produce reads as — never the nearest choice, which would be the sheet
  // naming a screen that does not exist.
  compositeUnmatched: string;
  // Which rows the control writes, BY NAME. An earlier version said "one
  // control of the product's screen, spelled by the 3 rows below" — true of
  // every control on every sheet, so furniture after one reading. Naming the
  // keys says the one thing indentation cannot: WHICH rows, and that they are
  // the ones directly beneath.
  compositeWrites: (keys: string[]) => string;
  // `asInstalled` is the default column's heading on a sheet that has a
  // baseline (ansible recipe's `baseline:`). ONE column, not two: the vendor's
  // shipped file and the product's documented default are two SOURCES for a
  // single question the reader has — "what does a freshly installed host do
  // here?" — and a column each put the tool's own plumbing on screen instead of
  // the answer. The shipped value wins, because it is what the host has.
  //
  // `originBaselineDisabled` is the value cell's own text for an `origin:
  // "baseline"` row: nothing is in effect at all, a different fact from
  // `originDefault` ("not set here, the product default applies"), so it gets
  // its own word. That row's as-installed cell shows what the VENDOR had, and
  // deliberately not what applies instead — the container may have been removed
  // along with the directive, and answering that needs the product's own merge
  // semantics, which this tool does not model.
  asInstalled: string;
  originBaselineDisabled: string;
  sheetSourceLabel: string;
  applyToFiles: string;
  applyPreviewTitle: string;
  applyWriteN: (n: number) => string;
  wroteFiles: (n: number) => string;
  applyError: string;
  applyEmpty: string;
  statusApplied: string;
  statusSkipped: string;
  statusHeld: string;
  statusOutOfScope: string;
  applyLoading: string;
  applyNoFile: string;
  applyHeldPromptCopy: string;
  applyHeldTitle: string;
  applyHeldHint: string;
  // Shown for a value held because its source is a generated build artifact
  // (never edited directly) — replaces the raw held reason in the apply
  // preview, and doubles as the disabled-affordance tooltip.
  applySkippedGenerated: string;
  themeToggle: string;
  // Collapsed-by-default materialize categories (a category where every row,
  // recursively, sits at the product default — see app.ts's
  // categoryDefaultSummary). The count is shown whether the category is open
  // or closed, so the ledger never looks smaller than it is.
  searchScopeAll: string;
  searchScopeSet: string;
  searchScopeHint: string;
};

const ja: Messages = {
  lang: "ja",
  defaultTitle: "パラメータシート",
  overview: "概要",
  generatedAt: "作成日時",
  changelog: "改版履歴",
  changelogVersion: "版数",
  changelogDate: "日付",
  changelogAuthor: "変更者",
  changelogDescription: "変更内容",
  sheetList: "シート一覧",
  paramName: "設定項目",
  defaultValue: "デフォルト値",
  formShows: "画面の初期値",
  usesDefault: "デフォルト値を利用",
  notInThisFile: "この環境のファイルにはない",
  scopeSharedHint: "この値は全環境で 1 箇所に定義されています。指摘の範囲を選んでください。",
  scopeThisEnv: (env) => `${env} のみ（この環境にオーバーライドを追加）`,
  scopeAllEnvs: "全環境（共有値そのものを変更）",
  setValue: "設定値",
  descriptionHeader: "説明",
  remarksHeader: "備考",
  instanceHeader: "インスタンス",
  viewToggleLabel: "比較ビューの向き",
  viewNormal: "通常",
  viewNormalTip: "通常表示（行=項目 / 列=インスタンス）",
  viewTranspose: "転置",
  viewTransposeTip: "転置表示（行=インスタンス / 列=項目）",
  freezeColumnTip: "この列まで固定する",
  unfreezeColumnTip: "この列の固定を解除",
  navOutline: "目次",
  comparedWith: "比較",
  navFilter: "文書を絞り込む…",
  navHere: "現在位置へ",
  navCollapse: "閉じる",
  navExpand: "開く",
  navNoMatch: "該当する文書がありません",
  navOutlineTip: "目次を表示/非表示",
  // THE RECIPIENT'S WORDS, not the build's.
  //
  // These are read by somebody who was handed a folder, and what they need is
  // which folder and when to choose it again. Which command wrote it is this
  // project's bookkeeping and answers nothing they came for — and the folder
  // was named `sheet` here long after the set moved under `docs`, which is the
  // shape a string nobody reads takes.
  //
  // DRAGGING IS NOT OFFERED. The delivery is opened as a local file, and a
  // page opened that way has its drops refused by the browser; the folder
  // picker is the way in and the README says so. Advertising a second way that
  // does not work is worse than having one.
  pickFolder: "フォルダを開く",
  pickFolderTip: "`.md` の入った `docs` フォルダを選びます。`.md` を修正するたびに選び直してください",
  saveSingle: "1ファイルで保存",
  saveSingleTip: "いま表示している内容を1枚のHTMLに書き出します。このページと同じ名前で保存されるので、置き換えられます。フォルダを選ばずに読めますが、保存した時点の内容のままです",
  dropNoSheets: "この中にシートの markdown が見つかりませんでした。`.md` の入った `docs` フォルダを選んでください。",
  dropFailed: (reason) =>
    `フォルダを読み取れませんでした（${reason}）。\n\n` +
    "ブラウザがこのフォルダの読み取りを拒否しています。zip を展開したフォルダで試すか、別のブラウザで開いてみてください。",
  droppedFolder: (sheets: number) => `表示中: 選んだフォルダ（${sheets} シート）。このファイル自身の内容ではありません`,
  navSearchTip: "この文書を検索 (Cmd/Ctrl+K)",
  navSearchPlaceholder: "この文書を検索…",
  navNoResults: "該当する見出しがありません",
  versionLabel: "バージョン",
  compareVersions: "差分を比較",
  exitCompare: "比較を終了",
  diffChangedOnly: "変更のみ",
  diffSummary: (changed, docOnly, added, removed, unchanged) =>
    `${changed} 変更${docOnly > 0 ? `（うち ${docOnly} は説明文のみ）` : ""} · ${added} 追加 · ${removed} 削除 · ${unchanged} 変更なし`,
  diffFrom: "比較元",
  diffTo: "比較先",
  fieldKey: "設定項目",
  fieldValue: "設定値",
  fieldDefault: "デフォルト値",
  fieldDescription: "説明",
  fieldRemarks: "備考",
  fieldComment: "全体",
  valueLabelHint: "（編集して変更を提案）",
  commentLabel: "コメント",
  commentPlaceholder: "レビューコメントを入力",
  shortcutSave: "保存",
  shortcutClose: "閉じる",
  artifactOpen: "設定ファイルの該当箇所を見る",
  artifactTitle: "プレビュー",
  artifactTitleSource: "ソース",
  rowFile: "ファイル",
  present: "あり",
  presentWhen: "この行がある条件",
  artifactRenderedFrom: "生成元",
  artifactSourceFile: "ソースファイル",
  artifactCollectedFrom: "{host} から {at} に取得",
  artifactCollectedAt: "{at} に取得",
  imageZoom: "クリックで拡大",
  artifactCitedBy: "この行を根拠にした判定が {n} 件（クリックで表示）",
  artifactPickCiter: "この行を根拠にした判定",
  artifactDockRight: "右に表示",
  artifactDockBelow: "下に表示",
  artifactKindAbsent: "この環境では出力されない（条件: {reason}）",
  artifactKindUnrendered: "この箇所は評価されていません（{reason}）— テンプレートの記述をそのまま表示",
  artifactKindDeployTime: "Ansible が配置時に埋める値（{reason}）— どの変数ファイルにも無く、欠落ではない",
  artifactUnrendered: "{n} 行は未評価です（該当行に印）",
  artifactJumpRow: "この行の設定項目へ",
  save: "保存",
  update: "更新",
  delete: "削除",
  validationEmpty: "値を変更するかコメントを入力してください",
  confirmDelete: "レビューを削除しますか？",
  filterMenu: "絞り込み",
  filterMenuCount: (n) => `絞り込み (${n})`,
  reviewMenu: (n) => (n > 0 ? `レビュー (${n})` : "レビュー"),
  showCommentsToggle: "コメントを表示",
  importReviewMenu: "インポート…",
  clearAllMenu: "全レビューを削除…",
  showComments: "コメント表示",
  showCommentedOnly: "コメント有りのみ",
  exportReview: "エクスポート",
  aiPromptCopy: "AIプロンプトコピー",
  unsupportedSchema: "サポートされていないスキーマバージョンです",
  noNewReviews: "新しいレビューはありませんでした",
  importedReviews: (count) => `${count}件のレビューをインポートしました`,
  jsonParseError: "JSONの解析に失敗しました",
  noPendingReviews: "pending状態のレビューがありません",
  aiPromptCopied: "AIプロンプトをコピーしました",
  aiPromptTitle: "AIプロンプト",
  aiPromptHint: "未反映のレビューから生成したプロンプトです。必要なら編集してコピーし、AIに渡してください。",
  aiPromptHintEdits: "このシート上での変更を、設定ファイルに反映するためのプロンプトです。必要なら編集してコピーし、AIに渡してください。",
  confirmClearAll: (count) => `全${count}件のレビューを削除しますか？`,
  copyTooltip: "値をコピー",
  reviewTooltip: "値を提案・コメント（ダブルクリックでも開く）",
  cellActions: "セル操作",
  suggest: "提案",
  suggestEdit: "提案を編集",
  envManage: "値の列を編集",
  envAdd: "列を追加",
  envName: "列名",
  envRemove: "削除",
  envRename: "変更",
  envRemoveUnusedConfirm: (name) => `列「${name}」を一覧から削除します。よろしいですか？`,
  envInUse: "この列を使っているシートがあります。各シート見出しの「列」から外してから削除してください。",
  envSheetManage: "このシートで使う列",
  envRemoveFromSheetConfirm: (name) => `このシートのすべての表から「${name}」の列を削除します。書かれている値も消えます。よろしいですか？`,
  envNoneDefined: "値の列がまだ定義されていません。ツールバーの設定から追加してください。",
  rowDeletedTip: "この設定はもう使われていないとされた行です。記録として残しています。",
  originAdded: "追加",
  originAddedTip: "この文書で追加された行です。設定ファイルには対応する記述がありません。",
  comment: "コメント",
  copyLabel: "コピー",
  commentOnCategory: "カテゴリにコメント",
  commentOnSheet: "シートにコメント",
  memo: "メモ",
  outOfScope: "レビュー対象外",
  outOfScopeOwner: "所管: ",
  hideOutOfScope: "対象外を隠す",
  columnsShown: "表示する列",
  pivotAbsent: "このコンポーネントには存在しない項目",
  compareComponents: "横並びで比較",
  // 「未設定」であって「未使用」ではない — 製品の既定値はいま実際に効いている。
  // 欠けているのはこのプロジェクトからの表明のほう。
  showDefaults: (n: number) => `未設定の行を表示（製品既定値 ${n} 件）`,
  originDefault: "未設定",
  compositeUnmatched: "画面のどの選択肢にも一致しない組み合わせ",
  compositeWrites: (keys: string[]) => `${keys.join(" / ")} を設定`,
  originDefaultTip: "この構成では設定していない（効いている値は製品のデフォルト値）",
  originDefaultBasis: {
    registry: "。ただしそのデフォルト値は製品内の宣言を読んだもので、未設定時に実際に適用される値として検証したものではない",
    source: "。ただしそのデフォルト値はソースを静的に読んだもので、稼働中の製品で検証したものではない",
    manual: "。ただしそのデフォルト値は製品のドキュメント記載に基づくもので、稼働中の製品で検証したものではない",
    console: "。ただしそのデフォルト値は製品の画面が空のフォームに表示する値で、未設定時に適用される値ではない",
    other: "。ただしそのデフォルト値の出どころは分類外",
    unstated: "。ただしそのデフォルト値をどう調べたものなのか、辞書に記載がない",
  },
  asInstalled: "インストール時",
  originBaselineDisabled: "無効化",
  sheetSourceLabel: "生成元",
  applyToFiles: "ファイルに反映",
  applyPreviewTitle: "変更のプレビュー",
  applyWriteN: (n) => `${n} 件のファイルに書き込む`,
  wroteFiles: (n) => `${n} 件のファイルに書き込みました`,
  applyError: "サーバに接続できませんでした",
  applyEmpty: "反映できる変更がありません",
  statusApplied: "適用",
  statusSkipped: "スキップ",
  statusHeld: "保留",
  statusOutOfScope: "対象外",
  applyLoading: "プレビューを読み込み中…",
  applyHeldTitle: "残りの変更（AIに渡す）",
  applyHeldHint: "決定的に反映できなかった変更です。必要なら編集してコピーし、AIに渡してください。",
  applyNoFile:"（ファイル未特定）",
  applyHeldPromptCopy: "AIプロンプトをコピー",
  applySkippedGenerated: "生成ファイルのため直接適用できません",
  themeToggle: "テーマ切り替え",
  searchScopeAll: "未設定を含む",
  searchScopeSet: "設定済みのみ",
  searchScopeHint: "Ctrl/⌘+K で切替",
};

const en: Messages = {
  lang: "en",
  defaultTitle: "Parameter Sheet",
  overview: "Overview",
  generatedAt: "Created at",
  changelog: "Changelog",
  changelogVersion: "Version",
  changelogDate: "Date",
  changelogAuthor: "Author",
  changelogDescription: "Description",
  sheetList: "Sheets",
  paramName: "Parameter",
  defaultValue: "Default",
  formShows: "form shows",
  usesDefault: "Uses default",
  notInThisFile: "Not in this file",
  scopeSharedHint: "This value is defined once for every environment. Choose the scope of your finding.",
  scopeThisEnv: (env) => `${env} only (add an override for this environment)`,
  scopeAllEnvs: "All environments (change the shared value)",
  setValue: "Value",
  descriptionHeader: "Description",
  remarksHeader: "Remarks",
  instanceHeader: "Instance",
  viewToggleLabel: "Comparison view orientation",
  viewNormal: "Normal",
  viewNormalTip: "Normal view (rows = parameters / columns = instances)",
  viewTranspose: "Transpose",
  viewTransposeTip: "Transposed view (rows = instances / columns = parameters)",
  freezeColumnTip: "Freeze up to this column",
  unfreezeColumnTip: "Unfreeze this column",
  navOutline: "Outline",
  comparedWith: "Compared",
  navFilter: "Filter documents…",
  navHere: "Jump to current",
  navCollapse: "Collapse",
  navExpand: "Expand",
  navNoMatch: "No document matches",
  navOutlineTip: "Toggle outline",
  pickFolder: "Open folder",
  pickFolderTip: "Choose the `docs` folder the `.md` files are in. Choose it again each time you edit them",
  saveSingle: "Save as one file",
  saveSingleTip: "Write what is on screen into one HTML, under this page's own name so it replaces it. It opens with no folder to choose, and holds what was there when you saved it",
  dropNoSheets: "No sheet markdown in there. Choose the `docs` folder the `.md` files are in.",
  dropFailed: (reason) =>
    `The folder could not be read (${reason}).\n\n` +
    "The browser refused to read it. Try the folder from the unzipped archive, or open this page in another browser.",
  droppedFolder: (sheets: number) => `Showing the folder you chose (${sheets} sheets) — not what this file was built from`,
  navSearchTip: "Search this document (Cmd/Ctrl+K)",
  navSearchPlaceholder: "Search this document…",
  navNoResults: "No matching headings",
  versionLabel: "Version",
  compareVersions: "Compare",
  exitCompare: "Exit compare",
  diffChangedOnly: "Changed only",
  diffSummary: (changed, docOnly, added, removed, unchanged) =>
    `${changed} changed${docOnly > 0 ? ` (${docOnly} description only)` : ""} · ${added} added · ${removed} removed · ${unchanged} unchanged`,
  diffFrom: "From",
  diffTo: "To",
  fieldKey: "Parameter",
  fieldValue: "Value",
  fieldDefault: "Default",
  fieldDescription: "Description",
  fieldRemarks: "Remarks",
  fieldComment: "General",
  valueLabelHint: "(edit to suggest a change)",
  commentLabel: "Comment",
  commentPlaceholder: "Enter review comment",
  shortcutSave: "Save",
  shortcutClose: "Close",
  artifactOpen: "Show this line in the file",
  artifactTitle: "Preview",
  artifactTitleSource: "Source",
  rowFile: "File",
  present: "present",
  presentWhen: "in the file when",
  artifactRenderedFrom: "Rendered from",
  artifactSourceFile: "Source file",
  artifactCollectedFrom: "Collected from {host} at {at}",
  artifactCollectedAt: "Collected at {at}",
  imageZoom: "click to enlarge",
  artifactCitedBy: "{n} verdict(s) were decided on this line — click to go there",
  artifactPickCiter: "Decided on this line",
  artifactDockRight: "Dock to the right",
  artifactDockBelow: "Dock to the bottom",
  artifactKindAbsent: "not rendered for this instance (condition: {reason})",
  artifactKindUnrendered: "not evaluated here ({reason}) — the template text is shown as written",
  artifactKindDeployTime: "filled in by Ansible when it writes the file ({reason}) — in no vars file, and not a gap",
  artifactUnrendered: "{n} line(s) not evaluated — marked in place",
  artifactJumpRow: "Go to this line's row",
  save: "Save",
  update: "Update",
  delete: "Delete",
  validationEmpty: "Please change the value or enter a comment",
  confirmDelete: "Delete this review?",
  filterMenu: "Filter",
  filterMenuCount: (n) => `Filter (${n})`,
  reviewMenu: (n) => (n > 0 ? `Review (${n})` : "Review"),
  showCommentsToggle: "Show comments",
  importReviewMenu: "Import…",
  clearAllMenu: "Clear all reviews…",
  showComments: "Show comments",
  showCommentedOnly: "Commented only",
  exportReview: "Export",
  aiPromptCopy: "Copy AI prompt",
  unsupportedSchema: "Unsupported schema version",
  noNewReviews: "No new reviews found",
  importedReviews: (count) => `Imported ${count} review(s)`,
  jsonParseError: "Failed to parse JSON",
  noPendingReviews: "No pending reviews",
  aiPromptCopied: "AI prompt copied to clipboard",
  aiPromptTitle: "AI prompt",
  aiPromptHint: "Generated from the pending reviews. Edit if needed, then copy and hand to an AI.",
  aiPromptHintEdits: "For putting the changes made in this sheet into the config files. Edit if needed, then copy and hand to an AI.",
  confirmClearAll: (count) => `Delete all ${count} review(s)?`,
  copyTooltip: "Copy value",
  reviewTooltip: "Suggest a value · comment (or double-click)",
  cellActions: "Cell actions",
  suggest: "Suggest",
  suggestEdit: "Edit suggestion",
  envManage: "Edit value columns",
  envAdd: "Add a column",
  envName: "Column name",
  envRemove: "Remove",
  envRename: "Rename",
  envRemoveUnusedConfirm: (name) => `Remove the "${name}" column from the list. Continue?`,
  envInUse: "Sheets still carry this column. Remove it from them first, from each sheet's heading.",
  envSheetManage: "Columns on this sheet",
  envRemoveFromSheetConfirm: (name) => `Remove the "${name}" column from every table on this sheet. The values written in it go too. Continue?`,
  envNoneDefined: "No value columns are defined yet. Add one from the toolbar settings.",
  rowDeletedTip: "Marked as no longer set. Kept on the sheet as a record.",
  originAdded: "Added",
  originAddedTip: "Written in this document. No config file has a line for it.",
  comment: "Comment",
  copyLabel: "Copy",
  commentOnCategory: "Comment on category",
  commentOnSheet: "Comment on sheet",
  memo: "Note",
  outOfScope: "Out of review scope",
  outOfScopeOwner: "Owned by: ",
  hideOutOfScope: "Hide out-of-scope",
  columnsShown: "Columns shown",
  pivotAbsent: "this component has no such parameter",
  compareComponents: "Compare side by side",
  // "not set", not "unused": the product's default is in force on these rows.
  // What is absent is any statement from THIS project.
  showDefaults: (n: number) => `Show unset rows (${n} product defaults)`,
  originDefault: "not set",
  compositeUnmatched: "a combination none of this control's choices spells",
  compositeWrites: (keys: string[]) => `writes ${keys.join(" / ")}`,
  originDefaultTip: "Not set here — the value in effect is the product's own default",
  originDefaultBasis: {
    registry: ". That default was read from a declaration inside the product, not verified as the value it applies when the key is absent",
    source: ". That default was read statically from the source, not verified on a running product",
    manual: ". That default is what the product's documentation states, not verified on a running product",
    console: ". That default is what the product's own screen puts in an empty form, which is not what it applies when the key is absent",
    other: ". Where that default came from is none of the above",
    unstated: ". The dictionary does not say how that default was established",
  },
  asInstalled: "As installed",
  originBaselineDisabled: "not present",
  sheetSourceLabel: "Source",
  applyToFiles: "Apply to files",
  applyPreviewTitle: "Preview changes",
  applyWriteN: (n) => `Write ${n} file(s)`,
  wroteFiles: (n) => `Wrote ${n} file(s)`,
  applyError: "Could not reach the server",
  applyEmpty: "No changes to apply",
  statusApplied: "applied",
  statusSkipped: "skipped",
  statusHeld: "held",
  statusOutOfScope: "out of scope",
  applyLoading: "Loading preview…",
  applyHeldTitle: "Remaining changes (hand to an AI)",
  applyHeldHint: "Changes that could not be applied deterministically. Edit if needed, copy, and hand to an AI.",
  applyNoFile: "(file unknown)",
  applyHeldPromptCopy: "Copy AI prompt",
  applySkippedGenerated: "Cannot apply directly: source file is generated",
  themeToggle: "Toggle theme",
  searchScopeAll: "including unset",
  searchScopeSet: "set rows only",
  searchScopeHint: "Ctrl/⌘+K to switch",
};

const messages: Record<Lang, Messages> = { ja, en };

export function getMessages(lang: Lang): Messages {
  return messages[lang];
}

export type { Messages };
