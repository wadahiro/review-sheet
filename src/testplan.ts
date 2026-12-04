// The unit test's PLAN, derived from the sheet it tests.
//
// A unit-test specification enumerates its items under a classification with
// three levels: the unit under test, the software component inside it, and
// every setting the design records. The third is where such a document usually
// makes a promise it cannot keep — "every setting in the detailed design is
// covered" is a sentence, and a sentence is not a check.
//
// Here it is not a promise. The items ARE the rows: what to test is derived
// from the same model the parameter sheet is rendered from, so an item cannot
// be missing for a row that exists, and the coverage sentence in the document
// says what the build enforces. This is the same stance the rest of the tool
// takes about losing a row — reported, or the build fails, never quietly.
//
// What the tool does NOT decide is anything that needs a live system: how a
// host is reached, what command asks a product for its effective configuration,
// how two values are compared. The plan says WHAT to check and what is expected;
// a collector and a judge outside answer it. See the `test` declaration below
// for the part a project writes, which is the part nothing can derive.

import { pickLang } from "./types.js";
import type { CoveredBy, ReadingMethod, FunctionalItem, LangText, OutOfScope, ParameterSheetInput, Parameter, Sheet, SheetGroup, TestDeclaration } from "./types.js";

export type { TestDeclaration, FunctionalItem };

// One thing to check, once, in one environment.
export type TestItem = {
  // The row this item tests, spelled the way a result must answer it.
  target: { sheet: string; path: string[]; key: string; instance: string };
  // The unit and the sheet, resolved to what a reader sees.
  unit: string;
  unitLabel?: LangText;
  sheetLabel?: LangText;
  // The deployed file the row belongs to, when the sheet says which — the
  // component is what a document sub-heads its items with.
  component?: string;
  // …and WHERE that file lands on the host. What a collector needs in order to
  // answer this item at all: the plan says what to check and where to look, and
  // the thing that looks is outside. Absent where the sheet describes no
  // deployed file (a product's API-side configuration, a cloud resource), which
  // is itself the reason such an item usually comes back not run. Usually the
  // sheet/category's own path (rowsOf), but a row's own deployed_file wins
  // when it has one — the row that does not follow its neighbours.
  file?: string;
  kind: TestKind;
  // What the PRODUCT calls this row where a human meets it — see
  // ParameterBase.label. The key is the row's identity and the only thing a
  // collector can ask for; this is the only name the person doing the test has
  // seen before, on the screen they are checking against.
  label?: LangText;
  // The product's own CONTROL this row is one third of — see types.ts's
  // `composite`. Carried so a record can say, beside the three fields it
  // checked, which choice on the screen they come to: a reader deciding whether
  // a realm is configured correctly is looking at "Brute Force Mode", and
  // `permanentLockout: expected false, got true` does not answer them.
  //
  // It adds no ITEM. The mode is a pure function of the three values, so a
  // fourth check cannot fail while they pass nor pass while one fails — it
  // would carry no information and inflate the coverage count by one. And the
  // product's API has no such field to ask for, so an item claiming to have
  // checked it would be claiming a reading nothing took.
  control?: { label: LangText; of: string[]; modes: { label: LangText; values: Record<string, string> }[] };
  // WHO decided the expected value — a different question from what it is, and
  // from how it was checked. A record that answers only the first cannot say
  // whether `Listen 80` is this project's decision or a line it inherited
  // unchanged from the vendor's own configuration, and those are signed off
  // differently.
  decider: TestDecider;
  // Absent on a `quiet` item and on `absent` items, which expect no value.
  expected?: string;
  // A value that must not be written into a record. The item is still tested;
  // the document prints the verdict without the value.
  quiet?: boolean;
  // This row is a BLOCK, not a setting: `<Directory "/var/www">` holds other
  // rows and has no value of its own. What "checked" means for it is that the
  // block is there — every row under it is dead if it is not — and without this
  // a judge sees `expected: undefined` and cannot tell it from a row the sheet
  // states nothing about in this environment. Two different answers.
  container?: true;
  // WHERE this row's value sits in the document that holds it — the row's own
  // structural address (`clients[clientId=x].protocol`), which is what a
  // reader of a document resolves against and is not derivable from the key.
  // The category path above is where a READER finds the row; this is where the
  // VALUE is, and they are different projections (parser.ts's Entry).
  address?: string;
  // HOW STRONGLY the default this item expects is known — carried from the row
  // (types.ts's `default_method`) for `default-in-force` items only, because it
  // is the only kind whose verdict rests on a default at all.
  //
  // On the ITEM rather than looked up later, because a plan is a file that
  // travels: whoever runs it and whoever reads the record do not have the
  // model, let alone the dictionaries it was built from. Absent means nobody
  // stated it, which the judge words differently from `documented` — an
  // unstamped dictionary and a manual-sourced one are different facts.
  basis?: ReadingMethod;
};

