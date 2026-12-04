// Project metadata provider: a single YAML file (opt-in, ctx.project)
// that documents parameters in project terms and wins over every other source.
// Also carries one assembler-only hint (per-param category) that enrich()
// itself ignores — a project's build.ts reads loadProjectMeta() directly for
// that. Dictionary bindings (which product a sheet's keys match against) stay
// in build.yml (spec.ts's BuildSpec.sheets[].dictionaries) — that is a
// data-SOURCE fact, not a display one. `categories` (a sheet's top-level tab
// display order) and `under_key` (the ansible recipe's provenance column) are
// display facts and live here instead (P7): a CLI feature that lets a reader
// pick or create a category interactively writes exactly one file this way —
// splitting the assignment (sheet.yml) from the tab order (build.yml) made a
// dropped second write a silent "ghost tab" (a category nobody declared
// showing up with no error). See categoriesForSheet/underKeyForSheet below.

import { parse } from "yaml";
import { suggestNearest } from "../schema-errors.js";
import { registerMetadataProvider, type MetadataProvider, type MetadataContext, type MetadataQuery, type MetadataResult, type LangText } from "../metadata.js";
import type { TestDeclaration } from "../types.js";

export type ProjectMetaParam = {
  // Assembler-only hint: which category this project key belongs to. NOT
  // returned by resolve() — enrich() never touches sheet/category structure.
  //
  // `null` is not "unset": it is the project declaring that this row belongs
  // to NO category — it is about the component as a whole, and files directly
  // under the component heading, above every category. Same undefined/null
  // distinction `dict_key` below draws, for the same reason: a fact somebody
  // stated must be told apart from one nobody has stated yet. Only meaningful
  // on a sheet with more than one component (a single-component sheet IS that
  // component, so the level is collapsed and there is nothing above its
  // categories) — assemble.ts errors otherwise rather than guessing.
  //
  // A LIST is a path: `[Tokens, Access tokens]` files the row under an "Access
  // tokens" category nested inside "Tokens". Only the first segment is a tab,
  // so only it belongs in the sheet's `categories:` declaration. A one-element
  // list and a bare string mean the same thing.
  category?: string | string[] | null;
  // Where THIS row's value is written on the host, overriding whatever its
  // dictionary binding says (metadata.ts's DictionaryBinding.deployed_file).
  // For the row that does not follow its neighbours: one variable out of a
  // sysctl set that ends up in a different file. Read only by
  // `group_by: file`.
  deployed_file?: string;
  // string: a true alias (see bind.ts). null: an explicit severance — this
  // key is declared to bind to nothing. undefined: not declared.
  dict_key?: string | null;
  description?: LangText;
  remarks?: LangText;
  out_of_scope?: { reason: LangText; owner?: string };
  // No channel here can read this row's value back, and the named functional
  // test is what covers it instead — see types.ts's CoveredBy.
  covered_by?: { reason: LangText; functional: string };
  // This value is a credential (see types.ts's ParameterBase.secret). The
  // project is usually the only one that can say so: a product's option
  // registry rarely marks its own secrets, and the one measured here does not
  // mark any.
  secret?: boolean;
};

// A row named by a product key via `keyMap` (assemble.ts) surfaces its
// backing Ansible variable as a muted sub-line under the parameter key (see
// assemble.ts's ColumnDefinition place: "under_key"); `id` is also the `Parameter.extra`
// field name that variable is stored under, so it doubles as data plumbing,
// not pure display — but which column header a reader sees for it IS a
// display decision, hence sheet.yml, not build.yml.
export type UnderKeyMeta = { id: string; label: { ja: string; en: string } };

