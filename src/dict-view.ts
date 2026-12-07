// A product dictionary as a sheet of its own: every entry a row, read by itself
// — no project, no sheet.yml, no binding — so a dictionary can be browsed, and
// two versions of one product compared, without building a dummy project around
// them.
//
// Not `materializeDrafts` (assemble.ts), deliberately. That function answers
// "which of this product's settings does a PROJECT leave unset", and its three
// gates are right for that ledger and wrong for a catalog: it refuses a
// `coverage: partial` dictionary (a catalog of what someone wrote down is
// exactly what is being asked for here, and the page says so by being named
// after the dictionary), it skips `kind: container` entries (no value to
// assert as a default), and it drops entries with no default. Each of those
// loses a row, and losing a row is the failure this project exists to prevent.
// Here every entry is a row; nothing is excluded, so nothing needs a count of
// what was.
//
// The facts reach the rows through the SAME path every sheet uses: a Binding per
// key, then `enrich()`. A second copy of "which dictionary field lands in which
// row field" would be the thing that drifts the next time a field is added.
//
// Pure over its inputs: the file system arrives as `readFile`.

import type { Binding } from "./bind.js";
import { optionsText } from "./diff.js";
import { enrich } from "./enrich.js";
import {
  findDictionary,
  type DictionaryDoc,
  type DictionaryParam,
  readingFor,
  type ReadingMethod,
} from "./providers/dictionary.js";
import "./providers/index.js";
import {
  type Category,
  type ColumnDefinition,
  type LangText,
  type Parameter,
  type ParameterSheetInput,
  type SimpleParameter,
} from "./types.js";

// `<product>@<version>.yml`. The product is everything before the FIRST `@` (a
// product name has none) and the version everything after it, because a version
// may itself hold dots, dashes and plus signs (`252-67.el9_8.4`).
const DICTIONARY_FILE = /^([^@]+)@(.+)\.yml$/;

export type DictionaryFileName = { product: string; version: string; dir: string };

// What a row says about where its default came from — the SAME two fields the
// dictionary metadata provider writes, written here too because a per-variant
// row has its default set before enrich runs and enrich only fills what is
// empty. Shared so the catalog and the provider cannot credit one differently.
function defaultCredit(
  doc: DictionaryDoc,
  entry: DictionaryParam
): { default_from?: string; default_method?: ReadingMethod } {
  const r = readingFor(doc, entry, "default") ?? readingFor(doc, entry, "shipped");
  if (r === undefined) return {};
  return {
    // Only a PACKAGED reading names a file worth putting on the row: every
    // other method's locator is a command or a document, which the method
    // itself already says.
    ...(r.method === "packaged" ? { default_from: r.locator } : {}),
    default_method: r.method,
  };
}

export function parseDictionaryFileName(path: string): DictionaryFileName {
  const slash = path.lastIndexOf("/");
  const dir = slash === -1 ? "." : path.slice(0, slash) || "/";
  const base = slash === -1 ? path : path.slice(slash + 1);
  if (base.endsWith(".overlay.yml")) {
    throw new Error(
      `${path}: this is an overlay. Name the dictionary it overlays (${base.replace(/\.overlay\.yml$/, ".yml")}); ` +
        `an overlay beside it in the same directory is applied automatically`
    );
  }
  const m = DICTIONARY_FILE.exec(base);
  if (!m) throw new Error(`${path}: not a dictionary file name — expected <product>@<version>.yml`);
  return { product: m[1], version: m[2], dir };
}

export type LoadedDictionary = {
  doc: DictionaryDoc;
  path: string;
  // The overlay merged onto it, when one sits beside it — said, not implied: the
  // rows then show the merged wording and a reader comparing against the file on
  // disk would otherwise not know why they differ.
  overlay?: string;
};

