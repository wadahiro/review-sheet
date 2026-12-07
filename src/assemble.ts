// Generic, IaC-agnostic layered-config assembler: turns a base file of values
// plus per-instance overlay files (already extracted elsewhere, e.g. via
// extractFile) into Pattern A/B parameters, resolves each row's display key
// (its extracted identity, or a bound product key via `keyMap` — see
// SheetInputs.keyMap), appends embedded
// literals, files everything under categories (a per-param `category` from
// the project metadata, or that sheet's own declared top-level tab order —
// see providers/project.ts's categoriesForSheet), and finally runs the shared
// `enrich()` pass for documentation. A sheet that declares a tab order is
// held to it: a category actually used that isn't in the list is a "ghost
// tab" (almost always a typo in a param's `category:`) and fails the build —
// see fileDrafts' ghost-tab check below.
//
// This module does NOT reimplement extraction (extract.ts) or enrichment
// (enrich.ts) — it only merges pre-extracted layers into a ParameterSheetInput
// shape and delegates documentation to enrich(). A recipe layer (e.g. an
// Ansible-specific conversion script) is expected to build `SheetInputs` from
// its own extraction and hand it to `assembleSheets`.
//
// All injected I/O in this repo is synchronous (`readFile: (path) => string |
// null`), and so is enrich()/loadProjectMeta() — assembleSheets is therefore
// synchronous too, returning a ParameterSheetInput directly (not a Promise).

import { enrich, type EnrichReport, type ScaffoldEntry, ScaffoldableBuildError, scaffoldShapeFor } from "./enrich.js";
import {
  loadProjectMeta,
  paramsForSheet,
  paramForRow,
  componentParamsForSheet,
  categoriesForSheet,
  categoriesFromForSheet,
  underKeyForSheet,
  labelForSheet,
  groupForSheet,
  compareComponentsForSheet,
  compareByKeyForSheet,
  unsetIsContentForSheet,
  compareInstancesForSheet,
  declaredComponentsForSheet,
  groupsByFile,
  layoutForSheet,
  sheetGroups,
  flattenGroups,
  type SheetGroupMeta,
  checkProjectMetaSheets,
  type ProjectMetaDoc,
  type UnderKeyMeta,
  categoryDepthForSheet,
} from "./providers/project.js";
import { findDictionary, dictionaryCoverage, readingFor, resolveVariantDefaults, type DictionaryDoc, type DictionaryParam } from "./providers/dictionary.js";
import { baseFileName } from "./jinja2.js";
import { bindKey, isBindError, loadBindSources, BIND_METHODS, type Binding, type BindSource, type BindMethod, bindableKey, CONTAINER_BIND_METHODS } from "./bind.js";
import type { DictionaryBinding } from "./metadata.js";
import type { KeyTransformStep } from "./keytransform.js";
// Re-exported so importers that reached for it here keep working; the
// implementation moved to a leaf so providers/dictionary.ts can use it too
// without the cycle its own duplicate existed to avoid.
import { suggestNearest } from "./schema-errors.js";
export { suggestNearest };
import type {
  ParameterSheetInput,
  SourceLocation,
  Sheet,
  Category,
  Parameter,
  SimpleParameter,
  InstanceParameter,
  Instance,
  ColumnDefinition,
  SheetMetadata,
  Capabilities, ChannelSpec,
  LangText,
  ArtifactPreview,
  SheetDocument,
  ContainerNode,
} from "./types.js";
import { pickLang } from "./types.js";
import type { FunctionalRule } from "./types.js";
import { PRESENCE_VALUE } from "./types.js";

// `origin: "embedded"` marks a base-layer entry whose position relative to its
// sibling base entries matters — e.g. a template's bare literal (no backing
// variable) sitting between two `{{ var }}` passthroughs in the same config
// file. It is filed as a fixed "embedded" SimpleParameter in place
// (skipping keyMap/under_key resolution entirely), instead of through
// `SheetInputs.embedded`, which always appends after every base-derived
// parameter — right for a literal that lives in a genuinely separate file
// (e.g. a static drop-in) but wrong for one interleaved in the base file/
// template itself.
// `component` travels ON the entry rather than being looked up by key. A
// key-indexed map cannot answer the question once two components legitimately
// share a key name: two Keycloak clients both have a `protocol`, and that is
// the whole point of giving each client a component — one map entry keyed
// `protocol` can only hold one of them, and the other row loses its component
// silently.
// `baseline` (the vendor's shipped value for this same key — see types.ts's
// `ParameterBase.baseline`) rides on the entry rather than being looked up
// separately for the same reason `component` does: the ansible recipe's
// `baseline:` matches it onto a row it has already built (the row's own
// `key`), and threading it through here is what lets buildDrafts carry it onto
// the Parameter without a second key-indexed pass of its own.
export type ExtractedEntry = {
  value: string;
  source: SourceLocation;
  origin?: "embedded";
  component?: string;
  baseline?: string;
  // This entry's value is PRESENCE — see Entry.presence. Carried through to the
  // row so the sheet can say what presence MEANS here rather than showing the
  // tool's spelling of it.
  presence?: true;
};
// Insertion order is significant: it drives Pattern A/B emission order.
export type ExtractedMap = Map<string, ExtractedEntry>;

export type ValueLayer =
  | { kind: "base"; entries: ExtractedMap }
  | { kind: "overlay"; instance: string; entries: ExtractedMap };

// `origin` overrides the default "embedded" filing for a whole static file:
// `default` says the file is not part of our deliverable at all but a RECORD of
// the product's own defaults (an extracted snapshot of what the product ships
// with). Those rows must not claim a definition site in our config — see the
// `Origin` comment in types.ts — so the source is dropped here and the value
// doubles as the documented default.
// `baseline` is the ansible recipe's `baseline:` doing the mirror-image thing:
// a key the vendor's shipped file has and the deployed artifact does not —
// filed as a NEW row rather than matched onto an existing one (see
// ExtractedEntry.baseline for that case), value "" (nothing is in effect),
// with `value` here carrying the VENDOR'S value instead — buildDrafts moves it
// onto `baseline` and drops `source` for the same "no definition site in our
// config" reason `default` drops it, one level stricter: `baseline` has no
// evidence-channel exception at all (see the `Origin` comment in types.ts).
// `categoryPath` is the FILE'S OWN structure as the parser read it (a logrotate
// block's log patterns, a systemd `[Section]`) — the last-resort category, used
// only when the project declared none and the row bound to no dictionary. It is
// the same rank as a materialized row's `fallbackCategoryPath`, and never
// outranks either of those two.
export type EmbeddedEntry = {
  key: string;
  value: string;
  source: SourceLocation;
  component?: string;
  origin?: "embedded" | "default" | "baseline";
  categoryPath?: string[];
  // The blocks this row sits inside, as the parser read them. Distinct from
  // `categoryPath`, which is the same structure flattened for headings and
  // cannot be read back: a parser may put one block on screen as two names, and
  // which is which differs per format. Carried through to the row's
  // `container_path` so the sheet can indent it under its own block and a
  // filter can keep the blocks a surviving row hangs under.
  containers?: ContainerNode[];
  // This row's value is PRESENCE — see Entry.presence.
  presence?: true;
  // The categoryPath outranks a bound dictionary's own `group` — see
  // bindingOrFallback. Set by a recipe that knows the row came out of a
  // repetition axis.
  categoryPathWins?: boolean;
  // Per-instance values, when the row differs between environments — or is
  // there for some and not others, which an instance list expresses by simply
  // omitting the ones it is absent from. Set INSTEAD of `value`, which is then
  // only the fallback for a caller that ignores this. A component's rows used
  // to be flatly single-valued: the recipe warned and displayed the base value,
  // which is a sheet stating something about staging that is only true of
  // production.
  instances?: Instance[];
  // WHERE this row lands on the host, when the recipe knows. It does whenever
  // a row IS a line of a rendered artifact: the template it came from declared
  // its `deployed_path`, and that is not something to re-derive here.
  //
  // It exists because deriving it went wrong for a component that deploys more
  // than ONE file. The per-component record holds a single path, so the last
  // template read silently won, and every row of the component's other files
  // failed the "is this part of the artifact" test and was filed under its own
  // SOURCE path — a heading reading `roles/x/templates/a.conf` beside rows that
  // had no heading at all.
  deployed_file?: string;
  // The `{% if %}` test that decides whether this row is in the file — see
  // Parameter.present_when, which it becomes unchanged.
  present_when?: { variable: string; negated?: boolean }[];
  // See Parameter.absent_where_unlisted — an instance missing from the list
  // above does not have this row at all.
  absent_where_unlisted?: true;
};

// A binding from a bound (product) key to the variable that backs it, e.g.
// { boundKey: "db-url", variable: "kc_db_url" }.
export type KeyMapEntry = { boundKey: string; variable: string };

// Re-exported under its historical name: under_key now lives on the project
// metadata (sheet.yml), not build.yml — see providers/project.ts's
// UnderKeyMeta and this file's header comment for why.
export type UnderKeyColumn = UnderKeyMeta;

export type SheetInputs = {
  name: string;
  // Display fallback (Sheet.file_path) — the sheet's "main" file. Following
  // the convention `Sheet.file_path`/`source_file` were defined for (types.ts),
  // this is where the configuration LANDS (`/etc/nginx/nginx.conf`) when the
  // producer knows it: that is the path an operator reviewing middleware
  // parameters expects to see. Purely informational — every value here carries
  // its own `source.file`, so it never affects verify/apply resolution.
  filePath?: string;
  // Sheet.source_file — the LOCAL file the values are authored in (the template
  // a recipe rendered them from). MUST be set whenever `filePath` is a deployed
  // path: it is the fallback verify/apply use for any value that carries no
  // `source.file` of its own, and without it that fallback would point at a
  // path on the managed host — read (or, under `serve --write`, WRITTEN) on the
  // reviewer's own machine if it happens to exist there.
  sourceFile?: string;
  // What each entry in `instances` represents (e.g. "environment", "region").
  // Documentation only for now: the current ParameterSheetInput/Sheet model has
  // no field to carry it, so it is accepted but not written to the output.
  dimension?: string; // default "environment"
  instances: string[]; // ordered; value-column order
  layers: ValueLayer[]; // exactly one base; error otherwise
  // The base layer AS EACH COMPONENT SEES IT, when a sheet's `defaults:` files
  // are tagged with the component they belong to. The assembler does not read
  // it: the rows it resolves from the base layer are the ones no component
  // claimed, and for those the merged `layers` base IS the right answer. It is
  // here because the recipe that needs it (ansible) gets its defaults by
  // delegating to the layered recipe, so this is the only channel between them.
  componentDefaults?: Map<string, ExtractedMap>;
  embedded: EmbeddedEntry[]; // already keyed (product-side)
  // Whole deployed files, as this sheet says they will be, for the reviewer to
  // read a value in its place (types.ts's ArtifactPreview). Passed straight
  // through to the model — the assembler neither reads nor merges them; the
  // recipe that owns the template is the only thing that can render one.
  artifacts?: ArtifactPreview[];
  // This sheet is prose, not rows (types.ts's Sheet.document). Passed straight
  // through for the reason `artifacts` above is: the assembler has nothing to
  // merge, and only the recipe that owns the source can produce it.
  document?: SheetDocument;
  // How a row of THIS sheet relates to a product dictionary's keys, when the
  // recipe knows — a Terraform plan row is `<module>.<type>.<name>.<arg>` and
  // the provider documents `<type>.<arg>`, which follows from the plan's shape
  // rather than from anything a project chose. Applied to a binding that
  // declares no `key_steps` of its own (assemble-spec.ts); a project that
  // declares them still wins.
  dictKeySteps?: KeyTransformStep[];
  // THE IDENTITY FIELDS a document of this sheet has to be read with.
  //
  // A recipe that knows its subject's shape knows this: a Terraform plan
  // addresses `resource_changes` by `address`, which is not one of the
  // extractor's built-in identity fields, so a document fetched later and
  // parsed without it is keyed positionally and every one of this sheet's
  // addresses resolves to nothing. The sheet was BUILT with the right list;
  // carrying it is what lets the judge read the same one.
  //
  // Merged into the model's `id_fields` rather than kept per sheet: the field
  // names are a property of the FORMAT, and a project already declares its own
  // there. Two sheets asking for different ones both get what they asked for.
  idFields?: string[];
  // Every variable this sheet's template(s) interpolate — including the second
  // and later variables of a line that mixes several.
  //
  // Separate from `keyMap` on purpose. That table answers "which variable may
  // be SHOWN under this row" and is deliberately empty wherever the
  // relationship is not 1:1; reading it as "did this row's value come from the
  // artifact" (which `group_by: file` does — see fileCategory) made exactly the
  // mixed lines fall out of the artifact they are lines of, and land under the
  // variable FILE as a one-row category of their own.
  templateVariables?: string[];
  // Row keys whose VALUE the artifact interpolates from variables — every one,
  // including a line built from several (`db-url=jdbc:...{{ host }}:5432/{{
  // name }}`).
  //
  // `templateVariables` cannot answer this and never could: it holds VARIABLE
  // names, and on the artifact axis a row is named after the directive, so
  // asking whether `db-url` is in it asks a question in the wrong namespace.
  // The answer matters to `group_by: file` alone (see fileCategory): such a row
  // IS a line of the artifact, but its `source` points at the file the VARIABLE
  // is defined in, so without this it fell out of the artifact and opened a
  // one-row category named after `main.yml`.
  variableBackedKeys?: string[];
  // Rows whose display key is a PRODUCT key rather than their extracted
  // identity (an Ansible variable, a structural path, ...) — see
  // resolveKey() below. A base/overlay entry whose extracted key appears here
  // (as `variable`) is filed under `boundKey` instead, with the extracted key
  // itself surfaced via the under_key column; an entry with no keyMap
  // counterpart keeps its extracted key verbatim. There is no longer a
  // sheet-wide "keying" switch (S2): naming is decided per row, by whether
  // THAT row happens to have a keyMap entry — a sheet with no keyMap at all
  // (omitted/empty) behaves exactly like the old "source" keying, and a sheet
  // where every row happens to map behaves like the old "bound" keying, with
  // every shade in between being the normal case (see recipes/ansible.ts's
  // module doc for how it derives this per template entry: a variable backing
  // exactly one directive earns a product key; one backing several, or one
  // the template never references at all, keeps its own name).
  keyMap?: KeyMapEntry[];
  // The COMPONENT each row belongs to, keyed the same way `layers` is (the
  // extracted key, before keyMap renames anything).
  //
  // A component is one purpose-bearing instantiation of a product surface —
  // "the external SSO node", "the ALB for service AAAA", "the Keycloak
  // database". It is what somebody NAMED because a requirement asked for it,
  // and nothing but a human knows it: a Terraform provider hands out resource
  // types, and which Aurora cluster is "the Keycloak database" exists only in
  // the head of whoever wrote the module. A rendered artifact often carries the
  // name (a plan's `module.aurora.*`), which is what makes it derivable rather
  // than hand-listed.
  //
  // It is a SCOPE, not a label: row keys are unique within a component, and
  // materialize's "what does this project already cover" set is per component
  // — without which one ALB setting `idle_timeout` marks that option covered
  // for every other ALB on the sheet, and their unset options vanish from the
  // ledger with no report.
  // Fallback for rows whose entry carries no `component` of its own: the
  // literal, whole-sheet declaration (assemble-spec.ts), where every row
  // belongs to the same one and a map is the cheapest way to say so.
  componentOf?: Map<string, string>;
  // Display text for a component id (see componentOf). The id is identity and
  // must not move; this is what a reader sees, resolved per language by the
  // viewer like every other LangText. Absent = show the id.
  componentLabels?: Map<string, LangText>;
  // Where each component's artifact LANDS, and the local file it is rendered
  // from — the per-component form of Sheet.file_path/source_file, for a sheet
  // whose components are several deployed files. Without it a sheet built from
  // `templates:` says nothing at all about where any of them go: the sheet-wide
  // pair cannot answer for three different files, so it is left unset, and the
  // per-template declaration had nowhere to be recorded.
  componentFiles?: Map<string, { filePath?: string; sourceFile?: string }>;
  // Where each component's settings end up on the host, from its dictionary
  // binding's `deployed_file`. Keyed by component; "" is the whole sheet.
  // Read only by `group_by: file` — see fileCategory.
  deployedFiles?: Map<string, string>;
  // The order the spec declares this sheet's components in. Reading order is a
  // decision, and the order rows arrive in is not one — see fileDrafts.
  componentOrder?: string[];
  // Reference sites a recipe's substitution scan found (src/substitution.ts's
  // `bindReferences`): `variable` is a base/overlay layer key (the SAME
  // extracted identity buildDrafts() below iterates below in passes 1/2,
  // BEFORE keyMap renames it to a product key), `sites` is every location
  // elsewhere that references it. Attached to whatever row that variable
  // produces as `additional_sources` — works whether the row keeps its own
  // name or was renamed via `keyMap` (the merge that PRODUCED these sites in
  // the first place is exactly what decided that keyMap entry, so the two
  // always travel together for a single-backer merge; see substitution.ts's
  // module doc row 2). A variable named here that produces no draft at all
  // (in neither the base nor the overlay-only pass) is a producer bug — a
  // recipe mis-keyed the list against a layer key that doesn't exist — and is
  // a hard error, same "never drop a row's information in silence" rule as
  // everywhere else in this file (here it's not a row that's lost, but the
  // wiring a `ref` site exists to make checkable).
  referenceSites?: { variable: string; sites: SourceLocation[] }[];
  // Of the keys this sheet produced from its `layers` (base + overlay), the
  // ones the project's own authored source actually STATES — as opposed to a
  // key that only appears because a generated artifact resolved it (e.g. a
  // Terraform plan's `change.after`, which reports a provider default
  // identically to an author-set value with no way to tell them apart from
  // the plan alone).
  //
  // A CHANNEL, not a policy: it says "did my source author this", nothing
  // more. When a recipe can answer that question (a Terraform plan checked
  // against the module's own `.tf`), it sets this and every other layer key
  // is demoted to `origin: "default"` below — same class of row as a
  // materialized one (nobody in this project chose the value), just observed
  // rather than documented. When a recipe CANNOT answer it (a CDK/Pulumi
  // synth, where authorship lives in program logic no source map can
  // recover), it leaves this unset and every row keeps today's overlay/common
  // origin — that is a real limit of the channel, not a gap to paper over
  // with a guess.
  //
  // Absent (the default for every existing recipe) changes nothing: this is
  // opt-in, and no recipe in this codebase sets it yet.
  // The repetition axis a recipe built inside each component (layered.ts's
  // `split.nest`): which members it holds and what each of them IS. Read by
  // materialize, so an unset option of a repeated thing lands on every
  // repetition rather than once under its type — the type is not something a
  // reviewer can configure.
  nestedMembers?: Map<string, { under: string; members: { id: string; unit: string }[] }>;
  authoredKeys?: ReadonlySet<string>;
};

// What a hook is told about the parameter it is looking at. `key` is the key as
// assembly resolved it (after keyMap, before `keyFor`); `variable` is the
// backing variable when this row's key came from keyMap, undefined otherwise.
export type ParamContext = { sheet: string; key: string; variable?: string };

// The escape hatch between a declarative build.yml and a hand-written
// conversion script: a project whose shape a recipe covers *except* for one
// detail can keep the recipe and fix that detail here, instead of dropping to
// its own converter (see the ladder in skills/review-sheet/SKILL.md).
//
// Hooks run in assembly order: `keyFor` (identity) -> `mapParam` (per
// parameter) -> `finalize` (whole model). They deliberately run BEFORE enrich():
// a description/category a hook sets is respected (enrich is fill-only), and
// what a hook produces still faces the strict-metadata gate — a hook can fix a
// strict failure, it cannot hide one.
export type AssembleHooks = {
  // Rewrite a parameter's identity. The returned key is what the project
  // metadata (category, out_of_scope) and enrich() look up, so a rename here
  // must match what sheet.yml/the dictionary is keyed by. Applies to every
  // parameter, embedded literals included.
  keyFor?: (ctx: ParamContext) => string;
  // Adjust a built parameter before it is filed into a category — or drop it
  // entirely by returning null (e.g. artifact noise a recipe has no option for).
  // `ctx.key` is post-`keyFor`.
  mapParam?: (param: Parameter, ctx: ParamContext) => Parameter | null;
  // Last look at the whole assembled model before enrich() runs.
  finalize?: (input: ParameterSheetInput) => ParameterSheetInput;
};

// Opt-in instruction, carried on a sheet's OWN dictionary binding (see
// SheetDictionaryBinding below): expand every key of THAT dictionary the
// sheet does not already cover into an `origin: "default"` row, turning the
// sheet into the exhaustive ledger of the product's parameters instead of
// only the subset this project touches (what a Japanese パラメータシート
// review traditionally expects: write everything down, then mark what is out
// of scope). `true` = every group; an object narrows it (see `groups` below).
//
// Only worth doing for a dictionary that is a genuine full extraction of the
// product (postgresql@16 from pg_settings, keycloak from the image) —
// materializing a hand-transcribed dozen directives produces a fake
// inventory, not a real one. This is not left to the author's judgment
// alone: materializeDrafts() below refuses any dictionary whose `coverage`
// (see providers/dictionary.ts) is not `"full"`.
export type DictionaryMaterialize =
  | true
  | {
      // Include only dictionary entries whose `group` is in this list — a large
      // dictionary (httpd@2.4's 729 directives across 100+ modules) otherwise
      // materializes every module the product COULD load, most of which a given
      // deployment never does, drowning the rows that matter in noise that isn't
      // even true (a module that is never `LoadModule`d doesn't have an unused
      // setting — it doesn't exist). Omitted = every group (the historical
      // behavior). A named group that matches nothing in the dictionary is a
      // likely typo, so it is reported (see MaterializeReport.unknownGroups)
      // rather than silently doing nothing — this project's rule against silent
      // loss applies to authoring mistakes too.
      //
      // Declarative only, on purpose: a fancier version could cross-reference the
      // project's own `LoadModule` lines to infer this list automatically, but
      // that parses "what modules are actually active", which is its own,
      // format-specific problem — left for later if a project actually needs it.
      groups?: string[];
      // REMOVED. A materialized row is filed under the SAME category as any
      // other row of its kind (the dictionary's own `group`), not under a
      // parent that segregates it by origin — see materializeDrafts. Kept in
      // the type only so a spec that still declares it fails loudly at schema
      // validation rather than being silently ignored.
      defaultsCategory?: never;
      // Opt-in: also materialize dictionary entries that carry no `default`.
      // Default false — see materializeDrafts' `noDefault` gate for why an
      // entry with no documented default is excluded by default (asserting
      // "the product default applies" for a directive that has none is a
      // false statement, not a redundant one). Set this only for a dictionary
      // binding you have specifically checked: a project can know a
      // directive's real behavior (an OS-level default, a fallback the docs
      // state in prose rather than a Default: field) even when the dictionary
      // entry itself does not record one.
      includeNoDefault?: boolean;
    };

