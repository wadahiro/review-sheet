// Pure, framework-free diff between two snapshots (versions). Produces a
// renderable diff model: per-sheet / per-category / per-parameter, and — the
// point of the whole feature — per-instance value cells, so a Pattern B
// comparison shows exactly which environment's value changed.
//
// Used by the browser viewer and (potentially) a CLI `diff`. No DOM/Node deps.

import { effectiveOrigin, type SheetData, type CategoryData, type ParamData } from "./prompt.js";
import { pickLang } from "./types.js";

export type DiffStatus = "added" | "removed" | "changed" | "unchanged";

export type CellDiff = {
  instance?: string; // undefined for a Pattern A single value
  status: DiffStatus;
  from?: string;
  to?: string;
};

// The values a setting accepts, as one line a person reads (`a (Name) | b`). One
// spelling for the catalog's options column and for what a comparison shows
// changing there, so the two cannot disagree about what the cell says. Labels
// arrive already in one language, or as a LangText that `lang` resolves.
export function optionsText(options: { value: string; label?: unknown }[] | undefined, lang: "ja" | "en"): string | undefined {
  if (options === undefined || options.length === 0) return undefined;
  return options
    .map((o) => {
      const label = pickLang(o.label as Parameters<typeof pickLang>[0], lang);
      return label !== undefined && label !== "" && label !== o.value ? `${o.value} (${label})` : o.value;
    })
    .join(" | ");
}

// WHAT THE `spec` KIND IS MADE OF — the product's own description of a
// setting, as against its value, its default or the prose about it. Exported
// because the CLI names these fields in its own output, and a second copy of
// the list there was a label that said "type/scope/options changed" whatever
// had actually moved.
export const SPEC_FIELDS = ["type", "scope", "options", "prefill", "applies_when", "label"] as const;

// WHAT THE `doc` KIND IS MADE OF, exported for the same reason SPEC_FIELDS is:
// the CLI named "description/remarks" whatever had moved, which stopped being
// true when a label could land here.
export const DOC_FIELDS = ["description", "remarks", "label"] as const;

// A LABEL THE PRODUCT RESTYLED RATHER THAN RENAMED — THE SAME WORDS. `label` is
// otherwise a product fact (see specOf), but a console that moves its whole
// vocabulary from Title Case to sentence case has not renamed one setting:
// measured across every two-version pair this repository's reference project
// holds, 44 of the 60 label differences that survive the one-sided rule are
// case or spacing alone — "Bind Type" to "Bind type", "Cache Policy" to "Cache
// policy", "KeyTab" to "Key tab", "User name" to "Username" — and the
// direction is not even consistent between dictionaries of the same release
// pair ("Client secret" becomes "Client Secret" in one while another goes the
// other way), which is what churn looks like rather than a decision.
//
// Reported as `doc` instead of `spec`: visible, quiet, never silent. An
// operator sent to find "Bind Type" finds "Bind type"; one sent to find "Admin
// console theme" does not find "Admin theme", and that one stays loud.
// Precedent for one field answering to two kinds: `default` is `effective` or
// `default` depending on whether anybody set the row.
//
// WHITESPACE IS IGNORED, NOT COLLAPSED, and the difference was measured rather
// than assumed: collapsing runs leaves "KeyTab" -> "Key tab" and "User name" ->
// "Username" counted as renames. The claim being made is "the same words", and
// a word boundary the product moved is still the same word. What survives is 18
// differences over the whole corpus, every one of them a name an operator would
// fail to find — "Always display in console" -> "Always display in UI", "Realm
// ID" -> "Realm name", "Require resident key" -> "Require discoverable
// credential".
export const labelRestyledOnly = (f: FieldDiff): boolean => {
  if (f.field !== "label" || f.from === undefined || f.to === undefined) return false;
  const norm = (x: string): string => x.toLowerCase().replace(/\s+/g, "");
  return norm(f.from) === norm(f.to);
};

export type FieldDiff = {
  field:
    | "description"
    | "default"
    | "remarks"
    | "type"
    | "scope"
    | "options"
    | "prefill"
    | "applies_when"
    | "label"
    | "default_method";
  from?: string;
  to?: string;
};