// The same loader every build uses (findDictionary), so what is shown is exactly
// what a project binding would see — overlay merge included. No `listDir`: the
// request is for the file NAMED, and a recursive search could find a second copy
// somewhere else and refuse a file that is perfectly clear.
export function loadDictionaryFile(path: string, readFile: (p: string) => string | null): LoadedDictionary {
  const { product, version, dir } = parseDictionaryFileName(path);
  if (readFile(path) === null) throw new Error(`${path}: cannot read dictionary`);
  const doc = findDictionary(product, version, [dir], readFile);
  if (!doc) throw new Error(`${path}: cannot read dictionary`);
  // The file name is how a person finds a dictionary, the document is what it
  // IS. Disagreeing means a copy renamed by hand, and showing it under either
  // name would be asserting a product/version it does not describe.
  if (doc.product !== product || doc.version !== version) {
    throw new Error(
      `${path}: the file is named ${product}@${version} but declares ${doc.product}@${doc.version} — ` +
        `one of them is wrong`
    );
  }
  const overlayPath = `${dir}/${product}@${version}.overlay.yml`;
  return { doc, path, ...(readFile(overlayPath) !== null ? { overlay: overlayPath } : {}) };
}

// ---- The sheet -----------------------------------------------------------------

const UNCATEGORIZED = "Uncategorized";
// A dictionary's `group: null` is a STATEMENT — the product edits this field
// outside its own tab structure (see DictionaryParam.group) — and is not the same
// as no group at all, which is a gap. Two names, so the page keeps the two apart.
const OUTSIDE_TABS = "Outside the product's tabs";
const OUTSIDE_TABS_LABEL: LangText = { en: OUTSIDE_TABS, ja: "製品の画面のタブの外" };
const EXEMPLARS = 5;

function pathOf(group: DictionaryParam["group"]): string[] {
  if (group === null) return [OUTSIDE_TABS];
  if (Array.isArray(group)) {
    const segs = group.filter((g) => typeof g === "string" && g.trim() !== "");
    return segs.length > 0 ? segs : [UNCATEGORIZED];
  }
  return [group || UNCATEGORIZED];
}

const isVariantMap = (d: DictionaryParam["default"]): d is Record<string, string | number | boolean> =>
  typeof d === "object" && d !== null;

// A default that is a map is the product having NO single default (httpd's
// StartServers is 3 or 5 by MPM). A catalog states that as it is rather than
// choosing a variant for the reader — which one applies is a project's to
// declare, and there is no project here.
const variantDefault = (d: Record<string, string | number | boolean>): string =>
  Object.entries(d)
    .map(([variant, v]) => `${variant}: ${String(v)}`)
    .join(" / ");

export type Exemplars = { count: number; first: string[] };
const exemplars = (keys: string[]): Exemplars => ({ count: keys.length, first: keys.slice(0, EXEMPLARS) });

// What the build observed about this dictionary — facts only (R2). Each count
// carries its first few members (R4), so a number can be refuted by reading it.
export type DictionaryViewReport = {
  product: string;
  version: string;
  rows: number;
  overlay?: string;
  containers: Exemplars;
  outsideTabs: Exemplars;
  ungrouped: Exemplars;
  perVariantDefault: Exemplars;
  noDescription: Exemplars;
};

type Node = { name: string; label?: LangText; params: Parameter[]; children: Map<string, Node> };

function toCategories(nodes: Map<string, Node>): Category[] {
  return [...nodes.values()].map((n) => ({
    name: n.name,
    ...(n.label !== undefined ? { label: n.label } : {}),
    ...(n.params.length > 0 ? { params: n.params } : {}),
    ...(n.children.size > 0 ? { categories: toCategories(n.children) } : {}),
  }));
}

const COLUMNS: { field: string; en: string; ja: string }[] = [
  { field: "type", en: "Type", ja: "型" },
  { field: "scope", en: "Scope", ja: "適用範囲" },
  { field: "options", en: "Options", ja: "選択肢" },
  { field: "kind", en: "Kind", ja: "種別" },
  { field: "secret", en: "Secret", ja: "秘匿値" },
  { field: "docs_url", en: "Docs", ja: "ドキュメント" },
];