// What kind of claim this item checks.
//
//   value             this project set it, and the deployed system must say so
//   default-in-force  nobody set it, so the product's own default must still be
//                     what applies — the assertion an unset row IS
//   default-unstated  nobody set it AND nobody stated what the product does
//                     then, so there is no claim to check — see below
//   absent            the vendor shipped it and this project removed it, so no
//                     line of the deployed file may carry it
//
// `default-unstated` exists because the two were ONE kind, and the merge was
// silent in the dangerous direction. An unset row's check is "the file does not
// carry this key", and its PASS means "so the documented default applies" — a
// sentence that needs a documented default. Where the dictionary has none
// (materialize's `includeNoDefault`, which exists for entries whose behaviour
// the dictionary merely failed to record), the row still claimed it: the file
// said nothing, the judge read that as confirmation, and the record showed a
// green check for a value nobody had ever written down. Split out rather than
// dropped from the plan, because the row IS still checkable in the other
// direction — a key the sheet says nobody sets and the file DOES set is wrong
// whatever the default is (judge.ts keeps that arm).
export type TestKind = "value" | "default-in-force" | "default-unstated" | "absent";

// Who decided the value this item expects.
//
//   project         this project set it, and the vendor said nothing about it
//                   (or ships no configuration this sheet compares against)
//   vendor-kept     the vendor's own file carries it and this project deploys
//                   it unchanged — inherited, not chosen
//   vendor-changed  the vendor's file carries it and this project deploys
//                   something else
//   product-default nobody set it anywhere; the product's own default applies
//   vendor-removed  the vendor shipped it and this project does not deploy it
//
// Derived, never declared: `origin` says whether anything of ours sets the row,
// and `baseline` (ParameterBase.baseline) says what the vendor shipped — the
// two together answer this, and neither answers it alone.
export type TestDecider = "project" | "vendor-kept" | "vendor-changed" | "product-default" | "vendor-removed";

// A functional item, planned: once per environment, the same way every derived
// item is planned once per environment.
//
// It is IN THE PLAN rather than read straight from the declaration at render
// time, because the plan is what a run has to answer. Left out of it, "the
// console opens" was an item no coverage check could see missing — the one
// failure this whole file exists to refuse.
export type FunctionalTestItem = {
  unit: string;
  // Where its evidence is filed — see FunctionalItem.sheet.
  sheet?: string;
  unitLabel?: LangText;
  // How a command answers it, where one does — see FunctionalItem.check.
  check?: FunctionalItem["check"];
  // What a result names it by, and it is the id where the project gave one:
  // prose is a label, not a join. See FunctionalItem.
  id?: string;
  text: LangText;
  intrusive: boolean;
  instance: string;
};

// The declaration's two accepted shapes, read as one. A bare sentence is still
// a whole item — the id and the intrusive mark are for the items that need them.
export const functionalItemOf = (x: LangText | FunctionalItem): FunctionalItem =>
  typeof x === "string" || !("text" in x) ? { text: x as LangText } : x;

export type TestUnit = {
  name: string;
  label?: LangText;
  declaration: TestDeclaration;
  sheets: string[];
};