// A sheet's own binding to one product dictionary (build.yml's
// `sheets[].dictionaries[]`). Bindings are per SHEET, not per project — a
// sheet's keys are matched only against the dictionaries IT declares (see
// bindDrafts/assembleSheetsWithReport below), never a sibling sheet's, so two
// sheets bound to different products can never cross-match by accident.
// `key_prefix` is a per-binding project-naming-convention peel (see bind.ts);
// `materialize` is the opt-in ledger expansion above — the two travel
// together because a materialize instruction is meaningless without saying
// which dictionary it expands, and declaring them separately (as build.yml
// used to, with a spec-wide `dictionaries:`/`materialize:` restating the same
// product+version twice) let the two silently drift apart.
export type ResolvedDictionaryBinding = DictionaryBinding & {
  materialize?: DictionaryMaterialize;
  // Which of the sheet's components this dictionary describes. Absent = the
  // whole sheet, which is what a single-component sheet always means.
  //
  // A sheet whose components are several INSTANCES of one product wants the
  // default: each instance is described by the same dictionary and each needs
  // its own ledger. A sheet whose components are different ARTIFACTS of one
  // product does not — keycloak.conf, the systemd unit that starts it and the
  // shell script that fetches its password are one product, but only the first
  // is what the product's own settings registry is about. Without this,
  // materialize expands once per component and the unit is reviewed against
  // every option of a configuration file it does not contain.
  //
  // Scopes BOTH halves of what a dictionary does — binding and materialize —
  // because "this dictionary describes that artifact" is one claim, and a field
  // that suppressed the ledger while still handing out descriptions would be a
  // different, harder-to-explain one.
  component?: string;
};

// A dictionary this sheet binds: either the stated pair above, or the
// per-component shorthand below.
export type SheetDictionaryBinding = ResolvedDictionaryBinding | PerComponentDictionaryBinding;

// "Every component of this sheet IS a version of this product."
//
// A sheet comparing releases names each release three times per side: once on
// the source (`component:`), then again as `version:` AND `component:` of its
// dictionary. Those last two are never checked against each other, so swapping
// them binds the old release's dictionary to the new release's column while
// every existing gate passes — the product@version exists, and the component
// exists. On a migration sheet, where a moved product default is the finding
// being looked for, that is the worst thing this spec can say silently.
//
// Stated rather than inferred: a component is not always a version. In the
// same build a component is elsewhere an artifact, a systemd unit, an LDAP
// provider — measured on a real spec, 9 of 17 component-scoped bindings have a
// component that is not a version at all. So this declares which kind THIS
// sheet's components are, and every way of getting it wrong is a named
// failure: an id that is not a version fails as "dictionary not found:
// product@<id>", a sheet with no components fails in expandPerComponent.
export type PerComponentDictionaryBinding = Omit<DictionaryBinding, "version"> & {
  per_component: true;
  materialize?: DictionaryMaterialize;
};

export const isPerComponent = (b: SheetDictionaryBinding): b is PerComponentDictionaryBinding =>
  "per_component" in b && b.per_component === true;

// One stated binding per component, each bound to the dictionary of its own
// name. Everything downstream — bind, materialize, the component scope check —
// then sees ordinary pairs and knows nothing about the shorthand.
export function expandPerComponent(
  sheet: string,
  declared: SheetDictionaryBinding[],
  components: Set<string>
): ResolvedDictionaryBinding[] {
  const out: ResolvedDictionaryBinding[] = [];
  for (const b of declared) {
    if (!isPerComponent(b)) {
      out.push(b);
      continue;
    }
    if (components.size === 0) {
      throw new Error(
        `assemble: sheet "${sheet}" binds ${b.product} with per_component, but this sheet has no components — ` +
          `there is nothing for the per-component versions to be. Name a version instead.`
      );
    }
    const { per_component: _perComponent, ...rest } = b;
    for (const component of components) out.push({ ...rest, version: component, component });
  }
  return out;
}

// What materializeDrafts() did with one bound dictionary, so a caller can
// print it — "skipped N" must never be silent (see materializeDrafts below).
// `total` and `containerSkipped` describe the DICTIONARY (what fraction of it
// is a syntax container, independent of how much this project already
// covers); `materialized` is how many `origin: "default"` rows this call
// actually added.
export type MaterializeReport = {
  sheet: string;
  product: string;
  version: string;
  total: number;
  containerSkipped: number;
  // Entries belonging to a unit this component does not use (see
  // DictionaryParam.unit) — an option of something that is not here, rather
  // than an option nobody set. 0 for a dictionary that declares no units.
  unitAbsent: number;
  materialized: number;
  // How many otherwise-eligible entries the `groups` filter left out. 0 when
  // no filter was given (never omitted, so a caller can print it unconditionally
  // once the filter becomes non-empty — same "counted, never silent" rule as
  // containerSkipped).
  groupExcluded: number;
  // Names in `binding.materialize.groups` that matched NO entry in the
  // dictionary at all — almost always a typo (see DictionaryMaterialize's
  // `groups`). Empty when no filter was given, or every named group matched
  // something.
  unknownGroups: string[];
  // How many otherwise-eligible entries carry no documented `default` and
  // were therefore excluded (see DictionaryMaterialize.includeNoDefault). 0
  // when `includeNoDefault` is set — never omitted, same "counted, never
  // silent" rule as containerSkipped/groupExcluded.
  noDefault: number;
  // The keys behind `noDefault`, always populated (this report is scoped to
  // one sheet+dictionary binding, not the whole build, so keeping the list is
  // cheap) — this is what makes the exclusion auditable rather than just
  // countable: a number alone cannot tell a caller that "AcceptFilter" is
  // missing because the dictionary itself never recorded a default for it,
  // which is a fact about the DICTIONARY's extraction quality, not about this
  // project. See the `import --spec` CLI: the count always prints, this list
  // is opt-in via --materialize-report (same shape as --bind-report).
  noDefaultKeys: string[];
  // The two reasons an entry has no `default` that are NOT "nobody recorded
  // one". Counted apart from `noDefault` because they are different facts, and
  // because the fix for each is different: these are entries the dictionary
  // made a POSITIVE statement about.
  //
  // `required` — the product has no default because the setting must be set.
  // A row for it saying "the product's default applies" is not merely
  // unfounded, it is the opposite of what the dictionary says. Reported by
  // name whether or not `includeNoDefault` is given, because the fact is a
  // finding on its own: either something outside this sheet supplies the value
  // (an environment variable, a command-line flag) or the deployment does not
  // work, and both are worth a reader's attention.
  //
  // `defaultBy` — the default depends on another setting's value (see
  // DictionaryParam.default_by). Excluded for now rather than resolved: which
  // row holds the other key is a question about the sheet's own shape, and a
  // guess at it would put a wrong default on the row of a setting whose whole
  // difficulty is that its default is conditional.
  absenceKeys: string[];
  defaultByKeys: string[];
};

// Rows a dictionary's `ui` claim removed or narrowed on one sheet — the same
// "counted, never silent" rule MaterializeReport follows. Emitted per sheet,
// not per binding, because a row is decided by whichever dictionary bound it.
// Where a project's own metadata says something the PRODUCT could have said.
//
// Not an error and not a rule: measured on a real project, only 8 of 113
// declarations are a bound dictionary saying the same thing, so refusing them
// would be a breaking gate for almost nothing. What the measurement DID find is
// that the interesting cases are invisible — a project overriding the product's
// own wording, and a dictionary with no grouping for a key somebody therefore
// had to place by hand. Both are decisions; neither is written down anywhere a
// reader of the build output meets them.
//
// The one that pays is `gap`: a key the sheet had to file by hand because its
// bound dictionary groups nothing for it. It is a quality signal about the
// DICTIONARY, and it is exactly what would have caught the five audit-event
// rows that sat under the wrong tab for months while every gate passed.
export type ProjectOverlap = {
  // The project restates what the dictionary already says, identically.
  redundant: { sheet: string; key: string; field: "category" | "description" }[];
  // The project's description differs from the product's own. A decision — and
  // one an overlay cannot carry, since `mergeOverlays` refuses a language the
  // base already supplies — so it stays here and is merely said out loud.
  overrides: { sheet: string; key: string }[];
  // The key is bound, and the dictionary groups nothing for it, so the project
  // placed it. The dictionary is short, not the project verbose.
  gaps: { sheet: string; key: string }[];
};

export type UiReport = {
  sheet: string;
  // Keys dropped: nobody set them and the product's UI does not mention them.
  absentKeys: string[];
  // Keys kept but marked out of scope: the UI shows the value without offering
  // any way to choose one.
  readonlyKeys: string[];
};

// Why a `ui: "readonly"` row is not reviewable, supplied by review-sheet rather
// than by each project: the fact is the dictionary's, so the sentence should be
// too, and a project that disagrees still wins — its own `out_of_scope` is
// applied later and is never overwritten (see fileDrafts).
export const UI_READONLY_REASON: LangText = {
  en: "The product's own admin UI shows this value but offers no way to choose one, so nothing here was decided — it records what the product or an operator action put there. Not set by this project either.",
  ja: "製品の管理 UI はこの値を表示するだけで、選ぶ手段を提供していない。したがってここに合意すべき決定は存在せず、製品または運用操作が入れた結果が写っているだけである。本プロジェクトも設定していない。",
};

// Resolved dictionary bindings for one sheet, nested by COMPONENT and then by
// key — never keyed by the key alone.
//
// Two components of one sheet share a key space on purpose: that is the first
// of the three things a component IS (see SheetDictionaryBinding.component). So
// `port` under one component and `port` under another are two rows, and a
// dictionary scoped to one of them, or a per-component `dict_key` in sheet.yml,
// makes them two DIFFERENT bindings. A flat key->Binding map gave them one
// slot, so whichever bound last handed the other its documentation, its default
// and its group — silently, and only on the sheets whose whole reason for
// existing is that the components differ.
//
// The empty-string component is "no component": rows on a component-less sheet,
// and the rows of a component-bearing sheet that belong to none of them.
export type SheetBindings = Map<string, Map<string, Binding>>;

const NO_COMPONENT = "";

function bindingFor(bindings: SheetBindings, component: string | undefined, key: string): Binding | undefined {
  return bindings.get(component ?? NO_COMPONENT)?.get(key);
}

// Which component scopes hold a row already bound to this dictionary. Read off
// the single bind pass rather than re-derived, so it says what the build
// decided and not what this function would have decided again.
function scopesBoundTo(bindings: SheetBindings, dict: { product: string; version?: string }): Set<string> {
  const out = new Set<string>();
  for (const [scope, byKey] of bindings) {
    for (const b of byKey.values()) {
      if (b.product === dict.product && (dict.version === undefined || b.version === String(dict.version))) {
        out.add(scope);
        break;
      }
    }
  }
  return out;
}

// The one category this dictionary's already-bound rows share, if they share
// one. Read off the project's own `category:` declarations, because that is
// where a row's home is decided — and only ever consulted for a dictionary that
// states no grouping, so a product's own arrangement always wins.
function homeCategoryOf(
  bindings: SheetBindings,
  dict: { product: string; version?: string },
  projectMeta: ProjectMetaDoc,
  sheet: string
): string[] | undefined {
  const cats = new Set<string>();
  for (const [scope, byKey] of bindings) {
    for (const [key, b] of byKey) {
      if (b.product !== dict.product) continue;
      const c = paramForRow(projectMeta, sheet, scope === NO_COMPONENT ? undefined : scope, key)?.category;
      // A row with no category, or one declared as a list or as `null`, gives
      // no single answer — and half an answer is worse than none here.
      if (typeof c !== "string") return undefined;
      cats.add(c);
    }
  }
  return cats.size === 1 ? [...cats] : undefined;
}

function setBinding(bindings: SheetBindings, component: string | undefined, key: string, value: Binding): void {
  const scope = component ?? NO_COMPONENT;
  const byKey = bindings.get(scope) ?? new Map<string, Binding>();
  byKey.set(key, value);
  bindings.set(scope, byKey);
}

export type AssembleOpts = {
  projectPath?: string;
  metadataDirs?: string[];
  argumentSpecs?: string[];
  terraformVariables?: string[];
  lang?: "ja" | "en";
  // Passed straight through to enrich()'s same-named option — see
  // EnrichOptions.nativeLang in enrich.ts for the default and rationale.
  nativeLang?: "en" | "ja";
  strictMetadata?: boolean; // default true
  metadata?: { title?: string; project?: string; version?: string };
  capabilities?: Capabilities;
  // Carried straight through to the model — see assemble-spec.ts.
  channels?: ChannelSpec[];
  defaultsCheckedBy?: { product: "httpd" | "keycloak"; file: string; command?: string; aside?: string }[];
  builds?: { sheet: string; product: string; version: string }[];
  functionalChannels?: { channel: "keycloak" | "aws-rds"; sheet?: string; login_page?: string; login_assets?: string; ldap_connection?: string; parameters_authored?: string }[];
  functionalRules?: FunctionalRule[];
  documents?: { sheet: string; document?: string; address?: string; substitute?: string; router?: string }[];
  notChecked?: { sheet?: string; keys?: string[]; carried?: boolean; reason: string }[];
  idFieldsOut?: string[];
  hooks?: AssembleHooks;
  // Per-sheet dictionary bindings, keyed by SheetInputs.name — see
  // SheetDictionaryBinding. A sheet's drafted keys are matched ONLY against
  // its own entry here (bindDrafts below), never another sheet's: the
  // project-wide `dictionaries:` list build.yml used to have let a key from
  // one sheet accidentally resolve against a dictionary bound for an
  // unrelated sheet. A binding whose own `materialize` is set additionally
  // expands that dictionary's uncovered keys into `origin: "default"` rows
  // on this sheet.
  dictionaries?: Record<string, SheetDictionaryBinding[]>;
  readFile: (path: string) => string | null; // sync
  // Lets metadata_dirs be searched below their top level (see findDictionary).
  listDir?: (path: string) => string[] | null;
};

const EMPTY_PROJECT_META: ProjectMetaDoc = { params: {} };

// A single not-yet-filed parameter, plus the variable it was bound from (for
// the under_key column) if any. `fallbackCategoryPath` is the LAST-resort
// category, behind the project's own `category:` and behind a bound
// dictionary's `group`: a materialized row's dictionary group (see
// materializeDrafts), or an embedded row's own container in the file it was
// read from (EmbeddedEntry.categoryPath). A project-set parameter with neither
// still has to declare its category in the project metadata or fail the build.
//
// A PATH, not a single name: a materialized row is filed two levels deep —
// under one parent category for "the project sets nothing here", then
// under a subcategory per dictionary `group` (see fileDrafts) — so that
// materializing a large dictionary (httpd@2.4's 100+ modules) doesn't flatten
// into 100+ top-level tabs alongside the project's own, hand-declared,
// actually-reviewable categories.
type Draft = {
  key: string;
  param: Parameter;
  variable?: string;
  fallbackCategoryPath?: string[];
  categoryPathWins?: boolean;
  component?: string;
  // WHICH FILE this row belongs to, as `attributedFile` decides it — the
  // structural fact the file axis is built on, recorded for every row rather
  // than only where a sheet asks to be grouped by it.
  //
  // Deliberately NOT `component`. That field is a binding SCOPE as well as a
  // level: `bindingFor`, materialize's per-component sets, per-component
  // dictionary scoping and keyMap all key off it, and this codebase has already
  // been bitten once by that coupling — introducing `component:` on a sheet
  // silently emptied `under_key` and misplaced rows. Every row that has no
  // component today would acquire one if the file went in there, and every one
  // of those lookups would move. A separate field cannot make that mistake: the
  // binding path does not see it by type, not by anyone remembering.
  //
  // Read by nothing yet. It is here first, and alone, so that the claim "the
  // bindings do not move" is a thing the build can be compared against rather
  // than a thing anyone has to believe.
  structure?: string;
};

// Category of last resort for a materialized row whose dictionary carries no
// `group`. Model-level (like extract.ts's DEFAULT_CATEGORY), not a UI string.
const UNCATEGORIZED = "Uncategorized";

// A dictionary group is a path (providers/dictionary.ts's DictionaryParam.group):
// a list as written, a bare string as its one segment, and UNCATEGORIZED when
// the entry declares none. An empty or all-blank list is treated as none rather
// than producing a category with no name.
function groupPath(group: string | string[] | undefined | null): string[] {
  if (Array.isArray(group)) {
    const segs = group.filter((g) => typeof g === "string" && g.trim() !== "");
    return segs.length > 0 ? segs : [UNCATEGORIZED];
  }
  return [group || UNCATEGORIZED];
}

// A bound dictionary's own grouping of the entry, when it HAS one. A dictionary
// whose product has no arrangement of its own to state (logrotate's man page
// lists its directives alphabetically) leaves `group` unset, and for those the
// row's own fallback — the container the parser read it out of — says more than
// UNCATEGORIZED does. Binding still outranks the fallback whenever it has an
// answer; this only stops "bound, to an entry that groups nothing" from
// counting as one.
function bindingOrFallback(
  binding: Binding | undefined,
  fallback: string[] | undefined,
  // The fallback OUTRANKS the dictionary's own grouping. True for a row that
  // came out of a repetition axis (layered.ts's `split.nest` — a Keycloak LDAP
  // store's mappers): every member of such an axis has the SAME keys by
  // definition, so grouping them by anything except which member they are
  // merges exactly the rows a reader is there to compare. Six mappers all have
  // an `ldap.attribute`, and the interesting fact is that one reads
  // sAMAccountName and another reads mail.
  //
  // This is not a judgement about the dictionary's group being wrong. It
  // describes ONE mapper, correctly; it simply does not organize a sheet
  // holding six of them side by side, and only the recipe knows it is holding
  // six.
  fallbackWins = false
  ,
  // How deep this sheet follows the dictionary's own path (sheet.yml's
  // `category_depth`). Applied ONLY to the dictionary's grouping: a project's
  // own `category:` is already exactly what it wanted, and a recipe's
  // fallback path says where a row SITS rather than what it is about.
  depth?: number
): string[] | undefined {
  if (fallbackWins && fallback !== undefined) return fallback;
  // `null` is the product saying this field is edited outside its tabs — the
  // caller files it under the component itself, so there is no path to return.
  if (binding && binding.entry.group !== undefined && binding.entry.group !== null) {
    const path = groupPath(binding.entry.group);
    // `slice` already returns the whole path for a depth past its end, so no
    // length test is needed — one was written here and removed after breaking
    // it changed nothing.
    return depth === undefined ? path : path.slice(0, depth);
  }
  return fallback ?? (binding ? [UNCATEGORIZED] : undefined);
}

// Just the tab: the first segment of the path above, or undefined when the
// entry declares no group at all (which `groups:` filters and the ghost-tab
// guard both need to tell apart from "grouped under the empty string").
function groupHead(group: string | string[] | undefined | null): string | undefined {
  if (group === null) return undefined;
  if (Array.isArray(group)) return group.find((g) => typeof g === "string" && g.trim() !== "");
  return group;
}

// Materialized rows used to be filed under a parent category of their own
// ("Product defaults (not set)"), segregating every unset row from every set
// one. That was wrong twice over.
//
// It cut across the product's own taxonomy, which is the taxonomy the
// categories ARE: an ALB's `idle_timeout` and its `client_keep_alive` are two
// timeouts on one load balancer, and reviewing the first while the second sits
// in a different top-level tree hides the relationship a reviewer needs. Rows
// are related to their neighbours, not to other rows that happen to share an
// origin.
//
// And it duplicated categories visibly: a group with both set and unset rows
// appeared twice in the outline under the same name, once in each tree, which
// reads as a bug because it is one.
//
// So a materialized row is filed by its dictionary `group`, exactly like a row
// the project set. What separates them is `origin: "default"`, which the row
// already carries, and the viewer hides them behind one toggle (off by
// default, with a count) — a display concern, handled where display is.

// Per-row naming (S2): no sheet-wide switch — a row whose extracted key has a
// keyMap entry is filed under the product key, with the extracted key
// surfaced as `variable` (the under_key column); every other row keeps its
// extracted key verbatim, with no `variable` at all. This deliberately does
// NOT tag a row that keyMap has no opinion on (an ambiguous variable backing
// more than one directive, or one the template never references) — its
// display key already IS its own identity, so an under_key entry would just
// repeat the same string in both columns. (Contrast the old "bound" keying,
// which tagged every row unconditionally once the sheet opted in — that
// per-SHEET switch no longer exists, so "worth tagging" is decided per row
// instead, by whether it actually resolved to a DIFFERENT key.)
function resolveKey(
  extractedKey: string,
  variableToBound: Map<string, string>,
  boundToVariable: Map<string, string>
): { paramKey: string; variable?: string } {
  const bound = variableToBound.get(extractedKey);
  if (bound !== undefined) return { paramKey: bound, variable: extractedKey };
  // Already keyed by the product key, with a variable behind it. That is what a
  // recipe emitting one row per ARTIFACT LINE produces (ansible's
  // `rows: artifact`): there is nothing to rename — the row was never keyed by
  // the variable — but the variable still belongs in the under_key column, and
  // every rule that asks "is there a variable behind this row" still has to
  // see one.
  const variable = boundToVariable.get(extractedKey);
  return variable !== undefined ? { paramKey: extractedKey, variable } : { paramKey: extractedKey };
}

// A layer-derived row's origin, before authoredKeys sees it, is always
// overlay/common per resolveKey/the two buildDrafts passes below. authoredKeys
// demotes every layer key it does NOT name to "default" — keeping whatever
// instances/value/source the row already resolved to (a row observed
// differently per environment is still worth a row; see SheetInputs.
// authoredKeys). Applied by paramKey (the row's DISPLAY key, post-keyMap),
// since that is what a recipe's authored-key set is stated in terms of.
function demotedOrigin(
  paramKey: string,
  layerOrigin: "overlay" | "common",
  authoredKeys: ReadonlySet<string> | undefined
): "overlay" | "common" | "default" {
  if (authoredKeys === undefined) return layerOrigin;
  return authoredKeys.has(paramKey) ? layerOrigin : "default";
}