export function dictionaryToInput(
  doc: DictionaryDoc,
  opts: { lang: "ja" | "en"; title?: string; overlay?: string }
): { input: ParameterSheetInput; report: DictionaryViewReport } {
  const roots = new Map<string, Node>();
  const bindings = new Map<string, Binding>();
  const outsideTabs: string[] = [];
  const ungrouped: string[] = [];
  const containers: string[] = [];
  const perVariant: string[] = [];

  for (const [key, entry] of Object.entries(doc.parameters)) {
    const variants = isVariantMap(entry.default);
    const param = {
      key,
      value: "",
      origin: "default",
      ...(entry.presence !== undefined ? { presence: true as const } : {}),
      // Set here, so enrich's fill-only rule keeps it: a map would otherwise
      // reach the cell as "[object Object]".
      //
      // Setting it here also means enrich's fill branch never runs for this
      // row, and everything that branch attaches TO a default has to be
      // attached with it — the file the default was read from and the basis of
      // the reading. Without that, a per-variant row sits in the catalog
      // carrying a default with no provenance while every ordinary row beside
      // it carries one, which reads as a dictionary that forgot some entries.
      ...(variants
        ? {
            default: variantDefault(entry.default as Record<string, string | number | boolean>),
            ...defaultCredit(doc, entry),
          }
        : {}),
    } as SimpleParameter;
    if (entry.kind === "container") {
      containers.push(key);
      param.extra = { kind: "container" };
    }
    if (variants) perVariant.push(key);
    if (entry.group === null) outsideTabs.push(key);
    else if (entry.group === undefined) ungrouped.push(key);

    let level = roots;
    let node: Node | undefined;
    for (const name of pathOf(entry.group)) {
      let next = level.get(name);
      if (!next) {
        next = { name, params: [], children: new Map(), ...(name === OUTSIDE_TABS ? { label: OUTSIDE_TABS_LABEL } : {}) };
        level.set(name, next);
      }
      node = next;
      level = next.children;
    }
    node!.params.push(param);
    // The document's own facts travel on the binding exactly as they do on a
    // project sheet (bind.ts's Binding says why its two defaults fields are
    // required rather than optional): this view is a dictionary read by itself,
    // so the document under every row IS the one being read.
    bindings.set(key, {
      product: doc.product,
      version: doc.version,
      dictKey: key,
      entry,
      method: "exact",
      docProvenance: doc.provenance,
      defaultReading: readingFor(doc, entry, "default"),
      appliesWhenReading: readingFor(doc, entry, "applies_when"),
      shippedReading: readingFor(doc, entry, "shipped"),
    });
  }

  const sheet = {
    name: doc.product,
    // The rows are all the product's own entries, none of them set by anyone: on
    // an ordinary sheet that is the unset rows the viewer folds away behind a
    // filter, and here it is the whole content. Same declaration `--keep-unset`
    // makes (Sheet.unset_is_content).
    unset_is_content: true,
    // …and a product regroups its settings between releases, so two versions of
    // it are compared by key (see Sheet.compare_by_key).
    compare_by_key: true,
    categories: toCategories(roots),
  };
  const input: ParameterSheetInput = {
    metadata: { title: opts.title ?? `${doc.product}@${doc.version}`, version: doc.version },
    builds: [{ sheet: doc.product, product: doc.product, version: doc.version }],
    sheets: [sheet],
  };

  const { input: enriched } = enrich(input, {
    readFile: () => null,
    lang: opts.lang,
    // A missing description is a fact about the dictionary, reported below, and
    // not a build error — a catalog of a half-described product is still a catalog.
    strict: false,
    bindings: (_sheet, key) => bindings.get(key),
  });

  const undescribed: string[] = [];
  const present = new Set<string>();
  const visit = (cats: Category[] | undefined): void => {
    for (const c of cats ?? []) {
      for (const p of c.params ?? []) {
        const param = p as Parameter;
        const extra: Record<string, string> = { ...(param.extra ?? {}) };
        const text = optionsText(param.options, opts.lang);
        if (text !== undefined) extra.options = text;
        if (param.secret === true) extra.secret = "secret";
        if (Object.keys(extra).length > 0) param.extra = extra;
        for (const f of Object.keys(extra)) present.add(f);
        if (param.description === undefined) undescribed.push(param.key);
      }
      visit(c.categories);
    }
  };
  visit(enriched.sheets[0].categories);

  // A column nobody has a value in is a column of nothing: only the ones this
  // dictionary actually uses are declared.
  const columns: ColumnDefinition[] = COLUMNS.filter((c) => present.has(c.field)).map((c) => ({
    field: c.field,
    header: c.en,
    header_lang: { en: c.en, ja: c.ja },
  }));
  if (columns.length > 0) enriched.columns = columns;

  const rows = Object.keys(doc.parameters).length;
  return {
    input: enriched,
    report: {
      product: doc.product,
      version: doc.version,
      rows,
      ...(opts.overlay !== undefined ? { overlay: opts.overlay } : {}),
      containers: exemplars(containers),
      outsideTabs: exemplars(outsideTabs),
      ungrouped: exemplars(ungrouped),
      perVariantDefault: exemplars(perVariant),
      noDescription: exemplars(undescribed),
    },
  };
}

