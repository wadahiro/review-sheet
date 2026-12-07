// Product dictionary metadata provider: a simple lookup off the query's
// already-resolved dictionary binding (bind.ts's bindKey, run once per build
// — see assemble.ts's bindDrafts and enrich.ts's standalone bind pass). This
// provider does no key matching of its own and loads no files: "does this
// project key correspond to a dictionary entry, and which one" is answered
// entirely by bind.ts before this provider ever runs.

import { parse, stringify } from "yaml";
import Ajv from "ajv";
import dictionarySchema from "../schema/dictionary.schema.json";
import { suggestNearest, formatAjvErrors } from "../schema-errors.js";
import { pickLang } from "../types.js";
import {
  registerMetadataProvider,
  collapseProvenance,
  type MetadataProvider,
  type MetadataContext,
  type MetadataQuery,
  type MetadataResult,
  type LangText,
  type Provenance,
  type LangProvenance,
  type ParamOption,
} from "../metadata.js";

export type DictionaryParam = {
  // Other keys THE PRODUCT ITSELF accepts for this same setting.
  //
  // Not a convenience for near-misses — that is what the `normalized` bind
  // tier is for, and what a project's own `dict_key:` is for. This is the
  // product documenting two spellings of one option: Keycloak defines
  // `cache-embedded-realms-max-count` as a mapper whose target IS
  // `spi-cache-embedded--default--realms-max-count`, so a config may write
  // either and the server reads the same setting.
  //
  // One ENTRY, not two. Listing both as keys would put one setting in a
  // materialized ledger twice and make a reviewer work out that the two rows
  // are the same; dropping the second would leave a config that wrote it
  // unbound and undescribed. An alias is the only shape that is neither.
  //
  // Checked: an alias that is also a key of the same dictionary is a
  // contradiction (the document would say one setting is two), and is
  // refused at parse time.
  aliases?: string[];
  // What the PRODUCT calls this setting where a human meets it — Keycloak's
  // admin console label, an nginx directive's own display name. The key is the
  // setting's identity (`attributes["saml.signature.algorithm"]`, which
  // verify/apply resolve by); this is what the console shows for it
  // (「署名アルゴリズム」), and it is the only one a reviewer has seen before.
  //
  // Display only, and never identity: two settings may legitimately share a
  // label, and a label changes with a product's UI wording while the key does
  // not.
  label?: LangText;
  description?: LangText;
  // The value in force on a system running this product at this version when
  // the project's files do not set the key. HOW that is known is
  // `default_basis` (or the document's `defaults_basis`) — see ReadingMethod:
  // the claim is one thing, the strength of the evidence for it another, and
  // for as long as this field alone existed the two could not be told apart.
  //
  // A map instead of a scalar when the product does
  // not have ONE — httpd's `StartServers` is 3 under the event and worker MPMs
  // and 5 under prefork, and all three ship in the same package, so a
  // dictionary that picked one would be asserting a deployment's choice as the
  // distribution's fact.
  //
  // Which one applies is the PROJECT's to declare (`variant:` on the binding),
  // because the project is what makes the choice; a dictionary is shared and
  // is built without knowing it. Resolved once, in loadBindSources, so
  // everything downstream sees the scalar it always saw.
  default?: string | number | boolean | Record<string, string | number | boolean>;
  // The value the product's own UI puts in an EMPTY form. Not a default: the
  // console prefills a field and the product applies something else when the
  // key is absent, and publishing the first as the second is the failure this
  // whole shape exists to prevent — measured on one release, 6 of 36.
  //
  // Carried rather than dropped because it is a real fact a reviewer wants:
  // "the console would have put 1 here" explains a value somebody accepted
  // without reading it. Shown as what it is, never in the default's place.
  prefill?: string | number | boolean;
  // The value a file the PACKAGE INSTALLS sets — which is not what the product
  // applies when the key is absent, because the key is not absent: the shipped
  // file sets it. logrotate's man page documents `rotate` as 0 and the
  // /etc/logrotate.conf its package installs writes 4, so a policy omitting
  // the directive keeps four generations, not none. Both true, one layer apart.
  //
  // A VALUE here and the FILE on the reading this entry's `sources.shipped`
  // cites: the file is one fact about the whole document and repeating it on
  // every entry is the duplication the old document-level `defaults_from`
  // avoided by saying it once -- and by then putting the value in `default`,
  // which is the conflation this pair removes.
  shipped?: string | number | boolean;
  // What the PRODUCT does with the key absent, where that was observed and is
  // not a value. Two measured outcomes, and neither is a default nor the lack
  // of one -- they say something about every system running this product,
  // where the absence of both this and `default` says only that nobody
  // established what happens.
  //
  // `refused`: there is no value in force, because absent is not a state the
  // product accepts (the write path rejects it).
  // `passed_through`: the product applies nothing at all and the absence
  // reaches whatever consumes the value. Measured at 13 of 48 keys on one real
  // provider -- a population big enough that reading it as "no default" and
  // dropping the rows is the silent loss this project refuses.
  //
  // Only on an OBSERVED outcome: a key that merely looks mandatory is a key
  // whose default nobody established. Carries no `default`; the schema refuses
  // the pair.
  absence?: "refused" | "passed_through";
  // The value in force depends on ANOTHER of this product's settings: the
  // membership attribute a directory mapper applies is `uid` for most servers
  // and `cn` where the sheet's own `vendor` row says Active Directory.
  //
  // Deliberately NOT the binding's `variant:` (which resolves httpd's MPM
  // defaults), and the difference is where the discriminator lives: an MPM is
  // a deployment-wide choice the project declares once, while this one is a
  // VALUE ON THE SHEET — one sheet can hold two directory stores of different
  // vendors, so a per-binding declaration would be both a second place to
  // maintain the fact and unable to express it.
  //
  // Carries no `default` (the schema refuses the pair): a dictionary that
  // picked one branch would assert one deployment's answer as the product's.
  // `absent` is the value in force when the deciding key is itself unset.
  default_by?: {
    key: string;
    values: Record<string, string | number | boolean>;
    absent?: string | number | boolean;
  };
  // THE SIBLING THIS SETTING DEPENDS ON: the product offers it only while
  // another of its settings holds a particular value. Keycloak's console puts
  // an SMTP user on the screen only while `smtpServer.auth` is on, and its
  // `refreshTokenMaxReuse` only while `revokeRefreshToken` is.
  //
  // A row this governs has a value, a default and everything else an ordinary
  // row has — which is exactly why it is worth saying: a reviewer reads a value
  // that is set, correct in itself, and in force only under a condition stated
  // nowhere on the sheet. Read in full on one release of one product, the
  // product's own help text states the condition OUTRIGHT on 3 of the 11
  // settings that carry one ("When strategy is randomize, …") and the other 8
  // say nothing about it in any form — `smtpServer.user`'s whole description
  // is "Username".
  //
  // `equals` / `not_equals` are LISTS because a condition is a set membership
  // and one member is the ordinary case, and the values are STRINGS because
  // every value on a sheet is text (the same reason `default` is). `any_of` is
  // a disjunction and there is deliberately no conjunction: an unread half of
  // a condition makes the whole a false statement about the product, so a
  // condition that cannot be stated whole is not stated at all.
  //
  // Every `key` must be a key of this same dictionary, and every `equals`
  // value must be one the sibling's own `options` lists where it has them —
  // both checked by the loader, which the schema cannot do.
  applies_when?: AppliesWhen;
  // Which reading answered for THIS entry's fields, overriding the document's.
  // The exception, not the rule: a document names its instruments once and an
  // entry says so only where it differs -- a dictionary whose defaults were
  // measured carries the measurement at the document level and names the
  // handful of keys that fell to something weaker here.
  sources?: Record<string, FieldSource>;
  type?: string;
  // Where/when the setting applies, in the product's own terms (Keycloak's
  // build-time vs runtime, an nginx directive's valid context). Documentation.
  scope?: string;
  // The values this setting may take, with the product's own name for each —
  // see types.ts's ParamOption. Extraction-owned like every other product
  // fact: an overlay may not set it, because a community guess at which
  // values are legal would be indistinguishable from the product's own list.
  options?: ParamOption[];
  // One control of the product's own screen writes this setting AND others —
  // see types.ts's ParameterBase.composite for what it means and why the rows
  // are not folded into one.
  //
  // Stated on EVERY entry of the tuple, each naming the whole set in `of`, so
  // no entry is a special owner whose removal would take the control with it —
  // the same shape the model carries. It is a fact about the product's screen,
  // so it is extraction-owned like `options`: an overlay may not set it,
  // because a community guess at which fields a control writes, and at what,
  // is indistinguishable from the product's own.
  //
  // `description` here is the CONTROL's help, not any field's. The extraction
  // used to copy it onto all three entries' own `description` and append the
  // mode table as prose, which said the same paragraph three times and left
  // the control itself saying nothing.
  composite?: {
    control: LangText;
    description?: LangText;
    of: string[];
    modes: { label: LangText; values: Record<string, string> }[];
  };
  // This setting is recorded by PRESENCE: the product's file says it by having
  // the thing there, not by writing a value beside a name — a logrotate
  // `missingok`, a service listed in a firewall zone.
  //
  // `true` states the mode. The object adds the product's own word for it
  // ("permitted"), which a sheet shows instead of the tool's spelling; a
  // product with no word for it writes the bare `true` and the viewer supplies
  // a neutral one, because a dictionary must never have to invent wording.
  //
  // Deliberately NOT expressed as `options: [{ value: "true", … }]`, which was
  // the first attempt: `options` maps a value the PRODUCT stores to the name
  // the PRODUCT gives it, and `true` here is this tool's spelling. A dictionary
  // quoting a tool internal goes wrong silently the day the internal changes,
  // and no schema can catch it — `"true"` in an options list is
  // indistinguishable from a product's own boolean. The two are mutually
  // exclusive on one entry, which the schema enforces.
  presence?: true | { label: LangText };
  // The product declares this value a credential. Only some registries have
  // the notion — a Keycloak component's ProviderConfigProperty does, its
  // SERVER option registry does not — so its absence is not a claim that a
  // value is safe. A project says so itself in sheet.yml where the product
  // will not.
  secret?: boolean;
  // The product's OWN grouping of its parameters (PostgreSQL's pg_settings
  // category, "Write-Ahead Log / Archive Recovery"). Structure, not
  // documentation: it is NOT returned by resolve() — enrich never writes it
  // onto a parameter. The assembler reads it directly as the category fallback
  // for a materialized (`origin: "default"`) row, exactly like it reads
  // `category` off the project metadata. Keeping it out of resolve() is what
  // stops a product taxonomy from silently overwriting a project's own.
  //
  // A LIST is a path, exactly like the project metadata's `category:` — a
  // product whose own taxonomy has levels can say so instead of spelling the
  // hierarchy into one name. Keycloak's realm groups did the latter for want of
  // this ("Tokens / Access tokens", "Sessions / Access tokens"), which reads as
  // a hierarchy and is one flat name: nothing folds or sorts by "Tokens",
  // because no such category exists. A bare string is the one-segment case.
  // `null` is the THIRD state, and it is a statement: the product has this
  // field, and edits it OUTSIDE its own tab structure — Keycloak's `enabled`
  // lives on the page header above the tab strip, and `protocol` only in the
  // create-client wizard. Absent means the extraction found no grouping, which
  // is a gap; `null` means it looked and there is none to find.
  //
  // Without the distinction a project has to supply the placement itself, and
  // measured on one real project it did — three sheets each discovering the
  // same fact about `enabled` independently, and writing it two different ways
  // (`category: null` on one, an arbitrary tab on the others). The fact is the
  // product's; only the product can state it once.
  group?: string | string[] | null;
  docs_url?: string;
  // Which sub-product of this dictionary the option belongs to, when the
  // dictionary covers more than one. A Terraform provider is the case: one
  // `aws@5.100.0` document holds the arguments of 21 resource TYPES, and
  // `idle_timeout` is an option of `aws_lb` — not an option of "AWS".
  //
  // materialize reads it. An unset option is only a fact about a component
  // that HAS the thing it belongs to: "the Keycloak DB has an unset aws_lb
  // argument" is not a gap in the ledger, it is a sentence about nothing. So
  // an entry carrying a unit is expanded only into a component already using
  // that unit, and the component's own rows are the evidence of which it uses.
  //
  // Omitted = the whole dictionary is one product (every Keycloak option is an
  // option OF Keycloak), which is every dictionary predating this field and
  // every single-product one after it. Those expand unconditionally, as before.
  unit?: string;
  // Widened to LangProvenance (metadata.ts) so an entry can claim different
  // trust levels per language — e.g. a hand-transcribed English description
  // (official) paired with this repo's own Japanese translation (community).
  // A bare `Provenance` scalar (every dictionary predating this field) is
  // still valid here: LangProvenance is a strict supertype, so nothing
  // existing needs to change. See providers/dictionary.ts's provenanceFor
  // for how this resolves per language against the document-level default
  // below, and metadata.ts's collapseProvenance for why a uniform value
  // renders identically to the plain scalar it used to be.
  provenance?: LangProvenance;
  // Whether this entry has a value at all. Most of a product's dictionary is
  // "value" — a setting with a default, a type, a value in effect — but a
  // structural element (Apache's `<IfModule>`/`<VirtualHost>`, a block that
  // only groups OTHER directives) has none: "what is its default?" is not a
  // question that has an answer for a container. Optional, and OMITTED means
  // `"value"` — the safe default, because it is what almost every entry is,
  // and it is what every dictionary predating this field already meant.
  // `materialize` (assemble.ts) skips `"container"` entries: turning one into
  // an `origin: "default"` row would assert a default value a syntax element
  // does not have, making the ledger lie. A container entry is not dead
  // weight, though — enrich() still resolves it by name, so a parser that
  // emits a synthetic row for the container's own expression (httpd.ts's
  // `IfModule "value"` row, the condition itself) gets the product's
  // description for free.
  kind?: "value" | "container";
  // How the PRODUCT'S OWN administrative UI exposes this parameter. A fact
  // about the UI, deliberately NOT about whether the parameter can be set at
  // all: almost everything here is still writable through the product's API,
  // which is how a provisioning tool sets it. Conflating the two would make
  // the dictionary claim something false.
  //
  //   "editable" — a control writes it. The ordinary case.
  //   "readonly" — the UI reads the value (displays it, or branches on it) but
  //                offers no way to choose one. Keycloak's realm `notBefore` is
  //                this: a read-only box beside Set-to-now / Clear / Push, so
  //                the only values it can hold are "now" and 0. What it records
  //                is an OPERATION, not a decision.
  //   "absent"   — the UI never mentions it. A legacy field the API still
  //                accepts, typically.
  //
  // Omitted = no claim, which is every dictionary predating this field and
  // every product with no UI to speak of (httpd, PostgreSQL). Nothing changes
  // for those — see assemble.ts's uiFiltered pass for what a claim does.
  //
  // Only an extraction that can SEE the UI may set this. It is exactly the
  // kind of fact a person would otherwise guess at from a field name, which is
  // why it belongs to the generator and not to an overlay.
  ui?: "editable" | "readonly" | "absent";
};