// A single sheet's own `params:` namespace, under `sheets:` below, plus that
// sheet's own display config (top-level tab order, under_key column) — see
// this file's header for why both moved here from build.yml.
export type ProjectMetaSheetDoc = {
  categories?: string[];
  under_key?: UnderKeyMeta;
  // Which group this sheet is read under (types.ts's Sheet.group), naming an
  // entry of the doc's top-level `groups:`. A display fact like `label`, and in
  // the same file for the same reason.
  group?: string;
  // This sheet's components are comparable side by side (Sheet.compare_components).
  // `"always"` additionally means the sheet opens that way and offers no toggle:
  // a sheet that exists only to compare has no stacked reading to go back to.
  compare_components?: boolean | "always";
  // WHICH ENVIRONMENT ANSWERS WHICH, where the components being compared do not
  // share one (Sheet.compare_instances).
  //
  // A migration is the case: an on-premises `dev`/`prod` becoming a cloud
  // `local`/`poc` shares no environment NAME, so each side's cell stacks its
  // own environments and the reader is left to guess whether the first line of
  // one answers the first line of the other. The side-by-side view's whole
  // claim is that a row can be read ACROSS, and without this that claim is
  // false the moment the names differ.
  //
  // A LIST OF PAIRS, old side first, reading the same direction the comparison
  // does — and a list rather than a map so a third component is another column
  // of the same table rather than new syntax.
  //
  // Display only: it orders the stacked lines so line k is pair k, and is
  // printed once under the sheet's title so the correspondence is stated rather
  // than left to be inferred from an order. Nothing about what is compared,
  // joined or judged changes.
  compare_instances?: string[][];
  // How this sheet's rows are HEADED. Absent is the default and the safe one:
  // one category per deployed file, rows in the file's own order.
  //
  //   absent            the file is the heading; the file's own structure is
  //                     the only thing that reorders rows, so a block and its
  //                     contents stay together
  //   categories        the dictionary's groups are the headings, no file
  //                     heading. For a unit whose file is how it SHIPS rather
  //                     than what it IS — a realm imported once from a JSON
  //                     seed lives in a database afterwards, and is reviewed
  //                     against the admin console whose tabs these groups are.
  //                     Underivable: no tool can tell a living config from a
  //                     one-shot import by looking at the file or its format.
  //   file+categories   the file heads, the dictionary's groups sub-head it.
  //                     For a flat file long enough that one table is a wall.
  //
  // Grouping by anything other than the file can separate a row from the block
  // it is written in — the dictionary classifies a directive by what implements
  // it, which is orthogonal to where it sits — so both grouped layouts are
  // opt-in and the build reports what each one cost.
  layout?: "categories" | "file+categories";
  // How DEEP a bound dictionary's own grouping is followed on this sheet.
  //
  // A dictionary's `group` is a PATH, mirroring the product's own console: a
  // Keycloak client's `standardFlowEnabled` is filed under
  // `Settings / Capability config`. A sheet that wants the head of that and no
  // more had no way to say so and had to restate the head on every row —
  // measured on one real spec, seven `category:` declarations that were not
  // disagreements about WHERE a row belongs, only about how deep to go, and
  // each one an opportunity to file a row away from its own siblings (which is
  // how a feature's settings once ended up split across two tabs there).
  //
  // Undeclared = the whole path, which is what every sheet had before.
  // Join this sheet's components by KEY, wherever each files it. For a
  // comparison whose two sides are different PRODUCTS — an incumbent
  // PostgreSQL against the managed engine replacing it — each brings its own
  // grouping vocabulary, and a join on the category path finds nothing in
  // common however much the keys agree. `categories_from` cannot answer it:
  // it resolves a row's category through that row's own binding, and a row
  // materialized into one component has no binding in the other.
  compare_by_key?: boolean;
  // Unset rows ARE this sheet's content, so it opens with them shown rather
  // than behind the toggle. For a sheet whose rows all come from a dictionary
  // ledger — a comparison of two products' defaults, a catalog — every row is
  // unset by construction, and without this the page opens blank under its own
  // title. `dict-view.ts` has set it on the sheets it builds since it existed;
  // this is the same statement, available to a project.
  unset_is_content?: boolean;
  category_depth?: number;
  // Kept ONLY so a sheet still declaring it fails loudly: its meaning inverted
  // when the file layout became the default, and a key that silently means the
  // opposite of what its author intended is worse than one that is gone.
  group_by?: "file";
  // Which component's view of the product decides where a row is FILED, when
  // the components do not agree.
  //
  // A comparison sheet binds one dictionary per component. Two releases of one
  // product group the same field differently — Keycloak 19's client dictionary
  // files nearly everything under "Clients", 26's mirrors the console's own
  // tabs — so the same row lands under two paths, and a view that groups by
  // path shows it as two half-empty rows instead of one comparison. That is
  // the exact opposite of what the sheet is for.
  //
  // Naming the component that governs is a judgement — usually the release
  // being migrated TO, because that is the structure the reader will be using
  // afterwards — so it is declared rather than picked by a rule. Undeclared
  // and disagreeing is an error (assemble.ts): the old behaviour was to split
  // the rows and say nothing.
  categories_from?: string;
  // The sheet's display text (Sheet.label). Here rather than in build.yml for
  // the same reason `categories`/`under_key` are: it is a fact about how the
  // sheet is READ, not about where its rows come from, and the reviewer-facing
  // prose of this project lives in one file.
  label?: LangText;
  params: Record<string, ProjectMetaParam>;
  // Per-component params, for a sheet holding more than one. The same leak
  // `sheets:` closed one level up: on a sheet whose rows are named by the
  // product's own field, two components SHARE those names — two Keycloak
  // clients both have `redirectUris[0]` — so a single flat table makes one
  // client's remarks ("this is the SAML SP's ACS URL") appear on the other's
  // row, looking authored rather than leaked.
  //
  // Resolved component-first, then the sheet-wide table: a field means the
  // same thing on every component of one product, so its DESCRIPTION belongs
  // in `params:` once, while the reason THIS component was set that way
  // belongs under the component. Neither has to restate the other.
  components?: Record<string, { params: Record<string, ProjectMetaParam> }>;
};

