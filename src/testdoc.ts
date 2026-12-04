// The unit test's document: what a person wrote, with the tables put in.
//
// A unit-test specification-and-record is mostly prose only a project can write —
// how this unit is tested, what is deliberately out of scope, what a reader
// should conclude — around tables that only a machine should write, because
// they are a thousand rows long and they change with every run. So this does
// not GENERATE the document. It fills in the parts of one that are marked for
// it, the way scripts/gen-docs.ts already fills the parser tables into README.
//
//     <!-- test:items:start -->
//     …replaced on every run…
//     <!-- test:items:end -->
//
// Both directions are checked, as everywhere else here: a marker nothing fills
// is an error, and a block with nowhere to go is an error. A document that
// silently lost its results table would be the exact failure this file exists
// to prevent, and it would look like an empty section.

import { inZone, dateIn } from "./instant.js";
import type { LangText } from "./types.js";
import { pickLang, qualifyingMethod } from "./types.js";
import type { FunctionalTestItem, TestItem, TestPlan, TestUnit } from "./testplan.js";
import type { TestResult, TestResults } from "./testresults.js";
import { foldByTarget } from "./testresults.js";
import { instanceMark } from "./markdown.js";
import { evidenceCell } from "./evidence.js";

export type TestDocLang = "ja" | "en";

type Words = {
  no: string;
  // The summary's two columns. Markdown REQUIRES a header row, so a table
  // written with empty ones renders an empty row — which is what a reader meets
  // at the top of the 集計 block, and reads as a record with a hole in it
  // rather than as a table that needs no heading.
  summaryItem: string;
  summaryValue: string;
  item: string;
  expected: string;
  verdict: string;
  ran: string;
  how: string;
  evidence: string;
  note: string;
  // The three levels a project's taxonomy declares, spelled the same way HERE — a
  // reader maps the table onto the page by reading the same words twice.
  major: string; middle: string; subject: string;
  // The column that says WHO decided the expected value, and its five answers.
  pass: string; fail: string; notRun: string;
  // What the EXPECTED column says where the value cannot say it itself.
  expectAbsent: string; expectEmpty: string;
  // The functional subsection: its heading, the one line saying what it is,
  // and what a record prints where an item nobody was allowed to run would
  // otherwise read as an ordinary "not run".
  functionalHead: string; functionalLead: string; consentNeeded: string;
  count: string; done: string; todo: string; result: string; unstated: string;
  defaults: (n: number, ok: number, ng: number, notRun: number) => string;
  defaultsBasis: (weak: number, unstated: number) => string;
  ranAt: (at: string, hosts: string) => string; notRunYet: string;
  excludedHead: string; excludedCols: string[]; taxonomyCols: string[];
  excludedNone: string;
  coveredBy: (test: string) => string;
  // Where each level is on the page this run wrote — which depends on what it
  // wrote. A unit with functional items has a sub-heading no sheet is behind,
  // and a row no sheet row derived; a unit without one has neither, and saying
  // otherwise would describe a page the reader is not holding.
  // …and whether every sheet of the unit actually HAS one of those headings,
  // which is false whenever a sheet's items are all unset parameters and those
  // are not being printed as rows. See the call site.
  taxonomyWhere: (hasFunctional: boolean, everySheet: boolean) => string[];
  taxonomyUndeclared: string;
};