export type TestPlan = {
  metadata: ParameterSheetInput["metadata"];
  units: TestUnit[];
  items: TestItem[];
  functional: FunctionalTestItem[];
  // ROWS NO ITEM COVERS, AND THE VALUE EACH STATES.
  //
  // A row can be outside the review's remit (`out_of_scope`) or answered by a
  // test instead of by its value (`covered_by`) and still STATE a value — and
  // another row's expected value may be a REFERENCE to it, resolved by reading
  // the model (see SKILL.md's "…and what the row expects"). Those two facts are
  // unrelated, and for as long as this list did not exist they were one: taking
  // a row out of review scope silently stopped a reference to it resolving, and
  // the row that broke was a DIFFERENT row that looked untouched.
  //
  // Only the rows no item covers, because a tested row's value is already in
  // `items`; the judge hands routers the union of the two (`ctx.stated`), so
  // nothing downstream has to know which list a row came from.
  //
  // `quiet` for a `secret` row, carrying NO value — exactly as an item does
  // (see `quiet` on TestItem). A credential is the commonest thing a project
  // puts out of review scope, so this is the ordinary case here rather than a
  // corner of it, and the plan travels to whoever runs the test. A reference to
  // such a row therefore does not resolve, which is the honest answer: nothing
  // can compare a value this file refuses to carry. Cover the referencing row
  // (`covered_by`) or put it out of scope too.
  unchecked?: { target: TestItem["target"]; expected?: string; quiet?: boolean }[];
};

// Everything the derivation left out, and why. A plan that quietly held fewer
// items than the sheet has rows would be the promise this file refuses to make.
export type TestPlanReport = {
  // Rows the project itself put outside the review's remit.
  // `component` for the same reason the items carry one: two components of a
  // sheet share a key space by design, so `sheet > key` alone renders one
  // exclusion twice — two real rows, one label, and a reader with no way to
  // tell which provider's credential each line is about.
  excluded: { unit: string; sheet: string; component?: string; key: string; reason: LangText; owner?: string; by?: "product" }[];
  // Rows this project designed and reviews, that no channel here can read back
  // — see types.ts's CoveredBy. NOT items: an item is something that should
  // have been answered, and these cannot be, by nature. Filing them as 未実施
  // would read as "not got to yet", which is the misreading the field exists to
  // remove. `functional` is the id of the test that covers each.
  coveredElsewhere: { unit: string; sheet: string; component?: string; key: string; reason: LangText; functional: string }[];
  // A per-environment row that says nothing about an environment: no value for
  // it, so there is nothing to expect and nothing to check.
  unstated: { unit: string; sheet: string; key: string; instance: string }[];
  // A control the record can show but not READ: some of the rows that spell it
  // are tested here and some are not.
  //
  // Not a coverage failure — a row left out is left out by a decision the
  // project stated (`out_of_scope`), or because a per-environment row says
  // nothing here, and both are answered elsewhere. What is lost is different:
  // a control's value is the TUPLE, so two of three fields passing says nothing
  // about which choice the screen is on, while the record still reads
  // "Brute Force Mode / permanentLockout — OK" and looks as though the control
  // had been checked. The same shape as a declared rule matching nothing: the
  // rule ran, and what it could not reach is what nobody sees.
  //
  // Per INSTANCE, because the answer differs between them: a control complete
  // in production and partial in staging is partial in staging only. Reported
  // only when part of it IS tested — a control no field of which is tested here
  // is a control this unit does not cover at all, which is what `excluded` and
  // `unstated` already say row by row.
  partialControls: {
    unit: string;
    sheet: string;
    component?: string;
    instance: string;
    control: LangText;
    tested: string[];
    missing: string[];
  }[];
};

const walkGroups = (groups: SheetGroup[] | undefined, visit: (g: SheetGroup) => void): void => {
  for (const g of groups ?? []) {
    visit(g);
    walkGroups(g.groups, visit);
  }
};

// The unit a sheet is tested as: the chapter it belongs to, or itself when it
// belongs to none. Not the chapter's PARENT — a unit is the level that holds
// sheets, which is the outermost level a reader sees.
const unitOf = (sheet: Sheet, byName: Map<string, SheetGroup>): { name: string; label?: LangText; group?: SheetGroup } => {
  const g = sheet.group === undefined ? undefined : byName.get(sheet.group);
  return g === undefined ? { name: sheet.name, label: sheet.label } : { name: g.name, label: g.label, group: g };
};

// A row's own structural address, from whichever source it carries: a simple
// parameter has one, a per-environment one has it per instance, and they are
// the same address — the environment changes the value, not where it lives.
const addressOf = (p: Parameter): string | undefined => {
  const src = "source" in p ? p.source : undefined;
  const per = "instances" in p ? p.instances?.find((i) => i.source?.path !== undefined)?.source : undefined;
  return src?.path ?? per?.path;
};