// Flat (`params`) is a single spec-wide namespace: two sheets that happen to
// share a key (e.g. two sheets reading the same group_vars file) share its
// category/description too — which is exactly how a key that leaked from one
// sheet's extraction into another's (a missing `exclude:` filter, say) can
// come out looking legitimately documented under the WRONG sheet's metadata,
// with no error. `sheets` closes that: each sheet's `params:` is its own
// namespace, keyed by sheet name, so a leaked key finds nothing under its
// actual sheet and the existing "no category"/"no description" strict gates
// name it. Only one of the two may be set — see loadProjectMeta — a flat
// fallback under `sheets` would silently reopen the same hole. `categories`/
// `under_key` at this (flat) level are the single-sheet (Level 0) equivalent
// of the per-sheet fields above — a flat doc only ever backs one sheet, so
// there is nothing to namespace.
export type SheetGroupDecl = { name: string; label?: LangText };

export type ProjectMetaDoc = {
  categories?: string[];
  under_key?: UnderKeyMeta;
  label?: LangText;
  // The flat form of this file is the single-sheet shorthand for `sheets:`, so
  // it declares the same layout the same way — see ProjectMetaSheetDoc.layout.
  // Without this a project using the shorthand had no way to ask for either
  // grouped layout at all, which would have made the shorthand mean something
  // the long form does not.
  layout?: "categories" | "file+categories";
  // The flat form's own `category_depth` — same meaning as the per-sheet one.
  category_depth?: number;
  params?: Record<string, ProjectMetaParam>;
  sheets?: Record<string, ProjectMetaSheetDoc>;
  // The sheet groups this document uses, IN READING ORDER (types.ts's
  // SheetGroup). Optional: a document that declares none, and sheets that name
  // none, stay a flat tab strip exactly as before.
  //
  // Declaring it is what buys the order — derived-from-first-appearance would
  // silently reshuffle the whole header the day a sheet is added in the middle
  // — and, once declared, it is checked BOTH ways like every other list here:
  // a sheet naming a group nobody declared, and a declared group no sheet uses,
  // are both errors rather than a tab that quietly appears or quietly does not.
  groups?: SheetGroupMeta[];
  // How this document is READ. `tabs` (the default, and every document before
  // this) is the horizontal strip: right for a handful of sheets. `book` is a
  // document SET — requirements, design, build, test — read as chapters, with
  // a tree beside the text instead of a strip above it.
  // Chapter numbers (1.2.3), on by default in `book` — a document set is cited
  // by chapter, and a set without numbers reads as unfinished. Off for the
  // projects that never number, so nobody has to look at a number they will not
  // use. Never an ID: the numbers are DERIVED from declaration order, so
  // inserting a chapter moves every one after it, while the anchors and the
  // links keep using names.
  numbering?: boolean;
};

// A chapter, and the chapters inside it (types.ts's SheetGroup).
// `test` is carried verbatim into the model's own groups (see assemble.ts,
// which emits `declaredGroups` as they are read) because it is what the unit
// test's plan is derived against — the one part of that document nothing can
// derive. See testplan.ts.
export type SheetGroupMeta = { name: string; label?: LangText; groups?: SheetGroupMeta[]; test?: TestDeclaration };