const T: Record<TestDocLang, Words> = {
  ja: {
    no: "No.",
    summaryItem: "項目",
    summaryValue: "値",
    item: "小項目(テスト項目)",
    major: "大項目",
    middle: "中項目",
    subject: "対象",
    expected: "期待結果",
    verdict: "判定",
    ran: "実施日",
    how: "確認方法",
    evidence: "エビデンス",
    note: "備考",
    pass: "OK",
    fail: "NG",
    notRun: "未実施",
    expectAbsent: "（設定なし）",
    expectEmpty: "（空）",
    functionalHead: "機能確認",
    functionalLead: "設定値ではなく、動作として確認する項目。",
    consentNeeded: "実行者が明示的に許可したときだけ実施する項目",
    count: "テスト項目数",
    done: "実施済み",
    todo: "未実施",
    result: "判定",
    unstated: "対象外・確認済み",
    defaults: (n: number, ok: number, ng: number, notRun: number) =>
      `設定していない ${n} 項目が製品の既定値のままであることは、同じ実行で確認している（OK ${ok} / NG ${ng}）。` +
      // 確認できなかった分を数に入れたまま「確認している」と書くと、この文
      // 自体が検査していない行を検査済みに見せる。
      (notRun > 0 ? `うち ${notRun} 項目は確認できていない（理由は各行に出る）。` : "") +
      "個々の行はパラメータシート側に出る。",
    // この一文がこれらの行の代弁なので、何が確認できて何が確認できていない
    // かはここで言う。行ごとに書くと同じ文が数千行に並び、肝心な行が埋もれる。
    defaultsBasis: (weak, unstated) =>
      "ただし確認したのは「設定されていない」ことであり、既定値そのものを稼働中の製品で検証した項目ではない: " +
      [
        weak > 0 ? `${weak} 項目は製品のコード内の宣言またはドキュメント記載に基づく` : undefined,
        unstated > 0 ? `${unstated} 項目は既定値の根拠が辞書に記載されていない` : undefined,
      ]
        .filter((x) => x !== undefined)
        .join("、") +
      "。",
    ranAt: (at: string, hosts: string) => `実施日時: ${at} ／ 対象ホスト: ${hosts}`,
    notRunYet: "実施日時: — ／ 対象ホスト: — （未実施）",
    excludedHead: "対象外",
    excludedCols: ["設定項目", "理由", "所管"],
    excludedNone: "なし。",
    coveredBy: (test) => `代わりに機能確認「${test}」で担保する。`,
    taxonomyCols: ["項番", "項目", "項目の上げ方", "この文書での対応"],
    // The tool's half of each row: where that level is on the page it just
    // wrote. The project's half — what each level is called and how its items
    // are raised — is `TestDeclaration.taxonomy`.
    // What a READER SEES, at each level, in the same shape three times. Not the
    // markdown that produced it (`####` is syntax nobody reading the delivered
    // document ever meets) and not what happens when it goes wrong: "a gap
    // fails the build" is this tool's own guarantee mechanism, and a customer's
    // paperwork is not where a tool explains how it keeps its promises.
    //
    // The TOP level's sentence is fixed, and that is not an assumption about
    // how a project raises its items — it is what this writer does: a record is
    // one section per environment, headed by the unit (see the `###` below), and
    // every project's document has that shape whether its unit is a server, a
    // platform or a release. The project's own rule for raising a unit is the
    // column BEFORE this one (`taxonomy[].raised`), and building this one out of
    // that would make two columns say one thing — and say it unchecked, since
    // what this column claims is a fact about the page, which a test can hold
    // (`tests/testdoc-scope.test.ts`) and a restatement of somebody's prose
    // cannot.
    taxonomyWhere: (f: boolean, every: boolean) => [
      "この文書の単位。環境ごとに節を分け、その見出しに単位名と環境名を書く",
      f
        ? `その環境の中の見出し。${every ? "詳細設計シート1つにつき1つ" : "行を持つ詳細設計シート1つにつき1つ"}、および「機能確認」`
        : `${every ? "" : "行を持つ"}詳細設計シート。その環境の中の見出しで、項目表ごとに1つ`,
      f ? "その表の1行。シートの行から自動導出し、機能確認は宣言した項目を並べる" : "その表の1行。シートの行から自動導出する",
    ],
    taxonomyUndeclared: "—",
  },
  en: {
    no: "No.",
    summaryItem: "Item",
    summaryValue: "Value",
    major: "Unit",
    middle: "Component",
    subject: "Subject",
    item: "Setting (test item)",
    expected: "Expected",
    verdict: "Result",
    ran: "Run on",
    how: "Checked by",
    evidence: "Evidence",
    note: "Note",
    pass: "OK",
    fail: "NG",
    notRun: "not run",
    expectAbsent: "(nothing set)",
    expectEmpty: "(empty)",
    functionalHead: "Functional checks",
    functionalLead: "Checked as behaviour rather than as a value.",
    consentNeeded: "run only when the operator explicitly allows it",
    count: "Items",
    done: "Run",
    todo: "Not run",
    result: "Result",
    unstated: "Out of scope, recorded",
    defaults: (n: number, ok: number, ng: number, notRun: number) =>
      `${n} unset parameter(s) were confirmed to be on the product's own default in the same run (OK ${ok} / NG ${ng})` +
      // Counting what was not checked inside a sentence that says "confirmed"
      // makes the sentence itself the green check this release removed.
      (notRun > 0 ? `, of which ${notRun} could not be checked (each row says why)` : "") +
      `; each one appears on the parameter sheet.`,
    // This sentence stands in for these rows, so what was and was not
    // established is said here. Said per row instead, the same clause would
    // run to thousands of lines and bury the few that matter.
    defaultsBasis: (weak, unstated) =>
      "What was confirmed is that nothing sets them, not the defaults themselves: " +
      [
        weak > 0 ? `${weak} rest on a declaration in the product's code or on its documentation` : undefined,
        unstated > 0 ? `${unstated} on a default whose basis the dictionary does not state` : undefined,
      ]
        .filter((x) => x !== undefined)
        .join(", ") +
      ".",
    ranAt: (at: string, hosts: string) => `Run at: ${at} / hosts: ${hosts}`,
    notRunYet: "Run at: — / hosts: — (not run)",
    excludedHead: "Out of scope",
    excludedCols: ["Parameter", "Reason", "Owner"],
    excludedNone: "None.",
    coveredBy: (test) => `Covered instead by the functional test "${test}".`,
    taxonomyCols: ["No.", "Level", "How items are raised", "In this document"],
    taxonomyWhere: (f: boolean, every: boolean) => [
      "This document's unit. The document is divided into one section per environment, and each heading names the unit and the environment",
      f
        ? `A heading inside that environment: one per sheet of the detailed design${every ? "" : " that has rows in this document"}, plus the functional checks`
        : `A sheet of the detailed design${every ? "" : " that has rows in this document"} — a heading inside that environment, one per item table`,
      f ? "One row of that table: derived from the sheet's rows, or one of the declared functional items" : "One row of that table, derived from the sheet's rows",
    ],
    taxonomyUndeclared: "—",
  },
};