// WHAT KIND of thing changed about a row, which "changed" alone cannot say and
// a cross-version comparison desperately needs it to.
//
// Measured on one real upgrade (Keycloak 19.0.2 -> 26.7.0, same configuration
// read under each release's dictionary): of the 19 settings the project sets,
// ZERO values differ and 14 descriptions do. Across the whole dictionary the
// figure is 67-74% of shared keys. Worse, the prose churn is mostly not the
// product changing: 32 of 115 are a Japanese translation the newer dictionary
// has and the older one lacks, and 20 are a description the newer one LOST.
//
// Reported as one "changed" count, an upgrade review reads "115 changed" when
// the true finding is "nothing you set has moved" — a sign-off number that is
// wrong in the direction that matters. So:
//
//   value      a configured value differs. The finding.
//   effective  the PRODUCT's default differs on a row NOBODY SETS — so the
//              default IS the value in force, and it moved without anyone
//              editing anything. The loudest thing a version comparison can
//              say, and the reason to run one at all.
//   default    the product's default differs on a row the project DOES set.
//              Worth recording (an explicit value may now agree, or newly
//              disagree, with the product) but the deployment behaves the same.
//   doc        description/remarks differ, or the product restyled a label
//              without renaming it (labelRestyledOnly). Between two dictionary
//              versions this is dominated by extraction and translation
//              coverage, not by the product, so it earns a quiet indicator
//              rather than a tint.
//
// The effective/default split is not cosmetic. A materialized row carries NO
// value (measured: all 668 `origin: default` rows in one project have
// `value: undefined`, with the product's default beside them), so when its
// default moves nothing else about the row changes — without this split it
// reports exactly like the harmless case above it.
//
// `baseline` counts as unset alongside `default`, and this was got wrong once:
// such a row says "the vendor's shipped file had this directive and ours does
// not". Having removed the line, what governs is the product's built-in
// default — so those rows are MORE exposed to a default moving, not less.
//
// `spec` is the product's own description of the setting — its type, where it
// applies, the values it accepts, what each of those is called and what the
// SETTING itself is called — which is neither prose (`doc`: a reworded sentence
// changes nothing about the setting) nor a default.
// A value the product stopped accepting, or a type it changed, is the kind of
// thing a version upgrade breaks a configuration on, and until this existed the
// comparison compared neither and reported the row unchanged.
//
// `basis` is how strongly a default is KNOWN (types.ts's ReadingMethod), and it
// is deliberately its own kind rather than part of `spec`. The two answer
// different questions: `spec` is a fact about the product, while the basis is a
// fact about the reading that established the default — re-extracting a
// dictionary with a better instrument moves it without the product having
// changed anything. Folding it in would make one such re-extraction report
// thousands of product-fact changes that say nothing about the product, which is
// the undifferentiated count this whole split exists to prevent. Not `doc`
// either: a reworded sentence changes nothing, and this changes what a verdict
// about the row is allowed to claim.
export type ParamChangeKind = "value" | "effective" | "default" | "spec" | "method" | "doc";

export type ParamDiff = {
  key: string;
  // Unchanged in meaning: "changed" still covers every kind, so every existing
  // consumer keeps working. `changed` below says WHICH kinds, and a caller that
  // wants the honest headline reads that instead.
  status: DiffStatus;
  // Which kinds changed, in the order above. Empty for added/removed/unchanged
  // — a row that is only on one side has no kind of change, it has a presence.
  changed: ParamChangeKind[];
  cells: CellDiff[];
  fields: FieldDiff[];
};

export type CategoryDiff = {
  name: string;
  path: string;
  status: DiffStatus;
  params: ParamDiff[];
  categories: CategoryDiff[];
};

export type SheetDiff = {
  name: string;
  status: DiffStatus;
  categories: CategoryDiff[];
};

// A sheet present on only one side, when `sheetPresence` collapses it to one
// fact instead of exploding every one of its parameters into removed/added
// rows (see `DiffOptions`). `paramCount` is how many parameters were folded
// into this one entry, so nothing is silently dropped — it is just reported
// once instead of once per row.
export type SheetPresence = { name: string; onlyIn: "from" | "to"; paramCount: number };