// The field names dictionary.schema.json declares, kept beside the types they
// describe so the two cannot drift apart unnoticed. The `Exclude` assertions
// below fail to COMPILE if a field is added to a type and not to this list;
// tests/dictionary-schema.test.ts fails if it is in this list and not in the
// schema. Between them, adding a field to one place and forgetting the other
// two is a build failure rather than a field that silently does nothing —
// which is the exact failure this whole schema exists to remove.
export const DICTIONARY_PARAM_FIELDS = [
  "aliases",
  "label",
  "description",
  "default",
  "prefill",
  "shipped",
  "absence",
  "default_by",
  "applies_when",
  "sources",
  "type",
  "scope",
  "group",
  "unit",
  "kind",
  "ui",
  "options",
  "composite",
  "presence",
  "secret",
  "docs_url",
  "provenance",
] as const;

export const DICTIONARY_DOC_FIELDS = [
  "product", "version", "provenance", "coverage", "docs_url",
  "block_label", "readings", "sources", "parameters",
] as const;

type Empty<T extends never> = T;
type _ParamFieldsCoverType = Empty<Exclude<keyof DictionaryParam, (typeof DICTIONARY_PARAM_FIELDS)[number]>>;
type _ParamFieldsAreReal = Empty<Exclude<(typeof DICTIONARY_PARAM_FIELDS)[number], keyof DictionaryParam>>;
type _DocFieldsCoverType = Empty<Exclude<keyof DictionaryDoc, (typeof DICTIONARY_DOC_FIELDS)[number]>>;
type _DocFieldsAreReal = Empty<Exclude<(typeof DICTIONARY_DOC_FIELDS)[number], keyof DictionaryDoc>>;