// A `category:` list is a path, and every segment of it has to be a real name.
// Checked once at load, where the file can be named, rather than per row deep
// inside assembly: `category: []` is the interesting case — it looks like
// "no category" but `null` already means that, and the two must not be one
// spelling apart.
function checkCategoryPaths(params: Record<string, ProjectMetaParam> | undefined, where: string, path: string): void {
  for (const [key, param] of Object.entries(params ?? {})) {
    const c = param?.category;
    if (!Array.isArray(c)) continue;
    if (c.length === 0) {
      throw new Error(
        `project metadata ${path}: ${where}"${key}" has an empty category list. ` +
          `Write the path it belongs under, or "category: null" to say it belongs to no category at all.`
      );
    }
    const bad = c.findIndex((seg) => typeof seg !== "string" || seg.trim() === "");
    if (bad !== -1) {
      throw new Error(
        `project metadata ${path}: ${where}"${key}" has an empty or non-string category path segment at position ${bad + 1} ` +
          `(${JSON.stringify(c)}).`
      );
    }
  }
}

// `group_by: file` asked for the layout that is now the default, so a spec
// still carrying it means the opposite of what its author wrote. Kept as a
// loud failure rather than quietly honoured or quietly ignored — a
// silently-ignored declaration once erased environment differences here, and
// the message does the migration rather than describing it.
function checkLayout(name: string, s: Partial<ProjectMetaSheetDoc> | undefined, path: string): void {
  if (s?.group_by !== undefined) {
    throw new Error(
      `project metadata ${path}: sheet "${name}" declares "group_by: ${String(s.group_by)}", which no longer exists. ` +
        `Heading rows by the file they are written in is now the default — delete the line. ` +
        `To sub-head that file by the dictionary's groups, write "layout: file+categories" instead.`
    );
  }
  const layout = s?.layout;
  if (layout !== undefined && layout !== "categories" && layout !== "file+categories") {
    throw new Error(
      `project metadata ${path}: sheet "${name}" has "layout: ${String(layout)}". ` +
        `Write "categories" (the dictionary's groups head the rows, no file heading), ` +
        `"file+categories" (the file heads, its groups sub-head), or omit it for the default ` +
        `(one category per file, rows in the file's own order).`
    );
  }
}

// A document is read ONE way now — the chapter tree — so `nav:` decides
// nothing. A declaration that decides nothing is exactly what this project
// refuses to leave silent: it reads as a setting somebody is relying on.
function checkNav(doc: unknown, path: string): void {
  if ((doc as { nav?: unknown }).nav !== undefined) {
    console.warn(
      `${path}: nav: no longer does anything — the chapter tree is the document's only navigation. Remove it.`
    );
  }
}

// Every field each level of sheet.yml accepts.
//
// build.yml has had `additionalProperties: false` since a single typo'd
// `category:` produced a ghost tab with no error (see spec.ts). sheet.yml never
// grew the same guard, and its loader rebuilds each level from an allow-list —
// so an unknown field was not rejected, it was SILENTLY DROPPED, and the build
// went on to produce a different document while reporting "0 warn, 0 error".
// Measured: misspelling one field changed the model and nothing said so.
//
// `nav:` is checked separately and with a better message (checkNav), so it is
// listed here to keep this from claiming it first.
const DOC_FIELDS = ["categories", "under_key", "label", "layout", "category_depth", "params", "sheets", "groups", "numbering", "nav"] as const;
const SHEET_FIELDS = [
  "categories", "under_key", "group", "compare_components", "compare_instances", "compare_by_key", "unset_is_content", "layout", "category_depth",
  "group_by", "categories_from", "label", "params", "components",
] as const;
const COMPONENT_FIELDS = ["params"] as const;
const PARAM_FIELDS = ["category", "deployed_file", "dict_key", "description", "remarks", "out_of_scope", "covered_by", "secret"] as const;

// A compile-time twin of each list: a field added to the type and forgotten
// here fails to build rather than becoming the next silently-dropped one.
type Empty<T extends never> = T;
type _DocCovers = Empty<Exclude<keyof ProjectMetaDoc, (typeof DOC_FIELDS)[number]>>;
type _SheetCovers = Empty<Exclude<keyof ProjectMetaSheetDoc, (typeof SHEET_FIELDS)[number]>>;
type _ParamCovers = Empty<Exclude<keyof ProjectMetaParam, (typeof PARAM_FIELDS)[number]>>;