export type DiffOptions = {
  // Comparing two DIFFERENT sheets for equivalence (e.g. two deployment
  // platforms of the same system) routinely has one side materialized into a
  // full product inventory (`origin: "default"` rows, see assemble.ts) that
  // the other side never was. That asymmetry is correct, but left in the
  // comparison it buries the rows that are actually different. When true, a
  // param whose EITHER side is `origin: "default"` is excluded from the
  // comparison entirely (not counted, not printed) — the count is reported in
  // `DiffResult.excluded.defaultOrigin` so the exclusion is never silent.
  excludeDefaultOrigin?: boolean;
  // A sheet that exists on only one side is a structural fact (that
  // deployment layer isn't part of this platform at all — e.g. no httpd sheet
  // once an ALB terminates TLS directly), not per-parameter drift. When true,
  // such a sheet is reported once in `DiffResult.sheetsOnlyOnOneSide` instead
  // of every one of its parameters coming out `added`/`removed` in `summary`.
  sheetPresence?: boolean;
  // Join two sheets by their ROWS rather than by how each side files them.
  //
  // Two deployment forms of one product do not share a structure: the same
  // Keycloak settings live in one keycloak.conf on a host and in a Dockerfile
  // plus a task definition in a container, so neither the files nor the
  // headings line up, and matching by category name only ever worked because
  // both projects had hand-written the same category list. What IS the same is
  // the setting: `db-url` is one product's parameter however it is delivered,
  // which is what the dictionary key already states.
  //
  // So when true, a row on the `to` side is compared against the row with its
  // key on the `from` side, wherever each side happened to file it, and the
  // result is read in the baseline's own organisation. A key that appears more
  // than once on either side cannot be joined this way without picking one
  // arbitrarily, so it is left where it is and reported in
  // `DiffResult.ambiguousKeys` — never merged silently.
  crossCategory?: boolean;
};

// A key `crossCategory` could not join, because one side files it in more than
// one place. Reported rather than resolved: which of them the other side's row
// corresponds to is not something this function can know.
export type AmbiguousKey = { sheet: string; key: string; categories: string[] };

export type DiffResult = {
  sheets: SheetDiff[];
  // `changed` still counts every kind, so a consumer that only knew this field
  // reads the same number it always did. `docOnly` is the part of it that is
  // nothing but prose — subtract it for the number an upgrade review signs off
  // on. Reported rather than hidden: dictionary churn IS information about the
  // dictionaries, just not about the deployment.
  //
  // `methodOnly` is the same subtraction for the other kind that is not about
  // the deployment: a default that did not move, under a reading that got
  // stronger (see ParamChangeKind's `basis`). It needs its own number for the
  // reason the kind exists at all — one re-extraction of a dictionary with a
  // better instrument moves thousands of entries at once, and counted in with
  // the rest it is what buries whatever genuinely moved beside it.
  summary: { changed: number; docOnly: number; methodOnly: number; added: number; removed: number; unchanged: number };
  // Always present (zero/empty when the corresponding DiffOptions flag is
  // off) so a JSON consumer never has to branch on whether a field exists.
  excluded: { defaultOrigin: number };
  sheetsOnlyOnOneSide: SheetPresence[];
  ambiguousKeys: AmbiguousKey[];
};

// Order-preserving outer join: yields { from?, to? } pairs in `to` order, then
// any `from`-only entries (removed) appended in their original order.
function mergeByKey<T>(fromArr: T[], toArr: T[], keyOf: (t: T) => string): { from?: T; to?: T }[] {
  const fromByKey = new Map<string, T>();
  for (const f of fromArr) fromByKey.set(keyOf(f), f);
  const out: { from?: T; to?: T }[] = [];
  const seen = new Set<string>();
  for (const t of toArr) {
    const k = keyOf(t);
    seen.add(k);
    out.push({ from: fromByKey.get(k), to: t });
  }
  for (const f of fromArr) {
    const k = keyOf(f);
    if (!seen.has(k)) out.push({ from: f });
  }
  return out;
}

function cellStatus(from: string | undefined, to: string | undefined): DiffStatus {
  if (from === undefined && to !== undefined) return "added";
  if (from !== undefined && to === undefined) return "removed";
  if (from !== to) return "changed";
  return "unchanged";
}