// Keyed on whether a DEFAULT was stated, never on the row's own `value`:
// materialize writes `value: ""` (a string) for a no-default entry, so an empty
// value cannot tell "no default" from "the default is the empty string".
const kindOf = (p: Parameter): TestKind =>
  p.origin === "default"
    ? p.default === undefined
      ? "default-unstated"
      : "default-in-force"
    : p.origin === "baseline"
      ? "absent"
      : "value";

const deciderOf = (p: Parameter, kind: TestKind, expected: string | undefined): TestDecider => {
  // Unstated or not, the product is who decides an unset row's value.
  if (kind === "default-in-force" || kind === "default-unstated") return "product-default";
  if (kind === "absent") return "vendor-removed";
  const shipped = "baseline" in p ? p.baseline : undefined;
  if (shipped === undefined) return "project";
  // Compared against THIS environment's expected value, not the row's, because
  // a Pattern B row can inherit the vendor's line in one environment and
  // override it in another.
  return shipped === expected ? "vendor-kept" : "vendor-changed";
};

const expectedOf = (p: Parameter, instance: string, kind: TestKind): string | undefined => {
  if (kind === "absent") return undefined;
  // Stated explicitly rather than left to `p.default` being undefined, so the
  // plan's silence here is a decision a reader can find.
  if (kind === "default-unstated") return undefined;
  if (kind === "default-in-force") return p.default;
  const per = "instances" in p ? p.instances : undefined;
  return per === undefined ? ("value" in p ? p.value : undefined) : per.find((i) => i.name === instance)?.value;
};

type Row = { p: Parameter; path: string[]; component?: string; file?: string; outOfScope?: OutOfScope; coveredBy?: CoveredBy };

const rowsOf = (sheet: Sheet): Row[] => {
  const out: Row[] = [];
  // The deployed path is the top-level category's own when it has one (a sheet
  // covering several artifacts names each of them), and the sheet's otherwise.
  const walk = (
    cats: NonNullable<Sheet["categories"]>,
    path: string[],
    inherited?: OutOfScope,
    file?: string,
    inheritedCover?: CoveredBy
  ): void => {
    for (const c of cats) {
      const oos = c.out_of_scope ?? inherited;
      // Inherited the same way `out_of_scope` is: "no channel here can read
      // this" is usually true of a whole block (a credentials category read
      // back masked) rather than of one row in it.
      const cover = c.covered_by ?? inheritedCover;
      const here = [...path, c.name];
      const where = path.length === 0 ? (c.file_path ?? sheet.file_path) : file;
      for (const p of c.params ?? []) {
        // A row's OWN deployed_file (sheet.yml, per-param) wins over the
        // category/sheet path: it is the stated, narrowest fact — the row
        // that does not follow its neighbours (a category reviewed mostly
        // through an API, one setting of which really is read from a file) —
        // the same "stated beats derived, narrowest first" order assemble.ts's
        // rawFileOf already applies when it names a category after this same
        // field. Never source.file: that is a REPO path (see resolveSource in
        // prompt.ts), while deployed_file is documented (types.ts) as always
        // the deployed file, the same address space item.file needs.
        const rowFile = p.deployed_file ?? where;
        out.push({
          p, path: here, component: here[0],
          ...(rowFile === undefined ? {} : { file: rowFile }),
          outOfScope: p.out_of_scope ?? oos,
          coveredBy: p.covered_by ?? cover,
        });
      }
      walk(c.categories ?? [], here, oos, where, cover);
    }
  };
  walk(sheet.categories ?? [], []);
  return out;
};