const cell = (s: string | undefined): string => (s ?? "").replace(/\|/g, "\\|").replace(/\r?\n+/g, " ");
const code = (s: string | undefined): string => (s === undefined || s === "" ? "" : `\`${cell(s)}\``);
const table = (head: readonly string[], rows: string[][]): string =>
  [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${r.join(" | ")} |`)].join("\n");

// The middle level a row belongs to: the sheet it came from, named as the plan names
// it. A plan that predates `sheetLabel` (or an item whose sheet has no label)
// falls back to the sheet's own name rather than to an empty heading.
const middleOf = (i: TestItem, lang: TestDocLang): string =>
  (i.sheetLabel === undefined ? undefined : pickLang(i.sheetLabel, lang)) ?? i.target.sheet;

const verdictOf = (t: Words, r: TestResult | undefined): string =>
  r === undefined ? t.notRun : r.status === "pass" ? t.pass : r.status === "fail" ? t.fail : t.notRun;

// The address a verdict was read at — a LINK to the document that address names
// when the record is carrying it, plain text when it is not. `evidenceCell`
// owns both, so the "an affordance that opens nothing is worse than none" rule
// is decided in one place rather than in each renderer.
// An answer's evidence cell. The instance is passed rather than dug out of the
// answer, because a functional answer names one and has no `target` to dig in —
// and reaching into a shape only half the callers have is how this threw on the
// first record that had both.
//
// The escaping `cell` applies is KEPT. A pipe inside the link's TEXT — an
// address naming a command with one in it — ends the table cell, so the row
// loses everything after it: the link, the remaining columns, and the document
// the delivery would have carried because that link named it. Measured on a
// real record: one journalctl pipeline, whose bytes were dropped as uncited.
// Escaped, the reader still reads a plain `|` — the renderer puts it back.
const evidenceOf = (
  r: { instance: string; evidence?: TestResult["evidence"] } | undefined,
  carried: NonNullable<TestResults["evidence"]>
): string => cell(evidenceCell(r, carried));

// WHEN this row got the answer it shows — said only where the section's own
// heading does not already say it.
//
// The heading carries the run (`実施日時: … ／ 対象ホスト: …`), and almost every
// row of a section was answered by that run. Repeating its date down a thousand
// rows says nothing the reader did not just read, and it is not free: the
// record is committed and reviewed as a diff, and a re-run that found exactly
// the same answers rewrote every row of it. The document stopped being
// reviewable on the axis it exists for.
//
// So this answers the exception — an answer carrying a timestamp of its own
// from a different day, which is the only case where the row knows something
// the heading does not.
const dayOf = (r: TestResult | undefined, run: { at?: string } | undefined, zone: string | undefined): string => {
  const mine = dateIn(r?.at ?? "", zone);
  return mine === "" || mine === dateIn(run?.at ?? "", zone) ? "" : mine;
};

// …and a column no row of this section filled is not written at all, the same
// rule the sheet's own projection follows. An empty column in a 成績書 reads as
// a record nobody completed; an absent one reads as the heading having answered
// it, which is what happened.
function dropEmpty(header: string[], rows: string[][], at: number): { header: string[]; rows: string[][] } {
  if (rows.some((r) => (r[at] ?? "") !== "")) return { header, rows };
  const without = <T>(xs: T[]): T[] => xs.filter((_, i) => i !== at);
  return { header: without(header), rows: rows.map(without) };
}

// The item is the SETTING, and nothing else. It used to carry what to expect of
// it as a sentence — "`Listen` が設定どおりであること" — and that put the same
// nine characters on 997 of 1,012 rows while the column beside it, the one whose
// whole job is to say what is expected, sat empty for the exceptions.
//
// So the kind moved into the expected column, where it belongs: a value states
// itself, an unset row states that it is unset, and a row on the product's own
// default says which. Nothing is lost — the reader now reads the two columns as
// one sentence instead of one column twice.
// WHICH row is checked — and, where the product's own screen has no field of
// that name, which control on the screen it is part of.
//
// The trace is on EVERY row rather than only on the control's own line above
// them, because a row is read alone: a reader following one NG, or one
// evidence file, has to be able to say what screen item it belongs to without
// finding the group it came from. Three checks of `permanentLockout`,
// `bruteForceProtected` and `maxTemporaryLockouts` name nothing an operator
// ever set — "Brute Force Mode" is what they set, once.
const itemText = (t: Words, i: TestItem, lang: TestDocLang): string => {
  const key = `\`${cell(i.target.key)}\``;
  // The product's own name for the row, then the key. The key alone is what a
  // collector asks for and what a source map resolves; it is not what the
  // person doing the test is looking at, and a record they cannot line up with
  // the screen in front of them is a record they check by guessing.
  //
  // A field with no name of its own falls back to the CONTROL that writes it —
  // and those are the same string today, because a field the console labels
  // was already claimed before the composite ran. Both are stated so the
  // record keeps working the day one of them changes.
  const shown = pickLang(i.label, lang) ?? (i.control === undefined ? undefined : pickLang(i.control.label, lang));
  return shown === undefined || shown === "" ? key : `${shown} / ${key}`;
};

// WHAT is expected, and nothing about who decided it — that is the column
// beside this one. Three things it must be able to say and an empty cell is
// none of them: a value; a value that IS the empty string (`SSO_SMTP_USER=` is
// a setting turned off, not a row with nothing to expect); and the absence of
// any value at all, which is what a row the vendor shipped and this project
// removed expects. A secret's value is withheld and says so.
const expectedText = (t: Words, i: TestItem): string => {
  if (i.quiet === true) return "—";
  if (i.kind === "absent") return t.expectAbsent;
  return i.expected === "" ? t.expectEmpty : code(i.expected);
};

// Keyed by the category PATH as well, because two components of one sheet share
// a key space by design — a federation sheet has
// `config.usernameLDAPAttribute[0]` under every provider it reviews. Keyed by
// sheet+key alone, every one of them got the LAST component's answer: its
// verdict, its date, its evidence. Measured on a real record, where internal-ldap's
// row carried supplier-ldap's line of the collected document.
//
// The loose key is kept as a FALLBACK, and that is deliberate rather than
// leftover: a judge answering by sheet and key alone is answering the question a
// reader asks, and `checkResults` (testresults.ts) accepts that shape for the
// same reason. What must not happen is a loose answer winning over the row's
// own.
const pathOf = (t: { sheet: string; path?: string[]; key: string; instance: string }): string =>
  `${t.sheet}\u0000${t.key}\u0000${t.instance}\u0000${(t.path ?? []).join("\u0000")}`;