// One comparable value cell. `instance` is set only when the comparison is
// per-instance (see alignValues).
export type AlignedCell = { instance?: string; from?: string; to?: string };

function instanceMap(p: ParamData | undefined): Map<string, string> | undefined {
  if (!p?.instances || p.instances.length === 0) return undefined;
  return new Map(p.instances.map((i) => [i.name, i.value] as const));
}

// Pair up the two sides' values into cells that can be compared directly.
//
// A parameter is either Pattern A (one value shared by every instance) or
// Pattern B (one value per instance), and the same parameter can be one on one
// side and the other on the other — the deployment changed shape, or two sheets
// built from different platforms are being checked for equivalence. Keying
// Pattern A as its own cell and taking the union made EVERY cell of such a row
// come out added/removed, so the row read as changed even when the values agreed.
//
// `origin: "common"` states that the single value applies to every instance, so
// the faithful comparison expands it across the other side's instances. A row
// that genuinely says the same thing on both sides then comes out unchanged, and
// a cell that differs is reported against the instance it differs in.
export function alignValues(
  from: ParamData | undefined,
  to: ParamData | undefined
): { perInstance: boolean; cells: AlignedCell[] } {
  const fromInst = instanceMap(from);
  const toInst = instanceMap(to);

  if (!fromInst && !toInst) {
    const f = from?.value;
    const t = to?.value;
    return { perInstance: false, cells: f === undefined && t === undefined ? [] : [{ from: f, to: t }] };
  }

  // Instance order follows `to` (the current version), then any instance only
  // the baseline had — the same order the union used to produce.
  const names: string[] = [];
  const seen = new Set<string>();
  for (const m of [toInst, fromInst]) {
    for (const n of m?.keys() ?? []) {
      if (seen.has(n)) continue;
      seen.add(n);
      names.push(n);
    }
  }

  // A side that is Pattern A contributes its one value to every instance.
  const fromShared = fromInst ? undefined : from?.value;
  const toShared = toInst ? undefined : to?.value;

  return {
    perInstance: true,
    cells: names.map((name) => ({
      instance: name,
      from: fromInst ? fromInst.get(name) : fromShared,
      to: toInst ? toInst.get(name) : toShared,
    })),
  };
}

