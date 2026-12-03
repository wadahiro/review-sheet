// The one-call `build.yml` -> ParameterSheetInput path: resolve each sheet's
// recipe, let it build its SheetInputs, then assemble + enrich them.
//
// This is the composition the CLI's `import --spec` performs, exported as a
// library function so a project does NOT have to choose between "fully
// declarative" and "hand-written converter". A project whose shape a recipe
// covers except for one detail keeps the recipe and passes `hooks`
// (AssembleHooks — see assemble.ts) for that detail; only genuinely
// recipe-shaped-differently projects need their own converter, and even those
// can call assembleSheets() directly rather than re-implementing extraction.
//
// It stays a pure function of injected I/O (`readFile`), like every other core
// here — the CLI owns fs access, and `resolve` decides what path form ends up
// recorded in the model's source maps.

import { resolve as resolvePath } from "node:path";
import { deriveChannels, deriveDocuments, deriveDefaultsCheckedBy, type DerivedChannels, type DerivedDocuments, type DerivedDefaults } from "./derive-wiring.js";
import { getProductRead, getProductAddress, getProductDefaults } from "./channel.js";
import "./channels/reads.js";
import type { DictionaryBinding } from "./metadata.js";
import type { ProjectOverlap } from "./assemble.js";
import {
  assembleSheetsWithReport,
  type AssembleHooks,
  type SheetInputs,
  type SheetDictionaryBinding,
  type MaterializeReport,
  type UiReport,
  type BindingReport,
} from "./assemble.js";
import { getRecipe, type RecipeIO, type JsonValue } from "./recipe.js";
import { composeSheet } from "./compose.js";
import type { ExtractOptions } from "./parser.js";
import { loadBuildSpec, specDirOf, type BuildSpec } from "./spec.js";
import type { EnrichReport } from "./enrich.js";
import type { LangText, ParameterSheetInput } from "./types.js";

// A sheet's `component:` (spec.ts). `id` marks the literal form; `from`/`steps`
// the derived one, which only a structured-artifact recipe reads.
type ComponentDecl = { id?: string; name?: LangText | string; purpose?: LangText | string; from?: string; steps?: unknown };

function asLangText(v: LangText | string): LangText {
  return typeof v === "string" ? { en: v, ja: v } : v;
}

export type SpecAssembleOpts = {
  readFile: (path: string) => string | null; // sync, like every other injected I/O here
  // Directory enumeration for a recipe whose subject is a directory rather
  // than a named file (see RecipeIO.listDir) — optional for the same reason
  // `hooks` is: most callers (a project with no such sheet, most tests) never
  // need it, so nothing has to hand-build a no-op just to keep compiling.
  listDir?: (path: string) => string[] | null;
  // See RecipeIO.readBinary — bytes for a recipe that embeds a binary asset.
  readBinary?: (path: string) => Uint8Array | null;
  specDir: string; // directory the spec's relative paths resolve against (specDirOf())
  // How a spec-relative path is recorded in the model. Defaults to an absolute
  // path; the CLI passes a CWD-relative one so a committed input.json does not
  // bake in a local filesystem layout.
  resolve?: (path: string) => string;
  hooks?: AssembleHooks;
  // Overrides for the spec's own `enrich` fields — for a caller (a CLI flag, a
  // conversion script) that needs to override what the file says. Omitted =
  // whatever the spec declares.
  lang?: "ja" | "en";
  // Override for the spec's own `enrich.native_lang` (see spec.ts) — same
  // relationship to the spec as `lang`/`strictMetadata` above.
  nativeLang?: "ja" | "en";
  strictMetadata?: boolean;
  // In-source annotation marker override (CLI `--annotation-marker`), same
  // relationship to the spec as `lang`/`strictMetadata`: build.yml has no
  // field for this (it is a command-line convention, not a project property,
  // unlike `id_fields` below), so the only way in is here.
  marker?: string;
};