// WHICH INSTRUMENT READ A FACT. A closed set of what was DONE, carrying no
// order: these are not strengths, they are different acts, and a consumer that
// wants to rank them says so itself (see judge.ts).
//
// The distinction exists because the failure this whole area is shaped by was
// not weak evidence — it was accurate evidence for a DIFFERENT claim. One
// product's component dictionary published its provider registry's declared
// `defaultValue`, which is what the admin console builds its empty form from,
// as the value the product applies when the key is absent. Audited against the
// product's own code: of 36 declared defaults measured, 6 were contradicted.
// Nothing about that reading was careless; it answered the wrong question.
export type ReadingMethod =
  // The product was run with the key absent and itself reported the value it is
  // operating with (`sshd -T`, `SHOW`, a config dump).
  | "effective"
  // An object was created with the key absent and read back from a view shown
  // to be storage: the product WROTE the value. Says nothing about an object
  // UPDATED without the key, which keeps whatever it had.
  | "stored"
  // The product was made to ACT with the key absent, and the outcome
  // discriminates the value (a response header, a status, when a connection
  // closes). The only route for a setting resolved at the point of use.
  | "behaviour"
  // A machine-readable declaration inside the build's own artifact, read
  // without running the setting (`httpd -L`, a reflected option registry,
  // `pg_settings.boot_val`). What the registry declares and what the read path
  // applies are the same thing only where the read path consults it.
  | "registry"
  // The source of this exact build, read statically.
  | "source"
  // A file the package installs — the value itself, or a commented-out
  // statement of it.
  | "packaged"
  // The product's documentation at the pinned version.
  | "manual"
  // The product's own UI: form definitions, message bundles, tab structure.
  | "console"
  // None of the above. Requires `note`, and nothing ranks it.
  | "other";

// One act of reading, described. A dictionary names its instruments once and
// then says, per field, which one answered — so a document whose keys come
// from a binary while its prose comes from a manual can state that, which a
// single document-level word cannot.
export type Reading = {
  method: ReadingMethod;
  // What was read or run, in words a reader can go and repeat: the command,
  // the file as the package installs it, the image and version. Required,
  // because a method alone ("manual") names no document.
  locator: string;
  // Free text, and the ONLY free text in this model. It lives on the reading
  // rather than on an entry deliberately: a note beside a value is a place for
  // anything at all, while a note on an instrument is bounded by having to
  // describe that instrument. Required for `other`, where the method itself
  // says nothing.
  note?: string;
  // What makes a `registry` reading admissible for a `default`. A registry
  // that feeds a FORM declares what the console prefills, not what the product
  // applies, and the two are indistinguishable from the registry alone — so
  // the emitter must have compared it against an observing reading and say
  // what came of that, by key.
  corroborated_by?: {
    reading: string;
    compared: number;
    agreed: number;
    // Named, never counted: whether 30 of 36 makes the rest believable is the
    // reader's judgment, and it cannot be made at all without these.
    disagreed: string[];
  };
};

// Which reading answered for one field — a reading id, or one per language
// where two instruments split a field. The second form exists because
// `description` genuinely splits: one real dictionary's English is the
// product's own console text while its Japanese was borrowed from a later
// release, and no single instrument describes both.
export type FieldSource = string | { en?: string; ja?: string };

// ONE TERM of a condition: a sibling key and what it has to hold. No value
// test at all means "set to anything the product reads as on", which is the
// only shape a boolean toggle needs.
export type AppliesWhenTerm = { key: string; equals?: string[]; not_equals?: string[] };
export type AppliesWhen = AppliesWhenTerm | { any_of: AppliesWhenTerm[] };
export const appliesWhenTerms = (c: AppliesWhen): AppliesWhenTerm[] => ("any_of" in c ? c.any_of : [c]);

export type DictionaryDoc = {
  product: string;
  version: string;
  // THE INSTRUMENTS this document was built with, named once so each field can
  // say which one answered for it. Replaces a single document-level word that
  // was doing two jobs: measured across forty real dictionaries, one file's
  // `provenance: official` described its PROSE (a man page) while its defaults
  // came from running the daemon, and a second file of the SAME product used
  // the same word for its defaults because it carries no prose at all. One
  // field cannot mean both, and nothing said which it meant.
  readings?: Record<string, Reading>;
  // Which reading answered for each FIELD of every entry, unless the entry
  // overrides it. The field names are the entry's own (`default`, `shipped`,
  // `prefill`, `description`, `label`, `options`, `group`, `type`...).
  //
  // A field with NO reading is a field nobody said anything about: read as the
  // weakest case and reported by dictionary name, never as the strongest. That
  // direction is the whole point — the failure that prompted this was evidence
  // that looked stronger than it was, and a silent default of "assume measured"
  // would reproduce it for every dictionary written before this field existed.
  sources?: Record<string, FieldSource>;
  // Document-level default provenance, same LangProvenance widening as
  // DictionaryParam.provenance above — a doc-level map is what lets nginx/
  // httpd (hand-transcribed English, community-translated Japanese) declare
  // `{ en: official, ja: community }` ONCE instead of on every entry.
  provenance?: LangProvenance;
  // What this format's documentation calls a block its SYNTAX leaves unnamed.
  // See the schema for why it is document-level and why no parser supplies it.
  block_label?: LangText;
  // Whether `parameters` is a genuine, mechanical extraction of the PRODUCT'S
  // OWN full option space (Java reflection over its option classes, a
  // `pg_settings` dump — something that enumerates, not something someone
  // curated) or a hand-picked subset a person chose to write down. This is a
  // different axis from `provenance`: a hand-transcribed dictionary can be
  // `official` (correctly copied from the docs) while covering only a dozen
  // directives out of hundreds.
  //
  // `assemble.ts`'s `materialize` reads this and refuses to expand anything
  // but `"full"` — turning a `"partial"` dictionary's keys into `origin:
  // "default"` rows would tell a reviewer "this is everything the product
  // has", when it is really "this is everything someone got around to
  // writing down": a fake full-inventory that looks identical to a real one.
  //
  // Optional, but the OMITTED case is treated as `"partial"` — the safe
  // side. An author who forgets to set this gets a hard error at materialize
  // time (a loud, fixable failure) instead of silently shipping a sheet that
  // claims completeness it does not have.
  coverage?: "full" | "partial";
  docs_url?: string;
  parameters: Record<string, DictionaryParam>;
};

// The coverage claim materialize is allowed to act on. Centralized so the
// "omitted -> partial" default is defined exactly once.
export function dictionaryCoverage(doc: DictionaryDoc): "full" | "partial" {
  return doc.coverage ?? "partial";
}

// WHICH READING ANSWERED for one field of one entry — the single place that
// question is resolved, so the four Binding constructors, the catalog view and
// the merge cannot each decide it differently (they each had their own copy of
// the old basis lookup, and one of them silently had none at all).
//
// Entry before document, and a field with no reading anywhere returns
// undefined: that is "nobody stated it", which every consumer must read as the
// weakest case. Deliberately NOT falling back to another field's reading — the
// instrument that read a description says nothing about the one that read a
// default, and the old single word conflating them is what this replaces.
export function readingFor(
  doc: DictionaryDoc,
  entry: DictionaryParam | undefined,
  field: string,
  lang?: string
): Reading | undefined {
  const pick = (src: FieldSource | undefined): string | undefined => {
    if (src === undefined) return undefined;
    if (typeof src === "string") return src;
    // A per-language source is only meaningful for a field that HAS languages;
    // asked without one, a split field cannot answer, and guessing either side
    // would credit one instrument with the other's work.
    if (lang === undefined) return undefined;
    return lang === "ja" ? src.ja : src.en;
  };
  const id = pick(entry?.sources?.[field]) ?? pick(doc.sources?.[field]);
  return id === undefined ? undefined : doc.readings?.[id];
}

// The method a field's reading used, or undefined when nobody said. The form
// consumers that only need the word reach for.
export function methodFor(
  doc: DictionaryDoc,
  entry: DictionaryParam | undefined,
  field: string,
  lang?: string
): ReadingMethod | undefined {
  return readingFor(doc, entry, field, lang)?.method;
}

// `verbose: true` for the same reason spec.ts wants it: an
// additionalProperties error only carries the schema that rejected the field —
// and so the list of names it DOES accept — when verbose is on, which is what
// turns "unknown field" into "did you mean".
// `allowUnionTypes` for `default` alone: a documented default is genuinely a
// scalar of whichever kind the setting takes (a port is a number, a toggle a
// boolean), and spelling that as three branches of anyOf would say the same
// thing less clearly.
const dictAjv = new Ajv({ allErrors: true, verbose: true, allowUnionTypes: true });
const validateDictionary = dictAjv.compile(dictionarySchema);