// Exported so `diffview.ts` classifies a row through THIS function rather than
// a second copy of the rule. `alignValues` was already shared for exactly that
// reason — "the CLI and the Compare overlay can never disagree" — but the
// STATUS was not, so a kind split landing here reached `review-sheet diff` and
// left the viewer showing a moved product default and a reworded description
// as the same undifferentiated "changed".
export function diffParam(from: ParamData | undefined, to: ParamData | undefined): ParamDiff {
  const key = (to ?? from)!.key;

  const cells: CellDiff[] = alignValues(from, to).cells.map((c) => ({
    instance: c.instance,
    status: cellStatus(c.from, c.to),
    from: c.from,
    to: c.to,
  }));

  // Non-value field changes.
  const fields: FieldDiff[] = [];
  (["description", "default", "remarks"] as const).forEach((field) => {
    // description/remarks may be a LangText map; compare on a canonical language
    // so structurally-equal prose from a shared dictionary isn't flagged changed.
    const f = pickLang(from?.[field], "en");
    const t = pickLang(to?.[field], "en");
    if (f !== t) fields.push({ field, from: f, to: t });
  });

  // `default` is deliberately NOT prose: it is what the product says the value
  // would be if nobody set it, so it moving is a statement about the deployment
  // even when every configured value held still.
  // Nobody set it: the product's default is what is in force. `baseline` joins
  // `default` here — see ParamChangeKind — and an absent side counts as unset
  // because there is no project value on it to be in force instead.
  const unset = (p: ParamData | undefined): boolean =>
    p === undefined || effectiveOrigin(p) === "default" || effectiveOrigin(p) === "baseline";

  // The product's facts about the setting. Compared on `en`, like the prose
  // above, so a translation a newer dictionary adds is not a changed option.
  const specOf = (
    p: ParamData | undefined,
    field: "type" | "scope" | "options" | "prefill" | "applies_when" | "label"
  ): string | undefined => {
    if (field === "options") {
      return p?.options === undefined ? undefined : p.options.map((o) => `${o.value}=${pickLang(o.label, "en") ?? ""}`).join("\n");
    }
    // A first-class field rather than an `extra` entry, unlike type and scope
    // beside it — and compared for the same reason they are: a release that
    // changes what its own console offers has changed what every operator of it
    // will type. NOT folded in with `default`, which is a claim about what
    // applies when nobody types anything; the two have been measured to
    // disagree, so a comparison that merged them would report one as the other.
    if (field === "prefill") return p?.prefill;
    // A CONDITION THAT MOVED — the setting is gated on a different sibling, or
    // on a different value of it — which is exactly what a version comparison
    // exists to show: nothing about the value changed, and what the product
    // does with it did. Compared on `en` like the prose above, since the
    // sentence is composed per language and a release that merely started
    // carrying a translation has not changed the condition.
    //
    // ONE-SIDED IS UNMEASURED, and the caller sees nothing: a dictionary read
    // with no instrument for this carries no condition at all (a release with
    // no console source gets none, exactly as it gets no `exposure`), so a
    // present-against-absent pair reports every condition in the corpus as one
    // the product GAINED — the instrument arriving, not the product changing.
    // That is the same argument `method` is split out from `spec` by, and the
    // comparison it would wreck is the one most worth running: 19.0.2 against
    // 26.7.3, where all 23 would land in the same count as a moved default.
    //
    // THE COST, stated rather than hidden: a product that genuinely STOPS
    // gating a setting is invisible here. Telling that from an unread
    // instrument needs a document-level fact (whether this dictionary was read
    // for conditions at all) that a row does not carry, and reporting a
    // thousand false gains to catch it is the undifferentiated count this whole
    // split exists to prevent.
    if (field === "applies_when") {
      const f = pickLang(from?.applies_when, "en");
      const t = pickLang(to?.applies_when, "en");
      return f === undefined || t === undefined ? undefined : pickLang(p?.applies_when, "en");
    }
    // WHAT THE PRODUCT CALLS THE SETTING, which is the name a reviewer looks
    // for in the product's own screens and the heading this row is drawn under
    // — the key sits beneath it as a subline. So a rename is a fact about the
    // product, not prose about it: "Always display in console" became "Always
    // display in UI" between two Keycloak releases, and an operator sent to
    // find the first one will not find it.
    //
    // NOT `doc`. That kind exists for churn "dominated by extraction and
    // translation coverage, not by the product" (see ParamChangeKind), and the
    // one-sided rule below removes exactly that population from this field:
    // measured across every two-version pair this repository's reference
    // project holds, 186 shared keys differ in label and 126 of them differ by
    // one side having none at all. Folding the remaining 60 into `doc` would
    // hide them behind "description/remarks only", which on one of those pairs
    // covers 87 of 89 changed rows.
    //
    // ONE-SIDED IS THE INSTRUMENT, exactly as for `applies_when` above: a label
    // comes from the admin console's message bundles, so a release read without
    // them, or whose console stopped naming the field, carries none — and
    // `keycloak-authentication-execution > priority` losing its label is the
    // console changing, not the product renaming a setting. Reported, those 125
    // would land in the same count as a moved type.
    //
    // THE COST, stated rather than hidden, and it is the same one: a product
    // that genuinely stops naming a setting is invisible here.
    if (field === "label") {
      const f = pickLang(from?.label, "en");
      const t = pickLang(to?.label, "en");
      return f === undefined || t === undefined ? undefined : pickLang(p?.label, "en");
    }
    return p?.extra?.[field];
  };
  for (const field of SPEC_FIELDS) {
    const f = specOf(from, field);
    const t = specOf(to, field);
    if (f !== t) fields.push({ field, from: f, to: t });
  }
  if (from?.default_method !== to?.default_method) {
    fields.push({ field: "default_method", from: from?.default_method, to: to?.default_method });
  }

  const changed: ParamChangeKind[] = [];
  if (cells.some((c) => c.status !== "unchanged")) changed.push("value");
  if (fields.some((f) => f.field === "default")) changed.push(unset(from) && unset(to) ? "effective" : "default");
  if (fields.some((f) => (SPEC_FIELDS as readonly string[]).includes(f.field) && !labelRestyledOnly(f))) changed.push("spec");
  if (fields.some((f) => f.field === "default_method")) changed.push("method");
  if (fields.some((f) => (DOC_FIELDS as readonly string[]).includes(f.field) && (f.field !== "label" || labelRestyledOnly(f)))) {
    changed.push("doc");
  }

  let status: DiffStatus;
  if (!from) status = "added";
  else if (!to) status = "removed";
  else if (changed.length > 0) status = "changed";
  else status = "unchanged";

  // Only a two-sided row has kinds: `changed` describes a difference, and a row
  // present on one side alone differs in presence, which `status` already says.
  return { key, status, changed: status === "changed" ? changed : [], cells, fields };
}