const looseOf = (t: { sheet: string; key: string; instance: string }): string =>
  `${t.sheet}\u0000${t.key}\u0000${t.instance}`;

type AnswerIndex = { byPath: Map<string, TestResult>; byKey: Map<string, TestResult> };

const answerIndex = (results: TestResults): AnswerIndex => {
  const byPath = new Map<string, TestResult>();
  const byKey = new Map<string, TestResult>();
  // FOLDED FIRST. `judgeFiles` answers per host, and this index answers per
  // row: without the fold it kept whichever host came last, so a row of the
  // record showed one node's verdict and lost the other's — including a
  // disagreement, which is the one thing a record must never drop.
  for (const r of foldByTarget(results.results)) {
    if (r.target.path !== undefined) byPath.set(pathOf(r.target), r);
    byKey.set(looseOf(r.target), r);
  }
  return { byPath, byKey };
};
const answerFor = (index: AnswerIndex, i: TestItem): TestResult | undefined =>
  index.byPath.get(pathOf(i.target)) ?? index.byKey.get(looseOf(i.target));

// The same two-address lookup for a functional item: the declaration's id where
// both sides carry one, and the sentence otherwise. Matching on prose alone was
// what the id exists to stop — a judge writing answers against a sentence
// someone may reword joins on nothing the day it is reworded.
type FunctionalAnswer = NonNullable<TestResults["functional"]>[number];
const functionalAnswerFor = (results: TestResults, f: FunctionalTestItem, text: string): FunctionalAnswer | undefined => {
  const here = (results.functional ?? []).filter((x) => x.unit === f.unit && x.instance === f.instance);
  return (f.id === undefined ? undefined : here.find((x) => x.id === f.id)) ?? here.find((x) => x.item === text);
};

// The covering test's own WORDS, for the reason a covered row carries.
//
// Its id is an address, not prose: "ldap-connection" in a record a reviewer
// reads is the tool's filing system on the page. Its verdict is deliberately
// NOT here — that test has its own row in the same record's item table, and
// printing the result twice is the duplication this section keeps losing.
export function coveringTestText(
  plan: TestPlan,
  lang: TestDocLang = "ja"
): (unit: string, functionalId: string) => string | undefined {
  return (unit, functionalId) => {
    const item = plan.functional.find((f) => f.unit === unit && f.id === functionalId);
    return item === undefined ? undefined : (pickLang(item.text, lang) ?? functionalId);
  };
}

export type TestDocOptions = {
  lang?: TestDocLang;
  // Whether the 2,000-odd "still on the product's default" items are printed as
  // ROWS. Off by default and stated as a count instead: they are a real check
  // and they are not what a reviewer signs — the deliverable enumerates what
  // this project SET. Turning them on is one flag, for a customer who wants the
  // exhaustive list.
  includeDefaults?: boolean;
  // …and whether that COUNT is printed at all. A separate axis from the rows:
  // one is "enumerate them", the other is "mention them", and a project whose
  // parameter sheet already marks each such row per-row does not want the same
  // claim restated here in different words. Making it reachable only by turning
  // every row on was answering "drop one sentence" with several thousand lines.
  //
  // Suppressed here, never unreported: `onDefaultsOmitted` is called with what
  // the document no longer says, and the CLI prints it at build time. The record
  // is the project's to shape; whether it is complete is not a private matter.
  defaultsSummary?: boolean;
  // Called when `defaultsSummary: false` actually removed something — never for
  // a unit that had no such items to begin with, which would turn a flag into a
  // line of noise per unit. A callback rather than a return value because this
  // function's return IS the document, and a core here does not print.
  onDefaultsOmitted?: (omitted: { unit: string; items: number; answered: number }) => void;
  // WHICH ZONE the reader of this record is in (an IANA name, "Asia/Tokyo").
  //
  // The instant is the fact and the zone is how it is read, so it is decided
  // here rather than recorded: a result carries `2026-09-14T08:42:55Z`, which
  // is correct everywhere and legible nowhere. Absent leaves it exactly as
  // recorded — a document built before this option, or by someone who wants the
  // instant itself, is unchanged.
  //
  // It moves the per-row DATE too, and that is the half that was wrong rather
  // than merely raw: `dayOf` took the first ten characters of the instant,
  // which is the date in UTC, so a run at 23:30Z showed the day before the one
  // the operator was standing in.
  timezone?: string;
};

// One rendered block per marker name.