// The plan, and everything it left out.
//
// Throws when a unit that HAS testable rows declares nothing. That gate is the
// whole reason the declaration exists: a unit nobody wrote a method for is
// either untested by accident or untested on purpose, and only one of those is
// allowed to be silent — the one that says so.
export function buildTestPlan(input: ParameterSheetInput): { plan: TestPlan; report: TestPlanReport } {
  const byName = new Map<string, SheetGroup>();
  walkGroups(input.groups, (g) => byName.set(g.name, g));

  const units = new Map<string, TestUnit>();
  const items: TestItem[] = [];
  const report: TestPlanReport = { excluded: [], coveredElsewhere: [], unstated: [], partialControls: [] };
  // See the covered_by skip below: an environment named only by covered rows.
  const coveredInstances: { unit: string; instance: string }[] = [];
  const bare: string[] = [];
  const unchecked: NonNullable<TestPlan["unchecked"]> = [];

  for (const sheet of input.sheets) {
    // A document sheet is prose; it has no rows and nothing to test.
    if (sheet.document !== undefined) continue;
    const rows = rowsOf(sheet);
    if (rows.length === 0) continue;
    const u = unitOf(sheet, byName);
    const declaration: TestDeclaration = u.group?.test ?? sheet.test ?? {};
    const unit = units.get(u.name) ?? { name: u.name, label: u.label, declaration, sheets: [] };
    unit.sheets.push(sheet.name);
    units.set(u.name, unit);
    if (declaration.method === undefined && declaration.not_tested === undefined && !bare.includes(u.name)) {
      bare.push(u.name);
    }
    // What a row STATES, for every environment it states it in — recorded for a
    // row that produces no item, since a reference to it must still resolve.
    // Review scope and "does this row hold a value" are different questions.
    const stateWithoutItem = (row: (typeof rows)[number]): void => {
      for (const instance of sheet.instances ?? []) {
        const expected = expectedOf(row.p, instance, kindOf(row.p));
        if (expected === undefined) continue;
        unchecked.push({
          target: { sheet: sheet.name, path: row.path, key: row.p.key, instance },
          // The same withholding the item path performs, for the same reason —
          // and it is the common case here, not the exception.
          ...(row.p.secret === true ? { quiet: true as const } : { expected }),
        });
      }
    };

    // A unit that says it is not tested here still HAS its rows; what it does
    // not have is items. The statement stands in for them, in one place, where
    // the items would have been — but the rows still STATE what they state, and
    // a reference to one must resolve whatever phase this is. The third way a
    // row can produce no item, after `out_of_scope` and `covered_by`, and it
    // reached this the same way they did: by a reader of the model finding the
    // row gone and the row that broke being a different one.
    if (declaration.not_tested !== undefined) {
      for (const row of rows) stateWithoutItem(row);
      continue;
    }

    for (const row of rows) {
      if (row.outOfScope !== undefined) {
        report.excluded.push({
          unit: u.name,
          sheet: sheet.name,
          ...(row.component === undefined ? {} : { component: row.component }),
          key: row.p.key,
          reason: row.outOfScope.reason,
          ...(row.outOfScope.owner === undefined ? {} : { owner: row.outOfScope.owner }),
          ...(row.outOfScope.by === undefined ? {} : { by: row.outOfScope.by }),
        });
        stateWithoutItem(row);
        continue;
      }
      // Before `kind`, and for the same reason `out_of_scope` is: this row
      // produces no item at all. Ordered AFTER out_of_scope so a row carrying
      // both keeps the stronger claim — out of scope is not reviewed, and
      // "what covers it" is a question about a row that is.
      if (row.coveredBy !== undefined) {
        // The environments this row states a value in — recorded even though it
        // produces no item, because the functional items below are derived from
        // the environments a unit's rows name. Without this a unit whose rows
        // are ALL covered names no environment, gets no functional items, and
        // every one of its `covered_by` declarations then fails the check below
        // for naming a test that "is not there" — the test being absent only
        // because those same rows removed it.
        for (const i of sheet.instances ?? []) {
          if (expectedOf(row.p, i, kindOf(row.p)) !== undefined) coveredInstances.push({ unit: u.name, instance: i });
        }
        report.coveredElsewhere.push({
          unit: u.name,
          sheet: sheet.name,
          ...(row.component === undefined ? {} : { component: row.component }),
          key: row.p.key,
          reason: row.coveredBy.reason,
          functional: row.coveredBy.functional,
        });
        stateWithoutItem(row);
        continue;
      }
      const kind = kindOf(row.p);
      for (const instance of sheet.instances ?? []) {
        const expected = expectedOf(row.p, instance, kind);
        if (kind === "value" && expected === undefined) {
          // Pattern B, and this environment is not among the ones it names:
          // the row states nothing here, so there is nothing to check.
          report.unstated.push({ unit: u.name, sheet: sheet.name, key: row.p.key, instance });
          continue;
        }
        items.push({
          target: { sheet: sheet.name, path: row.path, key: row.p.key, instance },
          unit: u.name,
          ...(u.label === undefined ? {} : { unitLabel: u.label }),
          ...(sheet.label === undefined ? {} : { sheetLabel: sheet.label }),
          ...(row.component === undefined ? {} : { component: row.component }),
          ...(row.file === undefined ? {} : { file: row.file }),
          kind,
          decider: deciderOf(row.p, kind, expected),
          ...(row.p.container === undefined ? {} : { container: true as const }),
          ...(row.p.label === undefined ? {} : { label: row.p.label }),
          ...(row.p.composite === undefined
            ? {}
            : { control: { label: row.p.composite.control, of: row.p.composite.of, modes: row.p.composite.modes } }),
          ...(addressOf(row.p) === undefined ? {} : { address: addressOf(row.p)! }),
          ...(kind === "default-in-force" && row.p.default_method !== undefined ? { basis: row.p.default_method } : {}),
          ...(row.p.secret === true ? { quiet: true as const } : expected === undefined ? {} : { expected }),
        });
      }
    }
  }

  // Controls only PART of whose rows became items here — see
  // TestPlanReport.partialControls. Derived from the items rather than from the
  // rows, because "became an item" is the question, and every way a row can
  // fail to (excluded, states nothing in this environment, a whole sheet left
  // out) ends at the same place.
  {
    const seen = new Map<
      string,
      { unit: string; sheet: string; component?: string; instance: string; control: LangText; of: string[]; tested: Set<string> }
    >();
    for (const i of items) {
      if (i.control === undefined) continue;
      const k = [i.unit, i.target.sheet, i.component ?? "", i.target.instance, JSON.stringify(i.control.label)].join("\u0000");
      const at = seen.get(k);
      if (at === undefined)
        seen.set(k, {
          unit: i.unit,
          sheet: i.target.sheet,
          ...(i.component === undefined ? {} : { component: i.component }),
          instance: i.target.instance,
          control: i.control.label,
          of: i.control.of,
          tested: new Set([i.target.key]),
        });
      else at.tested.add(i.target.key);
    }
    for (const c of seen.values()) {
      const missing = c.of.filter((k) => !c.tested.has(k));
      if (missing.length === 0) continue;
      report.partialControls.push({
        unit: c.unit,
        sheet: c.sheet,
        ...(c.component === undefined ? {} : { component: c.component }),
        instance: c.instance,
        control: c.control,
        tested: c.of.filter((k) => c.tested.has(k)),
        missing,
      });
    }
  }

  // The functional items, once the units are known: they belong to a unit, and
  // the environments they are checked in are the ones that unit's rows name.
  // Derived from the items rather than from the sheets, so an environment no
  // row states anything in does not acquire functional items either.
  const functional: FunctionalTestItem[] = [];
  for (const unit of units.values()) {
    // No guard for a unit that says it is not tested in this phase: such a unit
    // pushed no items, so it names no environments, so this loop runs zero
    // times for it. A guard would have been a branch no test could ever see
    // taken (verifying.md R3).
    const instances = [
      ...new Set([
        ...items.filter((i) => i.unit === unit.name).map((i) => i.target.instance),
        ...coveredInstances.filter((c) => c.unit === unit.name).map((c) => c.instance),
      ]),
    ];
    for (const instance of instances) {
      for (const raw of unit.declaration.functional ?? []) {
        const f = functionalItemOf(raw);
        functional.push({
          unit: unit.name,
          ...(unit.label === undefined ? {} : { unitLabel: unit.label }),
          ...(f.id === undefined ? {} : { id: f.id }),
          ...(f.sheet === undefined ? {} : { sheet: f.sheet }),
          text: f.text,
          intrusive: f.intrusive === true,
          ...(f.check === undefined ? {} : { check: f.check }),
          instance,
        });
      }
    }
  }

  // A `covered_by` naming a functional test the unit does not have. "Covered by
  // X" where nothing is X is worse than saying nothing: the row leaves the
  // items, the record says it is covered, and no test of that name ever ran.
  // The same rule this file already applies to a unit nobody declared, and the
  // same one the recipes apply to a pattern that matched nothing.
  const missingCover = report.coveredElsewhere
    .filter((c) => !functional.some((f) => f.unit === c.unit && f.id === c.functional))
    .map((c) => {
      const has = [...new Set(functional.filter((f) => f.unit === c.unit).map((f) => f.id).filter((id): id is string => id !== undefined))];
      return `${c.sheet} > ${c.key}: covered_by "${c.functional}" — unit "${c.unit}" has ${has.length > 0 ? `${has.join(", ")}` : "no functional item with an id"}`;
    });
  if (missingCover.length > 0) {
    throw new Error(
      `covered_by names a functional test that is not there (${missingCover.length}):\n  ${missingCover.join("\n  ")}\n` +
        `A row declared covered by a test nobody runs reads as covered and is not.`
    );
  }

  if (bare.length > 0) {
    throw new Error(
      `no test declaration for ${bare.length} unit(s): ${bare.join(", ")} — ` +
        `each unit under test needs a \`test:\` in the project metadata, saying either how it is tested ` +
        `(\`method:\`) or that it is not tested in this phase and why (\`not_tested:\`). A unit nobody wrote ` +
        `either for is untested by accident or on purpose, and only the second may be silent.`
    );
  }

  return {
    plan: {
      metadata: input.metadata,
      units: [...units.values()],
      items,
      functional,
      // Omitted when empty, so a plan with nothing out of scope reads exactly
      // as it always did.
      ...(unchecked.length === 0 ? {} : { unchecked }),
    },
    report,
  };
}