function unknownFields(
  node: unknown,
  known: readonly string[],
  where: string,
  out: string[]
): void {
  if (!node || typeof node !== "object" || Array.isArray(node)) return;
  for (const k of Object.keys(node as Record<string, unknown>)) {
    if (known.includes(k)) continue;
    const near = suggestNearest(k, [...known]);
    out.push(`  ${where}: "${k}"${near === undefined ? "" : ` — did you mean "${near}"?`}`);
  }
}

// Every unknown field in the document, collected before throwing: a file that
// misspelled two must not make the author fix one and run again to find the
// next.
function checkFields(doc: Partial<ProjectMetaDoc>, path: string): void {
  const bad: string[] = [];
  unknownFields(doc, DOC_FIELDS, "(top level)", bad);
  for (const [name, sheet] of Object.entries(doc.sheets ?? {})) {
    unknownFields(sheet, SHEET_FIELDS, `sheet "${name}"`, bad);
    for (const [key, param] of Object.entries(sheet?.params ?? {})) {
      unknownFields(param, PARAM_FIELDS, `sheet "${name}" param "${key}"`, bad);
    }
    for (const [comp, c] of Object.entries(sheet?.components ?? {})) {
      unknownFields(c, COMPONENT_FIELDS, `sheet "${name}" component "${comp}"`, bad);
      for (const [key, param] of Object.entries(c?.params ?? {})) {
        unknownFields(param, PARAM_FIELDS, `sheet "${name}" component "${comp}" param "${key}"`, bad);
      }
    }
  }
  for (const [key, param] of Object.entries(doc.params ?? {})) {
    unknownFields(param, PARAM_FIELDS, `param "${key}"`, bad);
  }
  if (bad.length > 0) {
    throw new Error(
      `project metadata ${path}: ${bad.length} field(s) this file does not define. ` +
        `An unknown field here was silently dropped, so the build produced a different document and said nothing:\n${bad.join("\n")}`
    );
  }
}

export function loadProjectMeta(path: string, readFile: (path: string) => string | null): ProjectMetaDoc {
  const content = readFile(path);
  if (content === null) throw new Error("project metadata not found: " + path);
  const doc = (parse(content) ?? {}) as Partial<ProjectMetaDoc>;
  checkFields(doc, path);
  if (doc.sheets && doc.params) {
    throw new Error(
      `project metadata ${path}: "sheets:" and top-level "params:" cannot both be set. ` +
        `A file using "sheets:" has no flat fallback — namespace every param under its own sheet ` +
        `(a mix would silently let one sheet's params be read as another's).`
    );
  }
  if (doc.sheets) {
    checkLayout("(top level)", doc as Partial<ProjectMetaSheetDoc>, path);
    const sheets: Record<string, ProjectMetaSheetDoc> = {};
    for (const [name, s] of Object.entries(doc.sheets)) {
      checkCategoryPaths(s?.params, `sheet "${name}" param `, path);
      checkLayout(name, s, path);
      for (const [component, c] of Object.entries(s?.components ?? {})) {
        checkCategoryPaths(c?.params, `sheet "${name}" component "${component}" param `, path);
      }
      sheets[name] = {
        params: s?.params ?? {},
        ...(s?.categories ? { categories: s.categories } : {}),
        ...(s?.under_key ? { under_key: s.under_key } : {}),
        ...(s?.label ? { label: s.label } : {}),
        ...(s?.group ? { group: s.group } : {}),
        ...(s?.compare_components ? { compare_components: s.compare_components === "always" ? ("always" as const) : true } : {}),
        ...(s?.compare_instances === undefined || s.compare_instances.length === 0 ? {} : { compare_instances: s.compare_instances }),
        ...(s?.layout ? { layout: s.layout } : {}),
        ...(s?.compare_by_key !== undefined ? { compare_by_key: s.compare_by_key } : {}),
        ...(s?.unset_is_content !== undefined ? { unset_is_content: s.unset_is_content } : {}),
        ...(s?.category_depth !== undefined ? { category_depth: s.category_depth } : {}),
        ...(s?.categories_from ? { categories_from: s.categories_from } : {}),
        ...(s?.components ? { components: s.components } : {}),
      };
    }
    // A document-level `layout:` beside `sheets:` is the whole document's
    // default — a project whose sheets all want one layout says it once. Carried
    // rather than dropped: a declaration this loader silently discarded would be
    // a line the author wrote, the build read, and nobody honoured.
    checkGroupNames(doc, path);
    checkNav(doc, path);
    return {
      sheets,
      ...(doc.groups ? { groups: doc.groups } : {}),
      ...(doc.layout ? { layout: doc.layout } : {}),
      ...(doc.category_depth === undefined ? {} : { category_depth: doc.category_depth }),
      ...(doc.numbering === undefined ? {} : { numbering: doc.numbering }),
    };
  }
  checkCategoryPaths(doc.params, "param ", path);
  checkLayout("(top level)", doc as Partial<ProjectMetaSheetDoc>, path);
  checkGroupNames(doc, path);
  checkNav(doc, path);
  return {
    params: doc.params ?? {},
    ...(doc.groups ? { groups: doc.groups } : {}),
    ...(doc.numbering === undefined ? {} : { numbering: doc.numbering }),
    ...(doc.categories ? { categories: doc.categories } : {}),
    ...(doc.under_key ? { under_key: doc.under_key } : {}),
    ...(doc.label ? { label: doc.label } : {}),
    ...(doc.layout ? { layout: doc.layout } : {}),
    ...(doc.category_depth === undefined ? {} : { category_depth: doc.category_depth }),
  };
}