export function assembleFromSpecWithReport(
  spec: BuildSpec,
  opts: SpecAssembleOpts
): {
  input: ParameterSheetInput;
  report: EnrichReport;
  unusedProjectParams: string[];
  materializeReports: MaterializeReport[];
  uiReports: UiReport[];
  binding: BindingReport;
  categoryWarnings: string[];
  materializeWarnings: string[];
  // A declared sheet that produced no rows at all — see assemble.ts.
  emptySheets: string[];
  // Advice about a sheet's layout — see assembleSheetsWithReport.
  layoutNotes: string[];
  // Where a project says something about the PRODUCT — see ProjectOverlap.
  projectOverlap: ProjectOverlap;
  // The `channels:` entries the bindings produced, and the ones they could not
  // — see derive-channels.ts. Reported rather than merely appended: a channel
  // nobody wrote is as surprising as a row nobody wrote.
  derivedChannels: DerivedChannels;
  // The `documents:` addresses the bindings supplied — see derive-wiring.ts.
  derivedDocuments: DerivedDocuments;
  // The `defaults_checked_by:` the sheets' own deployed paths supplied.
  derivedDefaults: DerivedDefaults;
} {
  const resolvePathOpt = opts.resolve ?? ((p: string): string => resolvePath(opts.specDir, p));

  // Built here, once, rather than in the CLI, so a project that drops to
  // Level 2 (buildFromSpecFile + hooks) gets the identical extraction
  // configuration from the identical spec — the same reason this whole
  // composition is one function. Handed to every recipe via `io.extractOptions`
  // as ordinary data — a global setter here would be exactly the mechanism
  // that silently stopped working the moment two copies of extract.ts could
  // exist in one process (see the `resolveIdFields` writeup in extract.ts).
  // Passing it as data instead
  // means there is nothing for a second copy to disagree about — a recipe
  // reads `io.extractOptions` and hands it straight to `extractFile()`.
  const extractOptions: ExtractOptions = { idFields: spec.id_fields, marker: opts.marker };

  const baseIo = {
    readFile: opts.readFile,
    listDir: opts.listDir,
    readBinary: opts.readBinary,
    specDir: opts.specDir,
    resolve: resolvePathOpt,
    extractOptions,
    lang: opts.lang ?? spec.enrich?.lang,
  };

  const inputs: SheetInputs[] = [];
  // Each sheet's own dictionaries (spec.ts's BuildSpec.sheets[].dictionaries),
  // collected keyed by sheet name — this is the one place a sheet's build.yml
  // declaration turns into the per-sheet map assembleSheets() reads
  // (AssembleOpts.dictionaries). Built here, alongside `inputs`, rather than a
  // separate pass, so the key used (`sheetSpec.name`) is trivially the same
  // one `recipe.load()` gave the resulting SheetInputs. `categories`/
  // `under_key` are NOT built here (P7) — they now live in the project
  // metadata (sheet.yml), read directly by assembleSheets via
  // opts.projectPath, not threaded through this composition at all.
  const dictionaries: Record<string, SheetDictionaryBinding[]> = {};

  for (const sheetSpec of spec.sheets) {
    // A sheet's own `instances` (validated by loadBuildSpec as a subset of
    // spec.instances) overrides the spec-level default here — the one place
    // that resolution happens, so every recipe just reads `io.instances` and
    // stays unaware the override mechanism exists at all (see spec.ts and
    // findings #10).
    const instances = sheetSpec.instances ?? spec.instances;
    const component = sheetSpec.component as ComponentDecl | undefined;

    const loadWith = (fields: Record<string, JsonValue>, recipeName: string, decl: ComponentDecl | undefined): SheetInputs => {
      const recipe = getRecipe(recipeName);
      if (!recipe) {
        // loadBuildSpec already validated every recipe is registered; this can
        // only happen if one unregistered itself in between.
        throw new Error(`Unknown recipe "${recipeName}" for sheet "${sheetSpec.name}".`);
      }
      const io: RecipeIO = { ...baseIo, instances, component: decl, dataMaps: spec.data_maps };
      // Every part is loaded under the SHEET's name: a recipe that names rows
      // or components after it must not see the part's own shape instead.
      return recipe.load({ ...fields, name: sheetSpec.name }, io);
    };

    // A composed sheet (spec.ts's `parts:`) runs each part's recipe and merges
    // the results — see compose.ts for why the merge is where the safety lives.
    const partSpecs = sheetSpec.parts as Array<Record<string, JsonValue>> | undefined;
    let si: SheetInputs;
    if (partSpecs === undefined) {
      si = loadWith(sheetSpec, sheetSpec.recipe, component);
    } else {
      const loaded = partSpecs.map((part, i) => ({
        label: `part ${i + 1} (${String(part.recipe)})`,
        input: loadWith(part, part.recipe as string, (part.component as ComponentDecl | undefined) ?? component),
      }));
      const composed = composeSheet(sheetSpec.name, loaded);
      if (composed.conflicts.length > 0) throw new Error(composed.conflicts.join("\n"));
      si = composed.input;
    }
    // `si.dictKeySteps` — the recipe's own account of how a product
    // dictionary's keys relate to its rows — used to be written into every
    // binding that declared none, right here. It is not, any more: the
    // assignment made the recipe's default and the project's own declaration
    // indistinguishable by the time bindKey saw them, so a hit through each
    // landed in ONE tier and came out an ambiguity error. It also mutated the
    // parsed spec in place. The steps now travel to loadBindSources as
    // defaults (assemble.ts), which applies them only where nothing was
    // declared — the same rule, kept somewhere it can still be told apart.
    // A LITERAL component declaration says the same thing about every row on
    // the sheet, so it is applied here rather than in each recipe: a recipe
    // that reads a flat config file has nothing to contribute to the answer.
    // A DERIVED one (`from`/`steps`) is the recipe's to resolve, because only
    // it knows the artifact — if the recipe already produced componentOf, that
    // is what happened and this leaves it alone.
    // Every sheet has exactly one component unless something says otherwise:
    // a declared literal, or — when the sheet declares nothing — the sheet
    // itself, which is what a single-component sheet has always meant. Giving
    // it an identity here rather than leaving `componentOf` empty is what keeps
    // the scoping rules free of a "no components" case; the level is collapsed
    // for a single one anyway (assemble.ts), so nothing is displayed for it.
    //
    // A DERIVED declaration (`from`/`steps`) is the recipe's to resolve, since
    // only it knows the artifact — if the recipe already produced componentOf,
    // that is what happened, and this leaves it alone.
    // ...and "says otherwise" is not only `componentOf`. A recipe can answer the
    // question per ENTRY instead (`templates[].component` becomes
    // EmbeddedEntry.component), and then it has said which component every row
    // it produced belongs to without building a map at all — `componentOf` is
    // for the rows it CANNOT tag that way, and a sheet where no such row exists
    // legitimately produces none.
    //
    // Reading `componentOf === undefined` as "this sheet has no components"
    // therefore fired on a sheet that has several: every key got the sheet's
    // own name as a second component beside the real ones, which for a variable
    // no template interpolates — the only rows without an entry-level component
    // — came out as a category level named after the sheet, above its own.
    // Measured on a sheet whose templates interpolate nothing at all, where
    // `componentOf` is empty for that reason and for no other.
    const entriesCarryComponents =
      si.embedded.some((e) => e.component !== undefined) ||
      si.layers.some((l) => [...l.entries.values()].some((e) => e.component !== undefined));
    if (si.componentOf === undefined && !entriesCarryComponents) {
      const id = component?.id ?? sheetSpec.name;
      const keys = new Set<string>();
      for (const layer of si.layers) for (const k of layer.entries.keys()) keys.add(k);
      // Embedded literals are rows too. Leaving them out made them belong to no
      // component, so materialize's per-component `covered` set never saw them
      // and re-materialized each one as an unset default beside the row that
      // sets it — 20 phantom rows on one example.
      for (const e of si.embedded) keys.add(e.key);
      si.componentOf = new Map([...keys].map((k) => [k, id]));
      if (component?.name !== undefined) si.componentLabels = new Map([[id, asLangText(component.name)]]);
    }
    inputs.push(si);
    if (sheetSpec.dictionaries) dictionaries[sheetSpec.name] = sheetSpec.dictionaries;
  }

  const assembled = assembleSheetsWithReport(inputs, {
    readFile: opts.readFile,
    listDir: opts.listDir,
    projectPath: spec.enrich?.project,
    metadataDirs: spec.enrich?.metadata_dirs,
    argumentSpecs: spec.enrich?.argument_specs,
    terraformVariables: spec.enrich?.terraform_variables,
    lang: opts.lang ?? spec.enrich?.lang,
    nativeLang: opts.nativeLang ?? spec.enrich?.native_lang,
    strictMetadata: opts.strictMetadata ?? spec.enrich?.strict,
    metadata: spec.metadata,
    capabilities: spec.capabilities,
    // The channels travel WITH the model: everything downstream of the build
    // reads the model and not the spec — `collect-plan` says what to gather
    // from them, `judge` answers from them — and neither has the spec in hand.
    // WHICH BUILD each sheet describes. A row saying "the product's own default
    // applies" is a claim about one build — its compiled-in defaults and the
    // files its package ships — and judged against another one the row is
    // answered by a product the sheet does not describe, with an answer that
    // looks exactly like a correct one. Nothing downstream could check that
    // before, because the model did not say.
    builds: Object.entries(dictionaries).flatMap(([sheet, binds]) =>
      // A per-component binding names no version of its own: it reads one per
      // component from the files on disk, and which one is the FILE's fact
      // rather than the spec's. Only the pinned ones are a claim about a build.
      binds
        .filter((b): b is Extract<typeof b, { version?: unknown }> => "version" in b && b.version !== undefined)
        .map((b) => ({ sheet, product: b.product, version: String(b.version) }))
    ),
    channels: spec.channels,
    defaultsCheckedBy: spec.defaults_checked_by,
    functionalChannels: spec.functional_channels,
    functionalRules: spec.functional_rules,
    notChecked: spec.not_checked,
    documents: spec.documents,
    idFieldsOut: spec.id_fields,
    hooks: opts.hooks,
    dictionaries,
  });

  // The channels the project did not have to write. Derived AFTER assembly
  // because the bindings are what scope them, and they exist only once every
  // sheet has bound. Appended to whatever the spec declared — a declared entry
  // always wins, which `deriveChannels` enforces by skipping rows it claims.
  const derivedChannels = deriveChannels(assembled.binding.rows, spec.channels, getProductRead);
  if (derivedChannels.channels.length > 0) {
    assembled.input.channels = [...(assembled.input.channels ?? []), ...derivedChannels.channels];
  }

  // …and the same for where a row sits in what the product's API returned. This
  // one FILLS IN a declaration the project already made (the entry names its
  // document; only the address is supplied), so it edits the entries in place
  // rather than appending new ones.
  const derivedDocuments = deriveDocuments(assembled.binding.rows, spec.documents, getProductAddress);
  // The gate the spec schema used to hold (see spec.ts's `documents`): an entry
  // that says where nothing sits answers nothing, silently. Only here can
  // "nobody stated an address" be told apart from "nobody had to". Every
  // offender at once, the same way every other check in this pipeline reports.
  if (derivedDocuments.unresolved.length > 0) {
    throw new Error(
      `documents: ${derivedDocuments.unresolved.length} entr(y/ies) have no address, so their rows would go unanswered with nothing said:\n` +
        derivedDocuments.unresolved.map((u) => `  ${u.sheet}: ${u.reason}`).join("\n")
    );
  }
  if (derivedDocuments.addresses.length > 0) {
    const fill = new Map(derivedDocuments.addresses.map((a) => [a.sheet, a.address]));
    assembled.input.documents = (assembled.input.documents ?? []).map((d) =>
      d.address === undefined && fill.has(d.sheet) ? { ...d, address: fill.get(d.sheet)! } : d
    );
  }
  // …and the command that makes a product answer for its own defaults. This one
  // only COMPLETES entries the project declared — see derive-wiring.ts for why
  // it must never invent one.
  const derivedDefaults = deriveDefaultsCheckedBy(spec.defaults_checked_by, getProductDefaults);
  if (derivedDefaults.entries.length > 0) {
    assembled.input.defaults_checked_by = derivedDefaults.entries;
  }
  return { ...assembled, derivedChannels, derivedDocuments, derivedDefaults };
}

export function assembleFromSpec(spec: BuildSpec, opts: SpecAssembleOpts): ParameterSheetInput {
  return assembleFromSpecWithReport(spec, opts).input;
}

// Convenience for a conversion script: load the spec file and assemble in one
// call (`specDir` is derived from the spec's own path). Everything else is the
// same as assembleFromSpec.
export function buildFromSpecFile(
  specPath: string,
  opts: Omit<SpecAssembleOpts, "specDir">
): { input: ParameterSheetInput; report: EnrichReport } {
  const spec = loadBuildSpec(specPath, { readFile: opts.readFile });
  return assembleFromSpecWithReport(spec, { ...opts, specDir: specDirOf(specPath) });
}