// What the derivation left out, for the CLI to print. Counts first, then the
// members, because a count nobody can read is not a report (verifying.md R4).
export function formatTestPlanReport(plan: TestPlan, report: TestPlanReport): string {
  const lines: string[] = [];
  const kinds = plan.items.reduce<Record<string, number>>((n, i) => ({ ...n, [i.kind]: (n[i.kind] ?? 0) + 1 }), {});
  lines.push(
    `test plan: ${plan.items.length + plan.functional.length} item(s) across ${plan.units.length} unit(s) — ` +
      [...Object.entries(kinds).map(([k, n]) => `${n} ${k}`), ...(plan.functional.length > 0 ? [`${plan.functional.length} functional`] : [])]
        .join(", ")
  );
  for (const u of plan.units) {
    const n = plan.items.filter((i) => i.unit === u.name).length;
    const fn = plan.functional.filter((i) => i.unit === u.name).length;
    const how =
      u.declaration.not_tested !== undefined
        ? "not tested in this phase"
        : `${n + fn} item(s)${fn > 0 ? ` (${fn} functional)` : ""}`;
    lines.push(`  ${u.name}: ${how} [${u.sheets.join(", ")}]`);
  }
  if (report.coveredElsewhere.length > 0) {
    lines.push(
      `  covered by a functional test (${report.coveredElsewhere.length}): ` +
        report.coveredElsewhere.slice(0, 3).map((e) => `${e.sheet} > ${e.key} -> ${e.functional}`).join(", ") +
        (report.coveredElsewhere.length > 3 ? ", …" : "")
    );
  }
  if (report.excluded.length > 0) {
    lines.push(`  out of scope (${report.excluded.length}): ${report.excluded.slice(0, 3).map((e) => `${e.sheet} > ${e.key}`).join(", ")}${report.excluded.length > 3 ? ", …" : ""}`);
  }
  if (report.unstated.length > 0) {
    lines.push(`  states nothing in that environment (${report.unstated.length}): ${report.unstated.slice(0, 3).map((e) => `${e.sheet} > ${e.key} [${e.instance}]`).join(", ")}${report.unstated.length > 3 ? ", …" : ""}`);
  }
  if (report.partialControls.length > 0) {
    lines.push(
      `  a control only partly tested (${report.partialControls.length}): ` +
        report.partialControls
          .slice(0, 3)
          .map(
            (c) =>
              `${c.sheet} > ${pickLang(c.control, "en") ?? ""} [${c.instance}] — ${c.tested.length}/${c.tested.length + c.missing.length}, missing ${c.missing.join(", ")}`
          )
          .join("; ") + (report.partialControls.length > 3 ? "; …" : "")
    );
  }
  return lines.join("\n");
}