// Validated against the schema, not spot-checked. Until this existed the check
// was three `typeof`s and a cast, so a dictionary could misspell any field and
// the value simply never arrived — no error, no warning, the row just showing
// nothing where its default or its group should be. Every other input this
// tool reads (build.yml, an overlay, the model itself) is schema-checked; this
// was the one that was not, and it is the input a project is most likely to
// hand-edit or receive from elsewhere.
//
// A hard error, deliberately, matching build.yml and the overlay: there is no
// warning channel here, and a rejected field is loud and immediately fixable.
export function parseDictionary(path: string, content: string): DictionaryDoc {
  const raw = parse(content) as Record<string, unknown> | null | undefined;
  if (!raw || typeof raw !== "object") throw new Error("malformed dictionary: " + path);
  if (!validateDictionary(raw)) {
    throw new Error(`dictionary validation error in ${path}:\n${formatAjvErrors(validateDictionary.errors)}`);
  }
  const doc = raw as unknown as DictionaryDoc;
  // An alias is a second spelling of ONE setting. A document where an alias is
  // also a key of its own, or where two entries claim the same alias, is
  // saying that setting is two — and the binder would have to pick, which is
  // the one thing it is built never to do silently.
  const claimed = new Map<string, string>();
  const contradictions: string[] = [];
  for (const [key, entry] of Object.entries(doc.parameters)) {
    for (const alias of entry.aliases ?? []) {
      if (Object.hasOwn(doc.parameters, alias)) {
        contradictions.push(`"${alias}" is an alias of "${key}" and a key of its own`);
        continue;
      }
      const first = claimed.get(alias);
      if (first !== undefined) contradictions.push(`"${alias}" is claimed by both "${first}" and "${key}"`);
      else claimed.set(alias, key);
    }
  }
  if (contradictions.length > 0) {
    throw new Error(
      `${path}: ${contradictions.length} contradictory alias(es):\n` + contradictions.map((c) => `  ${c}`).join("\n")
    );
  }
  // WHAT AN ENTRY SAYS ABOUT ABSENCE — one statement per entry, never two.
  //
  // `default` says what is in force when the key is absent, `required` says
  // absence is not a state the product accepts, and `default_by` says the
  // answer depends on another setting. Any two of them contradict. Checked
  // here rather than in the schema because ajv renders the `not` that expresses
  // this as "must NOT be valid", naming neither field — and an author reading
  // that about a 400-entry dictionary learns nothing.
  const absence: string[] = [];
  for (const [key, entry] of Object.entries(doc.parameters)) {
    const said = [
      entry.default !== undefined ? "default" : undefined,
      entry.absence !== undefined ? `absence: ${entry.absence}` : undefined,
      entry.default_by !== undefined ? "default_by" : undefined,
    ].filter((x): x is string => x !== undefined);
    if (said.length > 1) {
      absence.push(
        `"${key}" states ${said.join(" and ")} — these are three different answers to ` +
          `"what is in force when nobody sets this", and an entry has one`
      );
    }
  }
  if (absence.length > 0) {
    throw new Error(
      `${path}: ${absence.length} entr(ies) saying two things about absence:\n` + absence.map((c) => `  ${c}`).join("\n")
    );
  }
  // THE READINGS AND WHAT MAY CITE THEM. Everything here is a reference INTO
  // the same document, or a rule about which instrument can answer which
  // question — neither of which a schema can express, and both of which fail
  // silently: a field citing a reading that is not there resolves to
  // `undefined`, which every consumer reads as "nobody said", so a typo in an
  // id turns a measured dictionary back into an unstamped one with no error.
  const readingIssues: string[] = [];
  const readings = doc.readings ?? {};
  const cited = new Set<string>();
  // Which fields genuinely have languages. A per-language source anywhere else
  // is a statement no consumer can act on — `readingFor` asks for a language
  // only where the field has one — so it would be silently ignored.
  const LANG_FIELDS = new Set(["description", "label", "remarks", "options", "block_label"]);
  // WHICH INSTRUMENT MAY ANSWER WHICH QUESTION. The table is the whole lesson
  // of the audit that prompted this: a console's form definition is accurate
  // evidence for what the console prefills and says nothing about what the
  // product applies when the key is absent, and one dictionary published the
  // first as the second for 36 keys.
  const refuse = (field: string, r: Reading, id: string): string | undefined => {
    if (field === "default" && r.method === "console") {
      return `cites ${id} (console) for its default — a console reading is what the product's own screen shows, which is \`prefill\`, never what it applies when the key is absent`;
    }
    if (field === "default" && r.method === "registry" && r.corroborated_by === undefined) {
      return `cites ${id} (registry) for its default with no \`corroborated_by\` — what a registry declares and what the read path applies are the same thing only where the read path consults it, and nothing here says anyone checked`;
    }
    // The mirror of the rule below, and the one this whole shape exists for.
    // `packaged` is an OBSERVED method, so a default citing it would carry no
    // qualifier anywhere — the strongest claim a row can make — on evidence that
    // says only what the DISTRIBUTION put in a file. That is the conflation
    // measured on a real pair: a man page documents `rotate` as 0 and the
    // shipped /etc/logrotate.conf sets 4, and the 4 was published as the
    // product's own default. `shipped` is the field for it, and it exists.
    if (field === "default" && r.method === "packaged") {
      return `cites ${id} (packaged) for its default — a value a package installs into a file is \`shipped\`, never what the product applies when the key is absent`;
    }
    if (field === "shipped" && r.method !== "packaged") {
      return `cites ${id} (${r.method}) for \`shipped\`, which is by definition a value read from a file the package installs`;
    }
    if (field === "prefill" && r.method !== "console" && r.method !== "registry") {
      return `cites ${id} (${r.method}) for \`prefill\`, which is what the product's own UI puts in an empty form`;
    }
    return undefined;
  };
  const checkSources = (
    where: string,
    srcs: Record<string, FieldSource> | undefined
  ): void => {
    for (const [field, src] of Object.entries(srcs ?? {})) {
      const ids: string[] = [];
      if (typeof src === "string") ids.push(src);
      else {
        if (!LANG_FIELDS.has(field)) {
          readingIssues.push(
            `${where} gives \`${field}\` a per-language source, and \`${field}\` has no languages — nothing would ever read it`
          );
        }
        for (const v of [src.en, src.ja]) if (v !== undefined) ids.push(v);
      }
      for (const id of ids) {
        cited.add(id);
        const r = readings[id];
        if (r === undefined) {
          readingIssues.push(`${where} cites reading "${id}" for \`${field}\`, which this document does not declare`);
          continue;
        }
        const no = refuse(field, r, id);
        if (no !== undefined) readingIssues.push(`${where} ${no}`);
      }
    }
  };
  checkSources("the document", doc.sources);
  for (const [key, entry] of Object.entries(doc.parameters)) {
    checkSources(`"${key}"`, entry.sources);
  }
  for (const [id, r] of Object.entries(readings)) {
    const c = r.corroborated_by;
    if (c === undefined) continue;
    // A reading a corroboration was checked AGAINST is used, even though no
    // field cites it: it is the observing reading that makes the registry one
    // admissible at all, so the "nothing cites this" rule must not refuse it.
    cited.add(c.reading);
    if (readings[c.reading] === undefined) {
      readingIssues.push(`reading "${id}" is corroborated by "${c.reading}", which this document does not declare`);
    } else if (readings[c.reading]!.method === r.method) {
      readingIssues.push(
        `reading "${id}" is corroborated by "${c.reading}", which used the same method (${r.method}) — ` +
          `a reading cannot corroborate itself one copy over`
      );
    }
    // The arithmetic has to hold or the record is about something else: every
    // key compared either agreed or is named among those that did not.
    if (c.agreed + c.disagreed.length > c.compared) {
      readingIssues.push(
        `reading "${id}" claims ${c.agreed} agreed and names ${c.disagreed.length} that did not, ` +
          `out of ${c.compared} compared`
      );
    }
    // A key the corroboration says DISAGREED cannot then take its default from
    // the reading it disagreed with: that is the one case the comparison
    // actually settled, and settled against.
    for (const k of c.disagreed) {
      if (doc.parameters[k] === undefined) {
        readingIssues.push(`reading "${id}" names "${k}" among the keys that disagreed, and this document has no such key`);
        continue;
      }
      const chosen = doc.parameters[k]!.sources?.default ?? doc.sources?.default;
      if (chosen === id) {
        readingIssues.push(
          `"${k}" takes its default from "${id}", which is one of the keys that reading was measured to get WRONG`
        );
      }
    }
  }
  // A reading nothing cites is an instrument nobody used: either a field meant
  // to cite it does not, or the reading is left over from an earlier emission —
  // and the first of those is the silent one.
  for (const id of Object.keys(readings)) {
    if (!cited.has(id)) readingIssues.push(`reading "${id}" is declared and nothing cites it`);
  }
  if (readingIssues.length > 0) {
    throw new Error(
      `${path}: ${readingIssues.length} problem(s) with how this dictionary says it was read:\n` +
        readingIssues.map((c) => `  ${c}`).join("\n")
    );
  }
  // A `default_by` names the setting that DECIDES this one, and a name no entry
  // of this dictionary has decides nothing: the row would be published as
  // "depends on something", with no way for any consumer to say on what. The
  // schema cannot ask this — it is a reference INTO the same document — and the
  // failure is the silent-typo kind the whole dictionary schema exists to
  // remove, so it is a hard error naming every offender at once. An ALIAS
  // counts, because an alias is a second spelling of one setting and the binder
  // reads it as that key.
  const dangling = Object.entries(doc.parameters)
    .filter(([, e]) => e.default_by !== undefined)
    .filter(([, e]) => !Object.hasOwn(doc.parameters, e.default_by!.key) && !claimed.has(e.default_by!.key))
    .map(([key, e]) => `"${key}" depends on "${e.default_by!.key}", which this dictionary does not have`);
  if (dangling.length > 0) {
    throw new Error(
      `${path}: ${dangling.length} default_by reference(s) to a key that is not here:\n` +
        dangling.map((c) => `  ${c}`).join("\n")
    );
  }
  // An `applies_when` is the same kind of reference one question over, and it
  // is checked twice. The KEY, exactly as `default_by` above — a condition on a
  // setting this dictionary does not have is a condition no consumer can
  // evaluate or even display sensibly. And the VALUE, where the sibling
  // enumerates its own: a condition testing for a value the sibling cannot hold
  // is a condition that can never be true, and it is written by a generator
  // matching two instruments up, so a spelling that drifted between them (the
  // Java constant `NONE` against the configured `none`) produces exactly that
  // and nothing on the sheet would look wrong.
  const condIssues: string[] = [];
  for (const [key, e] of Object.entries(doc.parameters)) {
    if (e.applies_when === undefined) continue;
    for (const q of appliesWhenTerms(e.applies_when)) {
      const sib = doc.parameters[q.key];
      if (sib === undefined && !claimed.has(q.key)) {
        condIssues.push(`"${key}" applies only when "${q.key}" holds a value, and this dictionary has no "${q.key}"`);
        continue;
      }
      const offered = sib?.options;
      if (offered === undefined || offered.length === 0) continue;
      const legal = new Set(offered.map((o) => String(o.value)));
      for (const v of [...(q.equals ?? []), ...(q.not_equals ?? [])]) {
        if (!legal.has(v)) {
          condIssues.push(
            `"${key}" is conditioned on "${q.key}" holding ${JSON.stringify(v)}, which is not one of the ` +
              `${legal.size} value(s) "${q.key}" offers (${[...legal].slice(0, 5).join(", ")})`
          );
        }
      }
    }
  }
  if (condIssues.length > 0) {
    throw new Error(
      `${path}: ${condIssues.length} applies_when condition(s) this dictionary cannot support:\n` +
        condIssues.map((c) => `  ${c}`).join("\n")
    );
  }
  return doc;
}