// Every check downstream (bindDrafts/fileDrafts/enrich, in assemble.ts) reads
// a project key by first resolving THIS SHEET's own params table — flat docs
// have one table shared by every sheet (`sheet` is ignored), `sheets:` docs
// have one table per sheet (an unknown/undeclared sheet name resolves to an
// empty table, not a fallback to any other sheet's).
export function paramsForSheet(doc: ProjectMetaDoc, sheet: string | undefined): Record<string, ProjectMetaParam> {
  if (doc.sheets) return (sheet !== undefined ? doc.sheets[sheet]?.params : undefined) ?? {};
  return doc.params ?? {};
}

// One row's project metadata: the component's own entry FIELD-MERGED over the
// sheet-wide one, so a component can add a `remarks` without restating the
// `description` that is true of every component, or override a field where it
// genuinely differs. A row with no component, or a sheet with no `components:`,
// reads exactly as before.
export function paramForRow(
  doc: ProjectMetaDoc,
  sheet: string | undefined,
  component: string | undefined,
  key: string
): ProjectMetaParam | undefined {
  const wide = paramsForSheet(doc, sheet)[key];
  if (component === undefined || !doc.sheets || sheet === undefined) return wide;
  const own = doc.sheets[sheet]?.components?.[component]?.params?.[key];
  if (!own) return wide;
  return wide ? { ...wide, ...own } : own;
}

// Every (component, key) pair the project declares for a sheet, for the
// "described but never produced" check — a component-scoped entry that names a
// key no row produced is exactly as wrong as a sheet-wide one, and was
// invisible while only the flat table was walked.
export function componentParamsForSheet(
  doc: ProjectMetaDoc,
  sheet: string | undefined
): { component: string; key: string }[] {
  if (!doc.sheets || sheet === undefined) return [];
  const out: { component: string; key: string }[] = [];
  for (const [component, c] of Object.entries(doc.sheets[sheet]?.components ?? {})) {
    for (const key of Object.keys(c.params ?? {})) out.push({ component, key });
  }
  return out;
}

// How this sheet groups a row that the project does not categorise by hand.
//
// `file` means: by the file the row is WRITTEN IN. That is how an incumbent
// paper parameter sheet is organised — one sheet per configuration file, its
// directives listed in the order the file states them — and for a product
// whose own grouping is unusable as a review split it is better than either
// alternative. Apache's is the case that forced this: httpd's dictionary
// `group` is the MODULE a directive belongs to (`core`, `mpm_common`), so
// grouping by it collapses General, KeepAlive and Logging into one "core" tab,
// and the only way out was 39 hand-written category lines.
//
// Only rows that HAVE a file are affected. A product default nobody set is
// written nowhere, so it keeps the fallback it already had.
export function layoutForSheet(doc: ProjectMetaDoc, sheet: string | undefined): "file" | "categories" | "file+categories" {
  if (!doc.sheets || sheet === undefined) return doc.layout ?? "file";
  return doc.sheets[sheet]?.layout ?? doc.layout ?? "file";
}

// How many levels of a bound dictionary's group path this sheet follows.
// Undefined = all of them.
export function categoryDepthForSheet(doc: ProjectMetaDoc, sheet: string | undefined): number | undefined {
  const d = !doc.sheets || sheet === undefined ? doc.category_depth : (doc.sheets[sheet]?.category_depth ?? doc.category_depth);
  return d !== undefined && d > 0 ? d : undefined;
}