// One line a person reads on stderr. Counts always shown WITH their members.
export function formatDictionaryReport(r: DictionaryViewReport): string {
  const line = (label: string, e: Exemplars): string =>
    e.count === 0 ? "" : `\n  ${label}: ${e.count} (${e.first.join(", ")}${e.count > e.first.length ? ", …" : ""})`;
  return (
    `${r.product}@${r.version}: ${r.rows} entries` +
    (r.overlay !== undefined ? `, overlay applied (${r.overlay})` : "") +
    line("containers", r.containers) +
    line("per-variant defaults", r.perVariantDefault) +
    line("outside the product's tabs", r.outsideTabs) +
    line("no group", r.ungrouped) +
    line("no description", r.noDescription)
  );
}

// ---- Several products, one document ---------------------------------------------
//
// A product is often several dictionaries (Keycloak's server options, realms and
// clients are three files and one install), and what a reader wants is to see
// them together and to compare a RELEASE of them against another. So files are
// gathered into SNAPSHOTS by their version: every file carrying one version is
// one release of the family, one sheet per product, and snapshots are what
// version comparison pairs up — sheet to sheet by product.
//
// "Same version string" is the whole rule, and it is a stated inference rather
// than a fact the dictionaries carry: nothing says keycloak@26.7.3 and
// keycloak-realm@26.7.3 are one release, only that they are numbered alike. The
// CLI prints the grouping it made, so a mistaken one is visible, not silent.

export type DictionarySnapshot = {
  version: string;
  input: ParameterSheetInput;
  files: string[];
  reports: DictionaryViewReport[];
};

// One model out of several dictionaries of ONE release. Sheets and builds are
// concatenated; `columns` belong to the document and not to a sheet, so they are
// the union, in the order the catalog always lists them.
export function mergeDictionaryModels(models: ParameterSheetInput[], title?: string): ParameterSheetInput {
  const names = models.flatMap((m) => m.sheets.map((s) => s.name));
  const dup = names.find((n, i) => names.indexOf(n) !== i);
  if (dup !== undefined) throw new Error(`two dictionaries of one version are both product "${dup}"`);
  const fields = new Set(models.flatMap((m) => (m.columns ?? []).map((c) => c.field)));
  const columns = COLUMNS.filter((c) => fields.has(c.field)).map(
    (c) => models.flatMap((m) => m.columns ?? []).find((d) => d.field === c.field)!
  );
  return {
    metadata: { title: title ?? names.join(" + "), version: models[0].metadata?.version },
    builds: models.flatMap((m) => m.builds ?? []),
    sheets: models.flatMap((m) => m.sheets),
    ...(columns.length > 0 ? { columns } : {}),
  };
}

export function dictionarySnapshots(loaded: LoadedDictionary[], lang: "ja" | "en"): DictionarySnapshot[] {
  const byVersion = new Map<string, LoadedDictionary[]>();
  for (const l of loaded) byVersion.set(l.doc.version, [...(byVersion.get(l.doc.version) ?? []), l]);
  return [...byVersion.entries()].map(([version, group]) => {
    const seen = new Map<string, string>();
    for (const l of group) {
      const first = seen.get(l.doc.product);
      if (first !== undefined) {
        throw new Error(`${first} and ${l.path} are both ${l.doc.product} ${version} — one release has one dictionary per product`);
      }
      seen.set(l.doc.product, l.path);
    }
    const built = group.map((l) => dictionaryToInput(l.doc, { lang, overlay: l.overlay }));
    return {
      version,
      input: mergeDictionaryModels(built.map((b) => b.input)),
      files: group.map((l) => l.path),
      reports: built.map((b) => b.report),
    };
  });
}

// What the grouping decided, said in one place: which files became which
// release. A mistaken inference (two files that merely share a number) is
// caught by reading this, which is why it is always printed.
export function formatSnapshots(snaps: DictionarySnapshot[]): string {
  return snaps
    .map((s) => `version ${s.version}: ${s.reports.map((r) => `${r.product} (${r.rows})`).join(", ")}`)
    .join("\n");
}