const isVariantMap = (d: DictionaryParam["default"]): d is Record<string, string | number | boolean> =>
  typeof d === "object" && d !== null;

// One default per entry, chosen by the variant the PROJECT declared.
//
// A dictionary is shared and is built without knowing which variant a
// deployment picks — httpd ships all three MPMs in one package, so a capture
// that picked one would be publishing a deployment's choice as the
// distribution's fact. The entry therefore states every value the product has,
// and the binding says which applies.
//
// Resolved here, at both doors into a dictionary (loadBindSources and
// materialize), so nothing downstream ever meets the map: every consumer keeps
// reading the scalar it always read. Every way of getting it wrong is a named
// error — silently picking one would be the whole point, missed.
export function resolveVariantDefaults(doc: DictionaryDoc, variant: string | undefined, where: string): DictionaryDoc {
  const conditional = Object.entries(doc.parameters).filter(([, e]) => isVariantMap(e.default));
  if (conditional.length === 0) {
    if (variant !== undefined) {
      throw new Error(
        `${where}: declares variant "${variant}", but no entry of ${doc.product}@${doc.version} has a per-variant ` +
          `default — the declaration selects nothing`
      );
    }
    return doc;
  }
  const variants = [...new Set(conditional.flatMap(([, e]) => Object.keys(e.default as object)))].sort();
  if (variant === undefined) {
    throw new Error(
      `${where}: ${doc.product}@${doc.version} states a different default per variant for ${conditional.length} ` +
        `entr${conditional.length === 1 ? "y" : "ies"} (e.g. ${conditional[0][0]}), so which one applies is this ` +
        `project's to declare: add variant: <${variants.join(" | ")}> to the binding`
    );
  }
  const missing = conditional.filter(([, e]) => (e.default as Record<string, unknown>)[variant] === undefined);
  if (missing.length > 0) {
    throw new Error(
      `${where}: variant "${variant}" has no default for ${missing.length} entr${missing.length === 1 ? "y" : "ies"} ` +
        `of ${doc.product}@${doc.version}: ${missing.map(([k]) => k).slice(0, 8).join(", ")} ` +
        `(variants stated: ${variants.join(", ")})`
    );
  }
  const parameters: Record<string, DictionaryParam> = { ...doc.parameters };
  for (const [key, entry] of conditional) {
    parameters[key] = { ...entry, default: (entry.default as Record<string, string | number | boolean>)[variant] };
  }
  return { ...doc, parameters };
}

// Every file named `filename` under ONE metadata dir, the dir itself and every
// directory below it, in a stable order (direct file first, then subdirectories
// by name). The name decides, never the place: the directory a dictionary sits
// in and how deep carry no meaning, so a shared repository may arrange its
// files however it likes without every project listing each folder.
//
// Without `listDir` (an injected I/O a caller may not have, exactly like
// RecipeIO.listDir) only the direct path is opened — the behaviour before this
// existed. Dot-directories (`.git`) are not entered: a clone or submodule root
// is the ordinary thing to point at, and its metadata is not dictionaries.
// A rejected alternative: indexing the tree once per build. A dictionary set is
// tens to ~a hundred files, so the walk costs less than the cache's own
// invalidation rules would.
function filesNamed(
  dir: string,
  filename: string,
  readFile: (path: string) => string | null,
  listDir: ((path: string) => string[] | null) | undefined
): { path: string; content: string }[] {
  const found: { path: string; content: string }[] = [];
  const direct = readFile(`${dir}/${filename}`);
  if (direct !== null) found.push({ path: `${dir}/${filename}`, content: direct });
  if (listDir === undefined) return found;
  const entries = listDir(dir);
  if (entries === null) return found;
  for (const name of [...entries].sort()) {
    if (name.startsWith(".")) continue;
    // null = not a directory (listDir's own contract), so no separate type check.
    if (listDir(`${dir}/${name}`) === null) continue;
    found.push(...filesNamed(`${dir}/${name}`, filename, readFile, listDir));
  }
  return found;
}

// Find <product>@<version>.yml across dirs. Between dirs the first one holding
// it wins (a project-local dir is written after a shared one on purpose); inside
// ONE dir two of them is an error, since which one applies would depend on
// nothing the author wrote.
function findFile(
  product: string,
  version: string,
  metadataDirs: string[],
  readFile: (path: string) => string | null,
  listDir: ((path: string) => string[] | null) | undefined
): { path: string; content: string } | undefined {
  const filename = `${product}@${version}.yml`;
  for (const dir of metadataDirs) {
    const hits = filesNamed(dir, filename, readFile, listDir);
    if (hits.length > 1) {
      throw new Error(
        `${hits.map((h) => h.path).join(", ")}: ${hits.length} copies of ${filename} under metadata dir ${dir} — ` +
          `which one applies is ambiguous; keep one`
      );
    }
    if (hits.length === 1) return hits[0];
  }
  return undefined;
}

// Find every readable <product>@<version>.overlay.yml across ALL dirs, in dir
// order — unlike findFile's base lookup, more than one is legal by design: a
// project-local metadata dir can overlay a shared team dictionary without
// forking it (see mergeOverlays). Several under one dir are all taken too.
function findOverlayFiles(
  product: string,
  version: string,
  metadataDirs: string[],
  readFile: (path: string) => string | null,
  listDir: ((path: string) => string[] | null) | undefined
): { path: string; content: string }[] {
  const filename = `${product}@${version}.overlay.yml`;
  return metadataDirs.flatMap((dir) => filesNamed(dir, filename, readFile, listDir));
}