function buildOverlayInstances(
  instanceNames: string[],
  extractedKey: string,
  base: ExtractedEntry | undefined,
  overlays: Extract<ValueLayer, { kind: "overlay" }>[]
): Instance[] {
  const out: Instance[] = [];
  for (const name of instanceNames) {
    const ov = overlays.find((o) => o.instance === name);
    const entry = ov?.entries.get(extractedKey) ?? base;
    if (!entry) continue; // no overlay for this instance and no base fallback
    out.push({ name, value: entry.value, source: entry.source });
  }
  return out;
}

function buildDrafts(si: SheetInputs, hooks: AssembleHooks | undefined, underKey: UnderKeyMeta | undefined): Draft[] {
  const baseLayers = si.layers.filter((l): l is Extract<ValueLayer, { kind: "base" }> => l.kind === "base");
  if (baseLayers.length !== 1) {
    throw new Error(`assemble: sheet "${si.name}" must have exactly one base layer (found ${baseLayers.length})`);
  }
  const base = baseLayers[0];
  const overlays = si.layers.filter((l): l is Extract<ValueLayer, { kind: "overlay" }> => l.kind === "overlay");

  for (const ov of overlays) {
    if (!si.instances.includes(ov.instance)) {
      throw new Error(`assemble: sheet "${si.name}" overlay instance "${ov.instance}" is not in instances`);
    }
  }
  const variableToBound = new Map<string, string>();
  const boundToVariable = new Map<string, string>();
  if (si.keyMap)
    for (const m of si.keyMap) {
      variableToBound.set(m.variable, m.boundKey);
      boundToVariable.set(m.boundKey, m.variable);
    }

  // referenceSites is keyed by the LAYER key (extractedKey), not the resolved
  // product key — a variable's own `resolveKey` lookup happens independently,
  // right alongside this one, in both passes below. `matchedReferenceSites`
  // tracks which entries actually found a home, so the hard error after both
  // passes can name exactly the ones that didn't.
  const referenceSitesByVariable = new Map<string, SourceLocation[]>();
  if (si.referenceSites) for (const rs of si.referenceSites) referenceSitesByVariable.set(rs.variable, rs.sites);
  const matchedReferenceSites = new Set<string>();

  function attachReferenceSites(param: Parameter, extractedKey: string): void {
    const sites = referenceSitesByVariable.get(extractedKey);
    if (!sites) return;
    param.additional_sources = sites;
    matchedReferenceSites.add(extractedKey);
  }

  const drafts: Draft[] = [];

  function withUnderKey(param: Parameter, variable: string | undefined): Parameter {
    if (variable !== undefined && underKey) {
      param.extra = { ...(param.extra ?? {}), [underKey.id]: variable };
    }
    return param;
  }

  // Every draft goes through the hooks here, so `keyFor`/`mapParam` see base
  // params, overlay-only params and embedded literals alike.
  function pushDraft(
    key: string,
    param: Parameter,
    variable?: string,
    extractedKey?: string,
    entryComponent?: string,
    fallbackCategoryPath?: string[],
    categoryPathWins?: boolean
  ): void {
    const ctx: ParamContext = { sheet: si.name, key, variable };
    // Looked up by the EXTRACTED key — the one the RECIPE saw and computed
    // `componentOf` against — not by the key after keyMap renamed the row to a
    // product key. Passing only the renamed key silently lost every row a
    // substitution merge had renamed: the Keycloak client whose signature
    // setting arrives as `SSO_SAML_CLIENT_SIGNATURE` and is filed under the
    // field path landed in no component at all, alone at the top of its sheet.
    const component = entryComponent ?? si.componentOf?.get(extractedKey ?? key);
    if (hooks?.keyFor) {
      ctx.key = hooks.keyFor(ctx);
      param.key = ctx.key;
    }
    const mapped = hooks?.mapParam ? hooks.mapParam(param, ctx) : param;
    if (mapped === null) return;
    drafts.push({ key: mapped.key, param: mapped, variable, component, fallbackCategoryPath, categoryPathWins });
  }

  // 1) Base-layer keys, in insertion order.
  const seen = new Set<string>();
  for (const [extractedKey, baseEntry] of base.entries) {
    seen.add(extractedKey);
    if (baseEntry.origin === "embedded") {
      // A fixed embedded entry in place (see ExtractedEntry) — no keying/
      // keyMap/under_key/overlay resolution, filed at its natural position.
      const param = {
        key: extractedKey,
        value: baseEntry.value,
        source: baseEntry.source,
        origin: "embedded",
      } as SimpleParameter;
      pushDraft(extractedKey, param, undefined, undefined, baseEntry.component);
      continue;
    }
    const { paramKey, variable } = resolveKey(extractedKey, variableToBound, boundToVariable);
    const overriddenBy = overlays.filter((ov) => ov.entries.has(extractedKey));

    // The vendor's value for this same key (ansible recipe's `baseline:`,
    // ExtractedEntry.baseline), when this sheet compares against one — carried
    // onto the Parameter alongside whichever shape the row resolves to below,
    // Pattern A or B: it is a property of the KEY, not of one value shape.
    const baselineField = baseEntry.baseline !== undefined ? { baseline: baseEntry.baseline } : {};
    // How the file RECORDS this setting, carried onto the row the same way the
    // vendor's value is: a property of the key, not of one value shape.
    const presenceField = baseEntry.presence ? { presence: true as const } : {};
    let param: Parameter;
    if (overriddenBy.length > 0) {
      const instances = buildOverlayInstances(si.instances, extractedKey, baseEntry, overlays);
      const origin = demotedOrigin(paramKey, "overlay", si.authoredKeys);
      param = { key: paramKey, instances, origin, ...baselineField, ...presenceField } as InstanceParameter;
    } else {
      const origin = demotedOrigin(paramKey, "common", si.authoredKeys);
      param = { key: paramKey, value: baseEntry.value, source: baseEntry.source, origin, ...baselineField, ...presenceField } as SimpleParameter;
    }
    attachReferenceSites(param, extractedKey);
    pushDraft(paramKey, withUnderKey(param, variable), variable, extractedKey, baseEntry.component);
  }

  // 2) Keys that appear only in overlays, never in base: Pattern B limited to
  // the overlays that actually carry them (no base fallback).
  for (const ov of overlays) {
    for (const [extractedKey] of ov.entries) {
      if (seen.has(extractedKey)) continue;
      seen.add(extractedKey);
      const { paramKey, variable } = resolveKey(extractedKey, variableToBound, boundToVariable);
      const carriers = overlays.filter((o) => o.entries.has(extractedKey));
      const instances = buildOverlayInstances(si.instances, extractedKey, undefined, carriers);
      const origin = demotedOrigin(paramKey, "overlay", si.authoredKeys);
      const param = { key: paramKey, instances, origin } as InstanceParameter;
      attachReferenceSites(param, extractedKey);
      pushDraft(paramKey, withUnderKey(param, variable), variable, extractedKey, ov.entries.get(extractedKey)?.component);
    }
  }

  // A referenceSites entry naming a variable neither pass ever saw is a
  // producer bug, not a legitimate "nothing to attach to" — the sites it
  // carries would otherwise vanish with no trace (the wiring info this
  // feature exists to make checkable, silently dropped). Checked once here,
  // after both passes, rather than per-pass, since a variable could in
  // principle appear in either.
  if (si.referenceSites) {
    for (const rs of si.referenceSites) {
      if (matchedReferenceSites.has(rs.variable)) continue;
      const files = [...new Set(rs.sites.map((s) => s.file ?? "(no file)"))].join(", ");
      throw new Error(
        `assemble: sheet "${si.name}" referenceSites names variable "${rs.variable}", which produced no draft in ` +
          `the base layer or any overlay (sites: ${files})`
      );
    }
  }

  // 3) Embedded literals, appended after all base-derived params, in order.
  //
  // A block whose opening carries an ARGUMENT becomes a row of its own, once,
  // the first time something inside it is seen — so it lands above its contents
  // without anything having to sort them.
  //
  // Only a block with an argument. `<RequireAll>` and `[Unit]` group and say
  // nothing else, and making every one of them a row costs a third more rows on
  // real files (measured: 40 such blocks against 12 with arguments here) plus a
  // dictionary entry each to satisfy the description gate — for rows carrying
  // no decision. The argument is the decision: `/var/www` is a path somebody
  // chose, and until now it existed only inside the keys of the settings under
  // it, with nowhere to comment on it and no way to say it should be deleted.
  // Which environments each block is actually IN.
  //
  // A block inside `{% if %}` renders for some instances and not others, and
  // its contents already say so — one row per instance that has it. The block's
  // own row has to say the same or it claims a structure that is not there,
  // with the subject attached: on a real sheet that reads as "production's
  // audit policy exists everywhere", which is the most consequential thing on
  // the row being wrong.
  //
  // A block is in an instance if anything inside it is. An entry with no
  // instance list is in all of them, which makes its block unconditional too.
  const containerInstances = new Map<string, Set<string> | "all">();
  for (const e of si.embedded) {
    const chain = e.containers ?? [];
    for (let i = 0; i < chain.length; i++) {
      if (chain[i].subject === undefined) continue;
      const id = `${e.component ?? ""}\u0000${chain.slice(0, i + 1).map((x) => x.pathSeg).join(".")}`;
      const cur = containerInstances.get(id);
      if (cur === "all") continue;
      if (e.instances === undefined) { containerInstances.set(id, "all"); continue; }
      const set = cur ?? new Set<string>();
      for (const inst of e.instances) set.add(inst.name);
      containerInstances.set(id, set);
    }
  }

  // The test that decides whether a BLOCK is in the file. A block has one only
  // when every row inside it names the same one — which is what a `{% if %}`
  // wrapped around the whole block produces. Rows disagreeing (a block whose
  // settings are each conditional on something different) leaves the block
  // without one: there is no single answer, and printing one of them would name
  // a test that does not decide the block.
  const containerCondition = new Map<string, { variable: string; negated?: boolean }[] | null>();
  const condKey = (c: { variable: string; negated?: boolean }[] | undefined): string =>
    c === undefined ? "" : JSON.stringify(c);
  for (const e of si.embedded) {
    const chain = e.containers ?? [];
    for (let i = 0; i < chain.length; i++) {
      if (chain[i].subject === undefined) continue;
      const id = `${e.component ?? ""}\u0000${chain.slice(0, i + 1).map((x) => x.pathSeg).join(".")}`;
      const cur = containerCondition.get(id);
      if (cur === null) continue;
      if (cur === undefined) {
        containerCondition.set(id, e.present_when ?? null);
        continue;
      }
      if (condKey(cur) !== condKey(e.present_when)) containerCondition.set(id, null);
    }
  }

  const emittedContainers = new Set<string>();
  const containerDrafts = (e: EmbeddedEntry): void => {
    const chain = e.containers ?? [];
    for (let i = 0; i < chain.length; i++) {
      const n = chain[i];
      if (n.subject === undefined) continue;
      const addr = chain.slice(0, i + 1).map((x) => x.pathSeg).join(".");
      const id = `${e.component ?? ""}\u0000${addr}`;
      if (emittedContainers.has(id)) continue;
      emittedContainers.add(id);
      const present = containerInstances.get(id);
      // The block's own address IS carried, because a format that resolves by
      // path has no other way to check the row — see xmlLocate, which answers
      // for a container address by walking the same chain the rows carry.
      //
      // The FILE is the block's own, never the row's: a template-driven row is
      // sourced at the variable that fills it, in another file, and pointing a
      // block there claims an opening that file does not contain.
      const file = n.file ?? (e.source.substituted ? undefined : e.source.file);
      // A subject a template assembles from variables has no site holding it —
      // see ContainerNode.subjectAssembled. The block still has a line, which
      // is what the preview jumps to; what it has no honest answer for is
      // "where is this value written".
      const src =
        n.line !== undefined && file !== undefined && !n.subjectAssembled
          ? { file, line: n.line, anchor: n.subject, path: addr }
          : undefined;
      // A block the vendor ships and this project does not: its own row carries
      // no source for the same reason its contents do not — nothing in OUR
      // files holds it, and the schema says so. The opening line it does have
      // is in the vendor's file, which is a place to look, not a place the row
      // lives; carrying it only on the parent also split the block from its
      // three settings, which sat under the deployed file.
      const fromBaselineEntry = e.origin === "baseline";
      const cond = containerCondition.get(id);
      const param: Parameter = {
        key: addr,
        container: { ...(n.name === undefined ? {} : { name: n.name }), ...(n.nameFromDocs ? { nameFromDocs: true } : {}) },
        // Every row inside agreed on it, so it is the block's own.
        ...(cond ? { present_when: cond } : {}),
        // Pattern B when the block is inside a conditional: it exists for these
        // environments and simply is not in the others, which an instance list
        // expresses by leaving them out.
        ...(present !== undefined && present !== "all"
          ? {
              instances: [...present].map((name) => ({ name, value: n.subject!, ...(src && !fromBaselineEntry ? { source: src } : {}) })),
              // The block is not in the other environments' files — it is not
              // a block left at some default there.
              absent_where_unlisted: true as const,
            }
          : { value: n.subject }),
        // A block the VENDOR ships and this project does not is not embedded in
        // the deployed artifact — nothing opens it there. Saying "embedded"
        // claimed the opposite, and (through attributedFile, which reads a
        // row's own file) filed the block under the vendor's file while its
        // three settings sat under the deployed one: a block separated from its
        // own contents by attribution rather than by grouping.
        origin: fromBaselineEntry ? "baseline" : "embedded",
        // The opening line, which is where the argument is written. Its column
        // range is deliberately not carried: apply holds a container anyway
        // (see HELD_REASON_CONTAINER_SUBJECT), so an exact span would be
        // precision nothing acts on, and a template parser cannot give one at
        // all.
        ...(src && !fromBaselineEntry ? { source: src } : {}),
      };
      if (i > 0) param.container_path = chain.slice(0, i).map((x, k) => ({ path: chain.slice(0, k + 1).map((y) => y.pathSeg).join("."), name: x.name }));
      // Filed where the block ITSELF sits — one level above its contents,
      // which is where the parsers already put an expression container's row.
      pushDraft(addr, param, undefined, undefined, e.component, chain.slice(0, i).flatMap((x) => x.headings), e.categoryPathWins);
    }
  };

  for (const e of si.embedded) {
    containerDrafts(e);
    // A row a recipe emitted per ARTIFACT LINE arrives here already keyed by
    // the product's own key (ansible's `rows: artifact` on a sheet with
    // components puts its rows in `embedded`, not in a layer), so keyMap has
    // nothing to rename — but it still says WHICH variable backs the line, and
    // that belongs in the under_key column exactly as it does for a layer row.
    // This is resolveKey's second tier, reached the same way. A literal, and
    // any entry keyMap has no opinion on, resolves to undefined and is
    // untouched.
    const variable = boundToVariable.get(e.key);
    const param = (
      e.instances !== undefined
        ? // Pattern B, exactly as a base+overlay row would be: the instances a
          // row is absent from are the ones missing from this list.
          { key: e.key, instances: e.instances, origin: "overlay" }
        : e.origin === "baseline"
          ? // The vendor's key, absent from the deployed artifact: nothing is in
            // effect (`value: ""`), and `e.value` — what extraction actually
            // read off the vendor's file — becomes `baseline` instead of
            // `value`, the same slot-swap `default` does for `default` above.
            // No `source`: see the `Origin` comment in types.ts.
            { key: e.key, value: "", baseline: e.value, origin: "baseline" }
          : e.origin === "default"
            ? { key: e.key, value: e.value, default: e.value, origin: "default" }
            : { key: e.key, value: e.value, source: e.source, origin: "embedded" }
    ) as Parameter;
    // The enclosing blocks, as cumulative addresses. Kept even when the sheet
    // groups by file and the parser's own headings are dropped — that mode is
    // exactly where the structure would otherwise survive only inside the row
    // keys, as text.
    if (e.presence) param.presence = true;
    // WHY the row is in some environments and not others. Display only, and it
    // travels with the row rather than being re-derived: only the recipe that
    // read the template knows which test governed the line.
    if (e.present_when?.length) param.present_when = e.present_when;
    // Stated by the recipe, so nothing below has to work it out.
    if (e.deployed_file !== undefined) param.deployed_file = e.deployed_file;
    if (e.absent_where_unlisted) param.absent_where_unlisted = true;
    if (e.containers?.length) param.container_path = e.containers.map((n, i) => ({ path: e.containers!.slice(0, i + 1).map((x) => x.pathSeg).join("."), name: n.name }));
    pushDraft(e.key, withUnderKey(param, variable), variable, undefined, e.component, e.categoryPath, e.categoryPathWins);
  }

  return drafts;
}

// One row of the build-wide binding report: which dictionary entry a draft's
// key resolved to, and by which tier (see bind.ts's BindMethod) — or "none"
// when the key was evaluated against the project's bound dictionaries and
// matched nothing. "none" is reported, not omitted: this report exists so an
// inference change (a key that used to bind one way and now binds another,
// or stops binding at all) is visible as a row-level diff, and a silent drop
// to "no binding" is exactly the kind of change that must show up. Exposed so
// a caller (the CLI, or a test) can audit the whole build's binding at a
// glance — this is the ONE place a project key gets matched against a bound
// product dictionary, replacing the ad hoc, per-purpose matching that used to
// live separately in materialize's `covered` set and in enrich's dictionary
// provider (the latter still routes its own way — see enrich.ts — until a
// later task moves it onto this same core).
//
// `dictKey`/`product`/`version` are omitted (not `undefined`-valued) on a
// "none" row: there is no dictionary entry to name, and an omitted key
// serializes cleanly to JSON (`--bind-report`) without a stray `null`.
export type BindReportMethod = BindMethod | "none";
export type BindReportRow =
  | { sheet: string; key: string; method: BindMethod; dictKey: string; product: string; version: string }
  | { sheet: string; key: string; method: "none" };
// A `key_steps` rewrite whose "drop" pattern matched no row on the sheet that
// declared it. The author declared wiring that is not there, and every row
// they meant to bind quietly did not — the same class of mistake as an
// include/exclude pattern that selected nothing, and reported the same way
// rather than left to be noticed in the tally.
export type UnmatchedKeySteps = { sheet: string; product: string; version: string; patterns: string[] };

export type BindingReport = {
  rows: BindReportRow[];
  byMethod: Record<BindReportMethod, number>;
  unmatchedKeySteps: UnmatchedKeySteps[];
};

function emptyByMethod(): Record<BindReportMethod, number> {
  const out = {} as Record<BindReportMethod, number>;
  for (const m of BIND_METHODS) out[m] = 0;
  out.none = 0;
  return out;
}

// Resolve every draft's key against the project's bound dictionaries, BEFORE
// materialize and BEFORE filing (see assembleSheetsWithReport) — the single
// phase every downstream consumer of "is this key bound, and to what" now
// reads from, instead of each re-deriving its own candidate matching
// (materialize's old `covered` set, fileDrafts' category fallback). A key
// with no binding at all (`bindKey` returns undefined — most parameters have
// no dictionary counterpart) still gets a "none" row in the report (see
// BindReportRow above), even though it is simply absent from the returned
// bindings map. Ambiguous binds (bindKey returns a BindError) are collected
// into `bindErrors` rather than thrown immediately: the build reports every
// offending key at once, the same discipline missingCategory already uses,
// then fails — see the caller. (An ambiguous key gets neither a bindings
// entry nor a report row: the build never reaches the point of writing a
// report when bindErrors is non-empty.)
// A sheet's bind source plus the component it is scoped to, if any — kept
// together rather than as index-parallel arrays so the scope cannot drift away
// from the source it belongs to.
type ScopedBindSource = { source: BindSource; component?: string };

function bindDrafts(
  sheetName: string,
  drafts: Draft[],
  projectMeta: ProjectMetaDoc,
  bindSources: ScopedBindSource[],
  reportRows: BindReportRow[],
  bindErrors: string[]
): SheetBindings {
  const bindings: SheetBindings = new Map();
  if (bindSources.length === 0) return bindings;
  // What this format calls a block its syntax leaves unnamed. A document-level
  // fact of the dictionary bound to the sheet — not an entry, so it needs no
  // binding, which is just as well since a block with no name has nothing to
  // bind BY. Taken only when the dictionaries in scope agree: two products
  // disagreeing about the word is not something to pick a winner from.
  for (const d of drafts) {
    if (!d.param.container || d.param.container.name !== undefined) continue;
    const labels = bindSources
      .filter((b) => b.component === undefined || b.component === d.component)
      .map((b) => b.source.doc.block_label)
      .filter((l): l is LangText => l !== undefined);
    const first = labels[0];
    if (first === undefined || labels.some((l) => JSON.stringify(l) !== JSON.stringify(first))) continue;
    // NOT `label`. That field means "the product's display name for this
    // setting", and a row carrying one is drawn with the name above and the KEY
    // beneath it, so a reviewer has both. For a block the key IS the address IS
    // the subject, so the second line simply repeated the value column.
    d.param.container = { ...d.param.container, name: typeof first === "string" ? first : (first.en ?? first.ja ?? ""), nameFromDocs: true };
  }
  for (const d of drafts) {
    // A dictionary scoped to another component is not a dictionary this row
    // has (SheetDictionaryBinding.component).
    const inScope = bindSources.filter((s) => s.component === undefined || s.component === d.component).map((s) => s.source);
    if (inScope.length === 0) {
      reportRows.push({ sheet: sheetName, key: d.key, method: "none" });
      continue;
    }
    const dictKey = paramForRow(projectMeta, sheetName, d.component, d.key)?.dict_key;
    // A block the grammar does not name has nothing to bind BY. Skipped rather
    // than bound by its key, which is a deployment path and would match some
    // unrelated entry.
    const matchKey = bindableKey(d.key, d.param.container);
    if (matchKey === undefined) {
      reportRows.push({ sheet: sheetName, key: d.key, method: "none" });
      continue;
    }
    const result = bindKey(matchKey, dictKey, inScope);
    if (result === undefined) {
      reportRows.push({ sheet: sheetName, key: d.key, method: "none" });
      continue;
    }
    if (isBindError(result)) {
      bindErrors.push(`${sheetName} > ${d.key}: ${result.message}`);
      continue;
    }
    // See CONTAINER_BIND_METHODS. A hard error, not a warning: the failure it
    // guards against is a block silently documented as some unrelated setting,
    // which reads as a working sheet.
    if (d.param.container && !CONTAINER_BIND_METHODS.includes(result.method)) {
      bindErrors.push(
        `${sheetName} > ${d.key}: a container bound by "${result.method}" — a block is matched by its own name ` +
          `("${d.param.container.name}"), and ${CONTAINER_BIND_METHODS.join("/")} are the only ways that can happen`
      );
      continue;
    }
    setBinding(bindings, d.component, d.key, result);
    reportRows.push({
      sheet: sheetName,
      key: d.key,
      dictKey: result.dictKey,
      method: result.method,
      product: result.product,
      version: result.version,
    });
  }
  return bindings;
}