function rollup(
  childStatuses: DiffStatus[],
  onlyIn: "from" | "to" | "both"
): DiffStatus {
  if (onlyIn === "to") return "added";
  if (onlyIn === "from") return "removed";
  return childStatuses.some((s) => s !== "unchanged") ? "changed" : "unchanged";
}

function diffCategory(
  from: CategoryData | undefined,
  to: CategoryData | undefined,
  parentPath: string,
  opts: DiffOptions,
  excluded: { defaultOrigin: number }
): CategoryDiff {
  const name = (to ?? from)!.name;
  const path = parentPath ? `${parentPath}/${name}` : name;
  const onlyIn = !from ? "to" : !to ? "from" : "both";

  const params: ParamDiff[] = [];
  for (const pair of mergeByKey(from?.params ?? [], to?.params ?? [], (p) => p.key)) {
    if (opts.excludeDefaultOrigin && (pair.from?.origin === "default" || pair.to?.origin === "default")) {
      excluded.defaultOrigin++;
      continue;
    }
    params.push(diffParam(pair.from, pair.to));
  }
  const categories = mergeByKey(from?.categories ?? [], to?.categories ?? [], (c) => c.name).map((pair) =>
    diffCategory(pair.from, pair.to, path, opts, excluded)
  );

  const status = rollup([...params.map((p) => p.status), ...categories.map((c) => c.status)], onlyIn);
  return { name, path, status, params, categories };
}

// How many parameters a sheet carries in total, used to report a sheet-only
// entry's size without walking it into the comparison (see `sheetPresence`).
function countParams(categories: CategoryData[] | undefined): number {
  if (!categories) return 0;
  let n = 0;
  for (const c of categories) {
    n += c.params?.length ?? 0;
    n += countParams(c.categories);
  }
  return n;
}