// Load a whole dictionary — used by bind.ts's loadBindSources() (which builds
// the BindSources bindKey() resolves against) and by assemble.ts's
// materialize (which needs every key, not just one this provider's resolve()
// is asked about). This is the SOLE place a whole dictionary is assembled, so
// it is also the sole place the overlay merge (mergeOverlays) runs — every
// consumer above sees the merged result with no change of its own, including
// the dictionary provider's resolve(), which only ever sees a DictionaryParam
// already reached through bind.ts's Binding.
export function findDictionary(
  product: string,
  version: string,
  metadataDirs: string[],
  readFile: (path: string) => string | null,
  // Optional: absent = only `<dir>/<file>` is opened, as before subdirectories
  // were searched.
  listDir?: (path: string) => string[] | null
): DictionaryDoc | undefined {
  const found = findFile(product, version, metadataDirs, readFile, listDir);
  const overlays = findOverlayFiles(product, version, metadataDirs, readFile, listDir);
  if (!found) {
    // An overlay has nothing to overlay without a base — this is what makes
    // "overlay without base" fail loud instead of silently contributing
    // nothing (the same failure mode a version-upgrade rename would produce
    // if this were left unchecked: the file just sits there, unread).
    if (overlays.length > 0) {
      throw new Error(
        `${overlays.map((o) => o.path).join(", ")}: overlay file found for ${product}@${version}, ` +
          `but no base dictionary ${product}@${version}.yml exists on metadata_dirs — ` +
          `an overlay has nothing to overlay without one`
      );
    }
    return undefined;
  }
  const base = parseDictionary(found.path, found.content);
  return overlays.length > 0 ? mergeOverlays(base, overlays) : base;
}

// ---- Overlay: hand-authored community/gap-filling translations ------------
//
// The base is written wholesale by a generator (renderDictionary, "# GENERATED
// ... do not edit by hand"). An overlay is the opposite: never written by any
// generator, hand-authored like sheet.yml, and merged in HERE so regeneration
// safety comes from the generator physically not knowing overlays exist —
// not from anyone's discipline about which file they edit.
//
// Fields an overlay entry may set are documentation prose ONLY.
// label/default/type/scope/group/kind/ui/options are product facts the extraction
// owns; letting an overlay set them would let a community claim reshape
// materialize's inventory ledger (see the design doc's "Unsure" section for
// the one tempting exception, `default`).
export type DictionaryOverlayParam = {
  description?: LangText;
  docs_url?: string;
  provenance?: LangProvenance;
};

export type DictionaryOverlayDoc = {
  product: string;
  version: string;
  // Document-level default provenance for whatever THIS FILE adds — same
  // shape as DictionaryDoc.provenance, but scoped to the overlay's OWN
  // contributions; it never touches an entry the overlay doesn't mention.
  provenance?: LangProvenance;
  parameters: Record<string, DictionaryOverlayParam>;
};

const OVERLAY_DOC_FIELDS = ["product", "version", "provenance", "parameters"];
const OVERLAY_PARAM_FIELDS = ["description", "docs_url", "provenance"];


// Strict overlay parsing: unlike parseDictionary's lax four-field check (base
// dictionaries stay unvalidated deliberately — see the module-level design
// doc), the overlay is a NEW format with no installed base to break, so it is
// strict from day one. An unknown field is an error naming it, with a "did
// you mean" hint when one is close — the same quality build.yml's own
// additionalProperties:false rejection gives (spec.ts's suggestNearest use).
export function parseOverlay(path: string, content: string): DictionaryOverlayDoc {
  const raw = parse(content) as Record<string, unknown> | null | undefined;
  if (!raw || typeof raw !== "object") {
    throw new Error(`${path}: malformed overlay (must be a YAML map)`);
  }
  for (const field of Object.keys(raw)) {
    if (!OVERLAY_DOC_FIELDS.includes(field)) {
      const hint = suggestNearest(field, OVERLAY_DOC_FIELDS);
      throw new Error(
        `${path}: unknown field "${field}" — an overlay may set only ${OVERLAY_DOC_FIELDS.join("/")}` +
          (hint ? ` (did you mean "${hint}"?)` : "")
      );
    }
  }
  if (typeof raw.product !== "string" || typeof raw.version !== "string" || typeof raw.parameters !== "object" || raw.parameters === null) {
    throw new Error(`${path}: malformed overlay (product/version/parameters are required)`);
  }
  for (const [key, entry] of Object.entries(raw.parameters as Record<string, unknown>)) {
    if (typeof entry !== "object" || entry === null) {
      throw new Error(`${path}: parameter "${key}" must be a map`);
    }
    // The SHAPE of a LangText, not just which fields exist: `description:
    // { enn: "..." }` used to pass every check here and then fill neither
    // language — mergeOverlays reads `en`/`ja` off it and finds both
    // undefined, so the entry contributed nothing, with no error and no
    // warning. That is the silent no-op this file exists to prevent
    // everywhere else. The base dictionary gets the same guarantee from the
    // schema's `langText` definition; an overlay is hand-written, so it is
    // the one that most needed it.
    const desc = (entry as Record<string, unknown>).description;
    if (desc !== undefined && typeof desc === "object" && desc !== null) {
      for (const lang of Object.keys(desc as Record<string, unknown>)) {
        if (lang !== "en" && lang !== "ja") {
          const hint = suggestNearest(lang, ["en", "ja"]);
          throw new Error(
            `${path}: parameter "${key}" description has unknown language "${lang}" — only en/ja exist` +
              (hint ? ` (did you mean "${hint}"?)` : "")
          );
        }
      }
    }
    for (const field of Object.keys(entry as Record<string, unknown>)) {
      if (!OVERLAY_PARAM_FIELDS.includes(field)) {
        const hint = suggestNearest(field, OVERLAY_PARAM_FIELDS);
        throw new Error(
          `${path}: parameter "${key}" has unknown field "${field}" — an overlay entry may set only ` +
            `${OVERLAY_PARAM_FIELDS.join("/")} (label/default/type/scope/group/kind/ui/options are product facts ` +
            `the extraction owns, not the overlay's to set)` +
            (hint ? ` (did you mean "${hint}"?)` : "")
        );
      }
    }
  }
  return raw as unknown as DictionaryOverlayDoc;
}

// A base entry's bare-string description is, by this repo's own extraction
// convention, plain text in whichever single language the product/extractor
// actually supplied — shown to a reader of the OTHER language only through
// pickLang's cross-language fallback (types.ts), which is a display
// convenience, not a claim that the other language's text also exists. Here
// it counts as filling ONLY `en`: every base dictionary this design targets
// is English-sourced, and treating a bare string as covering `ja` too would
// make the keycloak `db` case (English-only base, `ja` gap-filled by the
// overlay) impossible to ever overlay.
function baseDescLangs(t: LangText | undefined): { en?: string; ja?: string } {
  if (t === undefined) return {};
  return typeof t === "string" ? { en: t } : { ...t };
}

// An overlay's OWN bare-string description patches BOTH languages at once —
// mirrors resolveMetadata's "a plain string locks the whole field" rule for a
// provider's result (metadata.ts). This is what DESC_EXTRA-style entries need:
// a base entry the product describes in NEITHER language yet.
function overlayDescLangs(t: LangText): { en?: string; ja?: string } {
  return typeof t === "string" ? { en: t, ja: t } : t;
}

// Layer a single-language provenance patch onto a base entry's own
// provenance. A base SCALAR is expanded to both keys first (an entry-level
// scalar already claims both languages, so patching one must not silently
// widen what the OTHER language claims beyond that); a base that is
// undefined, or already a partial map, is left exactly as sparse as it was —
// "no entry-level claim for this language" must survive the merge unchanged,
// or provenanceFor's own fallthrough to the document-level default (the
// keycloak `db` case: `en` falls through to the doc's "extracted") would stop
// working the instant an overlay touched the OTHER language. Collapses back
// to a bare scalar only when both languages end up defined AND equal — the
// same "nothing left to disagree about" rule collapseProvenance (metadata.ts)
// applies at resolve time, reimplemented here because collapseProvenance
// itself would wrongly treat "one side still undefined" as "collapse to the
// other side's value", which is exactly the bug this paragraph exists to avoid.
function mergeProv(base: LangProvenance | undefined, patch: { en?: Provenance; ja?: Provenance }): LangProvenance | undefined {
  if (patch.en === undefined && patch.ja === undefined) return base;
  const baseMap = typeof base === "string" ? { en: base, ja: base } : (base ?? {});
  const en = patch.en ?? baseMap.en;
  const ja = patch.ja ?? baseMap.ja;
  if (en === undefined && ja === undefined) return undefined;
  if (en === undefined) return { ja };
  if (ja === undefined) return { en };
  return en === ja ? en : { en, ja };
}