// Whether this sheet heads its rows by the file they are written in. True for
// the default and for `file+categories`; the dictionary's groups sub-head the
// latter, they do not replace the file.
export function groupsByFile(doc: ProjectMetaDoc, sheet: string | undefined): boolean {
  return layoutForSheet(doc, sheet) !== "categories";
}

// The components this sheet's metadata declares a block for. Compared against
// the components the sheet actually PRODUCED (assemble.ts), the same two-way
// check `component: names:` has on the build.yml side: a block for a component
// no row belongs to is documentation applying to nothing, and the ordinary
// "unused param" check cannot see it — those keys (`enabled`, `protocol`) exist
// on the sheet under a DIFFERENT component, so every one of them looks used.
export function declaredComponentsForSheet(doc: ProjectMetaDoc, sheet: string | undefined): string[] {
  if (!doc.sheets || sheet === undefined) return [];
  return Object.keys(doc.sheets[sheet]?.components ?? {});
}

// This sheet's own declared top-level tab display order (see this file's
// header). Empty = nothing declared, so the caller (assemble.ts's fileDrafts)
// falls back to first-appearance order and skips the ghost-tab check
// entirely — a sheet that never declares one stays exactly as free as before.
export function categoriesForSheet(doc: ProjectMetaDoc, sheet: string | undefined): string[] {
  if (doc.sheets) return (sheet !== undefined ? doc.sheets[sheet]?.categories : undefined) ?? [];
  return doc.categories ?? [];
}

// Whether this sheet declares its components comparable (Sheet.compare_components).
// Whether this sheet's components are joined by KEY rather than by category
// path — see the per-sheet `compare_by_key`.
// Whether this sheet's unset rows are its content — see `unset_is_content`.
export function unsetIsContentForSheet(doc: ProjectMetaDoc, sheet: string | undefined): boolean {
  if (!doc.sheets || sheet === undefined) return false;
  return doc.sheets[sheet]?.unset_is_content === true;
}

export function compareByKeyForSheet(doc: ProjectMetaDoc, sheet: string | undefined): boolean {
  if (!doc.sheets || sheet === undefined) return false;
  return doc.sheets[sheet]?.compare_by_key === true;
}

export function compareComponentsForSheet(doc: ProjectMetaDoc, sheet: string | undefined): boolean | "always" {
  return (doc.sheets && sheet !== undefined ? doc.sheets[sheet]?.compare_components : undefined) ?? false;
}

// …and which environment of one component answers which of another — see
// ProjectMetaSheetDoc.compare_instances.
export function compareInstancesForSheet(doc: ProjectMetaDoc, sheet: string | undefined): string[][] | undefined {
  const pairs = doc.sheets && sheet !== undefined ? doc.sheets[sheet]?.compare_instances : undefined;
  return pairs === undefined || pairs.length === 0 ? undefined : pairs;
}

// The component whose dictionary decides every row's category on this sheet,
// when one is declared — see ProjectMetaSheetDoc.categories_from.
export function categoriesFromForSheet(doc: ProjectMetaDoc, sheet: string | undefined): string | undefined {
  return doc.sheets && sheet !== undefined ? doc.sheets[sheet]?.categories_from : undefined;
}

// This sheet's own group id, if any (Sheet.group). A flat doc describes one
// sheet, and one sheet is not something to group, so only a `sheets:` doc can
// answer this.
export function groupForSheet(doc: ProjectMetaDoc, sheet: string | undefined): string | undefined {
  return doc.sheets && sheet !== undefined ? doc.sheets[sheet]?.group : undefined;
}

// The document's declared groups, in reading order — the tree as written.
// Empty when it declares none.
export function sheetGroups(doc: ProjectMetaDoc): SheetGroupMeta[] {
  return doc.groups ?? [];
}

// Every group of the tree, flattened, with the path that leads to it. What the
// two-way checks are stated in terms of: a name is referenced by a sheet
// wherever in the tree it sits, so "declared" and "used" are questions about
// the whole tree, never about one level of it.
export function flattenGroups(groups: SheetGroupMeta[] | undefined, path: string[] = []): { group: SheetGroupMeta; path: string[] }[] {
  return (groups ?? []).flatMap((g) => [{ group: g, path: [...path, g.name] }, ...flattenGroups(g.groups, [...path, g.name])]);
}