// The binding for a row materialize INVENTED. `bindKey` never ran for these —
// there is no project key to match, the dictionary's own key IS the row — so
// this is where the document's facts have to be attached, and it exists as one
// function because the two call sites below had grown their own copy and both
// omitted `defaultsFrom`: the field whose entire purpose is to say that
// logrotate's `rotate 4` came from the shipped /etc/logrotate.conf and not from
// the man page, missing on exactly the rows a full-inventory dictionary
// produces. `defaultsBasis` would have been the second.
const docBinding = (
  binding: { product: string; version: string },
  dict: DictionaryDoc,
  entry: DictionaryParam,
  key: string
): Binding => ({
  product: binding.product,
  version: binding.version,
  dictKey: key,
  entry,
  method: "exact",
  docProvenance: dict.provenance,
  defaultReading: readingFor(dict, entry, "default"),
  appliesWhenReading: readingFor(dict, entry, "applies_when"),
  shippedReading: readingFor(dict, entry, "shipped"),
});

// Rows for the parameters the project does NOT set. Runs after buildDrafts and
// after the hooks: these rows are derived from the dictionary's own keys, and
// that identity is exactly what makes them resolvable by enrich — a `keyFor`
// rename would break it. Deciding a default row is not worth reviewing is what
// `out_of_scope` is for, not a hook.
function materializeDrafts(
  sheetName: string,
  // No `drafts` parameter: what this project already covers is read from
  // `draftBindings` (the single bind pass), not re-derived from the drafts here.
  draftBindings: SheetBindings,
  binding: ResolvedDictionaryBinding,
  opts: AssembleOpts,
  // The component this expansion is FOR, and the draft keys belonging to it.
  // Materialize answers "what does this project not set", and that question has
  // an answer only per component: two ALBs on one sheet each have their own
  // unset options, and a sheet-wide `covered` set let either one's value mark
  // the option covered for both — deleting the other's row from the ledger with
  // no report, which is the exact failure this whole file refuses elsewhere.
  // undefined = the sheet has no components; the whole sheet is the scope.
  component: string | undefined,
  componentKeys: Set<string> | undefined,
  // The repetition axis inside this component, if the recipe made one (see
  // SheetInputs.nestedMembers). An unset option of a REPEATED thing belongs to
  // each repetition, not to the type: six LDAP mappers of one store each have
  // their own `is.binary.attribute`, and that is where a reviewer would set
  // one — a single row filed under the mapper TYPE is a decision nobody can
  // act on, because there is no such object to configure.
  nested?: { under: string; members: { id: string; unit: string }[] },
  // Where this dictionary's OWN rows already sit, when they agree on one
  // category and the dictionary states no grouping of its own. A product with
  // no arrangement to state (firewalld's services are a flat list of names)
  // otherwise sends every unset key to UNCATEGORIZED, away from the rows it
  // belongs beside — which is not wrong, just unhelpful, and the sheet already
  // answers it.
  homeCategory?: string[]
): { drafts: Draft[]; report: MaterializeReport; bindings: Map<string, Binding> } {
  // binding.materialize is truthy whenever this is called (see the caller in
  // assembleSheetsWithReport) — `true` means "expand everything", an object
  // narrows via groups/defaultsCategory (see DictionaryMaterialize above).
  const opt = binding.materialize === true ? {} : binding.materialize!;
  // Whether this dictionary has an arrangement of its own AT ALL — asked of the
  // whole document, never per entry. A dictionary that groups most of its
  // entries and happens to miss one is still stating an arrangement, and
  // sending that one entry somewhere else would file it away from its own
  // siblings; only a product with nothing to say (firewalld's services are a
  // flat list of names) hands the question to the sheet. Caught by a fixture
  // whose dictionary groups all but one entry.

  const dirs = opts.metadataDirs ?? [];
  const found = findDictionary(binding.product, binding.version, dirs, opts.readFile, opts.listDir);
  // Whether this dictionary groups anything at all (see the note at `opt`).
  // `null` counts as STATED: a dictionary whose every entry says "outside the
  // tabs" has an arrangement and is describing it, unlike one that simply never
  // grouped anything.
  const dictStatesNoGrouping = Object.values(found?.parameters ?? {}).every((e) => e.group === undefined);
  // The other door into a dictionary. materialize reads `default` to give a row
  // its value, so an unresolved per-variant map would land in the sheet as
  // "[object Object]" — resolved here for the same reason and by the same rule.
  const dict = found && resolveVariantDefaults(found, binding.variant, `materialize: ${binding.product}@${binding.version}`);
  if (!dict) {
    throw new Error(
      `assemble: materialize: dictionary not found: ${binding.product}@${binding.version} ` +
        `(searched: ${dirs.length > 0 ? dirs.join(", ") : "no metadata dirs configured"})`
    );
  }

  // The gate: materializing turns every UNCOVERED dictionary key into a row
  // that reads as "this product's default, unreviewed" — which only tells the
  // truth if the dictionary itself enumerates the product's real option space.
  // A hand-picked dictionary materialized the same way produces a sheet that
  // LOOKS like a full inventory but silently omits everything nobody happened
  // to write down. `coverage` (omitted -> "partial", the safe default) is the
  // one machine-checkable proxy for that distinction, so this is an error, not
  // a lint: nothing downstream can tell a fake ledger from a real one once it
  // is rendered.
  const coverage = dictionaryCoverage(dict);
  if (coverage !== "full") {
    throw new Error(
      `assemble: materialize: sheet "${sheetName}" names dictionary ${binding.product}@${binding.version}, ` +
        `whose coverage is "${coverage}"${dict.coverage === undefined ? " (not declared — defaults to \"partial\")" : ""}. ` +
        `A "partial" dictionary is a hand-picked set of parameters, not the product's full option space, so ` +
        `materializing it would produce a FAKE inventory: the sheet would look like "every ${binding.product} ` +
        `setting", while really being "every setting someone wrote down". If ${binding.product}@${binding.version}.yml ` +
        `is genuinely a mechanical, exhaustive extraction of ${binding.product}'s options (reflection, a settings ` +
        `dump, a scrape of literally every documented option), declare "coverage: full" on the dictionary document. ` +
        `Otherwise, remove "materialize" from sheet "${sheetName}"'s binding for this dictionary.`
    );
  }

  // Which dictionary keys this sheet already covers: every draft that bound
  // (see bindDrafts) against THIS SAME dictionary (product+version — a sheet
  // can bind more than one, e.g. aws-ec2's keycloak + httpd), by dictKey.
  // Repeats are covered by NAME: `Header[0]`/`Header[1]` both bind to the bare
  // `Header` entry (bind.ts's leaf tier), so any one occurrence of a directive
  // being set is enough to mark the whole directive covered — a materialized
  // row stands for "this project never sets this directive at all", which is
  // false the moment any instance of it appears in the drafts.
  const covered = new Set<string>();
  // Which of the dictionary's units this component actually uses (see
  // DictionaryParam.unit). Its own rows are the evidence: a component with no
  // `aws_lb` row does not have an ALB, so it has no unset ALB arguments — it
  // has no ALB. Empty when the dictionary declares no units at all, which is
  // the single-product case and expands everything.
  const unitsInUse = new Set<string>();
  for (const [, byKey] of draftBindings) {
    for (const [draftKey, b] of byKey) {
      if (componentKeys && !componentKeys.has(draftKey)) continue;
      if (b.product !== binding.product || b.version !== binding.version) continue;
      covered.add(b.dictKey);
      if (b.entry.unit !== undefined) unitsInUse.add(b.entry.unit);
    }
  }

  // The include-list gate (DictionaryMaterialize's `groups`): resolved once,
  // up front, so (a) the "did any named group even exist" check below sees
  // the dictionary's full group set regardless of what got filtered, and (b)
  // the per-entry loop is a single Set lookup.
  const groupFilter = opt.groups ? new Set(opt.groups) : undefined;
  const unknownGroups: string[] = [];
  if (groupFilter) {
    const dictGroups = new Set<string>();
    for (const p of Object.values(dict.parameters)) {
      const g = groupHead(p.group);
      if (g !== undefined) dictGroups.add(g);
    }
    for (const g of opt.groups!) if (!dictGroups.has(g)) unknownGroups.push(g);
  }


  const out: Draft[] = [];
  // Materialized rows are keyed by the dictionary's own key, by construction
  // — enrich() still needs a Binding to resolve their description/default
  // through the SAME single lookup path every other row uses (see
  // metadata.ts's MetadataQuery.binding), not a second, provider-side
  // matching path. Not added to the caller's BindingReport rows: that report
  // is about a PROJECT key resolving against a dictionary (see bindDrafts) —
  // a materialized row's key trivially equals its own dictKey, which is not
  // an interesting binding EVENT the way a project key's match is.
  const bindings = new Map<string, Binding>();
  let containerSkipped = 0;
  let unitAbsent = 0;
  let groupExcluded = 0;
  let noDefault = 0;
  const noDefaultKeys: string[] = [];
  const absenceKeys: string[] = [];
  const defaultByKeys: string[] = [];
  for (const [key, entry] of Object.entries(dict.parameters)) {
    // A container has no value to assert as a default — "what is <IfModule>'s
    // default?" is not a question with an answer — so it is never eligible
    // for materialize, independent of whether this project's own drafts
    // happen to already carry a row of the same key (a parser's synthetic
    // "condition value" row, e.g. httpd.ts's IfModule expression, still
    // resolves its description through this same dictionary entry via
    // enrich() — see the `kind` doc comment). Never dropped silently:
    // counted here and reported by the caller (see MaterializeReport).
    if (entry.kind === "container") {
      containerSkipped++;
      continue;
    }
    if (covered.has(key)) continue;
    // An option of a unit this component does not use is not an unset option;
    // it is an option of something that is not here. Counted so the report says
    // how many, rather than the difference appearing as an unexplained drop.
    if (entry.unit !== undefined && !unitsInUse.has(entry.unit)) {
      unitAbsent++;
      continue;
    }
    // An entry with no group never matches a named filter (there is nothing
    // to opt it in with), so it is excluded right alongside every group that
    // wasn't listed — same as the "which modules does this deployment
    // actually load" question the filter exists to answer.
    // A `groups:` filter names tabs, so it matches the head of a group path —
    // narrowing to "Tokens" keeps "Tokens / Access tokens" with it rather than
    // silently dropping the very rows the reader asked for.
    if (groupFilter && !(groupHead(entry.group) !== undefined && groupFilter.has(groupHead(entry.group)!))) {
      groupExcluded++;
      continue;
    }
    // No documented default: `origin: "default"` asserts "the product
    // default applies here", which is false for a directive the dictionary
    // never recorded a default for (see DictionaryMaterialize.includeNoDefault
    // and the CLAUDE.md caveat this is measured against — some of these DO
    // have a real, undocumented default, e.g. httpd's AcceptFilter/
    // ErrorDocument/Protocol; the exclusion depends on the dictionary's own
    // extraction quality, which is exactly why it must never be silent).
    // A presence setting's default says whether the product SHIPS the thing
    // there. `absent` is the same statement as no default at all — there is no
    // value in effect to put in a ledger row, and materializing 176 rows
    // saying "not permitted" is the noise the noDefault gate exists to keep
    // opt-in.
    const presenceDefault = entry.presence !== undefined ? entry.default : undefined;
    if (presenceDefault === "absent") {
      noDefault++;
      noDefaultKeys.push(key);
      continue;
    }
    // Said BEFORE the noDefault gate, and said whether or not the gate is on:
    // an entry the dictionary states is required, or whose default is
    // conditional, is not an entry nobody recorded a default for, and counting
    // it as one hides the two cases that have something to say behind the
    // number for the case that does not.
    // The value in force when nobody sets the key: the product's own default,
    // or — where the dictionary has none and a file the PACKAGE installs sets
    // it — that file's value, which is what actually applies on this host. One
    // column, the shipped value winning, exactly as ParameterBase.baseline
    // already resolves the same question (see types.ts).
    const inForce = entry.default ?? entry.shipped;
    if (entry.absence !== undefined) absenceKeys.push(`${key} (${entry.absence})`);
    else if (entry.default_by !== undefined) defaultByKeys.push(key);
    // A `default_by` entry IS materialized, with no value and no default: the
    // row is how a reviewer learns the question exists, and what decides it
    // rides along as `default_by` (see Parameter.default_by). Excluding it put
    // three real settings of one release off the sheet entirely — among them a
    // logging switch whose published default was wrong — and "the row is gone
    // but the build mentioned it" is not the same as a reviewer seeing it.
    //
    // `absence` still excludes, and is a different question: there the product
    // REFUSES to start without the key, so there is no "what applies when
    // nobody sets it" for a row to show. It stays reported, not materialized.
    if (inForce === undefined && entry.absence !== undefined) {
      continue;
    }
    // …and a `default_by` entry passes this gate too. It has no `default`, so it
    // fell straight from the exclusion above into this one — which is the SAME
    // drop under a different name, and under a reason that is not true of it:
    // the dictionary did record what holds when nobody sets the key, it just
    // recorded a dependency rather than a value. Caught by the test for the
    // row's existence going red after the exclusion was removed.
    if (inForce === undefined && entry.default_by === undefined && !opt.includeNoDefault) {
      noDefault++;
      noDefaultKeys.push(key);
      continue;
    }
    // The value in effect IS the product default; enrich fills `default` (and
    // the description) from the same dictionary entry right after.
    const makeParam = (rowKey: string) =>
      ({
        key: rowKey,
        // `present` is the dictionary's vocabulary, not a value: the row holds
        // this tool's spelling of presence, which is what every other presence
        // row on the sheet holds, so the two compare.
        value: presenceDefault === "present" ? PRESENCE_VALUE : inForce !== undefined ? String(inForce) : "",
        origin: "default",
        ...(entry.presence !== undefined ? { presence: true as const } : {}),
      }) as SimpleParameter;

    // One row per repetition, keyed the way the repetition's own rows are
    // (`<member>.<dictionary key>`), so a member that DOES set the option and
    // one that does not sit side by side under the same heading.
    const repetitions = entry.unit === undefined ? [] : (nested?.members ?? []).filter((m) => m.unit === entry.unit);
    if (repetitions.length > 0) {
      for (const m of repetitions) {
        const rowKey = `${m.id}.${key}`;
        if (covered.has(rowKey)) continue;
        out.push({
          key: rowKey,
          param: makeParam(rowKey),
          fallbackCategoryPath: [nested!.under, m.id],
          categoryPathWins: true,
          component,
        });
        bindings.set(rowKey, docBinding(binding, dict, entry, key));
      }
      continue;
    }
    const param = makeParam(key);
    // Two levels: a single parent ("the project sets nothing here") holding a
    // subcategory per dictionary group — see fileDrafts and Draft's comment
    // for why this is a path rather than one name.
    out.push({
      key,
      param,
      fallbackCategoryPath: dictStatesNoGrouping && homeCategory !== undefined ? homeCategory : groupPath(entry.group),
      component,
    });
    bindings.set(key, docBinding(binding, dict, entry, key));
  }
  const report: MaterializeReport = {
    sheet: sheetName,
    product: binding.product,
    version: binding.version,
    total: Object.keys(dict.parameters).length,
    containerSkipped,
    unitAbsent,
    materialized: out.length,
    groupExcluded,
    unknownGroups,
    noDefault,
    noDefaultKeys,
    absenceKeys,
    defaultByKeys,
  };
  return { drafts: out, report, bindings };
}

// The file a row is written in, as a one-segment category path. Reads the
// row's own source first and an instance's second: a Pattern B row has no
// single source, but every instance of it is written in a file of the same
// KIND (one per environment), so the first is representative — and that is the
// same assumption `source_file` display fallbacks already make.
// The container families a grouped layout pulled apart.
//
// A dictionary classifies a directive by what IMPLEMENTS it; a block encloses
// by where the directive SITS. The two are orthogonal, so `Require` is filed
// under `mod_authz_core` while the `<Directory>` holding it is `core`, and any
// layout that heads rows by the dictionary's grouping can separate a block from
// its own contents. Nothing detects this to change the layout — the author
// asked for the grouping — but a build that silently reorganised somebody's
// configuration file is exactly the quiet failure this tool exists to prevent,
// so it says which families it split and names one row from each.
//
// Pure, over the built sheet: what the reader will actually see, not what the
// assembly intended.
// The categories of a `layout: categories` sheet that hold rows from more than
// one file. The reader sees this on the page (each such row carries its own
// file), and the author is told here — the two are not alternatives: one keeps
// the page honest, the other lets somebody decide the sheet should have been
// split into components instead.
// How many rows a finished sheet actually carries, anywhere in its tree. The
// category structure is the only place a param lives once assembly is done, so
// this is the one honest answer to "did this sheet end up with anything".
export function rowCountOf(sheet: { categories?: Category[] }): number {
  const count = (cats: Category[]): number =>
    cats.reduce((n, c) => n + (c.params?.length ?? 0) + count(c.categories ?? []), 0);
  return count(sheet.categories ?? []);
}

export function mixedFileCategories(sheet: { name: string; categories?: Category[] }): { heading: string; files: string[] }[] {
  const out: { heading: string; files: string[] }[] = [];
  const walk = (cats: Category[] | undefined, trail: string[]): void => {
    for (const c of cats ?? []) {
      const path = [...trail, c.name];
      const files = new Set<string>();
      for (const p of c.params ?? []) {
        // The file the row is a LINE of, which the row carries only on a sheet
        // the files do not head — see the stamp in fileDrafts. Reading
        // `source.file` here instead would count a variable's definition site
        // as a file of its own, and report every Ansible sheet as mixed.
        const f = "deployed_file" in p ? p.deployed_file : undefined;
        if (typeof f === "string") files.add(f);
      }
      if (files.size > 1) out.push({ heading: path.join(" > "), files: [...files] });
      walk(c.categories, path);
    }
  };
  walk(sheet.categories, []);
  return out;
}

export function splitContainerFamilies(sheet: {
  name: string;
  categories?: Category[];
}): { family: string; headings: string[]; example: string }[] {
  // Where a row is READ: its category path, plus the sub-heading a
  // `file+categories` sheet puts it under. Two rows share a heading only when
  // both agree.
  const seen = new Map<string, { headings: Set<string>; example: string }>();
  const walk = (cats: Category[] | undefined, trail: string[]): void => {
    for (const c of cats ?? []) {
      const path = [...trail, c.name];
      for (const p of c.params ?? []) {
        // The family a row belongs to: the block that directly encloses it, or
        // — for the block's own row — itself, so a container row separated from
        // its contents counts as part of the split rather than as a bystander.
        const chain = "container_path" in p ? (p.container_path ?? []) : [];
        const family = chain.length > 0 ? chain[chain.length - 1].path : "container" in p && p.container ? p.key : undefined;
        if (family === undefined) continue;
        const heading = [...path, ...("sub_category" in p ? (p.sub_category ?? []) : [])].join(" > ");
        const hit = seen.get(family) ?? { headings: new Set<string>(), example: p.key };
        hit.headings.add(heading);
        seen.set(family, hit);
      }
      walk(c.categories, path);
    }
  };
  walk(sheet.categories, []);
  return [...seen]
    .filter(([, v]) => v.headings.size > 1)
    .map(([family, v]) => ({ family, headings: [...v.headings], example: v.example }));
}

// Which file a row belongs to, for `group_by: file`.
//
// The distinction that matters is between a row that IS a line of the deployed
// artifact and a row that merely lives in the same role. `db-url` is a line of
// keycloak.conf whose VALUE happens to come from a variable — the variable is
// provenance, already shown in the under_key column, and grouping by it would
// split one file's settings across two headings for a reason about how the
// file is built. `keycloak_dist_src` is not a line of keycloak.conf at all: it
// tells the role where to download the distribution from, and filing it there
// makes the sheet claim something false about the file.
//
// The evidence is already in the model, so this is decided rather than assumed:
//
//   - sourced from the template itself       -> a literal line of the artifact
//   - carries a keyMap variable (under_key)  -> a line of the artifact whose
//                                               value is written elsewhere
//   - no source at all                       -> a product default of the
//                                               artifact: nobody set it, but
//                                               the artifact is where it would
//                                               be set
//   - anything else                          -> its own file. A variable that
//                                               never reaches the artifact.
// Returns the PATH, not the display name. Which part of it a reader needs
// cannot be decided one row at a time — see shortestUniqueNames.
// WHICH FILE does this row belong to — the artifact this sheet delivers, some
// other file entirely, or nothing that can be named?
//
// The question the whole file axis turns on. `keycloak_dist_src` tells a role
// where to download a distribution: it is a parameter of DELIVERING the
// artifact, not a parameter OF it, and filing it under the artifact makes the
// sheet claim something false about that file. A row with no source of its own
// is the artifact's (a product default has no file), and so is one backed by a
// variable the artifact interpolates.
//
// Exported as the FILE, never as a yes/no. A boolean answers "is this a line of
// this sheet's artifact", which reads as "is this delivery machinery" and is
// not the same question: on a sheet covering several files, every other file's
// rows come back false too. Measuring with the boolean put lines of a realm
// definition in the same bucket as a distribution checksum, and the two want
// opposite treatment — one belongs to another structural unit, the other
// belongs above the tabs entirely.
export function attributedFile(
  param: Parameter,
  artifact: string | undefined,
  templateSource: string | undefined,
  hasVariable: boolean
): string | undefined {
  const own = ownFileOf(param);
  // `substituted` says this site holds PART of the row's rendered line — which
  // is the same statement as "the row is a line of the artifact", made by the
  // source itself. Without reading it, a row whose value was rendered from a
  // list element files under the vars file the element lives in, and the sheet
  // shows a `server` directive under `defaults/main.yml` instead of under the
  // chrony.conf it is a line of.
  //
  // Read from the INSTANCES too, exactly as `ownFileOf` reads the file from
  // them: a row that differs per environment has no single site of its own,
  // and asking only the row said "not part of the artifact" about the one row
  // shape that is most obviously part of it — a directive an overlay changes.
  // The asymmetry showed as a tab named after a group_vars file sitting beside
  // tabs that are deployed files.
  const substituted =
    ("source" in param && param.source?.substituted === true) ||
    ("instances" in param && (param.instances ?? []).some((i) => i.source?.substituted === true));
  const partOfArtifact =
    own === undefined || hasVariable || substituted || (templateSource !== undefined && own === templateSource);
  return partOfArtifact ? (artifact ?? own) : own;
}

export function ownFileOf(param: Parameter): string | undefined {
  return (
    ("source" in param ? param.source?.file : undefined) ??
    ("instances" in param ? param.instances?.find((i) => i.source?.file)?.source?.file : undefined)
  );
}