export function renderTestDoc(
  plan: TestPlan,
  results: TestResults,
  unitName: string,
  opts: TestDocOptions = {}
): Record<string, string> {
  const lang: TestDocLang = opts.lang ?? "ja";
  const t = T[lang];
  const unit: TestUnit | undefined = plan.units.find((u) => u.name === unitName);
  if (unit === undefined) {
    throw new Error(`no unit "${unitName}" in this plan — it has ${plan.units.map((u) => u.name).join(", ")}`);
  }
  const mine = plan.items.filter((i) => i.unit === unitName);
  const index = answerIndex(results);
  const instances = [...new Set(mine.map((i) => i.target.instance))];
  // An unset row is an unset row whether or not a default was stated for it
  // (testplan.ts's `default-unstated`): `includeDefaults` is a reader's choice
  // about the rows nobody set, and sorting the unstated ones into the main
  // table instead would put them in front of every reader who asked not to see
  // them — the only visible difference being an empty default cell.
  const unset = (i: TestItem): boolean => i.kind === "default-in-force" || i.kind === "default-unstated";
  const shown = mine.filter((i) => opts.includeDefaults === true || !unset(i));
  const defaults = mine.filter(unset);
  // Items of this unit test like any other — planned, counted and covered
  // beside the derived ones, and rendered inside the environment they belong to
  // rather than in a section of their own. Which half of the document a tool
  // derived and which a person wrote is not a reader's question; "is staging
  // finished" is, and it is answered in one place.
  const mineFunctional = plan.functional.filter((f) => f.unit === unitName);
  const functionalAnswers = new Map<FunctionalTestItem, FunctionalAnswer | undefined>(
    mineFunctional.map((f) => [f, functionalAnswerFor(results, f, pickLang(f.text, lang) ?? "")])
  );

  const blocks: Record<string, string> = {};

  // The method — the project's own words, rendered where the document
  // asks for them rather than written twice. The declaration is what the plan
  // is derived against, so a document that restated it by hand would be a
  // second copy free to drift from the one the build reads.
  const method = unit.declaration.not_tested ?? unit.declaration.method;
  const methodText = pickLang(method, lang);
  if (methodText !== undefined) blocks["test:method"] = methodText.trim();

  // The taxonomy, and what this document does about
  // each level. The third row is the one that matters: it says the coverage is
  // derived, which is a claim the build keeps rather than a sentence.
  // Only when the project stated it. The tool has no classification of its own
  // to offer here — the levels' names and the rule for raising items belong to
  // whoever's test standard this document answers to — so an undeclared
  // taxonomy produces no block, and a document that asks for one anyway gets
  // `injectBlocks`' ordinary "a marker nothing produced" error.
  const declared = unit.declaration.taxonomy;
  if (declared !== undefined && declared.length > 0) {
    // A SHEET WHOSE ROWS ARE ALL UNSET has no heading unless those rows are
    // being printed, so the sentence claiming one per sheet is false for it —
    // and it is false about coverage, in a record, which is the one thing that
    // must not happen. Measured rather than assumed: with `--include-defaults`
    // every sheet does get one, and the sentence is true again.
    const everySheet = unit.sheets.every((name) => shown.some((i) => i.target.sheet === name));
    const where = t.taxonomyWhere(mineFunctional.length > 0, everySheet);
    blocks["test:taxonomy"] = table(
      t.taxonomyCols,
      declared.map((row, i) => [
        String(i + 1),
        cell(pickLang(row.level, lang)),
        cell(pickLang(row.raised, lang)),
        where[i] ?? t.taxonomyUndeclared,
      ])
    );
  }

  // The counts, computed. A hand-written summary is the first thing to rot.
  const answered = shown.filter((i) => answerFor(index, i) !== undefined && answerFor(index, i)!.status !== "not_run");
  const fAnswered = mineFunctional.filter((f) => {
    const a = functionalAnswers.get(f);
    return a !== undefined && a.status !== "not_run";
  });
  const ok = answered.filter((i) => answerFor(index, i)!.status === "pass").length + fAnswered.filter((f) => functionalAnswers.get(f)!.status === "pass").length;
  const ng = answered.length + fAnswered.length - ok;
  // Per environment AND in total, because the two are not one number divided by
  // the other: a row that states nothing in one environment has an item in the
  // others, so the count differs between them and dividing produced a fraction.
  // ONE COLUMN PER ENVIRONMENT, which is the axis the rest of this tool already
  // puts environments on — a parameter sheet's values sit in columns and
  // `--instances` narrows them by taking one out. The summary used to be one
  // column of totals with the breakdown written into the first cell as prose
  // (`733（local 376 / poc 357）`), and prose is exactly what a narrowing cannot
  // touch: every number stayed as it was in a delivery for one environment,
  // reading as that environment's own.
  //
  // So the environments become columns, each marked with the environment it is,
  // and narrowing removes the column. The numbers are then right by
  // construction: nothing is recomputed, and no second copy of this formatting
  // lives anywhere else. There is deliberately no TOTAL column — it is the one
  // number a narrowing could not keep honest, and a reader who wants it across
  // several environments is reading a table that shows each.
  const countIn = (i: string): number =>
    shown.filter((x) => x.target.instance === i).length + mineFunctional.filter((f) => f.instance === i).length;
  const answeredIn = (i: string): number =>
    answered.filter((x) => x.target.instance === i).length + fAnswered.filter((f) => f.instance === i).length;
  const okIn = (i: string): number =>
    answered.filter((x) => x.target.instance === i && answerFor(index, x)!.status === "pass").length +
    fAnswered.filter((f) => f.instance === i && functionalAnswers.get(f)!.status === "pass").length;
  const summary: string[][] = [
    [t.count, ...instances.map((i) => String(countIn(i)))],
    [t.done, ...instances.map((i) => String(answeredIn(i)))],
    [t.todo, ...instances.map((i) => String(countIn(i) - answeredIn(i)))],
    [t.result, ...instances.map((i) => `${t.pass} ${okIn(i)} / ${t.fail} ${answeredIn(i) - okIn(i)}`)],
  ];
  // The marker rides INSIDE the header cell: one between two rows would end the
  // table (see the rs: rule), and the environment's own name in that cell is
  // prose a recipient may reword.
  const summaryBlock = [table([t.summaryItem, ...instances.map((i) => `${instanceMark(i)}${i}`)], summary)];
  if (defaults.length > 0 && opts.includeDefaults !== true) {
    const dAnswered = defaults.map((i) => answerFor(index, i)).filter((r): r is TestResult => r !== undefined && r.status !== "not_run");
    if (opts.defaultsSummary === false) {
      // Said to the BUILD rather than to the reader — see TestDocOptions.
      opts.onDefaultsOmitted?.({ unit: unitName, items: defaults.length, answered: dAnswered.length });
    } else {
      summaryBlock.push(
        "",
        t.defaults(
          defaults.length,
          dAnswered.filter((r) => r.status === "pass").length,
          dAnswered.filter((r) => r.status === "fail").length,
          defaults.length - dAnswered.length
        )
      );
      // …and WHAT those confirmations rest on. Counted over the items rather
      // than the answers, because the question is about the plan's claims and
      // is the same whether a row was answered yet.
      const inForce = defaults.filter((i) => i.kind === "default-in-force");
      // "Weak" is every way a default can fall short of having been OBSERVED,
      // and the unstamped case is counted apart from the rest: "nobody said how
      // this was read" is a different sentence to a reader than "a manual said
      // so", and it is the one a dictionary can be fixed to stop saying.
      const weak = inForce.filter((i) => i.basis !== undefined && qualifyingMethod(i.basis) !== undefined).length;
      const unstated = inForce.filter((i) => i.basis === undefined).length;
      if (weak + unstated > 0) summaryBlock.push("", t.defaultsBasis(weak, unstated));
    }
  }
  blocks["test:summary"] = summaryBlock.join("\n");

  // The items and their results. A taxonomy names three levels, so all three
  // have to be POINTABLE on this page — the reason the sheet renders as a
  // heading at all: it is the declared middle level and used to appear nowhere, while
  // the only heading inside an environment was the COMPONENT, which is
  // addressing detail inside a sheet and read exactly like the level the
  // taxonomy was talking about.
  //
  // The outermost level is NOT repeated down a column — it is constant for the
  // whole document, and the paper form this follows solved that with a merged
  // cell, which markdown has no way to write. Nor is it a line of body text: a
  // sentence naming the document, standing above the first heading, reads as
  // something a reader is meant to act on.
  //
  // It goes in the ENVIRONMENT'S heading instead — `SSO server (local)`. That
  // heading is where a reader lands from the outline, so naming the unit there
  // answers "which unit am I in" at every one of them, and costs a document
  // with one environment nothing.
  const unitShown = pickLang(unit.label, lang) ?? unitName;

  // WHICH HOSTS THIS UNIT WAS CHECKED AGAINST — asked of the unit's own
  // answers, never of the run.
  //
  // `runs.<env>.hosts` is every host the run READ, which is an environment's
  // fact; "対象ホスト" under a unit's heading is a claim about that unit. One
  // observation file may carry units of quite different nature — servers whose
  // files were read, beside a cloud resource judged from a document that
  // belongs to no server and is filed under whatever machine fetched it — and
  // then every unit's heading named every host, including two servers that
  // appear nowhere in that unit's evidence. A reader checking one unit is
  // told it was checked against machines it never touched.
  //
  // Ordered by the RUN's list so the spelling is stable across regenerations
  // and matches what the collector recorded; anything the unit cites that the
  // run did not list follows, rather than being dropped.
  const hostsOf = (instance: string, run: { hosts?: string[] } | undefined): string[] => {
    const cited = new Set<string>();
    const add = (ev: { host?: string; also?: { host?: string }[] } | undefined): void => {
      if (ev === undefined) return;
      if (ev.host !== undefined) cited.add(ev.host);
      // Every host that answered, not only the one the verdict points at — the
      // same widening `evidenceCell` performs on the cell itself.
      for (const one of ev.also ?? []) if (one.host !== undefined) cited.add(one.host);
    };
    for (const i of shown) {
      if (i.target.instance !== instance) continue;
      add(answerFor(index, i)?.evidence);
    }
    for (const f of mineFunctional) {
      if (f.instance !== instance) continue;
      add(functionalAnswers.get(f)?.evidence);
    }
    const listed = (run?.hosts ?? []).filter((h) => cited.has(h));
    return [...listed, ...[...cited].filter((h) => !listed.includes(h))];
  };

  const sections: string[] = [];
  for (const instance of instances) {
    const run = results.runs?.[instance];
    sections.push(
      // WHICH ENVIRONMENT THIS SECTION IS, for a delivery that carries only
      // some of them. The heading says it in words a reader understands and in
      // nothing a program can rely on — a recipient may reword it — so the fact
      // is written beside the thing it is about, as the markers everywhere else
      // in this tool are (`rs:no-nav`, `rs:name`). It is a fact about the
      // document's SHAPE and never about a value, which is what makes a marker
      // safe to trust (see the rs: rule in .claude/rules/architecture.md).
      //
      // A record is one file holding every environment that has been judged,
      // and it has to stay that way: the internal document shows all of them,
      // and a delivery for one is the SAME record narrowed. Writing a narrowed
      // record instead would take the other environments out of the project's
      // own copy.
      instanceMark(instance),
      `### ${unitShown} (${instance})`,
      "",
      // "—" where this unit cites no host at all. The run may well have read
      // machines, but not for THIS unit, and every row below says 未実施 — so
      // naming them here would be the one false sentence on the page.
      run?.at === undefined ? t.notRunYet : t.ranAt(inZone(run.at, opts.timezone), hostsOf(instance, run).join(", ") || "—"),
      ""
    );
    let n = 0;
    const here = shown.filter((i) => i.target.instance === instance);
    // By the sheet's LABEL, which is what a reader sees; two sheets sharing one
    // label would be one heading, and that is the same statement the label
    // makes. First-appearance order, like every other grouping here.
    const middles = [...new Set(here.map((i) => middleOf(i, lang)))];
    for (const middle of middles) {
      // The heading is the SHEET'S NAME and nothing else. It carried the level's
      // name for a while, so a reader could point at what the taxonomy names —
      // and that put one word on twenty-one navigation entries whose
      // indentation already says which level they are, and pushed the name
      // itself out of a 19rem panel. Which level a heading is belongs in the
      // taxonomy table, which says it once.
      if (middle !== "") sections.push(`#### ${middle}`, "");
      const mineHere = here.filter((i) => middleOf(i, lang) === middle);
      const rows = mineHere
        .map((i) => {
          const r = answerFor(index, i);
          n += 1;
          return [
            String(n),
            // The component is what the row is ABOUT, and it belongs in the
            // table rather than in a heading: a client identified by its URL
            // makes an unreadable heading and a perfectly good cell.
            cell(i.component),
            itemText(t, i, lang),
            expectedText(t, i),
            verdictOf(t, r),
            dayOf(r, run, opts.timezone),
            cell(r?.detail),
            evidenceOf(r === undefined ? undefined : { instance: i.target.instance, ...(r.evidence === undefined ? {} : { evidence: r.evidence }) }, results.evidence ?? []),
            // WHY it was not run. A record that says "not run" and keeps the
            // reason to itself is the shape a silent gap takes — and the reason
            // is what tells "nobody has reached this environment yet" from
            // "this host does not have that command at all". The results
            // document already carries one on every not-run answer, because
            // `checkResults` refuses a record whose not-runs are bare.
            r?.status === "not_run" ? cell(r.reason) : "",
          ];
        });
      {
        // NO "who decided it" column. `TestDecider` is on the plan and is a
        // real fact — a vendor's line deployed unchanged is signed off
        // differently from a value this project chose — but it is signed off in
        // the DESIGN REVIEW, against the sheet, where the two values sit side
        // by side in the as-installed column. A unit test asks one thing: does
        // the deployed system hold what the design says. The answer does not
        // depend on who wrote the design's value, and the verification is the
        // same either way — read the file, compare.
        //
        // It was here, and the one case it seemed to earn was a row the vendor
        // shipped and this project removed, whose check is an ABSENCE rather
        // than a value. The `how` column already says so on that row
        // ("confirmed gone — shipped by the distribution, not set by this
        // project"), so the column added nothing there either. And the record
        // is a sheet of the same document as the parameter sheets, so a reader
        // who wants the provenance is one tab away rather than out of reach.
        const shape = dropEmpty([t.no, t.subject, t.item, t.expected, t.verdict, t.ran, t.how, t.evidence, t.note], rows, 5);
        sections.push(table(shape.header, shape.rows), "");
      }
    }

    // …and this environment's functional items, last, as one more sub-heading.
    // The columns are deliberately not the ones above: a functional item has no
    // sheet row behind it, so it has no 対象, and the sentence IS
    // the expectation. That difference is where a reader sees which items came
    // from the design and which a person wrote — the boundary survives without
    // splitting the document in two.
    const fHere = mineFunctional.filter((f) => f.instance === instance);
    if (fHere.length > 0) {
      sections.push(`#### ${t.functionalHead}`, "", t.functionalLead, "");
      const rows = fHere.map((f) => {
        const a = functionalAnswers.get(f);
        n += 1;
        return [
          String(n),
          cell(pickLang(f.text, lang) ?? ""),
          a === undefined ? t.notRun : a.status === "pass" ? t.pass : a.status === "fail" ? t.fail : t.notRun,
          dayOf(a as TestResult | undefined, run, opts.timezone),
          cell(a?.detail),
          evidenceOf(a === undefined ? undefined : { instance: f.instance, ...(a.evidence === undefined ? {} : { evidence: a.evidence }) }, results.evidence ?? []),
          // An intrusive item nobody ran did not fall through a gap — it was
          // never permitted. Saying so is the difference between a record a
          // reader can act on and one that just looks unfinished.
          f.intrusive && (a === undefined || a.status === "not_run") ? t.consentNeeded : cell(a?.reason),
        ];
      });
      {
        const shape = dropEmpty([t.no, t.item, t.verdict, t.ran, t.how, t.evidence, t.note], rows, 3);
        sections.push(table(shape.header, shape.rows), "");
      }
    }
  }
  blocks["test:items"] = sections.join("\n").trimEnd();

  return blocks;
}