// A sheet names its group by NAME and by nothing else, so the same name twice
// anywhere in the tree is two chapters that would silently become one place.
// Checked at load, where the file can be named.
export function checkGroupNames(doc: ProjectMetaDoc, path: string): void {
  const seen = new Map<string, number>();
  for (const { group } of flattenGroups(doc.groups)) seen.set(group.name, (seen.get(group.name) ?? 0) + 1);
  const twice = [...seen].filter(([, n]) => n > 1).map(([name]) => name);
  if (twice.length > 0) {
    throw new Error(
      `project metadata ${path}: group name(s) declared more than once: ${twice.join(", ")}. ` +
        `A sheet names its group by name alone, so two chapters with one name are one place — rename one of them.`
    );
  }
}

// This sheet's own display text, if any (Sheet.label). A flat doc describes one
// sheet, so its top-level `label:` is that sheet's — same shape as
// categoriesForSheet.
export function labelForSheet(doc: ProjectMetaDoc, sheet: string | undefined): LangText | undefined {
  if (doc.sheets) return sheet !== undefined ? doc.sheets[sheet]?.label : undefined;
  return doc.label;
}

// This sheet's own under_key column declaration (id + bilingual label), if
// any — see UnderKeyMeta above.
export function underKeyForSheet(doc: ProjectMetaDoc, sheet: string | undefined): UnderKeyMeta | undefined {
  if (doc.sheets) return sheet !== undefined ? doc.sheets[sheet]?.under_key : undefined;
  return doc.under_key;
}

// A `sheets:` doc naming a sheet this build has no SheetInputs for is always a
// mistake (a stale name after a rename, a typo) — same discipline as
// assemble.ts's own `dictionaries` sheet-name check, which this mirrors.
export function checkProjectMetaSheets(doc: ProjectMetaDoc, knownSheets: Iterable<string>): void {
  if (!doc.sheets) return;
  const known = new Set(knownSheets);
  const unknown = Object.keys(doc.sheets).filter((s) => !known.has(s));
  if (unknown.length > 0) {
    throw new Error(
      `project metadata: sheets: names sheet(s) this build has no sheet for: ${unknown.join(", ")} ` +
        `(sheets: ${[...known].join(", ") || "(none)"})`
    );
  }
}

function cachedProjectMeta(path: string, ctx: MetadataContext): ProjectMetaDoc {
  const cacheKey = "project:" + path;
  const cached = ctx.cache.get(cacheKey);
  if (cached) return cached as ProjectMetaDoc;
  const doc = loadProjectMeta(path, ctx.readFile);
  ctx.cache.set(cacheKey, doc);
  return doc;
}

const projectProvider: MetadataProvider = {
  name: "project",
  priority: 100,
  resolve(query: MetadataQuery, ctx: MetadataContext): MetadataResult | undefined {
    if (!ctx.project) return undefined;
    const doc = cachedProjectMeta(ctx.project, ctx);
    // The component, when the sheet has more than one, is the OUTERMOST level
    // of a row's category path (assemble.ts's fileDrafts) — so the path's head
    // is where to look, with no extra field threaded through the query.
    //
    // Only honoured when it names a component this sheet actually DECLARES:
    // on a single-component sheet the level is collapsed and the head is an
    // ordinary category, and treating that as a component id would read a
    // table nobody wrote. A miss falls back to the sheet-wide params, which is
    // every sheet that predates this.
    const head = query.categoryPath?.[0];
    const declared = query.sheet !== undefined && head !== undefined && doc.sheets?.[query.sheet]?.components?.[head] !== undefined;
    const p = paramForRow(doc, query.sheet, declared ? head : undefined, query.key);
    if (!p) return undefined;
    // `p.dict_key` is NOT returned here: it is read directly off project
    // metadata by the single bind pass (bind.ts's bindKey, driven by
    // assemble.ts's bindDrafts or enrich.ts's standalone pass), never routed
    // through a provider result — see MetadataQuery.binding.
    return {
      // Carry the full LangText through; the viewer resolves the display
      // language at render time (see dictionary provider).
      description: p.description,
      remarks: p.remarks,
      out_of_scope: p.out_of_scope,
      covered_by: p.covered_by,
      secret: p.secret,
      provenance: "project",
    };
  },
};
registerMetadataProvider(projectProvider);