function fileCategory(
  param: Parameter,
  artifact: string | undefined,
  templateSource: string | undefined,
  hasVariable: boolean
): string | undefined {
  const file = attributedFile(param, artifact, templateSource, hasVariable);
  return file === undefined ? undefined : baseFileName(file);
}

// Name each path by the shortest tail of it that no other path shares.
//
// The file name alone is what a reader wants and almost always enough — one
// sheet rarely mixes two `keycloak.conf`s. When it does, naming both by their
// last segment MERGES them: rows from different files land under one heading
// and nothing on the sheet says so. That is the shape of failure this project
// exists around, and it is not hypothetical — a sheet aggregating Ansible
// variables from several roles sees `roles/common/defaults/main.yml` and
// `roles/sso/defaults/main.yml`, which have the same last segment and nothing
// else in common.
//
// So the tail grows only where it has to, and only for the paths in conflict.
export function shortestUniqueNames(paths: Iterable<string>): Map<string, string> {
  const unique = [...new Set(paths)];
  const out = new Map<string, string>();
  const segmentsOf = (p: string): string[] => p.split("/").filter(Boolean);
  // An ABSOLUTE path keeps every segment. Shortening exists to take the noise
  // off a repo-relative source path — nobody reviewing a value wants to read
  // `roles/sso/defaults/` to find `main.yml` — and an absolute path is not
  // noise: it is where the setting LANDS on the host, which is the name a
  // reviewer is holding, and the name the sheet this replaces used. Two
  // distinct absolute paths also cannot collide, so there is nothing here for
  // the shortening to solve.
  for (const p of unique.filter((p) => p.startsWith("/"))) out.set(p, p);
  let depth = 1;
  let remaining = unique.filter((p) => !p.startsWith("/"));
  while (remaining.length > 0) {
    const byName = new Map<string, string[]>();
    for (const p of remaining) {
      const segs = segmentsOf(p);
      const name = segs.slice(Math.max(0, segs.length - depth)).join("/") || p;
      const list = byName.get(name);
      if (list) list.push(p); else byName.set(name, [p]);
    }
    const next: string[] = [];
    for (const [name, group] of byName) {
      // Settled: either nothing else wants this name, or the whole path is
      // already on screen and there is nothing left to add.
      if (group.length === 1 || group.every((p) => segmentsOf(p).length <= depth)) {
        for (const p of group) out.set(p, name);
      } else {
        next.push(...group);
      }
    }
    remaining = next;
    depth++;
  }
  return out;
}

function fileDrafts(
  sheetName: string,
  drafts: Draft[],
  draftBindings: SheetBindings,
  projectMeta: ProjectMetaDoc,
  // This SHEET's own declared top-level category order (sheet.yml's
  // categories: — see providers/project.ts's categoriesForSheet). Empty = no
  // order declared, so `declared` below is empty, `order` reduces to plain
  // first-appearance, and the ghost-tab check below is skipped entirely.
  declaredCategories: string[],
  groupByFile: boolean,
  // `layout: file+categories` — the file still heads the rows, and the
  // dictionary's grouping is carried ALONGSIDE it as display-only metadata for
  // the viewer to sub-head with. Deliberately not a second category level: a
  // row's identity is `sheet :: category :: key`, so making the group a
  // category would move every review target and apply target the day someone
  // toggled the layout, which is a display decision moving data.
  subHeadings: boolean,
  // Advice about the layout this sheet ended up with — never a decision, see
  // the end of this function.
  layoutNotes: string[],
  // What this sheet DEPLOYS, when it says so (Sheet.file_path). Used only by
  // the file layout — see fileCategory.
  sheetArtifact: string | undefined,
  // The file the artifact is BUILT from (Sheet.source_file) — a row sourced
  // there is a literal line of it.
  sheetTemplate: string | undefined,
  missingCategory: string[],
  scaffoldEntries: ScaffoldEntry[],
  // Formatted "sheet > key: category "X" is not in..." messages, one per
  // undeclared category actually used — accumulated across every sheet by
  // the caller and thrown once (see assembleSheetsWithReport).
  ghostCategories: string[],
  // "one row, two places" messages — see the loop below. Accumulated across
  // sheets by the caller and thrown once, exactly like ghostCategories.
  categoryConflicts: string[],
  // Same shape, but for a category reached only through a dictionary's own
  // `group` fallback (no project `category:` written for that key) — see the
  // firstProjectCategoryExample/firstDictFallbackExample split below. Warned,
  // not thrown: accumulated across every sheet and printed once by the CLI.
  categoryWarnings: string[],
  // Display names for component ids, when the recipe supplied them.
  // See SheetInputs.templateVariables — what makes a row a line of the
  // artifact, as opposed to which variable is displayed under it.
  templateVariables: Set<string> | undefined,
  variableBackedKeys: Set<string> | undefined,
  componentLabels: Map<string, LangText> | undefined,
  componentFiles: Map<string, { filePath?: string; sourceFile?: string }> | undefined,
  deployedFiles: Map<string, string> | undefined,
  componentOrder: string[] | undefined
): Category[] {
  // How many distinct components the sheet has. One is the ordinary case (a
  // sheet covers one thing), and the level is collapsed for it — see the path
  // construction below.
  const componentCount = new Set(drafts.map((d) => d.component).filter((c) => c !== undefined)).size;

  // A category tree keyed by path segment at each level. Only materialized
  // rows ever produce a path longer than one segment (see
  // Draft.fallbackCategoryPath) — a project-declared category is always a
  // single name, exactly as before this function grew nesting.
  type Node = { name: string; params: Parameter[]; children: Map<string, Node>; childOrder: string[] };
  const root: Node = { name: "", params: [], children: new Map(), childOrder: [] };

  function childOf(node: Node, name: string): Node {
    let child = node.children.get(name);
    if (!child) {
      child = { name, params: [], children: new Map(), childOrder: [] };
      node.children.set(name, child);
      node.childOrder.push(name);
    }
    return child;
  }

  // Ghost-tab guard (P7): the first NON-materialize draft to land in each
  // top-level category, so a category that turns out undeclared (below) can
  // be reported with a concrete example key. Materialized rows are exempt:
  // their parent ("the project sets nothing here") and the dictionary `group`
  // subcategories under it are expected to range over whatever the
  // dictionary/`groups` filter says, which a sheet's own declared tab list
  // was never meant to enumerate.
  //
  // Split in two (P10 bug 2), because "undeclared" means something different
  // depending on WHERE the category name came from:
  //   - firstProjectCategoryExample: the project itself wrote `category:` in
  //     sheet.yml for this key. An undeclared name here is almost always a
  //     typo (`category: Generl`) — the project's own words disagreeing with
  //     its own declared tab list. Hard error (ghostCategories).
  //   - firstDictFallbackExample: no project `category:` — the row landed
  //     under a bound dictionary entry's own `group` (or "Uncategorized" if
  //     the entry has none) purely as a fallback (see the `path` ternary
  //     below). That name is a fact about the PRODUCT, not something the
  //     project typed, so it can never be a project typo; declaring
  //     `categories:` on a sheet must not force enumerating every dictionary
  //     group a bound param happens to fall into. Warning only
  //     (categoryWarnings) — informational, does not fail the build.
  const firstProjectCategoryExample = new Map<string, string>();
  const firstDictFallbackExample = new Map<string, string>();
  // Which component's dictionary decides where a row is filed (sheet.yml's
  // categories_from), and — when nothing decides it — what each component
  // independently said, so a disagreement can be reported instead of silently
  // splitting the row in two.
  const governingComponent = categoriesFromForSheet(projectMeta, sheetName);
  // How deep this sheet follows a bound dictionary's own group path.
  const categoryDepth = categoryDepthForSheet(projectMeta, sheetName);
  const dictPathByKey = new Map<string, Map<string, string>>();

  // `group_by: file` names a row's category after the file it belongs to, and
  // WHICH PART of the path reads as that name depends on the other files on the
  // sheet — so the paths are collected first and named together. Deciding one
  // row at a time is what let two files with the same last segment merge into
  // one heading with nothing saying so.
  const rawFileOf = (d: (typeof drafts)[number]): string | undefined =>
    // Stated beats derived, narrowest first. A project that says where these
    // settings are written knows something the model cannot work out: a
    // variable does not know which template interpolates it, and a
    // materialized product default has no file of its own at all — so without
    // this, exactly the rows a ledger adds are the rows `group_by: file`
    // cannot place.
    paramForRow(projectMeta, sheetName, d.component, d.key)?.deployed_file ??
    // What the ROW says, which the recipe stamped from the template it rendered
    // — the only answer that survives a component deploying several files.
    ("deployed_file" in d.param ? d.param.deployed_file : undefined) ??
    deployedFiles?.get(d.component ?? "") ??
    deployedFiles?.get("") ??
    fileCategory(
      d.param,
      componentFiles?.get(d.component ?? "")?.filePath ?? sheetArtifact,
      componentFiles?.get(d.component ?? "")?.sourceFile ?? sheetTemplate,
      // A row whose value came from a variable the artifact interpolates IS a
      // line of that artifact; the variable is provenance, already shown in the
      // under_key column.
      //
      // Three questions, because one namespace cannot answer for both axes.
      // `d.variable` is set only where one variable and one directive
      // correspond exactly. `templateVariables` holds VARIABLE names, which is
      // what a row is called on the variable axis and never what it is called
      // on the artifact one — so a line built from several variables
      // (`db-url`) matched neither, fell out of the artifact it is a line of,
      // and opened a one-row category named after the file its variables are
      // DEFINED in. `variableBackedKeys` is that same fact in the artifact
      // axis's own namespace.
      d.variable !== undefined ||
        (templateVariables?.has(d.variable ?? d.key) ?? false) ||
        (variableBackedKeys?.has(d.key) ?? false)
    );
  const fileNames = groupByFile
    ? shortestUniqueNames(drafts.map(rawFileOf).filter((f): f is string => f !== undefined))
    : new Map<string, string>();

  // What KIND of file each derived category is named after, so the category can
  // say so the way a component-derived one does. Without it a category named
  // after a file carried no `file_path` at all, while the component-derived
  // category beside it did — the same fact, marked in one place and not the
  // other, so nothing downstream could tell the second was a file.
  //
  // Only where the kind is KNOWN. `rawFileOf` answers with a deployed path for
  // an artifact and with a source file for anything else (a role's
  // `defaults/main.yml` is neither deployed nor a template), and a category
  // marked as the wrong kind is worse than one marked as neither: `file_path`
  // is what verify and apply fall back to for a row that has no file of its
  // own, so a wrong one would send them to a file that does not hold the value.
  const deployedPaths = new Set<string>();
  for (const [, f] of componentFiles ?? []) if (f.filePath) deployedPaths.add(f.filePath);
  for (const [, p2] of deployedFiles ?? []) deployedPaths.add(p2);
  if (sheetArtifact) deployedPaths.add(sheetArtifact);
  // `rawFileOf`'s own narrowest arm — sheet.yml's per-param `deployed_file` — is
  // a host path by its own doc comment, same as componentFiles/deployedFiles/
  // sheetArtifact above; only `rawFileOf`'s fallback to `fileCategory` is
  // ambiguous. Without this a category named after a project-declared
  // deployed_file got no file_path at all: `rawFileOf` named it correctly but
  // nothing told `derivedFileMarks` the name it chose was a deployed path
  // rather than a guess.
  for (const d of drafts) {
    const stated = paramForRow(projectMeta, sheetName, d.component, d.key)?.deployed_file;
    if (stated !== undefined) deployedPaths.add(stated);
  }
  const sourcePaths = new Set<string>();
  for (const [, f] of componentFiles ?? []) if (f.sourceFile) sourcePaths.add(f.sourceFile);
  if (sheetTemplate) sourcePaths.add(sheetTemplate);
  // Per file heading: how many rows it swallowed, and how many groups they
  // would have fallen into. Read only to write the advice at the end of this
  // function — it decides nothing.
  const displacedGroups = new Map<string, { groups: Set<string>; rows: number; blocks: boolean }>();
  const derivedFileMarks = new Map<string, { filePath?: string; sourceFile?: string }>();
  if (groupByFile) {
    for (const raw of new Set(drafts.map(rawFileOf).filter((f): f is string => f !== undefined))) {
      const name = fileNames.get(raw) ?? raw;
      if (deployedPaths.has(raw)) derivedFileMarks.set(name, { filePath: raw });
      else if (sourcePaths.has(raw)) derivedFileMarks.set(name, { sourceFile: raw });
    }
  }

  for (const d of drafts) {
    // Which file this row belongs to, recorded on every row regardless of how
    // the sheet is grouped — a fact about the deployment, not a display mode.
    d.structure = rawFileOf(d);
    // Carried to the row itself only where the sheet is NOT headed by files:
    // there the heading already answers it, and a per-row repeat would be the
    // same path on every line. Where the product's grouping heads the rows,
    // two files' settings can land under one heading with nothing saying so,
    // and this is what the viewer marks them with.
    //
    // The DEPLOYED file, never the row's `source.file`: a value written in
    // `defaults/main.yml` and interpolated into a template is a line of the
    // template, and marking it by where it is defined would report every
    // ordinary Ansible sheet as a mixture of three files.
    // Only where the project STATED it. Derived attribution answers a different
    // question well enough to head a table by — it is the file a row is written
    // in — but a mark on a row is a claim about where the setting lives on the
    // host, and for a row set per environment the derived answer is whichever
    // overlay file happened to supply the value. Marking two rows of one realm
    // as "different files" because one was overridden in local.env would be the
    // mark inventing a difference the deployment does not have.
    const declaredFile =
      paramForRow(projectMeta, sheetName, d.component, d.key)?.deployed_file ??
      deployedFiles?.get(d.component ?? "") ??
      deployedFiles?.get("");
    if (!groupByFile && declaredFile !== undefined) d.param.deployed_file = declaredFile;
    // Component-first, then the sheet-wide table (providers/project.ts's
    // paramForRow): two components of one product share their field NAMES, so
    // a flat table would hand one component's remarks to the other.
    const meta = paramForRow(projectMeta, sheetName, d.component, d.key);
    const binding = bindingFor(draftBindings, d.component, d.key);
    // The binding that decides the CATEGORY, which is not always the row's own.
    // On a sheet comparing two releases of one product, a row is one row; two
    // dictionaries filing it in two places is what turns it into two. The
    // declared component governs — falling back to the row's own binding for a
    // key that side does not have, since a row present on one release only
    // still has to land somewhere.
    const categoryBinding =
      governingComponent === undefined ? binding : (bindingFor(draftBindings, governingComponent, d.key) ?? binding);
    // The project's own category always wins. Failing that, a row that BOUND
    // to a product dictionary entry (see bindDrafts) falls back to the
    // product's own grouping of that entry — the same fallback materialize's
    // own rows already got, now extended to every row instead of only the
    // ones materialize itself manufactured, closing the asymmetry where a
    // project had to hand-write `category:` for a row it only set because it
    // happens to also be bound. A bound entry with no `group` of its own
    // (or a materialized row's own `fallbackCategoryPath`, when neither of
    // the above applies) still needs somewhere to land, hence UNCATEGORIZED.
    // Only a row with NEITHER a project category NOR any binding at all is a
    // hard error — that discipline (keeping the project metadata honest) now
    // applies to a strictly smaller set than before: an unbound param the
    // project sets without dictionaries in play behaves exactly as it always
    // did.
    // The component, when the sheet has one, is the OUTERMOST level: a row
    // belongs first to the thing it was built for, and only then to the
    // product's own taxonomy of settings. Below it the order is unchanged —
    // the project's explicit `category:` for this key, else the bound
    // dictionary's own group, else a materialized row's fallback.
    //
    // `category: null` (DISTINCT from an absent one, exactly as `dict_key:
    // null` is distinct from an absent `dict_key`) is the project stating that
    // this row belongs to no category at all — it is about the COMPONENT as a
    // whole. The admin console this sheet mirrors has that place literally: a
    // Keycloak client's Enabled toggle lives in the page header, above the tab
    // strip, not on any tab. So does a project's own per-environment input
    // that several of the component's fields are derived from.
    //
    // It has to be declared and can never be fallen into — see the empty-path
    // error below, which is what makes an undeclared row an error again.
    // NO category at all: the row is about the component as a whole and files
    // directly under its heading, above every tab.
    //
    // Two ways to arrive, and they are the same fact from two sides. The
    // project declares it (`category: null`), or the bound dictionary does
    // (`group: null` — the product edits this field outside its own tabs: a
    // page-header toggle, a create-time wizard). The project still wins where
    // it speaks, exactly as it wins over a dictionary's group.
    const declaredNoCategory = meta?.category === null;
    // …and the same fact stated by the PRODUCT rather than by the project: the
    // bound dictionary says this field is edited outside its own tabs.
    //
    // Kept apart from the project's own declaration for one reason: what
    // happens when the sheet has no component level to file under. A project
    // that DECLARED `category: null` gets an error — they asked for something
    // this sheet cannot do. A project that declared nothing must not have its
    // build broken by a dictionary it merely upgraded, so the row falls through
    // to the grouping it had before (`bindingOrFallback` returns UNCATEGORIZED
    // for a bound row with no usable group, exactly as it did while `null` was
    // not expressible).
    const dictSaysOutsideTabs = meta?.category === undefined && categoryBinding?.entry.group === null;
    // The artifact the row is written in, `.j2` stripped: a template is named
    // for the file it produces, and that file is what a reviewer is holding. A
    // row with no file of its own — a product default nobody set — resolves to
    // undefined here and falls through to what it had before.
    //
    // Kept separate from `inner` because only a DERIVED name can be folded
    // below: a project that writes `category:` by hand said what it meant.
    const rawFile = declaredNoCategory || meta?.category || !groupByFile ? undefined : rawFileOf(d);
    const derivedFile = rawFile === undefined ? undefined : [fileNames.get(rawFile) ?? rawFile];
    // Does the component name the same FILE this row was just filed under?
    //
    // Asked of the file, not of the two names. A component is free to be a
    // short alias for the file it deploys (`keycloak.conf` for
    // `/opt/keycloak/conf/keycloak.conf`), and it is free to be the path
    // itself; either way the level below it would be named after the same
    // file, which is a level that says what its parent already said. Two
    // attempts at this compared NAMES — the raw component against the
    // category, then their display forms — and each worked for the spelling in
    // front of it and broke on the next one. The identity is in
    // componentFiles, which is where the recipe recorded what this component
    // deploys.
    const componentFile = d.component === undefined ? undefined : componentFiles?.get(d.component)?.filePath;
    const namesTheSameFile =
      rawFile !== undefined &&
      (componentFile !== undefined
        ? baseFileName(componentFile) === rawFile
        : // No file recorded for it: fall back to the names, which is all
          // there is to go on for a component that is not a file at all.
          (fileNames.get(d.component ?? "") ?? d.component) === derivedFile?.[0]);
    // `componentCount > 1` is `showComponent`'s own test, asked here because
    // this is where the answer is needed: with no component level there is
    // nowhere above the tabs, so the product's statement has nowhere to land.
    const outsideTabsLands = dictSaysOutsideTabs && componentCount > 1 && d.component !== undefined;
    const inner = declaredNoCategory || outsideTabsLands
      ? []
      : meta?.category
        ? // A list is a path (project.ts's ProjectMetaParam.category); a bare
          // string is the one-segment case of the same thing. The loop below
          // already walks a path, so nesting needs nothing else.
          typeof meta.category === "string"
          ? [meta.category]
          : meta.category
        : groupByFile
          ? (derivedFile ?? bindingOrFallback(categoryBinding, d.fallbackCategoryPath, d.categoryPathWins, categoryDepth))
          : bindingOrFallback(categoryBinding, d.fallbackCategoryPath, d.categoryPathWins, categoryDepth);
    // The grouping the file heading displaced, kept for the viewer to sub-head
    // with. Only where the file actually won: a row the project categorised by
    // hand is where the project put it, and saying it "really" belongs
    // somewhere else would be this file arguing with the author.
    if (!declaredNoCategory && !meta?.category && derivedFile !== undefined) {
      const group = bindingOrFallback(categoryBinding, d.fallbackCategoryPath, d.categoryPathWins, categoryDepth);
      if (group !== undefined && group.length > 0) {
        if (subHeadings) d.param.sub_category = group;
        // Counted either way. A sheet on the default layout has no sub-heads to
        // show, but the build still knows how many the file it just flattened
        // WOULD have had — which is the whole content of the advice below, and
        // is knowable only here, where the displaced grouping is still in hand.
        const perFile = displacedGroups.get(derivedFile.join(" > ")) ?? { groups: new Set<string>(), rows: 0, blocks: false };
        perFile.groups.add(group.join(" / "));
        perFile.rows += 1;
        // A file with blocks in it must not be advised to group: the grouping
        // would file a block's settings away from the block, which is the very
        // thing the split warning exists to report. Advice that earns its own
        // warning is worse than silence.
        if ((d.param.container_path?.length ?? 0) > 0 || d.param.container !== undefined) perFile.blocks = true;
        displacedGroups.set(derivedFile.join(" > "), perFile);
      }
    }
    // Recorded only where the DICTIONARY decided it: a project that writes a
    // different `category:` per component meant to, and a `category: null` is
    // the same statement on every one of them.
    //
    // A category derived from the FILE is not such a decision, and reading it
    // as one turned an ordinary `group_by: file` sheet into an error. Two files
    // in one sheet can hold rows of the same name without those rows being the
    // same setting seen twice — `/etc/cron.d/logrotate` and
    // `/etc/cron.d/netstat` each have a `job`, and neither governs the other.
    // The check below asks which component's structure a reader should follow;
    // there is no answer to that here, and no question either.
    const categoryFromFile = groupByFile && derivedFile !== undefined;
    if (governingComponent === undefined && d.component !== undefined && meta?.category === undefined && !declaredNoCategory && inner !== undefined && !categoryFromFile) {
      const byComponent = dictPathByKey.get(d.key) ?? new Map<string, string>();
      byComponent.set(d.component, inner.join(" > "));
      dictPathByKey.set(d.key, byComponent);
    }
    // The component level appears only when the sheet HAS more than one. A
    // sheet covering a single component is that component — naming it again
    // above every category would add a level that says nothing, and would make
    // every row's identity (sheet::category::param) a level deeper for no
    // reader-visible gain. Collapsed here rather than hidden in the viewer, so
    // the model matches what is rendered and apply/review targets stay flat.
    //
    // Going from one component to two therefore re-keys the sheet's rows. That
    // is a real structural change to what the sheet covers, and `diff` shows it
    // as one.
    const showComponent = componentCount > 1 && d.component !== undefined;
    // `inner === undefined` means NOTHING decided a category — no project
    // `category:`, no binding, no materialize fallback. That must stay an
    // error whether or not a component level exists, which is why the
    // component is prepended only to a path that already resolved: prepending
    // it first made every such row come out length 1, so the check below could
    // not fire and the row landed silently under the component heading. The
    // guard held on a single-component sheet (collapsed, so length 0) and was
    // defeated the moment a second component appeared — a build-breaking
    // omission turning into a silent one because a sibling was added
    // elsewhere.
    // A derived file name that repeats the component says nothing, and the
    // level it opens holds exactly one child. `templates:` naming each
    // component after the file it deploys is the ordinary shape — the
    // component IS the file — so `group_by: file` re-derives an identity the
    // row already carries and every tab reads `httpd.conf > httpd.conf`.
    // Folded here for the same reason the component level itself is dropped on
    // a single-component sheet (see `showComponent`): a level that names what
    // its parent already named is not structure.
    //
    // Only the DERIVED name folds. `group_by: file` still earns its keep on
    // the same sheet for a row that is NOT a line of any artifact — an Ansible
    // variable the templates never render — which is exactly the case
    // fileCategory's last branch exists for, and which keeps its own file's
    // name here.
    const folded =
      inner !== undefined && showComponent && derivedFile !== undefined && namesTheSameFile
        ? inner.slice(1)
        : inner;
    const path = folded === undefined ? undefined : showComponent ? [d.component!, ...folded] : folded;
    if (!path || path.length === 0) {
      // A declared `category: null` that resolved to nothing means the sheet
      // has no component level to file under — either no component at all, or
      // a single one, which is collapsed (above). The model has no place for
      // it: `Sheet.categories` holds every row, and a sheet root carries no
      // params. Say that, rather than reporting it as an undeclared category
      // the scaffold could fix by writing a name.
      if (declaredNoCategory) {
        missingCategory.push(
          `${sheetName} > ${d.key} (declared category: null, but this sheet has no component level to file it under — ` +
            `a sheet with one component IS that component, so the level is collapsed and there is nothing above its categories)`
        );
        continue;
      }
      // A BLOCK's row has no category of its own to fall back on: its category
      // is the headings of the blocks above it, and a top-level block has none.
      // The generic remedy is wrong here and actively harmful — it asks for a
      // `category:` keyed by a per-deployment address, so the declaration count
      // grows with every block anybody adds. The remedy that fits is one line
      // per SHEET, so it is named instead.
      if (d.param.container) {
        missingCategory.push(
          `${sheetName} > ${d.key} (a block's own row — this sheet is organised by the parser's own structure, ` +
            `where a top-level block has nothing above it to file under. Heading rows by their file places it, ` +
            `blocks included — that is the default, so this sheet either declares "layout: categories" or names ` +
            `no file it deploys)`
        );
        continue;
      }
      missingCategory.push(`${sheetName} > ${d.key}`);
      // Never bound here (a bound key always resolves SOME path — its dict
      // group, or Uncategorized — a few lines above), but looked up rather
      // than assumed undefined: if that fallback logic ever grows another
      // case, the scaffold's "binds:" comment should track it, not silently
      // go stale.
      scaffoldEntries.push({
        sheet: sheetName,
        key: d.key,
        needsCategory: true,
        needsDescription: true,
        binding,
        // Only when the sheet actually shows a component level: on a
        // single-component sheet the sheet IS the component, and namespacing
        // the fragment would tell the reader to write a level that does not
        // exist in their sheet.yml.
        ...(showComponent ? { component: d.component } : {}),
      });
      continue;
    }
    let node = root;
    for (const segment of path) node = childOf(node, segment);
    // The ghost-tab guard below is about the PRODUCT's categories, which a
    // sheet declares in `categories:`. A component is a different declaration,
    // made in build.yml, and it sits outside that list — so the name checked is
    // the outermost category WITHIN the component, not the component itself.
    // Requiring components to be repeated in `categories:` would make one fact
    // declarable in two places, which is how the two drift apart.
    const declaredLevel = showComponent ? path?.[1] : path?.[0];
    if (!d.fallbackCategoryPath && declaredLevel !== undefined) {
      if (meta?.category) {
        if (!firstProjectCategoryExample.has(declaredLevel)) firstProjectCategoryExample.set(declaredLevel, d.key);
      } else if (!firstDictFallbackExample.has(declaredLevel)) {
        firstDictFallbackExample.set(declaredLevel, d.key);
      }
    }
    if (meta?.out_of_scope) d.param.out_of_scope = meta.out_of_scope;
    node.params.push(d.param);
  }

  // Ghost-tab guard: once a sheet declares its tab list, every top-level
  // category actually used should be in it — but what to DO about a miss
  // depends on where the name came from (see the split above):
  //   - a project-written `category:` not on the list is almost always a typo
  //     (`category: Generl`) — the build fails.
  //   - a dictionary `group` fallback not on the list is a fact about the
  //     bound product, not something the project typed — it only warns
  //     ("a new tab will appear"; declare it in `categories:` to control its
  //     position, or leave it as an unplanned tab).
  // Declaring nothing (declaredCategories empty) keeps a sheet exactly as
  // free as before this check existed, for both cases.
  if (declaredCategories.length > 0) {
    const declaredSet = new Set(declaredCategories);
    for (const [name, exampleKey] of firstProjectCategoryExample) {
      if (declaredSet.has(name)) continue;
      const hint = suggestNearest(name, declaredCategories);
      ghostCategories.push(
        `${sheetName} > ${exampleKey}: category "${name}" is not in this sheet's declared categories ` +
          `(${declaredCategories.join(", ")})` +
          (hint ? ` — did you mean "${hint}"?` : "")
      );
    }
    for (const [name, exampleKey] of firstDictFallbackExample) {
      if (declaredSet.has(name)) continue;
      if (firstProjectCategoryExample.has(name)) continue; // already reported as an error above
      // WHERE the category came from, not a guess at it. The two sources read
      // as the same undeclared tab and want opposite fixes: a dictionary group
      // belongs in `categories:`, while a file heading means this sheet is on
      // the default layout and the declared list is describing a grouping
      // nobody asked for. Saying "from a bound dictionary's group" over a file
      // path was a report stating something it had not checked.
      const from = derivedFileMarks.has(name)
        ? "the file this row is written in"
        : "a bound dictionary's group";
      categoryWarnings.push(
        `${sheetName} > ${exampleKey}: category "${name}" (from ${from}) is not in this sheet's ` +
          `declared categories (${declaredCategories.join(", ")}) — it will appear as an extra tab; add it to ` +
          `categories: to control where it lands` +
          (derivedFileMarks.has(name)
            ? `, or declare "layout: categories" if this sheet's rows should be headed by the product's groups instead of by their file`
            : "")
      );
    }
  }

  // One row, filed in two places. A sheet whose components are the same thing
  // seen twice (two releases of one product) binds a dictionary per component,
  // and the two do not have to agree about where a field belongs — Keycloak
  // 19's client dictionary puts nearly everything under "Clients", 26's
  // mirrors the console's own tabs. The view groups by category path, so the
  // row comes out twice, each copy filled on one side and blank on the other:
  // the exact opposite of what a comparison sheet is for, and until this check
  // it happened in silence.
  //
  // Not resolved by a rule here — which release's structure a reader should be
  // using is a judgement about the migration, not something the file layout
  // can answer. Reported, with the declaration that settles it.
  for (const [key, byComponent] of dictPathByKey) {
    const distinct = new Set(byComponent.values());
    if (distinct.size < 2) continue;
    categoryConflicts.push(
      `${sheetName} > ${key}: the components file this row in different places — ` +
        [...byComponent].map(([c, path]) => `${c}: ${path}`).join("; ") +
        `. Declare categories_from: <component> on this sheet (sheet.yml) to say which one governs; ` +
        `without it the row is split in two, each half blank in the other's column.`
    );
  }

  // Prefer this sheet's own declared display order (its whole reason for
  // existing — see providers/project.ts's categoriesForSheet) over emission
  // order; any TOP-LEVEL category that appears here but isn't declared falls
  // back to first-appearance, appended after the declared ones. Reachable via
  // a materialized row, or now (P10 bug 2) via a warned-but-not-fatal
  // dictionary `group` fallback too — a project-written undeclared category
  // still fails the build above, so only those two non-error sources ever
  // reach here. Only the top level is reordered this way — declared order
  // names sheet-visible tabs, and materialize's own subcategories (a
  // dictionary's `group`s) have no equivalent declaration to honor, so they
  // keep first-appearance order.
  // Order one node's children by the sheet's declared list, keeping anything
  // undeclared in first-appearance order after it.
  // Every declared name that actually ordered something, collected as it goes:
  // a declaration matching nothing is reported below rather than dropped.
  const declaredUsed = new Set<string>();
  const declaredFirst = (node: Node): string[] => {
    const first = declaredCategories.filter((name) => node.children.has(name));
    for (const name of first) declaredUsed.add(name);
    return [...first, ...node.childOrder.filter((name) => !first.includes(name))];
  };
  const declared = declaredCategories.filter((name) => root.children.has(name));
  for (const name of declared) declaredUsed.add(name);
  // A component's place in the reading order is the order the SPEC declares it
  // in — the static files, the templates — not the order its rows happen to
  // reach the assembler. Those differ whenever a component's values arrive
  // through a shared layer: a realm whose per-environment values come from env
  // files is drafted before one written out literally, so the sheet opened on
  // the second file listed. Same rule `instances` has always had: the axis is
  // as DECLARED, never as observed.
  const declaredComponents = (componentOrder ?? []).filter((name) => root.children.has(name) && !declared.includes(name));
  const undeclared = root.childOrder.filter((name) => !declared.includes(name) && !declaredComponents.includes(name));
  const order = [...declared, ...declaredComponents, ...undeclared];

  function toCategory(node: Node, isComponent = false): Category {
    const cat: Category = { name: node.name };
    // A component id gets its display name attached here — the id stays the
    // category's identity, the label is what a reader sees. Only ever set on
    // the component level, because that is the only category whose name is
    // written in two languages (see types.ts's Category).
    const label = componentLabels?.get(node.name);
    if (label) cat.label = label;
    // Same rule as the label: only the component level carries these, because
    // only a component IS a deployed artifact. verify/apply already read the
    // nearest file_path/source_file up the tree, so declaring them here puts
    // every row of that component on the right file with nothing else to do.
    // A category NAMED AFTER A FILE says so too, whichever of the two routes
    // produced it — a declared component, or `group_by: file` deriving one. The
    // second carried no mark at all, so a category named after a path was
    // indistinguishable from a topic that happens to contain a slash, and
    // verify/apply fell back to the sheet's file instead of this one.
    const files = componentFiles?.get(node.name) ?? derivedFileMarks.get(node.name);
    if (files?.filePath) cat.file_path = files.filePath;
    if (files?.sourceFile) cat.source_file = files.sourceFile;
    if (node.params.length > 0) cat.params = node.params;
    // On a component sheet the declared tabs are not the sheet's top level —
    // they sit one level down, inside each component — so the declared order
    // has to be honoured there too, or `categories:` would silently stop
    // ordering anything the moment a sheet grew components. Only that one
    // level: deeper categories are a dictionary's own groups, which have no
    // declaration to honour (same rule as the root level above).
    const childNames = isComponent ? declaredFirst(node) : node.childOrder;
    if (childNames.length > 0) cat.categories = childNames.map((name) => toCategory(node.children.get(name)!));
    return cat;
  }

  const categories = order.map((name) => toCategory(root.children.get(name)!, componentCount > 1));

  // A declared category that ordered nothing is wiring the author wrote and no
  // row ever saw — the same failure keyglob and keytransform already report for
  // a pattern that matched nothing (`unmatchedPatterns`, `unmatchedDropPatterns`),
  // and it was the one place here that stayed silent. It is not harmless: a
  // dictionary's `group` is a PATH, so a name declared in the old flat spelling
  // ("Tokens / Access tokens" for what is now the head "Tokens") quietly orders
  // nothing at all, and the tab sits wherever emission order happens to put it.
  //
  // Reported after the tree is built, not while filtering, because on a sheet
  // with components a name may order nothing at the root and still order
  // something inside every component.
  if (declaredCategories.length > 0) {
    const used = new Set<string>();
    const collect = (cats: Category[]): void => {
      for (const c of cats) {
        used.add(c.name);
        collect(c.categories ?? []);
      }
    };
    collect(categories);
    for (const name of declaredCategories) {
      if (declaredUsed.has(name)) continue;
      // The name IS in use, just not at the level a declaration governs: a
      // dictionary's `group` is a PATH, and only its head is a tab. Saying
      // "did you mean X?" about the very name written would be absurd, and it
      // would hide the actual rule.
      if (used.has(name)) {
        categoryWarnings.push(
          `${sheetName}: declared category "${name}" ordered nothing — it exists, but nested under another. ` +
            `A declaration names a TOP-level tab, so declare the head of its path instead`
        );
        continue;
      }
      const hint = suggestNearest(name, used);
      categoryWarnings.push(
        `${sheetName}: declared category "${name}" ordered nothing — no row is filed under it` +
          (hint ? `; did you mean "${hint}"?` : "")
      );
    }
  }

  // Advice, on the shape the build just produced. A file heading that swallowed
  // a few dozen rows into one undifferentiated table is safe — nothing is
  // scattered and nothing is claimed falsely — but it is a wall to read, and
  // the remedy is one declared line. Said here rather than detected and applied:
  // a layout that changed itself because a file grew would reorganise a page for
  // a reason its reader cannot see.
  if (!subHeadings) {
    for (const [file, { groups, rows, blocks }] of displacedGroups) {
      if (rows < WALL_ROWS || groups.size < WALL_GROUPS || blocks) continue;
      layoutNotes.push(
        `${sheetName}: ${rows} rows under "${file}" in one table, which the dictionary would have grouped into ` +
          `${groups.size} (${[...groups].slice(0, 3).join(", ")}, …). ` +
          `"layout: file+categories" keeps the file as the heading and sub-heads it by those groups.`
      );
    }
  }

  return categories;
}