// WHERE each unit's record lives, resolved from the declaration to the file the
// document sheet already names.
//
// A unit that has items and declares no document is an ERROR, not a unit
// skipped: its items are planned, answered and counted, and the only thing
// missing is the page a reader would read them on. Nothing reported that
// before — one invocation per unit was written by hand, and a forgotten one
// looked exactly like a unit that had been written.
export type UnitDocument = { unit: string; path: string };

export function unitDocuments(plan: TestPlan, sheets: { name: string; source_file?: string; document?: unknown }[]): UnitDocument[] {
  const out: UnitDocument[] = [];
  const missing: string[] = [];
  const problems: string[] = [];
  for (const unit of plan.units) {
    const n = plan.items.filter((i) => i.unit === unit.name).length + plan.functional.filter((f) => f.unit === unit.name).length;
    // A unit not tested in this phase has no items, and its statement stands in
    // for them wherever the project chose to put it. Nothing to write.
    if (n === 0) continue;
    const named = unit.declaration.document;
    if (named === undefined) {
      missing.push(unit.name);
      continue;
    }
    const sheet = sheets.find((s) => s.name === named);
    if (sheet === undefined) {
      problems.push(`${unit.name}: no sheet named "${named}"`);
    } else if (sheet.document === undefined) {
      problems.push(`${unit.name}: sheet "${named}" is not a document sheet`);
    } else if (sheet.source_file === undefined) {
      problems.push(`${unit.name}: sheet "${named}" does not say which file it was read from`);
    } else {
      out.push({ unit: unit.name, path: sheet.source_file });
    }
  }
  if (missing.length > 0 || problems.length > 0) {
    throw new Error(
      [
        missing.length > 0
          ? `no document for ${missing.length} unit(s) with items: ${missing.join(", ")} — ` +
            `each one needs \`test: { document: <the name of its document sheet> }\`, or its items are planned, ` +
            `answered and counted with no page anybody can read them on`
          : "",
        ...problems,
      ]
        .filter((x) => x !== "")
        .join("; ")
    );
  }
  return out;
}