// Merge every overlay onto the base, per the design's normative rules:
//   - a key the base no longer has -> error (renamed/removed upstream)
//   - a language the base (or an earlier overlay) already supplies -> error
//     ("the dictionary now supplies <lang> for K — drop it from the overlay")
//   - otherwise fill-only: description per language key, docs_url, and layer
//     provenance via mergeProv
// Every offending key across every overlay is collected and reported in ONE
// error — a version upgrade that starts supplying several languages at once
// must not make the author fix-and-rerun one key at a time to find the next.
function mergeOverlays(base: DictionaryDoc, overlays: { path: string; content: string }[]): DictionaryDoc {
  // Entries the overlay never touches stay the SAME object reference the base
  // parsed them as ("untouched entries bit-identical" — only a touched key's
  // entry is ever shallow-cloned, on its first touch, below).
  const parameters: Record<string, DictionaryParam> = { ...base.parameters };
  // Which overlay file already filled a given key+language / key's docs_url —
  // catches two overlays racing to fill the SAME slot (never a silent
  // first-wins pick, same stance bind.ts takes on an ambiguous bind).
  const filledLang = new Map<string, string>();
  const filledDocsUrl = new Map<string, string>();
  const errors: string[] = [];

  for (const { path, content } of overlays) {
    const doc = parseOverlay(path, content);
    if (doc.product !== base.product || doc.version !== base.version) {
      // A product/version mismatch means this file is not describing the
      // dictionary it sits next to at all — not the "many keys drifted at
      // once" failure mode the errors[] batching exists for, so this fails
      // fast rather than joining the batch.
      throw new Error(
        `${path}: overlay declares ${doc.product}@${doc.version}, but the base dictionary next to it is ` +
          `${base.product}@${base.version} — an overlay's product/version must match its base's`
      );
    }
    const docProvenance = doc.provenance ?? "community";

    for (const [key, overlayEntry] of Object.entries(doc.parameters)) {
      const baseEntry = base.parameters[key];
      if (baseEntry === undefined) {
        const hint = suggestNearest(key, Object.keys(base.parameters));
        errors.push(
          `overlay names a key ${base.product}@${base.version} no longer has: "${key}" — renamed or removed ` +
            `upstream; fix or drop it.` +
            (hint ? ` (did you mean "${hint}"?)` : "") +
            ` [${path}]`
        );
        continue;
      }

      const alreadyTouched = parameters[key] !== base.parameters[key];
      const merged: DictionaryParam = alreadyTouched ? parameters[key] : { ...base.parameters[key] };

      if (overlayEntry.description !== undefined) {
        const baseLangs = baseDescLangs(baseEntry.description);
        const patchLangs = overlayDescLangs(overlayEntry.description);
        const mergedLangs = baseDescLangs(merged.description);
        const provPatch: { en?: Provenance; ja?: Provenance } = {};
        for (const lang of ["en", "ja"] as const) {
          const text = patchLangs[lang];
          if (text === undefined) continue;
          if (baseLangs[lang] !== undefined) {
            errors.push(`the dictionary now supplies ${lang} for "${key}" — drop it from the overlay. [${path}]`);
            continue;
          }
          const fillKey = `${key}\u0000${lang}`;
          const already = filledLang.get(fillKey);
          if (already !== undefined) {
            errors.push(`two overlays both supply ${lang} for "${key}" (${already} and ${path}) — drop the duplicate.`);
            continue;
          }
          filledLang.set(fillKey, path);
          mergedLangs[lang] = text;
          provPatch[lang] = provenanceFor(lang, overlayEntry.provenance, docProvenance);
        }
        merged.description = mergedLangs;
        merged.provenance = mergeProv(merged.provenance, provPatch);
      }

      if (overlayEntry.docs_url !== undefined) {
        if (baseEntry.docs_url !== undefined) {
          errors.push(`the dictionary now supplies docs_url for "${key}" — drop it from the overlay. [${path}]`);
        } else {
          const already = filledDocsUrl.get(key);
          if (already !== undefined) {
            errors.push(`two overlays both supply docs_url for "${key}" (${already} and ${path}) — drop the duplicate.`);
          } else {
            filledDocsUrl.set(key, path);
            merged.docs_url = overlayEntry.docs_url;
          }
        }
      }

      parameters[key] = merged;
    }
  }

  if (errors.length > 0) {
    throw new Error(
      `${errors.length} overlay problem(s) for ${base.product}@${base.version}:\n` + errors.map((e) => `  - ${e}`).join("\n")
    );
  }

  return { ...base, parameters };
}

// Resolve ONE language's provenance for a dictionary entry: entry map's key
// -> entry scalar -> doc map's key -> doc scalar -> "community". Four tiers,
// tried in that order, and each one is checked in full before moving to the
// next — an object at a given tier that has no key for `lang` does NOT fall
// back to reading its OTHER language's key; it falls through to the NEXT
// TIER, exactly the way an absent tier would.
//
// This is deliberately NOT pickLang (types.ts): pickLang's job is to make
// SOME text available for display, so it is right for pickLang to answer
// "give me `ja`, or `en` if `ja` is missing" — the reader still gets prose.
// Provenance is a trust claim, not prose: the origin of a Japanese
// translation is never answered by the origin of the English text sitting
// next to it in the same entry. Confusing the two here would let e.g. a
// dictionary's `provenance: { en: official }` (silent on `ja`) get read as
// "ja is official too" via pickLang's en-fallback — exactly the misreport
// this whole design exists to close (see the keycloak@26.7.0 DESC_JA case:
// hand-written `ja` credited with the document's `extracted` claim, which

// WHAT DECIDES a default, as one sentence per language. Composed HERE, once, so
// the viewer and the markdown projection print the same string rather than each
// building it — see Parameter.default_by.
//
// The two languages live in a table like testdoc.ts's, because this is prose
// about the product rather than a word the product supplied: the dictionary
// gives the deciding key and the branches, and only this sentence has to be
// said in the reader's language. `unset` is stated only when the dictionary
// says what happens then, since a missing `absent` means nobody measured it.
// WHAT A SETTING DEPENDS ON, as one sentence per language — composed HERE for
// the same reason `sayDefaultBy` below is: the viewer and the markdown
// projection must print one string neither of them built.
//
// TWO WORDINGS, chosen by the READING and not by preference. A condition read
// off the product's own console witnesses that the control is on the SCREEN
// under it, which is not the same claim as the setting having no EFFECT
// otherwise — measured on this very product, `prefill` and `default` disagree
// for exactly that kind of reason. So a `console` reading says what it saw and
// anything else says what it was told.
const APPLIES_WHEN_WORDS: Record<
  "ja" | "en",
  { shown: (c: string) => string; applies: (c: string) => string; is: (k: string, v: string) => string; not: (k: string, v: string) => string; set: (k: string) => string; or: string }
> = {
  ja: {
    shown: (c) => `${c} のときだけ製品の画面に現れる`,
    applies: (c) => `${c} のときだけ有効`,
    is: (k, v) => `${k} が ${v}`,
    not: (k, v) => `${k} が ${v} 以外`,
    set: (k) => `${k} が有効`,
    or: "、または ",
  },
  en: {
    shown: (c) => `the product shows this only when ${c}`,
    applies: (c) => `applies only when ${c}`,
    is: (k, v) => `${k} is ${v}`,
    not: (k, v) => `${k} is not ${v}`,
    set: (k) => `${k} is on`,
    or: ", or ",
  },
};

function sayAppliesWhen(cond: AppliesWhen, seenOnScreen: boolean): LangText {
  const out: { en?: string; ja?: string } = {};
  for (const l of ["ja", "en"] as const) {
    const w = APPLIES_WHEN_WORDS[l];
    const terms = appliesWhenTerms(cond).map((q) =>
      q.equals !== undefined
        ? w.is(q.key, q.equals.join(w.or))
        : q.not_equals !== undefined
          ? w.not(q.key, q.not_equals.join(w.or))
          : w.set(q.key)
    );
    const joined = terms.join(w.or);
    out[l] = seenOnScreen ? w.shown(joined) : w.applies(joined);
  }
  return out;
}

const DEFAULT_BY_WORDS: Record<"ja" | "en", { by: (k: string) => string; unset: string; arrow: string; sep: string }> = {
  ja: { by: (k) => `${k} の値による`, unset: "未設定", arrow: "→", sep: " / " },
  en: { by: (k) => `decided by ${k}`, unset: "unset", arrow: "→", sep: " / " },
};