// A file table long enough to be a wall, and grouped enough that sub-heads
// would divide it. Both, deliberately: 60 rows the dictionary files under two
// groups is not helped by two sub-heads, and 8 rows across 8 groups is a
// heading per row.
const WALL_ROWS = 40;
const WALL_GROUPS = 5;


// A short "did you mean" hint for an unused project-metadata key: the closest
// key the build actually assembled, if close enough to plausibly be the same
// parameter under a typo or a rename the metadata was never updated for. The
// distance threshold is deliberately tight (a quarter of the key's own
// length, floor 2) — a wrong suggestion is worse than none, so this only
// fires for genuinely near misses, not any old unrelated key.
//
// Exported so spec.ts's build.yml field-name validation (an unknown
// `overlayz:` should suggest `overlays:`) reuses the identical heuristic
// instead of growing a second one.

// A project metadata key described but never used, paired with the sheet it
// was declared under (`""` for a flat doc — the whole point of a flat doc is
// that it isn't about any one sheet). For a `sheets:` doc this is where the
// accuracy gain over the old build-wide check comes from: a key is "used"
// only if THAT SAME sheet's own drafts produced it, so a key declared for
// sheet A that a DIFFERENT sheet B happens to also draft (the leakage this
// task exists to catch) is correctly still unused under A, not masked by B's
// unrelated draft of the same name.
function unusedProjectMetaEntries(
  projectMeta: ProjectMetaDoc,
  assembledKeysBySheet: Map<string, Set<string>>
): { sheet: string; key: string }[] {
  if (projectMeta.sheets) {
    const out: { sheet: string; key: string }[] = [];
    for (const [sheetName, sheetDoc] of Object.entries(projectMeta.sheets)) {
      const assembled = assembledKeysBySheet.get(sheetName) ?? new Set<string>();
      for (const key of Object.keys(sheetDoc.params)) {
        if (!assembled.has(key)) out.push({ sheet: sheetName, key });
      }
    }
    return out;
  }
  const assembledAll = new Set<string>();
  for (const keys of assembledKeysBySheet.values()) for (const key of keys) assembledAll.add(key);
  return Object.keys(projectMeta.params ?? {})
    .filter((key) => !assembledAll.has(key))
    .map((key) => ({ sheet: "", key }));
}