// …and the excluded rows, which need the plan's report rather than the plan.
export function renderExcluded(
  excluded: { unit: string; sheet: string; component?: string; key: string; reason: LangText; owner?: string; by?: "product" }[],
  unitName: string,
  lang: TestDocLang = "ja",
  // Rows no channel here can read, and what covers each — see CoveredBy. The
  // covering test's OWN verdict is printed beside the claim, because "covered
  // by a test that did not run" is the exact thing this field must not hide.
  covered: {
    rows: { unit: string; sheet: string; component?: string; key: string; reason: LangText; functional: string }[];
    test: (unit: string, functionalId: string) => string | undefined;
  } = { rows: [], test: () => undefined },
  // Whether the rows the PRODUCT set aside are printed at all.
  //
  // The same axis as the unset-parameter line (TestDocOptions.defaultsSummary):
  // a project whose parameter sheet already marks these rows per-row does not
  // want the same fact restated here in other words — and this group is the one
  // carrying no decision, so there is nothing in it a reviewer signs. Left out
  // here, never unreported: `onProductOmitted` names what went.
  opts: {
    productExclusions?: boolean;
    onProductOmitted?: (o: { unit: string; rows: number }) => void;
  } = {}
): string {
  const t = T[lang];
  const mine = excluded.filter((e) => e.unit === unitName);
  // TWO CLAIMS, NEVER ONE TABLE. A row the project put out of scope was
  // designed and then set aside — that is a decision, and this heading is for
  // it. A row the TOOL set aside carries no decision at all: the dictionary
  // says the product's admin UI shows the value without offering any way to
  // choose one, and nobody set it (OutOfScope.by). Printed together, a reader
  // reading the heading reads the second as the first.
  const decided = mine.filter((e) => e.by === undefined);
  const undecided = mine.filter((e) => e.by !== undefined);
  // Named by the component too, where the sheet has them. Two components share
  // a key space by design — a federation sheet excludes
  // `config.bindCredential[0]` under every provider it reviews — so the sheet
  // and the key alone print one exclusion twice, identically, and a reader
  // cannot tell which provider's credential each line is about.
  const where = (e: { sheet: string; component?: string; key: string }): string =>
    `${cell(e.sheet)}${e.component === undefined ? "" : ` > ${cell(e.component)}`} > \`${cell(e.key)}\``;
  // ONE TABLE. Three reasons a row has no test item, and the table already has
  // the column that answers "why" — splitting them into sections gave a reader
  // three places to look for one question, and repeated the shared sentences
  // above each. The distinction survives where it belongs: in each row's own
  // reason, which is what a reader is reading the column for.
  const rows: string[][] = [];
  for (const e of decided) rows.push([where(e), cell(pickLang(e.reason, lang)), cell(e.owner)]);
  if (undecided.length > 0 && opts.productExclusions === false) {
    opts.onProductOmitted?.({ unit: unitName, rows: undecided.length });
  } else {
    for (const e of undecided) rows.push([where(e), cell(pickLang(e.reason, lang)), cell(e.owner)]);
  }
  // …and the rows nothing here could read, whose reason names the test that
  // covers them — in that test's own words, since its id is an address rather
  // than prose. Its RESULT is not repeated here: it has its own row in the item
  // table of this same record.
  for (const c of covered.rows.filter((x) => x.unit === unitName)) {
    rows.push([
      where(c),
      `${cell(pickLang(c.reason, lang))} ${t.coveredBy(covered.test(unitName, c.functional) ?? c.functional)}`,
      "",
    ]);
  }
  return rows.length === 0 ? t.excludedNone : table(t.excludedCols, rows);
}