// Move each of `to`'s rows to the category its counterpart occupies on the
// `from` side, so the comparison reads in the baseline's own organisation
// whatever the other side's layout is. Pure, and a no-op for a key that is not
// on the other side or that either side files in two places.
//
// Rewriting `to` rather than teaching the comparison to ignore categories keeps
// one code path: everything downstream still merges categories by name and
// still reports a category's own status, and the rows are simply where the
// baseline says they belong.
export function realignByKey(
  from: { categories?: CategoryData[] },
  to: { categories?: CategoryData[] },
  sheetName: string,
  ambiguous: AmbiguousKey[]
): CategoryData[] {
  const index = (cats: CategoryData[] | undefined): Map<string, string[][]> => {
    const out = new Map<string, string[][]>();
    const walk = (list: CategoryData[] | undefined, trail: string[]): void => {
      for (const c of list ?? []) {
        const path = [...trail, c.name];
        for (const p of c.params ?? []) out.set(p.key, [...(out.get(p.key) ?? []), path]);
        walk(c.categories, path);
      }
    };
    walk(cats, []);
    return out;
  };

  const fromIndex = index(from.categories);
  const toIndex = index(to.categories);

  // A key filed twice on either side has no single answer, and picking one
  // would report a difference against a row nobody chose.
  const report = (key: string, paths: string[][]): void => {
    if (ambiguous.some((a) => a.sheet === sheetName && a.key === key)) return;
    ambiguous.push({ sheet: sheetName, key, categories: paths.map((p) => p.join(" > ")) });
  };
  const joinable = (key: string): string[] | undefined => {
    const f = fromIndex.get(key);
    const t = toIndex.get(key);
    if (!f || !t) return undefined;
    if (f.length > 1) return report(key, f), undefined;
    if (t.length > 1) return report(key, t), undefined;
    return f[0];
  };

  // Rebuild `to` under the baseline's paths. A category is created on demand so
  // a heading the other side never had still appears, holding exactly the rows
  // the baseline files there.
  const root: CategoryData = { name: "", categories: [], params: [] };
  const childOf = (node: CategoryData, name: string, template?: CategoryData): CategoryData => {
    node.categories ??= [];
    const hit = node.categories.find((c) => c.name === name);
    if (hit) return hit;
    const made: CategoryData = { ...(template ? { ...template } : {}), name, categories: [], params: [] };
    node.categories.push(made);
    return made;
  };
  const at = (path: string[], template?: CategoryData): CategoryData => {
    let node = root;
    for (const seg of path) node = childOf(node, seg, seg === path[path.length - 1] ? template : undefined);
    return node;
  };

  const walk = (list: CategoryData[] | undefined, trail: string[]): void => {
    for (const c of list ?? []) {
      const here = [...trail, c.name];
      for (const p of c.params ?? []) {
        const moved = joinable(p.key);
        const node = at(moved ?? here, moved ? undefined : c);
        node.params ??= [];
        node.params.push(p);
      }
      walk(c.categories, here);
    }
  };
  walk(to.categories, []);

  const prune = (c: CategoryData): CategoryData => ({
    ...c,
    categories: (c.categories ?? []).map(prune).filter((x) => (x.params?.length ?? 0) > 0 || (x.categories?.length ?? 0) > 0),
  });
  return (root.categories ?? []).map(prune);
}

export function diffSheets(
  fromSheets: SheetData["sheets"],
  toSheets: SheetData["sheets"],
  opts: DiffOptions = {}
): DiffResult {
  const excluded = { defaultOrigin: 0 };
  const sheetsOnlyOnOneSide: SheetPresence[] = [];
  const ambiguousKeys: AmbiguousKey[] = [];

  const sheets: SheetDiff[] = mergeByKey(fromSheets, toSheets, (s) => s.name).map((pair) => {
    const onlyIn = !pair.from ? "to" : !pair.to ? "from" : "both";

    if (opts.sheetPresence && onlyIn !== "both") {
      const only = (pair.to ?? pair.from)!;
      sheetsOnlyOnOneSide.push({ name: only.name, onlyIn, paramCount: countParams(only.categories) });
      // Recorded once above instead of walked into categories/params, so it
      // never inflates `summary.added`/`summary.removed`.
      return { name: only.name, status: onlyIn === "to" ? "added" : "removed", categories: [] };
    }

    const toCategories =
      (opts.crossCategory || pair.to?.compare_by_key === true) && pair.from && pair.to
        ? realignByKey(pair.from, pair.to, (pair.to ?? pair.from)!.name, ambiguousKeys)
        : (pair.to?.categories ?? []);
    const categories = mergeByKey(pair.from?.categories ?? [], toCategories, (c) => c.name).map((cp) =>
      diffCategory(cp.from, cp.to, "", opts, excluded)
    );
    const name = (pair.to ?? pair.from)!.name;
    return { name, status: rollup(categories.map((c) => c.status), onlyIn), categories };
  });

  const summary = { changed: 0, docOnly: 0, methodOnly: 0, added: 0, removed: 0, unchanged: 0 };
  const countCat = (c: CategoryDiff): void => {
    for (const p of c.params) {
      summary[p.status]++;
      if (p.changed.length > 0 && p.changed.every((k) => k === "doc")) summary.docOnly++;
      // Prose alongside a basis change still counts here: neither of them says
      // anything about the deployment, and a row carrying both is a dictionary
      // that was re-extracted, which is one event and not two findings.
      if (p.changed.length > 0 && p.changed.every((k) => k === "method" || k === "doc") && p.changed.includes("method"))
        summary.methodOnly++;
    }
    c.categories.forEach(countCat);
  };
  for (const s of sheets) s.categories.forEach(countCat);

  return { sheets, summary, excluded, sheetsOnlyOnOneSide, ambiguousKeys };
}