// Same assembly as assembleSheets(), but also returns the enrich() report
// (byProvider/filled counts) — needed by a caller that prints an enrichment
// summary (e.g. `import --spec`). assembleSheets() itself stays a plain
// ParameterSheetInput return so existing callers are unaffected.
export function assembleSheetsWithReport(
  inputs: SheetInputs[],
  opts: AssembleOpts
): {
  input: ParameterSheetInput;
  report: EnrichReport;
  unusedProjectParams: string[];
  materializeReports: MaterializeReport[];
  // Rows a dictionary's `ui` claim dropped or narrowed — see UiReport.
  uiReports: UiReport[];
  binding: BindingReport;
  // Undeclared top-level categories reached only via a dictionary `group`
  // fallback (P10 bug 2) — informational, the build already succeeded.
  categoryWarnings: string[];
  // A materializing dictionary whose ledger could not be scoped from the rows
  // already bound to it — informational, the build already succeeded.
  materializeWarnings: string[];
  // Advice about a sheet's layout — a file table long enough to read as a wall,
  // with the declaration that would divide it. Never a decision: detection may
  // inform a report, and may not decide what a page looks like.
  layoutNotes: string[];
  // A DECLARED SHEET THAT PRODUCED NO ROWS AT ALL — sentences, like the notes
  // above. The strongest form of the failure this whole area exists to prevent
  // and the one thing nothing said: a sheet is made of rows or of prose, so one
  // with neither did not travel, and it looks exactly like a sheet that is
  // simply short. `md-set.ts` already reports it when WRITING a markdown set;
  // by then the build has succeeded, the document is out, and a reader is
  // needed to notice. Reported at the build instead, where whoever changed the
  // declaration is still looking.
  //
  // A warning and not an error, deliberately: a sheet can be emptied by a
  // dictionary's own `ui: "absent"` claim (see UiReport), which is nobody's
  // mistake, and this tool does not get to fail a build over the product's
  // shape. Every OTHER way it happens is a declaration that achieved nothing,
  // which is what the warning is for.
  emptySheets: string[];
  // Where a project says something about the PRODUCT — see projectOverlap.
  projectOverlap: ProjectOverlap;
} {
  // A configured project path whose file doesn't exist yet (first-ever run,
  // sheet.yml not authored yet) is treated as "no project metadata" here too
  // — same reasoning as enrich.ts's own projectFileExists check, which this
  // mirrors: it lets the build run far enough to hit missingCategory below
  // and offer a scaffold, instead of dying on loadProjectMeta's "not found"
  // with nothing actionable. `loadedProjectMeta` (as opposed to the
  // operational `projectMeta`, which always falls back to
  // EMPTY_PROJECT_META) keeps the distinction between "loaded and flat" and
  // "nothing to load" that scaffoldShapeFor needs.
  const projectFileExists = opts.projectPath !== undefined && opts.readFile(opts.projectPath) !== null;
  const loadedProjectMeta: ProjectMetaDoc | undefined =
    opts.projectPath !== undefined && projectFileExists ? loadProjectMeta(opts.projectPath, opts.readFile) : undefined;
  const projectMeta = loadedProjectMeta ?? EMPTY_PROJECT_META;
  const scaffoldShape = scaffoldShapeFor(loadedProjectMeta, opts.projectPath !== undefined, inputs.length);
  // Declared but absent: the scaffold has to say so, or a typo in
  // `enrich.project` reads as "these params need a category".
  const missingProjectPath = opts.projectPath !== undefined && !projectFileExists ? opts.projectPath : undefined;

  const missingCategory: string[] = [];
  const missingCategoryEntries: ScaffoldEntry[] = [];
  const bindErrors: string[] = [];
  const bindReportRows: BindReportRow[] = [];
  const unmatchedKeySteps: UnmatchedKeySteps[] = [];
  // Every key that reached assembly, across ALL sheets — kept for the
  // "did you mean" hint on an unused-project-param error (suggestNearest
  // below), which is a plausibility guess and not scoped to one sheet.
  const assembledKeys = new Set<string>();
  // The SAME keys, but kept per sheet too: a `sheets:` project-metadata doc
  // is a namespace per sheet (see providers/project.ts), so "did this
  // sheet's own declared param ever get used" must be answered per sheet,
  // not against the build-wide union — that union is exactly what let a key
  // declared for one sheet silently count as "used" because a DIFFERENT
  // sheet happened to also produce a draft of the same name (see
  // unusedProjectParams below).
  const assembledKeysBySheet = new Map<string, Set<string>>();
  const underKeyColumns = new Map<string, ColumnDefinition>();
  const sheets: Sheet[] = [];
  const artifacts: ArtifactPreview[] = [];
  const materializeReports: MaterializeReport[] = [];
  const uiReports: UiReport[] = [];
  const deadComponents: string[] = [];
  // Every sheet's resolved bindings (bindDrafts' return value), keyed by
  // sheet name then parameter key — handed to enrich() below so its
  // dictionary provider does a plain lookup instead of re-running its own key
  // matching against the SAME dictionaries (see enrich.ts's EnrichOptions.bindings).
  const allBindings = new Map<string, SheetBindings>();
  // Per sheet: does it RENDER a component level, and if it has exactly one
  // component (which collapses that level), which. This is what turns the
  // category path enrich walks back into the component a binding is filed
  // under — see EnrichOptions.bindings.
  const componentLevel = new Map<string, { shows: boolean; only?: string }>();
  // Every keyMap-derived row's backing variable, keyed by sheet name then the
  // row's FINAL (product) key — handed to enrich() below (EnrichOptions.
  // variables) so a native-channel provider (argument-specs.ts) can still
  // reach a row that keyMap renamed. Built independently of whether the
  // sheet declares an `under_key` column: that column is a display choice,
  // this is a lookup fact.
  const allVariables = new Map<string, Map<string, string>>();

  // opts.dictionaries is keyed by sheet name (see its doc comment) — a key
  // naming a sheet this build has no SheetInputs for is always a mistake (a
  // stale name after a sheet was renamed, a typo), same discipline as every
  // other "must not fail silently" check in this file. The project metadata's
  // own `sheets:` doc (below, checkProjectMetaSheets) carries the identical
  // check for sheet.yml's `categories`/`under_key`/`params`.
  const sheetNames = new Set(inputs.map((si) => si.name));
  for (const name of Object.keys(opts.dictionaries ?? {})) {
    if (!sheetNames.has(name)) {
      throw new Error(
        `assemble: dictionaries names sheet "${name}", which this build has no sheet for ` +
          `(sheets: ${[...sheetNames].join(", ")})`
      );
    }
  }
  // Same discipline for the project metadata's own `sheets:` doc, if it has
  // one (a flat doc has none — see checkProjectMetaSheets).
  checkProjectMetaSheets(projectMeta, sheetNames);

  const ghostCategories: string[] = [];
  const categoryConflicts: string[] = [];
  const categoryWarnings: string[] = [];
  // A materializing dictionary whose scope the sheet could not settle — see
  // the expansions loop. Informational: the ledger is still built, and the
  // warning says which way and how to state the other.
  const materializeWarnings: string[] = [];
  const layoutNotes: string[] = [];
  const projectOverlap: ProjectOverlap = { redundant: [], overrides: [], gaps: [] };

  for (const si of inputs) {
    // This sheet's own under_key declaration lives in the project metadata
    // (sheet.yml), not on SheetInputs itself (see providers/project.ts's
    // underKeyForSheet). Required whenever ANY row is named by a product key
    // via keyMap (S2: there is no sheet-wide "bound keying" flag anymore —
    // the moment even ONE row resolves through keyMap, `variable` will be set
    // on it, see resolveKey, and needs somewhere to be surfaced) — a sheet
    // with an empty/absent keyMap (every row keeps its extracted identity)
    // needs no under_key column at all.
    const underKey = underKeyForSheet(projectMeta, si.name);
    const sheetLabel = labelForSheet(projectMeta, si.name);
    const sheetGroup = groupForSheet(projectMeta, si.name);
    const compareComponents = compareComponentsForSheet(projectMeta, si.name);
    const compareByKey = compareByKeyForSheet(projectMeta, si.name);
    const unsetIsContent = unsetIsContentForSheet(projectMeta, si.name);
    // Which environment of one component answers which of another. Validated
    // and applied below, once the sheet's own instances are known.
    const comparePairs = compareInstancesForSheet(projectMeta, si.name);
    // A document has no rows, so none of what follows applies to it: no drafts
    // to build, no keys to bind, no categories to file under, no components to
    // compare. It takes the sheet-level facts that ARE about how it is READ —
    // its label, its group, its order among the sheets — and stops there.
    //
    // Handled here rather than by giving it an empty layer: every check below
    // is worth keeping for a sheet that MEANT to have rows, and an empty base
    // walked through them would come out the far end as a silently blank sheet,
    // which is the one outcome this file is written to prevent.
    if (si.document) {
      sheets.push({
        name: si.name,
        ...(sheetLabel ? { label: sheetLabel } : {}),
        ...(sheetGroup ? { group: sheetGroup } : {}),
        // The markdown the page was rendered from. A document sheet has no
        // rows, so it took this early exit and lost the one thing that says
        // where an edit to it belongs.
        ...(si.sourceFile ? { source_file: si.sourceFile } : {}),
        categories: [],
        document: si.document,
      });
      assembledKeysBySheet.set(si.name, new Set());
      continue;
    }
    if ((si.keyMap?.length ?? 0) > 0 && !underKey) {
      throw new Error(
        `assemble: sheet "${si.name}" has parameter(s) named by a product key (via keyMap) and must declare an ` +
          `"under_key" (id + label) in the project metadata (sheet.yml) to surface the backing variable`
      );
    }
    const drafts = buildDrafts(si, opts.hooks, underKey);
    // The components a materializing binding DECLARES count here too, even
    // though its rows do not exist yet: materialize runs further down, and
    // everything between — whether the component level is shown at all, and
    // which component files the rows — is decided from this set. A sheet whose
    // only components come from dictionaries would otherwise have them
    // collapsed away before they were built, and read as one column.
    //
    // The declaration is admissible because it is the build's own, and it is
    // held to afterwards: a declared component that materialize then produced
    // nothing for is an error (see the check after the materialize loop), so
    // this cannot leave a column nobody filled.
    const components = new Set(drafts.map((d) => d.component).filter((c): c is string => c !== undefined));
    // Read off the DECLARATION rather than off `sheetDictionaries`, which is
    // expanded from this very set further down (`expandPerComponent`) and so
    // cannot be consulted here. A `per_component` binding is skipped for the
    // same reason: it names no component of its own, it takes the sheet's.
    // The same two statements the guard below requires: a materializing binding
    // names the column, and the SHEET lists it. Counting one without the other
    // would let a typo'd scope reach every decision this set drives.
    for (const b of opts.dictionaries?.[si.name] ?? [])
      if (!isPerComponent(b) && b.materialize && b.component !== undefined && (si.componentOrder ?? []).includes(b.component))
        components.add(b.component);
    componentLevel.set(si.name, { shows: components.size > 1, only: components.size === 1 ? [...components][0] : undefined });
    // The other half of the same two-way check `component: names:` has: a
    // sheet.yml block for a component this sheet never produced. It needs its
    // own check because the unused-param one cannot see it — a dead block is
    // usually a copy of a SIBLING sheet's, so every key in it (`enabled`,
    // `protocol`) exists on this sheet under a different component and looks
    // used. Measured on a real spec: two sheets each carried the other's
    // component block, 90 lines of documentation applying to nothing, with no
    // complaint from any gate.
    for (const declared of declaredComponentsForSheet(projectMeta, si.name)) {
      if (components.has(declared)) continue;
      const hint = suggestNearest(declared, components);
      deadComponents.push(
        `${si.name}: metadata declares component "${declared}", which this sheet produces no rows for` +
          (hint ? ` — did you mean "${hint}"?` : ` (produced: ${[...components].sort().join(", ") || "none"})`)
      );
    }
    // `categories_from` names the component whose dictionary decides where every
    // row is filed. Checked here, beside the two-way checks above, because a
    // name that matches nothing does not merely do nothing: fileDrafts records
    // a category disagreement ONLY when no governing component is declared, so
    // an unmatched name silently reverts the sheet to per-component filing AND
    // disarms the error that exists to catch exactly that. A one-character typo
    // would put back the 54 split rows the declaration was added to fix, and
    // the build would still say ok.
    const declaredCategoriesFrom = categoriesFromForSheet(projectMeta, si.name);
    if (declaredCategoriesFrom !== undefined && !components.has(declaredCategoriesFrom)) {
      const hint = suggestNearest(declaredCategoriesFrom, components);
      throw new Error(
        `assemble: sheet "${si.name}" declares categories_from: "${declaredCategoriesFrom}", which this sheet has ` +
          `no component for` +
          (hint ? ` — did you mean "${hint}"?` : ` (components: ${[...components].sort().join(", ") || "none"})`)
      );
    }
    const sheetVariables = new Map<string, string>();
    for (const d of drafts) if (d.variable !== undefined) sheetVariables.set(d.key, d.variable);
    allVariables.set(si.name, sheetVariables);
    // This SHEET's own declared dictionaries only — never another sheet's
    // (see AssembleOpts.dictionaries): binding is resolved per sheet so a key
    // can only ever match what ITS OWN sheet declared.
    // Expanded here, where the component set is already in hand (above) and
    // before anything reads a binding.
    const sheetDictionaries = expandPerComponent(si.name, opts.dictionaries?.[si.name] ?? [], components);
    // Where each binding says its settings are written. Built here, from the
    // bindings this sheet already resolved, so `group_by: file` needs nothing
    // threaded through the spec loader. A binding with no component speaks for
    // the whole sheet ("").
    const declaredDeployed = new Map<string, string>();
    for (const b of sheetDictionaries) {
      if (b.deployed_file !== undefined) declaredDeployed.set(b.component ?? "", b.deployed_file);
    }
    const bindSources: ScopedBindSource[] = loadBindSources(sheetDictionaries, opts.metadataDirs ?? [], opts.readFile, si.dictKeySteps, opts.listDir).map(
      (source, i) => ({ source, component: sheetDictionaries[i]!.component })
    );
    // Bind every draft against this sheet's dictionaries BEFORE materialize
    // and BEFORE filing — the single phase both now read from (see bindDrafts,
    // materializeDrafts' `covered` set, and fileDrafts' category fallback)
    // instead of each re-deriving its own key matching.
    const draftBindings = bindDrafts(si.name, drafts, projectMeta, bindSources, bindReportRows, bindErrors);
    // A `key_steps` rewrite that never matched a single row is the same class
    // of mistake as an include/exclude pattern that selected nothing: the
    // author declared wiring that is not there, and every row they meant to
    // bind quietly did not. Reported once per sheet, after every draft has
    // been through the transformer (which is why the transformer lives on the
    // BindSource and not inside bindKey).
    for (const { source: src } of bindSources) {
      const patterns = src.keyTransformer?.unmatchedDropPatterns() ?? [];
      if (patterns.length > 0) {
        unmatchedKeySteps.push({ sheet: si.name, product: src.binding.product, version: src.binding.version, patterns });
      }
    }
    // enrich() gets draftBindings PLUS materialize's own bindings (below) —
    // but fileDrafts (and materializeDrafts' own `covered` set) must keep
    // seeing ONLY draftBindings: a materialized row already carries its
    // category as `fallbackCategoryPath` (nested under the "product
    // defaults" parent — see materializeDrafts), and fileDrafts prefers a
    // present `binding` over that path, so merging materialize's bindings
    // into draftBindings itself would flatten every materialized row back to
    // a top-level dictionary-group tab instead of nesting it.
    // A copy per component too, not just of the outer map: materialize adds its
    // own rows' bindings below, and a shallow copy would push them into the
    // very map fileDrafts must keep seeing unchanged (see the comment above).
    // What this sheet's own metadata says that the product could have said —
    // see ProjectOverlap. Read from the bindings this phase just resolved, so
    // nothing here re-derives a match.
    for (const [key, declared] of Object.entries(paramsForSheet(projectMeta, si.name))) {
      let bound: Binding | undefined;
      for (const byKey of draftBindings.values()) bound = bound ?? byKey.get(key);
      if (bound === undefined) continue;
      const entry = bound.entry;
      if (declared.description !== undefined) {
        const theirs = pickLang(entry.description, "en");
        const ours = pickLang(declared.description, "en");
        if (theirs !== undefined && ours !== undefined) {
          if (theirs === ours) projectOverlap.redundant.push({ sheet: si.name, key, field: "description" });
          else projectOverlap.overrides.push({ sheet: si.name, key });
        }
      }
      if (declared.category !== undefined && declared.category !== null) {
        const group = entry.group;
        const head = group === undefined ? undefined : Array.isArray(group) ? group[0] : group;
        if (head === undefined) projectOverlap.gaps.push({ sheet: si.name, key });
        else if (head === declared.category) projectOverlap.redundant.push({ sheet: si.name, key, field: "category" as const });
      }
    }
    const sheetBindings: SheetBindings = new Map([...draftBindings].map(([c, byKey]) => [c, new Map(byKey)]));
    allBindings.set(si.name, sheetBindings);
    // One expansion PER COMPONENT (see materializeDrafts): each component's
    // ledger is its own. Component order follows first appearance in the
    // drafts, so the sheet reads in the order the artifact presented them.
    const componentKeysByName = new Map<string, Set<string>>();
    for (const d of drafts) {
      if (d.component === undefined) continue;
      const set = componentKeysByName.get(d.component) ?? new Set<string>();
      set.add(d.key);
      componentKeysByName.set(d.component, set);
    }
    // One expansion, unfiltered, when the sheet has a single component: the
    // sheet IS that component, so every draft belongs to it — including any the
    // component map happens not to mention. Filtering by an incomplete key set
    // would leave a row's dictionary key uncovered and materialize it as unset
    // right beside the row that sets it.
    const expansions: [string | undefined, Set<string> | undefined][] =
      componentKeysByName.size > 1
        ? [...componentKeysByName].map(([c, k]) => [c, k])
        : [[[...componentKeysByName.keys()][0], undefined]];
    // A dictionary that names a component the sheet does not have is the same
    // class of mistake as a `names:` entry no row produces, or an include
    // pattern that matched nothing: wiring the author declared and no row ever
    // saw. Checked for every binding, materializing or not, because the scope
    // governs binding too.
    const sheetComponents = new Set(drafts.map((d) => d.component).filter((c): c is string => c !== undefined));
    for (const dictBinding of sheetDictionaries) {
      const scope = dictBinding.component;
      // …unless the binding MATERIALIZES into a column the sheet DECLARED. That
      // is a whole comparison this recipe could not express: both sides of a
      // migration read from dictionaries and neither has a file in the
      // repository — the incumbent's config was never checked in, the target is
      // a managed engine whose settings its provider passes through — so the
      // ledger is the column's only possible source.
      //
      // `component_order` is what tells that apart from a TYPO, which by name
      // alone it cannot be: both are a component no row of the sheet has. The
      // sheet listing its columns is a second, independent statement, and a
      // misspelling appears in exactly one of the two places. Without this the
      // exception silently grew a phantom column from a slip of the keyboard —
      // caught by the test that has guarded that typo since before this.
      const supplies =
        dictBinding.materialize !== undefined && scope !== undefined && (si.componentOrder ?? []).includes(scope);
      if (scope !== undefined && !sheetComponents.has(scope) && !supplies) {
        throw new Error(
          `assemble: sheet "${si.name}" binds ${dictBinding.product}@${dictBinding.version} to component "${scope}", ` +
            `which this sheet has no rows for (components: ${[...sheetComponents].join(", ") || "none"})` +
            ` — add \`materialize\` if the dictionary is meant to SUPPLY that component's rows`
        );
      }
    }
    for (const dictBinding of sheetDictionaries) {
      if (!dictBinding.materialize) continue;
      // WHOSE ledger this dictionary is. A binding scoped with `component:`
      // says so; an unscoped one used to mean "every component", which is right
      // only when the components ARE instances of what the dictionary
      // describes (two ALBs on one sheet, each with its own unset options) and
      // plainly wrong otherwise. On a sheet whose components are unrelated
      // FILES, a host-wide dictionary was expanded into every one of them —
      // measured on a real sheet: firewalld's two undeclared openings arrived
      // twelve times over, `cockpit` filed under `keycloak.service`, which is
      // not a claim about that unit or any other file.
      //
      // The sheet already answers it, so nothing new has to be declared: the
      // rows ALREADY bound to this dictionary sit either inside components or
      // outside every one of them. Outside means the thing it describes is not
      // one of the components, so its unset keys are not either.
      // Only ever a question on a sheet with MORE THAN ONE component, which is
      // exactly when `expansions` splits. A single component is collapsed away
      // on output (a sheet covering one component IS that component), and
      // `assemble-spec` synthesises one named after the sheet for any recipe
      // that declares none — so "inside vs outside" there is an artifact of that
      // fallback, not a fact about the dictionary. Checked before this guard was
      // added, it fired on a one-component sheet where the two answers produce
      // the identical document.
      const split = componentKeysByName.size > 1;
      const scopes = split ? scopesBoundTo(draftBindings, dictBinding) : new Set<string>();
      const outside = scopes.has(NO_COMPONENT);
      const inside = [...scopes].some((c) => c !== NO_COMPONENT);
      // Mixed is a question only the author can settle, and this file never
      // settles one silently — same stance as an ambiguous bind.
      if (outside && inside) {
        // Naming the scopes, because "rows on both sides" is not something an
        // author can act on without knowing WHICH side holds what — and the
        // component-less side is usually a handful of rows that turn out not to
        // belong to the sheet's subject at all.
        const inNames = [...scopes].filter((c) => c !== NO_COMPONENT).sort();
        materializeWarnings.push(
          `sheet "${si.name}": ${dictBinding.product}@${dictBinding.version} has rows inside ${inNames.length} component(s) ` +
            `(${inNames.slice(0, 4).join(", ")}${inNames.length > 4 ? ", …" : ""}) AND rows belonging to no component, ` +
            `so which of them its unset keys belong to is not decidable here — scope it with \`component:\`. ` +
            `Expanding per component, as before.`
        );
      }
      // Nothing bound yet says nothing either way, so the old behaviour stands
      // — but it is not silent: a ledger appearing under every component is a
      // large thing to discover by reading the sheet.
      if (split && scopes.size === 0 && dictBinding.component === undefined) {
        materializeWarnings.push(
          `sheet "${si.name}": ${dictBinding.product}@${dictBinding.version} materializes but no row of this sheet binds to it, ` +
            `so its ledger is expanded under every component. Scope it with \`component:\` if it describes only one.`
        );
      }
      const hostWide = dictBinding.component === undefined && outside && !inside;
      // A scoped binding whose component no draft produced expands into THAT
      // component, creating it: an empty covered set, since no row of the
      // sheet is in it yet, so the whole dictionary becomes its ledger.
      const makes =
        dictBinding.component !== undefined &&
        !sheetComponents.has(dictBinding.component) &&
        (si.componentOrder ?? []).includes(dictBinding.component);
      const targets: [string | undefined, Set<string> | undefined][] = makes
        ? [[dictBinding.component, new Set<string>()]]
        : hostWide
          ? [[undefined, undefined]]
          : expansions;
      for (const [component, componentKeys] of targets) {
        if (dictBinding.component !== undefined && dictBinding.component !== component) continue;
        const materialized = materializeDrafts(
          si.name,
          draftBindings,
          dictBinding,
          opts,
          component,
          componentKeys,
          component === undefined ? undefined : si.nestedMembers?.get(component),
          homeCategoryOf(draftBindings, dictBinding, projectMeta, si.name)
        );
        drafts.push(...materialized.drafts);
        materializeReports.push(materialized.report);
        for (const [k, v] of materialized.bindings) setBinding(sheetBindings, component, k, v);
      }
    }
    // What the product's own UI says about a row NOBODY SET (see
    // DictionaryParam.ui). Runs after materialize so it covers both kinds of
    // `origin: "default"` row — the ones materialize invented from a
    // dictionary, and the ones a recipe filed from a snapshot of the product
    // (static_files' `origin: default`).
    //
    // Restricted to rows the project does not set, and that restriction is the
    // whole point: `ui: "absent"` does not mean unsettable, it means the UI has
    // no field for it. The API still accepts it, which is how a provisioning
    // tool writes one — so a row this project DOES set stays exactly as it is,
    // verified and reviewed like any other. What is removed is only the
    // assertion "the product default is in force here", for a parameter no
    // reader could have chosen and no reader will find in the console.
    const uiAbsentKeys: string[] = [];
    const uiReadonlyKeys: string[] = [];
    const keptDrafts: Draft[] = [];
    for (const d of drafts) {
      const ui = d.param.origin === "default" ? bindingFor(sheetBindings, d.component, d.key)?.entry.ui : undefined;
      if (ui === "absent") {
        uiAbsentKeys.push(d.key);
        continue;
      }
      if (ui === "readonly") {
        uiReadonlyKeys.push(d.key);
        // A project's own out_of_scope is applied later, in fileDrafts, and
        // overwrites this one — the project has the last word on its own
        // review remit, as everywhere else.
        d.param.out_of_scope = { reason: UI_READONLY_REASON, by: "product" };
      }
      keptDrafts.push(d);
    }
    if (uiAbsentKeys.length > 0 || uiReadonlyKeys.length > 0) {
      uiReports.push({ sheet: si.name, absentKeys: uiAbsentKeys, readonlyKeys: uiReadonlyKeys });
    }
    drafts.length = 0;
    drafts.push(...keptDrafts);
    const sheetAssembledKeys = new Set<string>();
    for (const d of drafts) {
      assembledKeys.add(d.key);
      sheetAssembledKeys.add(d.key);
    }
    assembledKeysBySheet.set(si.name, sheetAssembledKeys);
    const declaredCategories = categoriesForSheet(projectMeta, si.name);
    const categories = fileDrafts(
      si.name,
      drafts,
      draftBindings,
      projectMeta,
      declaredCategories,
      groupsByFile(projectMeta, si.name),
      layoutForSheet(projectMeta, si.name) === "file+categories",
      layoutNotes,
      si.filePath,
      si.sourceFile,
      missingCategory,
      missingCategoryEntries,
      ghostCategories,
      categoryConflicts,
      categoryWarnings,
      si.templateVariables ? new Set(si.templateVariables) : undefined,
      si.variableBackedKeys ? new Set(si.variableBackedKeys) : undefined,
      si.componentLabels,
      si.componentFiles,
      declaredDeployed.size > 0 ? declaredDeployed : si.deployedFiles,
      si.componentOrder
    );
    // Declared, and checked: a sheet claiming its components are comparable
    // when they share no row would render a diagonal — every row filled in
    // exactly one column — which is the same class of mistake as a `names:`
    // entry no row produces.
    //
    // Asked of the ASSEMBLED categories, with the identity the view itself
    // joins on: the category path BELOW the component, plus the key (see
    // `pivotSheet` in html/app.ts, whose PivotRow comment says the same thing —
    // the path without the component level is what the components have in
    // common). The check used to count DRAFTS by key alone, which is a weaker
    // question than the view asks and passed a sheet that then rendered the
    // diagonal anyway: under the default layout each component's rows are
    // headed by the FILE they come from, and a comparison sheet's components
    // have different files by construction, so `realm` under `a.yml` and
    // `realm` under `b.yml` are two rows to the view and one row to the old
    // count. Reported now, with the layout named, because that is the fix.
    // Not while a row still has no category. That is a prior, different failure
    // (thrown below, naming every offender), and the structure this reads has
    // not been decided yet — asking it here would answer with a message about
    // comparison for a sheet whose actual problem is that it has no headings.
    if (compareComponents && missingCategory.length === 0) {
      const joinIds = new Map<string, Set<string>>();
      for (const component of categories) {
        const add = (key: string, path: string[]): void => {
          // The KEY alone where the sheet says its components are joined by it:
          // two products describing the same setting group it in vocabularies
          // of their own, so a path in the id finds nothing shared however
          // completely the keys agree.
          const id = compareByKey ? key : `${path.join("/")}\u0000${key}`;
          joinIds.set(id, (joinIds.get(id) ?? new Set()).add(component.name));
        };
        const walk = (cats: Category[] | undefined, path: string[]): void => {
          for (const c of cats ?? []) {
            const here = [...path, c.name];
            for (const p of c.params ?? []) add(p.key, here);
            walk(c.categories, here);
          }
        };
        for (const p of component.params ?? []) add(p.key, []);
        walk(component.categories, []);
      }
      const shared = [...joinIds.values()].filter((c) => c.size > 1).length;
      if (shared === 0) {
        // Two different mistakes reach here, and which one it is is knowable:
        // components that genuinely share no parameter, and components that
        // share every parameter but file them under headings that cannot line
        // up. Only the second has a one-line fix, so it gets its own sentence
        // rather than a shared one that fits neither.
        const keysByComponent = new Map<string, Set<string>>();
        for (const id of joinIds.keys()) {
          const key = id.slice(id.indexOf("\u0000") + 1);
          for (const comp of joinIds.get(id)!) {
            keysByComponent.set(comp, (keysByComponent.get(comp) ?? new Set()).add(key));
          }
        }
        const sets = [...keysByComponent.values()];
        const sharedKeys = sets.length > 1 ? [...sets[0]].filter((k) => sets.every((set) => set.has(k))) : [];
        throw new Error(
          sharedKeys.length > 0
            ? `assemble: sheet "${si.name}" declares compare_components, and its components DO share ` +
                `${sharedKeys.length} parameter(s) (${sharedKeys.slice(0, 4).join(", ")}${sharedKeys.length > 4 ? ", …" : ""}) — ` +
                `but each component files them under a heading of its own, so read side by side every row would be ` +
                `filled in exactly one column. This sheet is headed by the FILE each row lands in, which a comparison's ` +
                `components never share. Declare "layout: categories" on it (sheet.yml) so the headings come from the ` +
                `product's own grouping, which they do share.`
            : `assemble: sheet "${si.name}" declares compare_components, but no parameter appears in more than one of ` +
                `its components — read side by side every row would be filled in exactly one column. Components are not ` +
                `necessarily comparable: several artifacts of one product, or several resource types, share nothing.`
        );
      }
    }
    // WHICH ENVIRONMENT ANSWERS WHICH, checked against the sheet's own list and
    // then used to order every row's per-environment values so line k of one
    // component's cell is line k of the next one's.
    //
    // Checked here rather than trusted: a pair naming an environment this sheet
    // does not have would silently order nothing, and a pair whose two halves
    // are both the OLD side's is a typo that renders as a legitimate-looking
    // correspondence — the one failure this declaration exists to prevent.
    if (comparePairs !== undefined) {
      const claimed = new Map<string, number>();
      comparePairs.forEach((pair, at) => {
        for (const one of pair) {
          if (!si.instances.includes(one)) {
            throw new Error(
              `assemble: sheet "${si.name}" compare_instances names ${one}, which this sheet does not have ` +
                `(${si.instances.join(", ")})`
            );
          }
          const before = claimed.get(one);
          if (before !== undefined) {
            throw new Error(
              `assemble: sheet "${si.name}" compare_instances puts ${one} in two pairs (${before + 1} and ${at + 1}) — ` +
                `an environment answers one other, or the correspondence says nothing`
            );
          }
          claimed.set(one, at);
        }
      });
      // Every environment the sheet has, ordered: the paired ones in the order
      // the pairs declare, then the rest in the sheet's own order. Never
      // dropped — an environment nobody paired still has values, and leaving it
      // out of the ordering would leave it out of the reading.
      const rank = new Map<string, number>(si.instances.map((n, i) => [n, comparePairs.length + i]));
      comparePairs.forEach((pair, at) => {
        for (const one of pair) rank.set(one, at);
      });
      const unpaired = si.instances.filter((n) => !claimed.has(n));
      if (unpaired.length > 0) {
        layoutNotes.push(
          `sheet "${si.name}" compare_instances pairs none of ${unpaired.join(", ")} — ` +
            `they are read after the paired ones, answering nothing on the other side`
        );
      }
      const order = (p: Parameter): void => {
        if (!("instances" in p) || p.instances === undefined) return;
        p.instances = [...p.instances].sort(
          (a, b) => (rank.get(a.name) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.name) ?? Number.MAX_SAFE_INTEGER)
        );
      };
      const walkCats = (cats: Category[]): void => {
        for (const c of cats) {
          for (const p of c.params ?? []) order(p);
          walkCats(c.categories ?? []);
        }
      };
      walkCats(categories);
    }

    sheets.push({
      name: si.name,
      // Display text from the project metadata, never from the build spec: the
      // identity above is what every review target, diff key and CLI message
      // uses, and this is only what a reader sees (see Sheet.label).
      ...(sheetLabel ? { label: sheetLabel } : {}),
      ...(sheetGroup ? { group: sheetGroup } : {}),
      // The VALUE, not a boolean: `"always"` is what tells the viewer to open
      // the sheet pivoted and give it no toggle back. Collapsed to `true` here,
      // it never reached the viewer at all — the declaration parsed, the check
      // above ran, and the sheet still opened stacked with a button on it.
      ...(compareComponents ? { compare_components: compareComponents } : {}),
      // Carried onto the sheet so the viewer's pivot joins the same way this
      // check just verified it could — two joins that must agree.
      ...(compareByKey ? { compare_by_key: true } : {}),
      // Opened with its unset rows shown: on a sheet built entirely from
      // dictionary ledgers every row is unset, and the page otherwise renders
      // its title over nothing — which is what this sheet did, and what a
      // reader saw before any assertion about the MODEL caught it.
      ...(unsetIsContent ? { unset_is_content: true } : {}),
      ...(comparePairs === undefined ? {} : { compare_instances: comparePairs }),
      // The declared axis travels with the sheet: the viewer must not have to
      // guess it from which rows happen to have per-environment values.
      ...(si.instances.length > 0 ? { instances: si.instances } : {}),
      ...(si.filePath ? { file_path: si.filePath } : {}),
      ...(si.sourceFile ? { source_file: si.sourceFile } : {}),
      categories,
    });
    // A preview line names the row it IS. A recipe builds previews before this
    // assembler has finished deciding which rows survive — a dictionary's
    // `ui: "absent"` drops one, a project's filter removes another — so a line
    // can be left naming a row that is not on the sheet. Clicking it does
    // nothing, which is the same "an affordance that opens nothing is worse
    // than none" rule the row side already follows, seen from the other end.
    // Measured: 13 lines across two sheets, every one of them a field the
    // product's own UI does not have.
    if (si.artifacts) {
      const onSheet = new Set<string>();
      const collect = (cats: Category[]): void => {
        for (const c of cats) {
          for (const p of c.params ?? []) onSheet.add(p.key);
          if (c.categories) collect(c.categories);
        }
      };
      collect(categories);
      for (const a of si.artifacts) {
        artifacts.push({
          ...a,
          lines: a.lines.map((l) => (l.key !== undefined && !onSheet.has(l.key) ? { ...l, key: undefined } : l)),
        });
      }
    }

    if (underKey && !underKeyColumns.has(underKey.id)) {
      underKeyColumns.set(underKey.id, {
        field: underKey.id,
        header: underKey.label.en,
        header_lang: underKey.label,
        place: "under_key",
      });
    }
  }

  // Ghost-tab guard (P7): a category actually used but not in a sheet's own
  // declared tab list — collected across every sheet, same "name every
  // offender at once" discipline as missingCategory/bindErrors below, rather
  // than stopping at the first one found.
  if (categoryConflicts.length > 0) {
    throw new Error(
      `assemble: ${categoryConflicts.length} row(s) that the sheet's own components file in different places:\n` +
        categoryConflicts.map((m) => `  ${m}`).join("\n")
    );
  }
  if (ghostCategories.length > 0) {
    throw new Error(
      `assemble: ${ghostCategories.length} categor${ghostCategories.length === 1 ? "y" : "ies"} used that ` +
        `${ghostCategories.length === 1 ? "isn't" : "aren't"} in its sheet's declared categories:\n` +
        ghostCategories.map((m) => `  ${m}`).join("\n")
    );
  }

  // An ambiguous bind (two dictionary entries tied at the same tier — see
  // bind.ts) means enrich or the category fallback would otherwise pick one
  // silently; that is exactly the failure mode bind.ts's tier system exists
  // to rule out, so it fails the build unconditionally, not gated by
  // strictMetadata (unlike unusedProjectParams below — an ambiguous bind is
  // not a documentation-hygiene nicety, it is a wrong answer waiting to be
  // rendered).
  if (bindErrors.length > 0) {
    throw new Error(
      `assemble: ${bindErrors.length} parameter(s) bound ambiguously against a product dictionary:\n` +
        bindErrors.map((m) => `  ${m}`).join("\n")
    );
  }

  // A project metadata path that names nothing is a typo, and it used to be
  // caught only in passing: with no file there were no categories, so the
  // missing-category error fired and carried the path. Heading rows by their
  // file gives every row with a source a category, so that error stopped firing
  // and the typo became silent — the build read a sheet.yml that was not there
  // and said nothing. Reported on its own footing now, which is where it
  // belonged: whether a declared file exists has nothing to do with whether the
  // rows happened to need it.
  if (missingProjectPath !== undefined && missingCategory.length === 0) {
    throw new ScaffoldableBuildError(
      `assemble: the declared project metadata "${missingProjectPath}" does not exist. ` +
        `Create it, or drop the declaration — a path that names nothing documents nothing.`,
      missingCategoryEntries,
      scaffoldShape,
      missingProjectPath,
      {}
    );
  }

  if (missingCategory.length > 0) {
    // For `import --interactive` (see cli.ts / interactive.ts): a numbered
    // list of candidate categories per offending sheet. A sheet with its own
    // declared `categories:` (categoriesForSheet) offers exactly that list —
    // the whole point of P7 moving it into sheet.yml. A sheet with no
    // declaration falls back to whatever top-level categories THIS build
    // already filed for it (`sheets` is fully populated by this point, one
    // entry per sheet processed in the loop above), so a reader still gets
    // a real, non-empty menu on a first-ever build rather than only "create
    // a new one".
    const categoryChoices: Record<string, string[]> = {};
    for (const e of missingCategoryEntries) {
      if (categoryChoices[e.sheet]) continue;
      const declared = categoriesForSheet(projectMeta, e.sheet);
      if (declared.length > 0) {
        categoryChoices[e.sheet] = declared;
        continue;
      }
      const sheetObj = sheets.find((s) => s.name === e.sheet);
      categoryChoices[e.sheet] = sheetObj ? sheetObj.categories.map((c) => c.name) : [];
    }
    throw new ScaffoldableBuildError(
      `assemble: ${missingCategory.length} parameter(s) have no category:\n` +
        missingCategory.map((m) => `  ${m}`).join("\n"),
      missingCategoryEntries,
      scaffoldShape,
      missingProjectPath,
      categoryChoices
    );
  }

  const metadata: SheetMetadata | undefined = opts.metadata
    ? { ...opts.metadata, generated_at: new Date().toISOString() }
    : undefined;

  // Groups are checked both ways, like `categories:` and a component's `names:`:
  // a sheet naming a group nobody declared would appear under a heading with no
  // name and no order, and a declared group no sheet uses would render an empty
  // tab. Both are the author's list and the build's rows disagreeing, which is
  // the one thing this file never lets pass quietly.
  const declaredGroups = sheetGroups(projectMeta);
  if (declaredGroups.length > 0) {
    // The whole TREE, not one level of it: a sheet names its group by name
    // wherever in the tree that group sits, so both directions of the check are
    // questions about every group there is.
    const everyGroup = flattenGroups(declaredGroups);
    const declared = new Set(everyGroup.map((g) => g.group.name));
    const used = new Set(sheets.map((sh) => sh.group).filter((g): g is string => g !== undefined));
    const undeclared = [...used].filter((g) => !declared.has(g));
    if (undeclared.length > 0) {
      throw new Error(
        `assemble: sheet group(s) not declared in the project metadata's groups: ${undeclared
          .map((g) => {
            const near = suggestNearest(g, [...declared]);
            return `"${g}"${near ? ` (did you mean "${near}"?)` : ""}`;
          })
          .join(", ")} (declared: ${[...declared].join(", ") || "none"})`
      );
    }
    // Every sheet, once the document groups at all. A grouped header has no
    // place to put an ungrouped sheet: it is neither a group of its own nor
    // inside one, and whichever we picked would be an invention.
    const ungrouped = sheets.filter((sh) => sh.group === undefined).map((sh) => sh.name);
    if (ungrouped.length > 0) {
      throw new Error(
        `assemble: sheet(s) with no "group:" in a document that declares groups: ${ungrouped.join(", ")}. ` +
          `A grouped header has nowhere to show an ungrouped sheet — give each one a group, or remove groups: entirely.`
      );
    }
    // A chapter that holds no sheets ITSELF but holds chapters that do is used:
    // it is the heading over them. One with nothing anywhere beneath it is the
    // stale entry this check has always been for.
    const holdsSomething = (g: SheetGroupMeta): boolean =>
      used.has(g.name) || (g.groups ?? []).some(holdsSomething);
    const unused = everyGroup.filter(({ group }) => !holdsSomething(group)).map(({ group }) => group.name);
    if (unused.length > 0) {
      throw new Error(
        `assemble: declared sheet group(s) that no sheet belongs to: ${unused.join(", ")}. ` +
          `Remove the entry, or set "group:" on the sheet it was meant for.`
      );
    }
  } else {
    // No `groups:` and no sheet naming one is the flat, pre-grouping document.
    // A sheet naming one without the list is not: the group would have no
    // label and no place in any order.
    const orphan = sheets.filter((sh) => sh.group !== undefined).map((sh) => sh.name);
    if (orphan.length > 0) {
      throw new Error(
        `assemble: sheet(s) declare a group but the project metadata declares no "groups:" list: ${orphan.join(", ")}. ` +
          `Add groups: [{ name, label }] — the reading order of the header is a decision, not the order sheets happen to appear in.`
      );
    }
  }

  // `present_when` names the test that decides a row's presence, and it is
  // worth printing only where the name has a referent — a row on this sheet the
  // reader can go and look at. Where the variable is not a row (the ordinary
  // case now: a flag that only decides a block is consumed by the block), the
  // annotation is a name from the automation's vocabulary pointing at nothing,
  // beside a cell that already says the line is not in this environment's file.
  //
  // Stripped here rather than hidden in the viewer because the model should not
  // carry a reference the sheet cannot substantiate. The presence fact itself is
  // untouched: `instances` says where the row is and `absent_where_unlisted`
  // says the rest do not have it.
  for (const sheet of sheets) {
    const keys = new Set<string>();
    const collect = (cats: Category[] | undefined): void => {
      for (const c of cats ?? []) {
        for (const p of c.params ?? []) keys.add(p.key);
        collect(c.categories);
      }
    };
    collect(sheet.categories);
    const strip = (cats: Category[] | undefined): void => {
      for (const c of cats ?? []) {
        for (const p of c.params ?? []) {
          if (p.present_when && !p.present_when.some((w) => keys.has(w.variable))) delete p.present_when;
        }
        strip(c.categories);
      }
    };
    strip(sheet.categories);
  }

  // The spec's own, plus every one a recipe stated for its sheet. Order is the
  // spec's first — a project that declares a field means it, and a recipe's is
  // an addition to that list rather than a replacement for it.
  const idFieldsOut = [...new Set([...(opts.idFieldsOut ?? []), ...inputs.flatMap((si) => si.idFields ?? [])])];

  const assembled: ParameterSheetInput = {
    ...(metadata ? { metadata } : {}),
    ...(declaredGroups.length > 0 ? { groups: declaredGroups } : {}),
    ...(projectMeta.numbering === undefined ? {} : { numbering: projectMeta.numbering }),
    ...(underKeyColumns.size > 0 ? { columns: [...underKeyColumns.values()] } : {}),
    ...(opts.capabilities ? { capabilities: opts.capabilities } : {}),
    ...(opts.channels ? { channels: opts.channels } : {}),
    ...(opts.defaultsCheckedBy ? { defaults_checked_by: opts.defaultsCheckedBy } : {}),
    ...(opts.builds !== undefined && opts.builds.length > 0 ? { builds: opts.builds } : {}),
    ...(opts.functionalChannels ? { functional_channels: opts.functionalChannels } : {}),
    ...(opts.functionalRules ? { functional_rules: opts.functionalRules } : {}),
    ...(opts.notChecked ? { not_checked: opts.notChecked } : {}),
    ...(opts.documents ? { documents: opts.documents } : {}),
    // …and whatever the recipes said their own documents are addressed by, so
    // a judge reading one of them reads the list the sheet was built with.
    ...(idFieldsOut.length > 0 ? { id_fields: idFieldsOut } : {}),
    sheets,
    ...(artifacts.length > 0 ? { artifacts } : {}),
  };

  const input = opts.hooks?.finalize ? opts.hooks.finalize(assembled) : assembled;

  // A key the project metadata describes that no sheet ever produced. Usually
  // it means something upstream silently dropped the parameter — a recipe's
  // normalization filter that matched nothing (the classic cause: filtering on
  // `Entry.key`, which is the LEAF name, when the full address is in
  // `Entry.source.path`), a renamed variable, a hook returning null. That kind
  // of loss has no other symptom: the row simply is not there, and nothing about
  // a shorter sheet says a row was expected.
  //
  // Promoted from a warning to a build failure: a silently shorter sheet is
  // exactly the kind of loss this project's own discipline (see missingCategory
  // above, and CLAUDE.md) refuses to leave unnoticed elsewhere. Gated by
  // strictMetadata (like enrich's own undocumented-in-scope-param check,
  // opts.strictMetadata below) rather than unconditional like missingCategory:
  // this is a documentation-hygiene check (stale metadata, not a broken sheet),
  // so the same escape hatch that lets a project skip "every param needs a
  // description" also lets it skip "every declared param must be used".
  const unusedProjectMetaRaw = unusedProjectMetaEntries(projectMeta, assembledKeysBySheet);
  // A "sheet > key" label whenever the doc actually names sheets (nothing to
  // gain from prefixing a flat doc's keys, which were never about one sheet).
  const unusedProjectParams = unusedProjectMetaRaw.map((e) => (e.sheet ? `${e.sheet} > ${e.key}` : e.key));
  if (unusedProjectMetaRaw.length > 0 && opts.strictMetadata !== false) {
    const unusedEntries: ScaffoldEntry[] = unusedProjectMetaRaw.map((e) => ({
      sheet: e.sheet,
      key: e.key,
      needsCategory: false,
      needsDescription: false,
      unused: true,
      hint: suggestNearest(e.key, assembledKeys),
    }));
    throw new ScaffoldableBuildError(
      `assemble: ${unusedProjectMetaRaw.length} parameter(s) described in the project metadata never appeared in ` +
        `any sheet (a recipe filter that matched nothing? a renamed key? pass strictMetadata: false to downgrade ` +
        `this to a non-fatal report):\n` +
        unusedProjectMetaRaw
          .map((e) => {
            const hint = suggestNearest(e.key, assembledKeys);
            const label = e.sheet ? `${e.sheet} > ${e.key}` : e.key;
            return `  ${label}` + (hint ? ` (did you mean "${hint}"?)` : "");
          })
          .join("\n"),
      unusedEntries,
      scaffoldShape
    );
  }

  if (deadComponents.length > 0 && opts.strictMetadata !== false) {
    throw new Error(
      `assemble: ${deadComponents.length} component block(s) in the project metadata describe a component no sheet ` +
        `produced:\n${deadComponents.map((d) => `  ${d}`).join("\n")}`
    );
  }

  const bindingByMethod = emptyByMethod();
  for (const row of bindReportRows) bindingByMethod[row.method]++;
  const binding: BindingReport = { rows: bindReportRows, byMethod: bindingByMethod, unmatchedKeySteps };

  const enriched = enrich(input, {
    readFile: opts.readFile,
    listDir: opts.listDir,
    project: opts.projectPath,
    metadataDirs: opts.metadataDirs,
    argumentSpecs: opts.argumentSpecs,
    terraformVariables: opts.terraformVariables,
    lang: opts.lang,
    nativeLang: opts.nativeLang,
    strict: opts.strictMetadata !== false,
    // The single bind pass already run above (bindDrafts/materializeDrafts) —
    // enrich()'s dictionary provider does a plain lookup off these instead of
    // re-resolving the same keys against the same dictionaries a second way.
    bindings: (sheet, key, categoryPath) => {
      const byComponent = allBindings.get(sheet);
      if (byComponent === undefined) return undefined;
      const level = componentLevel.get(sheet);
      const component = level?.shows ? categoryPath[0] : level?.only;
      // The no-component fall-through is not a guess: a sheet that HAS
      // components can still hold rows belonging to none of them (a variable
      // two components share — see resolveKey), and those bind under "".
      return bindingFor(byComponent, component, key) ?? bindingFor(byComponent, undefined, key);
    },
    variables: allVariables,
  });

  // What each declared layout cost, per sheet. Reported, never enforced: the
  // author asked for the grouping and a file with one block and two hundred
  // flat rows is a legitimate thing to group. What is not legitimate is doing
  // it silently — see splitContainerFamilies.
  for (const sheet of enriched.input.sheets) {
    if (layoutForSheet(projectMeta, sheet.name) === "file") continue;
    if (layoutForSheet(projectMeta, sheet.name) === "categories") {
      // One line per sheet. A sheet aggregating a role's variables mixes files
      // in nearly every heading by construction, and a note per heading buries
      // the sheets where the mixture is actually a surprise.
      const mixed = mixedFileCategories(sheet);
      if (mixed.length > 0) {
        layoutNotes.push(
          `${sheet.name}: ${mixed.length} heading(s) hold rows from more than one file ` +
            `(e.g. "${mixed[0].heading}" from ${mixed[0].files.length}: ${mixed[0].files.slice(0, 2).join(", ")}…). ` +
            `Each row shows its own file; if these are separate things rather than one unit, they want components.`
        );
      }
    }
    for (const split of splitContainerFamilies(sheet)) {
      categoryWarnings.push(
        `${sheet.name}: the declared layout separates ${split.family} from its own contents — ` +
          `its rows are read under ${split.headings.map((h) => `"${h}"`).join(" and ")} ` +
          `(e.g. ${split.example}). A dictionary groups a setting by what implements it, which is not where it sits.`
      );
    }
  }

  // Asked of the FINISHED tree, after every filter, demotion and `ui` drop has
  // had its say — the question is what the sheet ended up with, not what any
  // one step took away.
  const emptySheets: string[] = [];
  for (const sheet of enriched.input.sheets) {
    // Prose is the other thing a sheet can be made of, and a document sheet
    // has no categories by construction.
    if (sheet.document !== undefined) continue;
    if (rowCountOf(sheet) > 0) continue;
    emptySheets.push(
      `${sheet.name}: no rows at all. A sheet is made of rows or of prose, so this one carries nothing — ` +
        `check the key filters (an include:/exclude: is the whole SHEET's, so it narrows every source), ` +
        `whether the sources resolved, and whether a bound dictionary's ui: "absent" claimed the lot.`
    );
  }

  return { ...enriched, unusedProjectParams, materializeReports, uiReports, binding, categoryWarnings, materializeWarnings, layoutNotes, emptySheets, projectOverlap };
}

export function assembleSheets(inputs: SheetInputs[], opts: AssembleOpts): ParameterSheetInput {
  return assembleSheetsWithReport(inputs, opts).input;
}