const START = (name: string): string => `<!-- ${name}:start -->`;
const END = (name: string): string => `<!-- ${name}:end -->`;

// Put each block where the document marked a place for it.
//
// Both directions are checked, and they are not symmetric.
//
// A marker nothing fills is ALWAYS an error: it leaves a section that looks
// written and is empty, which is the worst of both.
//
// A block with nowhere to go is an error only when it carries ANSWERS —
// `required`, which the caller names. Losing those is losing the run; losing a
// summary or a taxonomy table is losing a restatement of something the document
// still holds. A document that wants only its item tables is a document a
// project is allowed to write.
export function injectBlocks(markdown: string, blocks: Record<string, string>, required: string[] = []): string {
  let out = markdown;
  const filled = new Set<string>();
  for (const [name, body] of Object.entries(blocks)) {
    const from = out.indexOf(START(name));
    const to = out.indexOf(END(name));
    if (from < 0 || to < 0) continue;
    if (to < from) throw new Error(`${name}: the end marker comes before the start marker`);
    out = out.slice(0, from + START(name).length) + "\n\n" + body + "\n\n" + out.slice(to);
    filled.add(name);
  }
  const missing = required.filter((n) => blocks[n] !== undefined && !filled.has(n));
  const marked = [...markdown.matchAll(/<!--\s*(test:[a-z-]+):start\s*-->/g)].map((m) => m[1]);
  const unknown = marked.filter((n) => blocks[n] === undefined);
  if (missing.length > 0 || unknown.length > 0) {
    throw new Error(
      [
        missing.length > 0 ? `nothing in the document takes the answers: ${missing.join(", ")}` : "",
        unknown.length > 0 ? `the document asks for a block that was not produced: ${unknown.join(", ")}` : "",
      ]
        .filter((x) => x !== "")
        .join("; ") + ` — the markers are ${Object.keys(blocks).map((n) => `<!-- ${n}:start --> … <!-- ${n}:end -->`).join(", ")}`
    );
  }
  return out;
}