function sayDefaultBy(by: { key: string; values: Record<string, string | number | boolean>; absent?: string | number | boolean }): LangText {
  const one = (lang: "ja" | "en"): string => {
    const w = DEFAULT_BY_WORDS[lang];
    const branches = Object.entries(by.values).map(([k, v]) => `${k} ${w.arrow} ${String(v)}`);
    if (by.absent !== undefined) branches.push(`${w.unset} ${w.arrow} ${String(by.absent)}`);
    return `${w.by(by.key)}: ${branches.join(w.sep)}`;
  };
  return { ja: one("ja"), en: one("en") };
}

// Keycloak never actually vouched for).
export function provenanceFor(lang: "en" | "ja", entryProv: LangProvenance | undefined, docProv: LangProvenance | undefined): Provenance {
  if (entryProv !== undefined) {
    if (typeof entryProv === "string") return entryProv;
    if (entryProv[lang] !== undefined) return entryProv[lang];
  }
  if (docProv !== undefined) {
    if (typeof docProv === "string") return docProv;
    if (docProv[lang] !== undefined) return docProv[lang];
  }
  return "community";
}

const dictionaryProvider: MetadataProvider = {
  name: "dictionary",
  priority: 30,
  resolve(query: MetadataQuery, _ctx: MetadataContext): MetadataResult | undefined {
    // Nothing to look up: bind.ts's bindKey() already decided this project
    // key has no dictionary counterpart (the common case — most parameters
    // don't). No file access, no candidate matching — that all happened once,
    // upstream, in the single bind pass (assemble.ts's bindDrafts or
    // enrich.ts's own standalone pass for the `import -f` path).
    if (!query.binding) return undefined;

    const { entry, docProvenance, defaultReading, shippedReading, appliesWhenReading, lang } = query.binding;
    // The value in force when nobody sets the key, and the reading that
    // established it: the product's own default, or — where the dictionary has
    // none and a file the PACKAGE installs sets it — that file's value, which
    // is what actually applies on this host. One column, shipped winning,
    // exactly as ParameterBase.baseline resolves the same question.
    const inForce = entry.default ?? entry.shipped;
    const forceReading = entry.default !== undefined ? defaultReading : shippedReading;
    // A dictionary's words are the PRODUCT's, copied from a screen somebody
    // opens, so a project may state which language that screen is in
    // (DictionaryBinding.lang) — Keycloak's console is English until a user
    // switches it, and a Japanese sheet that renames every field for a team
    // who never switched it does not match what they are looking at.
    //
    // Resolved HERE, to a plain string, rather than carried as a language map
    // for the document to resolve later: the document's language is a different
    // question with a different answer, and `pickLang` over a string is the
    // identity, so localize.ts passes these through untouched.
    //
    // Undeclared is untouched — the map travels and the document resolves it,
    // exactly as every document written before this did.
    const say = <T,>(v: T): T | string => (lang === undefined || v === undefined ? v : (pickLang(v as LangText, lang) ?? (v as never)));
    return {
      label: say(entry.label),
      description: say(entry.description),
      default: inForce !== undefined ? String(inForce) : undefined,
      // Only where there is no single default to show instead: the dictionary
      // refuses both at once, and a row carrying a value AND a dependency would
      // be telling a reviewer two different answers.
      default_by:
        inForce === undefined && entry.default_by !== undefined
          ? (say(sayDefaultBy(entry.default_by)) as LangText)
          : undefined,
      // THE SIBLING THIS SETTING DEPENDS ON, as one sentence — see
      // DictionaryParam.applies_when. Carried for a row that HAS a default and
      // a value, unlike `default_by` above, because the condition is a fact
      // about the setting rather than an answer to "what holds if nobody sets
      // it": the reviewer needs both.
      applies_when:
        entry.applies_when === undefined
          ? undefined
          : (say(sayAppliesWhen(entry.applies_when, appliesWhenReading?.method === "console")) as LangText),
      type: entry.type,
      scope: entry.scope,
      // Each option's own name is the product's too, and is read off the same
      // screen as the label above it.
      options: entry.options === undefined ? undefined : entry.options.map((o) => ({ ...o, label: say(o.label) })),
      // The control's name, its help and every choice's name are the product's
      // own words, read off the same screen as the label above them — so they
      // follow the same `lang` the rest of this entry does. The VALUES are not
      // words and are carried untouched.
      composite:
        entry.composite === undefined
          ? undefined
          : {
              ...entry.composite,
              control: say(entry.composite.control) as LangText,
              ...(entry.composite.description === undefined
                ? {}
                : { description: say(entry.composite.description) as LangText }),
              modes: entry.composite.modes.map((m) => ({ ...m, label: say(m.label) as LangText })),
            },
      // Only beside a default there IS, and only from a PACKAGED reading: the
      // field names the FILE a value came from, and every other method's
      // locator is a command or a document, which the method itself says.
      default_from:
        inForce !== undefined && forceReading?.method === "packaged" ? forceReading.locator : undefined,
      // WHICH INSTRUMENT read the value in force — the one place that is
      // resolved, so no consumer repeats it. Only ever beside a default: a
      // method is how a DEFAULT was read, and an entry with none has nothing
      // for it to describe.
      default_method: inForce !== undefined ? forceReading?.method : undefined,
      // What the product's own screen puts in an EMPTY form. Carried whether or
      // not a default came with it — unlike `default_from` and `default_method`
      // above, which describe a default and have nothing to say without one.
      // This one is a statement in its own right, and the row with no default
      // is where it matters most.
      prefill: entry.prefill === undefined ? undefined : String(entry.prefill),
      // Only the word travels. Whether the row IS presence was decided when the
      // file was read; a dictionary that could decide it would make the same
      // model verify differently depending on which dictionaries are on disk.
      presence_label: typeof entry.presence === "object" ? say(entry.presence.label) : undefined,
      secret: entry.secret,
      docs_url: entry.docs_url,
      // provenanceFor always resolves to a defined Provenance per language
      // (its own last tier is the "community" default, replacing the old
      // `?? "community"`), so collapseProvenance here only ever decides
      // between "both languages agree -> bare scalar" (every dictionary
      // that has not adopted per-language provenance, byte-identical to
      // today) and "they genuinely differ -> keep the map".
      provenance: collapseProvenance({ en: provenanceFor("en", entry.provenance, docProvenance), ja: provenanceFor("ja", entry.provenance, docProvenance) }),
    };
  },
};
registerMetadataProvider(dictionaryProvider);

// ---- Authoring a dictionary --------------------------------------------------

// Turn a dictionary document into the YAML text of a `<product>@<version>.yml`.
//
// A dictionary is normally produced by a small per-product script that reshapes
// whatever the product itself yields — a `pg_settings` dump, Java reflection
// over an image's option classes, a docs scrape. Those scripts are inherently
// product-specific, but the SHAPE they have to produce is this package's, so
// they should not each be re-deriving it from an example: taking a typed
// `DictionaryDoc` here is what makes a wrong field a compile error instead of a
// silently ignored key.
//
// The output is deterministic for identical input (no timestamps), so a
// regenerated dictionary is an empty diff unless the product actually changed.
export function renderDictionary(doc: DictionaryDoc, opts?: { generator?: string; notes?: string[] }): string {
  const header = [
    `# GENERATED${opts?.generator ? ` by ${opts.generator}` : ""} — do not edit by hand.`,
    // Each instrument, in the header, because a reader opening the file wants
    // to know what was run before they want any one entry. Replaces
    // `generated_by`, a single prose line that said one thing where a document
    // routinely has two readings answering different fields.
    ...Object.entries(doc.readings ?? {}).map(
      ([id, r]) => `# Reading ${id} (${r.method}): ${r.locator}${r.note ? ` — ${r.note}` : ""}`
    ),
    ...(opts?.notes ?? []).map((n) => `# ${n}`),
  ].join("\n");

  // Field order is fixed so the file reads the same way for every product.
  // `coverage` sits next to `provenance` — both are document-level trust
  // claims about `parameters` (how much the wording is worth vs. how much of
  // the product it accounts for).
  // Built from the PINNED field list rather than spelled out, because spelling
  // it out meant a field could be added to the type, to the list and to the
  // schema — all three places the pin checks — and still be dropped here, with
  // nothing to notice: `defaults_from` and `block_label` both were, so a
  // generator setting either lost it on the way to the file it was writing.
  // `parameters` goes last, which is the one ordering decision worth keeping:
  // the header of a file a person opens should not be below a thousand entries.
  const ordered: Record<string, unknown> = {};
  for (const field of DICTIONARY_DOC_FIELDS) {
    if (field === "parameters") continue;
    const v = doc[field];
    if (v !== undefined) ordered[field] = v;
  }
  ordered.parameters = doc.parameters;
  return `${header}\n${stringify(ordered, { lineWidth: 0 })}`;
}
