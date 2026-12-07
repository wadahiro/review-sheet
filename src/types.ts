// ============================================================
// Input data model
// ============================================================

// Which product rules a project binds to its own functional items.
//
// One declaration, shared by the spec that reads it, the assembly that carries
// it and the model that ships it — the three used to hold three copies of the
// same literal, and a field added to one of them was simply absent from the
// others.
export type FunctionalRule = { rule: "chrony" | "keycloak" | "logrotate" | "systemd"; sheet?: string; health_ready?: string; config_syntax?: string; units_enabled?: string; lifecycle?: string; issuer_external?: string; issuer_base?: string; issuer_conf?: string; issuer_scheme?: "http" | "https"; sticky_session_cookie?: string; time_synced?: string };

// A documentation string, or a { en, ja } language map. Fields that carry
// human-readable prose (description, remarks) accept either form: a plain
// string when it is language-neutral or authored in one language, or a map so
// the viewer can switch languages at display time (pickLang resolves it).
export type LangText = string | { en?: string; ja?: string };

// One value a setting may take, and what the PRODUCT'S OWN UI calls it.
//
// This exists because a stored value and a displayed value are not always the
// same string: Keycloak's LDAP search scope is written `1` or `2` through the
// API and shown as "One Level" / "Subtree" in the admin console, so a reviewer
// who only ever configured it through the console meets a bare `1` in the
// sheet and cannot judge it. The label is the console's, so it is localized by
// the product and carried as LangText — and often only in English, because a
// product translates its field labels long before it translates its option
// lists (measured on one release: the option strings existed in `en` and not
// in `ja`). pickLang's cross-language fallback is exactly right for that.
//
// `value` is the STORED form, verbatim — it is what a config file holds and
// what a row is compared against, never a display form. A label is display
// only: it is never concatenated into a value, because the value a cell shows
// is the same string a review's "current value" and `apply`'s write both use,
// and "1 (One Level)" written back into a config file would be a defect.
//
// `label` is optional so the same field can carry the other half of what an
// enumerated setting knows — its LEGAL VALUES, for a product that lists them
// without naming them (PostgreSQL's pg_settings.enumvals). Those are worth
// having for the same reason: a reviewer cannot tell a typo from a valid
// value without them.
export type ParamOption = { value: string; label?: LangText };

// How this tool spells "the setting is present".
//
// Some settings have no value: a logrotate policy says `missingok`, a firewall
// permits a service by listing it. What the file records is that the thing is
// there, and the row's value is that fact. One constant, in the model's own
// file, because the alternative already happened — a per-format `bareFlag` and
// a separate constant for membership rows, two independent spellings that
// agreed by luck.
//
// Never written into a dictionary. A product document that quotes this string
// is quoting a tool internal, and would go silently wrong the day it changed —
// see the `presence` field, which lets a dictionary say a setting IS presence
// without saying how the tool stores it.
export const PRESENCE_VALUE = "true";

// Resolve a LangText for a target language: the exact language if present, else
// English, else Japanese, else undefined. A plain string passes through.
export function pickLang(t: LangText | undefined, lang: "en" | "ja"): string | undefined {
  if (t === undefined) return undefined;
  if (typeof t === "string") return t;
  return t[lang] ?? t.en ?? t.ja;
}

export type ParameterSheetInput = {
  metadata?: SheetMetadata;
  columns?: ColumnDefinition[];
  // Rows a deployed file cannot settle, carried from the build spec: everything
  // downstream of the build reads the model, not the spec.
  channels?: ChannelSpec[];
  defaults_checked_by?: { product: "httpd" | "keycloak"; file: string; command?: string; aside?: string }[];
  // Which product build each sheet describes — a dictionary's product and the
  // version it was extracted from. A "the product's default applies" row is a
  // claim about that build and no other.
  builds?: { sheet: string; product: string; version: string }[];
  // Which product plugin answers which functional item — see channels/.
  functional_channels?: { channel: "keycloak" | "aws-rds"; sheet?: string; login_page?: string; login_assets?: string; ldap_connection?: string; parameters_authored?: string }[];
  functional_rules?: FunctionalRule[];
  // Which document answers a sheet's rows, and where in it each row sits.
  documents?: { sheet: string; document?: string; address?: string; substitute?: string; router?: string }[];
  not_checked?: { sheet?: string; keys?: string[]; carried?: boolean; reason: string }[];
  // The identity fields a list of maps is addressed by. Carried because a
  // document fetched later must be read with the SAME list the sheet was built
  // with, or the sheet spells a client one way and the document another.
  id_fields?: string[];
  // The sheet groups this document uses, in the order they should be read.
  // Declared rather than derived from the order sheets happen to appear in:
  // the reading order of a system's layers is a decision, and one that must not
  // change because a sheet was added in the middle.
  //
  // A group is display structure and nothing else. It does not appear in a
  // review target, a diff key or a source path — a sheet belongs to exactly one
  // and can be moved between them without invalidating anything filed against
  // it, which is the whole reason grouping is safe to add to an existing
  // document.
  groups?: SheetGroup[];
  // Chapter numbers (1.2.3) beside each entry in the tree, on by default.
  // DERIVED from the declared order and used for DISPLAY only: inserting a
  // chapter moves every number after it, while anchors and links keep using
  // names, so nothing in the document breaks when they move.
  numbering?: boolean;
  sheets: Sheet[];
  // Optional capabilities the embedded viewer can rely on (e.g. whether a
  // `review-sheet serve` backend is reachable for direct apply). Carried
  // through generation as a pass-through; consumed by a later viewer task.
  capabilities?: Capabilities;
  // The deployed files this document's rows describe, whole, so a reviewer can
  // read a value IN ITS PLACE. See ArtifactPreview.
  artifacts?: ArtifactPreview[];
};

// What a line of a previewed artifact IS, and how much trust it deserves.
//
//   verbatim     - the template line carries no Jinja at all, so the template
//                  text IS the deployed text, by identity. Every comment and
//                  every blank line is here, which is most of a real config
//                  file and the part that explains the rest of it.
//   substituted  - `{{ var }}` resolved for this instance, by the same engine
//                  whose output `verify` already checks against the real files.
//   absent       - a conditional line this instance does not render. Kept and
//                  greyed rather than removed: "this line exists only in local"
//                  is review information, and dropping it would be this project
//                  losing a line in silence.
//   unrendered   - a `{% for %}`, an unsupported condition, an unresolved
//                  variable. The RAW template text, marked. Never guessed at:
//                  a line that looks rendered and is wrong is worse than one
//                  that says it could not be computed.
export type ArtifactLineKind = "verbatim" | "substituted" | "absent" | "unrendered";

export type ArtifactLine = {
  text: string;
  kind: ArtifactLineKind;
  // The row this line IS, when it is one. Gives the viewer both directions —
  // row to its place in the file, and a line back to the row that reviews it.
  //
  // One line can be SEVERAL rows: `--query SecretString --output text` is two
  // settings a script writes together. `key` is the one a click on the line
  // jumps back to — one line cannot jump to two rows, and the last is the one
  // nearest what a reader sees there — and `keys` below names all of them, so
  // the other rows still find their place in the file.
  key?: string;
  // Every row this line is, when it is more than one. Absent for the ordinary
  // line, which is one row or none.
  keys?: string[];
  // Why `unrendered`/`absent`, in the tool's own words (the unresolved
  // variables, or the condition that did not hold).
  reason?: string;
  // For an `unrendered` line, WHICH of the two very different reasons it is.
  // One visual class either way — for the reader of the line the visible fact
  // is the same, "the deployed text is not shown here, and here is why" — but
  // only one of them is the sheet admitting incompleteness:
  //
  //   engine      - review-sheet declines to compute something that WILL be in
  //                 the deployed file and could in principle be computed (a
  //                 loop, an expression, an unresolved project variable). This
  //                 is a gap, and it is what the panel warns about.
  //   deploy-time - a variable the TOOLCHAIN injects when it writes the file
  //                 (Ansible's `ansible_managed` and the template module's
  //                 `template_*` set). No file the sheet could be pointed at
  //                 holds it; nothing is missing and nothing is wrong.
  //
  // Deliberately narrow: an unresolved variable is benign only when the recipe
  // has DECLARED it toolchain-injected. A typo'd name, or a vars file the sheet
  // was never pointed at, is exactly the mis-wired-sheet case that must not go
  // quiet.
  cause?: "engine" | "deploy-time";
};

// A whole deployed file, as this document says it will be, for one or more
// instances.
//
// It is a PREVIEW and is labelled as one — never "the deployed file". review-
// sheet runs no toolchain: it renders the template with its own substitution
// engine, the same one that produces every artifact row's value. That engine
// covers a plain `{{ var }}`, the pure filters and a plain `{% if variable %}`,
// and REPORTS everything else, which is what `unrendered` lines are.
//
// It exists because a value cannot be judged alone. `StartServers 2` is right
// or wrong depending on the `<IfModule mpm_event_module>` around it, and a
// container is not a row — it has no value, no definition site and nothing to
// review. Putting the file beside the sheet answers that without pretending a
// structural line is a parameter.
export type ArtifactPreview = {
  // Rows this document is ABOUT that it has no line for.
  //
  // A preview keeps a conditional line an environment does not render, marked
  // `absent`; the FILE a set carries does not, because the point of carrying it
  // is that it can be diffed against the real one. So a row whose only line is
  // one of those has a document and no line in it — and reached through the
  // lines alone it had no way into the file at all, on the page where "which
  // environment has this at all" is the question being asked.
  //
  // Set by a document read back out of a folder (`md-read.ts`) and by nothing
  // else: a model's preview keeps the line, so it has no use for this.
  keyless?: string[];
  // Stable identity of ONE PREVIEWED FILE: `<sheet>::<component>`, or
  // `<sheet>` when the sheet has no components, optionally followed by
  // `::<file>` (see `previewId` in preview.ts) when a sheet/component has more
  // than one file to preview.
  //
  // Instance variants of the SAME file share an id — the viewer renders those
  // as tabs (`ArtifactPanel`'s `mine`/`mine.length > 1`). Two DIFFERENT files
  // must never share an id, even when they belong to the same sheet and
  // component: a Terraform module's rows span `main.tf`, `variables.tf`, …,
  // and giving them one id would render unrelated files as bogus "instance"
  // tabs of each other. The viewer's row->preview index
  // (`artifactIndex`/`artifactFor` in app.ts) already maps `(sheet, component,
  // key) -> id` per LINE, not per preview, so a row routes to whichever file
  // actually holds its line — no viewer logic had to change for this contract,
  // only the producers had to stop assuming one file per sheet/component.
  id: string;
  sheet: string;
  component?: string;
  // Where the file LANDS on the host, and where it is written HERE. The same
  // pair `Sheet.file_path`/`Sheet.source_file` makes, per component. A
  // `nature: "source"` preview has no deployed counterpart, so this is absent.
  deployed_path?: string;
  source_file: string;
  // Which instances share this exact rendering. Identical renderings are
  // emitted once and listed together, since most files do not differ at all
  // between environments and three copies of one file is three times the
  // reading for no information.
  instances?: string[];
  // What kind of file this is, for the header's claim ONLY — default
  // "artifact" (this doc's title comment: "a whole deployed file, as this
  // document says it will be"). "source" is the AUTHORED file the deployed
  // artifact was derived from (a Terraform module's `.tf`, not the plan/state
  // it produces) — never rendered/deployed itself, so the panel must not say
  // "Rendered from" over it (`t.artifactSourceFile` instead of
  // `t.artifactRenderedFrom`; see app.ts's `ArtifactPanel`).
  //
  // Changes nothing else: not indexing (`artifactIndex` is line-keyed
  // regardless), not gap counting (`unrendered`/`absent` mean the same thing
  // either way), not review scope. A source preview is simply all-`verbatim`
  // in practice, since there is no substitution engine standing between the
  // authored text and what is shown.
  // "observed" is the third: what a HOST actually held, collected by a test run
  // — the evidence a result points at, not what this document says the file
  // will be. Two things follow, and both are the point. Its header says where
  // it was collected FROM and WHEN (`observed` below) rather than what it was
  // rendered from, which is a claim only the tool's own output can make. And it
  // does NOT join the row->preview index (`artifactIndex` in app.ts skips it):
  // a row already routes to exactly one document, and an observed copy of the
  // same file would make which one it opens depend on emission order. It is
  // reached from the test record's evidence instead — the reader who wants it
  // is the one reading a verdict, and that is the journey it exists for.
  nature?: "artifact" | "source" | "observed";
  // Required by `nature: "observed"` and meaningless without it: which host it
  // was read from and at what moment. A record whose evidence cannot say when
  // it was taken is a record that cannot be re-checked.
  // WHERE and WHEN a host was found holding these bytes. `host` is absent for a
  // document that belongs to no host — a cloud account's state, a plan — where
  // naming a machine would be a claim about provenance nobody made.
  observed?: { host?: string; at: string };
  lines: ArtifactLine[];
};

export type SheetGroup = {
  // Identity, referenced by each sheet's `group`. Same split as everywhere
  // else: this never moves, `label` is what a reader sees. UNIQUE across the
  // whole tree, not merely among siblings: a sheet names its group by this and
  // nothing else, so two groups called "params" in two chapters would silently
  // become one place.
  name: string;
  label?: LangText;
  // Chapters inside this one. A flat list was enough while a document was a
  // handful of sheets; a document set — requirements, design, build, test — is
  // three or four levels deep, and a flat list can only render it as a strip.
  //
  // A group may hold sheets AND child groups: a chapter with an introduction
  // of its own is ordinary. Its own sheets come FIRST, before the child
  // chapters, which is the order a document is written in.
  groups?: SheetGroup[];
  // How this UNIT is tested — see testplan.ts. It hangs here, on the chapter
  // that holds sheets, because that is the level a unit-test document is
  // organised at — the outermost level: one method for a server, not one per
  // file it holds.
  test?: TestDeclaration;
};

export type Capabilities = {
  apply?: boolean;
};

// A collection of full snapshots, each a complete sheet set tagged with a
// version/date/tags. The viewer can switch the displayed version and diff any
// two. A plain ParameterSheetInput is accepted too (treated as a single
// version).
export type VersionedSheetInput = {
  metadata?: SheetMetadata;
  versions: SheetVersion[];
  // Same meaning as `ParameterSheetInput.capabilities`: a document-level
  // pass-through carried unchanged into the embedded payload.
  capabilities?: Capabilities;
};

export type SheetVersion = {
  id?: string;          // stable id (defaults to the version label)
  version: string;      // human label, e.g. "1.2"
  date?: string;        // ISO date/time the snapshot represents
  tags?: string[];      // free-form tags, e.g. ["release", "prod"]
  author?: string;
  note?: string;
  columns?: ColumnDefinition[];
  // Carried per version, like `columns`: a snapshot's grouping describes THAT
  // snapshot's sheets, and a regrouping between two revisions is a real change
  // the older document must not be redrawn with.
  groups?: SheetGroup[];
  // Whether this version's chapters are numbered — carried per version like
  // `groups`, since a snapshot's navigation describes THAT snapshot.
  numbering?: boolean;
  sheets: Sheet[];
  // Carried per version for the same reason `columns` and `groups` are: a
  // snapshot's artifacts are THAT snapshot's files, and a template that changed
  // between two revisions must not be redrawn under the older document.
  artifacts?: ArtifactPreview[];
};

export type SheetMetadata = {
  title?: string;
  project?: string;
  version?: string;
  generated_at?: string;
  changelog?: ChangeLogEntry[];
  extra?: Record<string, string>;
};

export type ChangeLogEntry = {
  version: string;
  date: string;
  author: string;
  description: string;
};

export type Sheet = {
  // Identity. Every reference to a sheet is this string: build.yml's `name`,
  // sheet.yml's `sheets:` key, a review target, a diff's sheet key, the CLI's
  // messages. It must not move, and it must not be a language.
  name: string;
  // Display text, when the identity is not what a reader should see. Falls back
  // to `name`, resolved per language by the viewer like every other LangText —
  // the same split `Category.label` makes, and for the same reason: a sheet can
  // be called "OS 設定" in Japanese and "OS baseline" in English while both
  // builds produce the SAME review targets, and a wording can be fixed without
  // invalidating a review already in progress.
  label?: LangText;
  // How this sheet is tested, when it belongs to no group and is therefore its
  // own unit — see testplan.ts. A sheet inside a group is tested as part of
  // that unit and this is not read for it.
  test?: TestDeclaration;
  // Which group this sheet is read under (ParameterSheetInput.groups). Absent
  // = ungrouped, which is every document that declares no groups at all and is
  // what keeps a flat sheet set flat.
  group?: string;
  // This sheet's components are several of the SAME kind of thing, so reading
  // them side by side answers a question — where do they differ?
  //
  // Declared, never inferred. Having several components does not mean they are
  // comparable: four AWS resource types, ten httpd modules and three rendered
  // artifacts of one product are all components, and none of them line up. A
  // count of shared rows can only guess at where the line is, and the person
  // who wrote the sheet already knows.
  // `true` opens stacked with a toggle to the side-by-side reading; `"always"`
  // opens side by side and offers no toggle, for a sheet that exists only to
  // compare — there is nothing to go back TO. Declared either way, for the
  // reason above: the sheet is written by someone who already knows.
  // This sheet's unset rows ARE its content — see the viewer's own comment on
  // SheetData. Written by `generate --keep-unset`, which is the same decision
  // said once: spare this sheet's unset rows from the cut, and show them.
  unset_is_content?: boolean;
  // This sheet's rows are the same rows from one version to the next, wherever a
  // version files them: a comparison joins them by KEY alone and reads the
  // result in the baseline's own organisation (diff.ts's realignByKey), instead
  // of by which category each version happens to file them under.
  //
  // Declared, never inferred: two models that file one setting in two places and
  // two models that have two settings of one name are indistinguishable from the
  // rows. A product dictionary is the case — it regroups its settings between
  // releases, and without this a regrouped setting reads as removed AND added.
  compare_by_key?: boolean;
  compare_components?: boolean | "always";
  // Which environment of one component answers which of another, where the
  // components do not share an environment name — see the project metadata's
  // own comment. Display only: the order the stacked lines take, and a legend
  // under the title saying so.
  compare_instances?: string[][];
  role?: string;
  // The review axis this sheet is organised along (environments, regions …),
  // ordered, as DECLARED by the build (never derived from which rows happen to
  // differ). Without it the viewer can only infer the axis from rows that carry
  // `instances`, so a category where every value is shared would silently lose
  // its environment columns — and with them the ability to say "production
  // should set this one".
  instances?: string[];
  file_path?: string;
  // Default source file for verify/apply, distinct from the display `file_path`
  // (e.g. file_path = deployed path, source_file = local template/vars file).
  // A value's `source.file` still overrides this; when neither is set, apply
  // falls back to `file_path` (backward compatible).
  source_file?: string;
  categories: Category[];
  // This sheet is a DOCUMENT, not a table: prose that belongs beside the
  // parameters — a migration policy, an acceptance procedure, the diagram the
  // rows are read against. `categories` is empty for one, and only for one.
  //
  // Already HTML, and already carrying its images as data URIs, because the
  // model is the point at which this tool stops depending on the files around
  // it (see cli.ts's `findBakedSecrets` comment). A path here would mean
  // `generate` had to read the filesystem and that a model was only as good as
  // the checkout it came from.
  document?: SheetDocument;
};

export type SheetDocument = {
  // How the markdown is READ. "prose" (the default) is a page somebody
  // wrote: rendered as
  // markdown, `html` carrying the render. "sheet" says this markdown IS a
  // parameter sheet — its tables are the sheet's tables and the viewer lays
  // them out as such, so a delivered document looks like the sheet it replaced
  // rather than like a markdown file about it.
  mode?: "prose" | "sheet";
  // The prose above the first heading of a markdown-backed sheet, DERIVED from
  // that markdown when the document is prepared for rendering (`liftMarkdownSheet`)
  // and never authored. It has no category to be a note of, and with one
  // renderer the model is what is drawn — so a paragraph somebody wrote under
  // the title needs a field or it is simply gone.
  lead?: string;
  html: string;
  // The markdown the html was rendered FROM, and the images it embeds, carried
  // only when the document is meant to be editable in the browser
  // (`--allow edit`). Rendering happens at build time; a viewer that has to
  // re-render an edit needs both the source and the images, because a data URI
  // inlined at build time is in the HTML and not in the markdown — re-rendering
  // without them would silently drop every picture.
  markdown?: string;
  images?: Record<string, string>;
  // The headings the outline lists — already filtered by the build's declared
  // depth, so the model states what the navigation IS rather than restating a
  // rule the viewer would apply again and could apply differently.
  headings?: DocumentHeading[];
  // This document draws at least one diagram — see RenderedDocument.mermaid.
  // Read by generate.ts to decide whether the page carries the renderer.
  mermaid?: true;
};

export type DocumentHeading = {
  level: number;
  text: string;
  // Baked into the HTML above; resolved with getElementById, like a category
  // anchor.
  id: string;
};

// Presence marks the node excluded from review scope; `reason` is mandatory
// (why it's excluded), `owner` optionally names who is responsible instead.
//
// `reason` is prose, so it is a LangText like every other prose field in the
// model — a Japanese team writes the reason in Japanese, and an English reader
// of the same sheet must not be shown it untranslated. `owner` is a team name
// ("DBA", "Platform"), which is an identifier rather than prose, so it stays a
// plain string.
// How a UNIT of the design is tested — the part of a unit-test document that
// nothing can derive from the model. Defined here because both a group and a
// sheet may carry one; the derivation that reads it is testplan.ts.
// One functional item, where the bare sentence is not enough.
//
// `id` exists because the join was the item's own PROSE, and a judge writing
// answers programmatically against a sentence someone may reword is a join that
// breaks silently on a typo. The sentence stays the label; the id is the join.
//
// `intrusive` says that ANSWERING this item disturbs the running system —
// stopping a service to prove it stops. Nothing here runs anything, so this is
// not a switch: it is a declaration the runner gates on and the record reads,
// so a reader can tell "nobody ran it" from "it needs a person's say-so and did
// not get one".
export type FunctionalItem = {
  id?: string;
  text: LangText;
  intrusive?: boolean;
  // Which sheet the bytes this item was answered from are filed under — the
  // chapter a reader of the verdict is standing in. Declared beside the item
  // because that is the one place that knows: an item is not a row, so nothing
  // else can say which part of the design it speaks for.
  sheet?: string;
  // …and how it is checked, where a command answers it. Declared here beside
  // the item because that is where the item is: `collect-plan` reads the
  // command from it, and `judge` reads the output the same way it reads a
  // row's — the per-host loop, the verdict, the evidence and the three ways a
  // host can fail to answer are the tool's, not a project's to write again.
  check?: {
    command: string;
    read: { whole: true; lower?: boolean } | { pattern: string; map?: Record<string, string> } | { member: true };
    // What the output has to say. A functional item has no row behind it, so
    // it carries its own expectation rather than taking one from a sheet.
    expect: string;
  };
};

// Rows a deployed file cannot settle, and the command that can — carried from
// the build spec so everything downstream of the build can read them. See
// channel.ts for why the axis is the channel and not whoever collects it.
export type ChannelSpec = {
  channel: "command";
  sheet: string;
  keys?: string[];
  key_prefix?: string;
  command: string;
  read: { whole: true; lower?: boolean } | { pattern: string; map?: Record<string, string> } | { member: true };
};

export type TestDeclaration = {
  // How this unit is tested at all, written once per unit.
  method?: LangText;
  // How this project raises its items, one entry per level, outermost first.
  // The WORDS are the project's — an organisation's test standard states them,
  // and quoting one organisation's sentences inside a general-purpose tool
  // would publish them to every other project it builds. What the tool adds is
  // the other half of the row: where that level actually is on the page, which
  // is a fact about the document it just wrote and not about anybody's
  // standard. Levels beyond the third are the project's to name and get no
  // location, since the tool renders three.
  taxonomy?: { level: LangText; raised: LangText }[];
  // Items with no row behind them: that a product starts, stops, restarts,
  // that its console opens. A parameter sheet cannot produce these — but they
  // are unit-test items like any other, so they enter the plan, the coverage
  // check and the counts beside the derived ones.
  functional?: (LangText | FunctionalItem)[];
  // …or the unit is not tested in this phase, and that is a decision, stated
  // where a reader looks for its items. A unit with neither fails the build.
  not_tested?: LangText;
  // WHICH document holds this unit's record — the NAME of a document sheet in
  // the same model, not a path: the sheet already states where its markdown
  // lives, and a second copy of that path is a second thing to keep in step.
  //
  // It exists so that writing the records is one command over every unit
  // rather than one invocation per unit that somebody has to remember. A unit
  // with items and no document is a chapter of the test that nobody will ever
  // read, and it used to be reported by nothing at all.
  document?: string;
};

// A row this project DESIGNED and reviews, that no channel here can verify.
//
// Distinct from `out_of_scope`, and the distinction is the point. Out of scope
// means the row is outside this review's remit — greyed out, not signed. This
// means the opposite: the row IS reviewed (a Vault reference is exactly the
// decision a reviewer signs), and what cannot happen is the CHECK. The
// product's API answers with a mask, so nothing can read the value back.
//
// Written where the workaround used to be `out_of_scope`, which said the row is
// not reviewed while its own reason said it is — one row contradicting itself.
//
// `functional` names the functional test that DOES cover it, by id, and a build
// whose unit has no such item fails: "covered by X" where nothing is X is worse
// than saying nothing, because it reads as covered. The record prints that
// item's own verdict beside the claim, so "covered by a test that did not run"
// cannot hide either.
export type CoveredBy = {
  reason: LangText;
  functional: string;
};

export type OutOfScope = {
  reason: LangText;
  owner?: string;
  // WHO decided this row is not reviewed here. Absent (the normal case) means
  // the PROJECT did, in its own sheet.yml — "we designed this and put it
  // outside this review's remit", which is what an out-of-scope table is for.
  //
  // `"product"` means nothing was decided at all: the tool derived it from the
  // dictionary alone (a field the product's admin UI shows without offering any
  // way to choose it — DictionaryParam.ui), for a row nobody set. Those rows do
  // exist on the parameter sheet, as ledger rows, but they carry no decision to
  // be in or out of anyone's remit — so a record that lists them beside the
  // project's own says two different things under one heading.
  //
  // Absent on every model built before this field, which is why absence is the
  // project case rather than the other way round.
  by?: "product";
};

// Where a parameter's value comes from. `overlay` = per-environment variable
// (has `instances`); `common` = a single shared value; `embedded` = a literal
// baked into the deployable source (template literal / hardcoded arg), never
// per-environment; `default` = the PRODUCT's own default, i.e. our authored
// sources set nothing at all.
//
// This is a WHO-DECIDED taxonomy, not an evidence-channel one, and `default`
// covers two evidence channels that both mean "not us": the documented
// default (no `source` at all — the row exists so the sheet can be the
// exhaustive ledger of the product's parameters), and a value OBSERVED in a
// generated artifact (`source.generated: true` — e.g. a Terraform plan's
// `change.after`, which reports a value the author wrote and one the provider
// defaulted identically; nothing in the project's own source states it, so
// the provider decided, which is `default` by the same rule). There is no
// separate origin for the second case: `SourceLocation.generated` already
// says "observed, not authored", and a fifth Origin value would only restate
// what that field says. What must NOT happen either way is what makes the two
// one value instead of two: **a `default` row never carries a location in a
// file we author** — no `source` at all, or a `source` whose `generated` is
// true, checked in validate.ts (findDefaultOriginErrors).
//
// `baseline` IS a fifth value, where the generated-artifact case above
// deliberately was not, and the difference is what earns it the slot: a
// generated-artifact `default` row has the SAME decider as every other
// `default` (the product) and differs from the documented case only in which
// evidence channel observed it — restating that in a second Origin would say
// nothing `source.generated` does not already say. `baseline` has a DIFFERENT
// decider (the distribution's packager, not the product) and a different
// meaning for the row: the value is not merely undeclared by us, it is not in
// effect ANYWHERE — no line of the deployed artifact holds it. See the
// ansible recipe's `baseline:` (rows: artifact only) and `ParameterBase.
// baseline` below. Like `default`, a `baseline` row never carries a `source`
// — nothing in our files holds it, checked in validate.ts
// (findBaselineOriginErrors) — but unlike `default` it has no evidence-channel
// exception: a baseline row's absence from our files is the whole fact, not
// one of two ways of expressing it.
//
// Optional in the model — when absent it is derived (see `effectiveOrigin` in
// prompt.ts): `instances` present -> "overlay", else "common". `embedded`,
// `default` and `baseline` must always be set explicitly; none of the three is
// ever inferred.
//
// Origin says where a value comes from, never whether it is in review scope:
// a `default` row is in scope like any other (that is the point of writing it
// down), until `out_of_scope` says otherwise.
export type Origin = "overlay" | "common" | "embedded" | "default" | "baseline";

export type Category = {
  // IDENTITY, not display text. It is what `sheet::category::param` is keyed by
  // (prompt.ts's source index, every ReviewTarget, every apply target, the
  // viewer's anchors), so it must not move: renaming a category re-points every
  // pending review at nothing.
  //
  // For almost every category this is also what a reader sees, because the name
  // is a language-independent constant either way — a literal the project wrote
  // in sheet.yml, or a product's own group ("Write-Ahead Log"). `label` exists
  // for the one case where it cannot be: a component, whose name a project
  // writes in both languages.
  name: string;
  // Display text, when it differs from the identity. Falls back to `name`.
  //
  // A LangText, and switched live by the viewer like `description`/`remarks` —
  // which is precisely what `name` must never be. Splitting them is what lets a
  // component be called "Keycloak DB" in Japanese and "Keycloak database" in
  // English while both builds produce the SAME review targets, and what lets
  // someone fix a wording without invalidating a review already in progress.
  label?: LangText;
  tag?: string;
  file_path?: string;
  source_file?: string;
  // A paragraph beside the table: what this section is, a caveat about it, a
  // decision somebody wants recorded next to the rows rather than in one of
  // them.
  //
  // `remarks` at the level of a section, and it follows `remarks`' rule rather
  // than `description`'s: the recipient's own annotation applies immediately,
  // while a statement about the PRODUCT (a description, a default) stays a
  // request, because it is not theirs to restate. That is why an edit to this
  // shows up on the sheet and an edit to a description does not.
  //
  // LangText for the same reason `remarks` is: a note written in Japanese must
  // not stand in for a translation nobody made.
  note?: LangText;
  // Mark a whole category (and its descendants) as not in review scope: greyed
  // out in the HTML, and skipped — not held — by verify/apply.
  out_of_scope?: OutOfScope;
  covered_by?: CoveredBy;
  params?: Parameter[];
  categories?: Category[];
};

// HOW a `default` is known — the strength of the evidence behind it, which the
// one value slot cannot carry and which every consumer that judges an unset row
// has to read.
//
// It exists because "default" turned out to mean several different things at
// once across the dictionaries already shipped, and the weakest of them was
// indistinguishable from the strongest on the sheet. Measured on one product's
// component registry: of 36 defaults a registry DECLARED, 6 were not what the
// product applies when the key is absent — a 17% error rate wearing the same
// appearance as a value read off a running system.
//
//   applied     the product itself reports, or was made to show, the value it
//               runs with when nothing sets the key
//   shipped      read from a file the distribution installs (`defaults_from`
//               names it) — what is in force for a policy that omits the key
//   declared    a registry in the product's own code states it, and that
//               registry is NOT shown to be what the read path consults
//   documented  the product's manual or prose states it
//
// Not a provenance (that is who to trust for WORDING, per language) and not a
// coverage (that is how much of the option space is listed).
// Re-exported from the dictionary provider, which owns it: the method is a fact
// about an instrument, and the instrument is the dictionary's.
export type { ReadingMethod } from "./providers/dictionary.js";
import type { ReadingMethod } from "./providers/dictionary.js";

// WHETHER A DEFAULT'S CLAIM NEEDS QUALIFYING on a sheet — the one definition,
// because the method enum is deliberately UNORDERED (see ReadingMethod) and a
// consumer that wants a ranking has to state its own. This is the sheet's: did
// anything OBSERVE the product, or read a file the package installs?
//
// `undefined` qualifies, and that direction is load-bearing: a dictionary that
// says nothing about how its defaults were read must not render as the
// strongest case, which is the shape of the failure this all came from.
// The methods that OBSERVED the thing they report: the product was run, an
// object was written and read back, the product was made to act, or the file
// the package installs was read. A default read this way needs no qualifying.
export type ObservedMethod = "effective" | "stored" | "behaviour" | "packaged";
const OBSERVED: ObservedMethod[] = ["effective", "stored", "behaviour", "packaged"];

// Every other method, plus the case nobody stated — which is a case of its own
// and NOT folded into `manual`: an unstamped dictionary and a manual-sourced
// one must stay distinguishable, or the report that names the unstamped ones
// has nothing to key on, and the unstamped one reads as the stronger claim.
export type QualifyingMethod = Exclude<ReadingMethod, ObservedMethod> | "unstated";

// WHICH qualification a default's claim needs on a sheet, or undefined when it
// needs none — the one definition, because the method enum is deliberately
// UNORDERED (see ReadingMethod) and a consumer that wants a ranking has to
// state its own. This is the sheet's: did anything OBSERVE the product?
export function qualifyingMethod(method: ReadingMethod | undefined): QualifyingMethod | undefined {
  if (method === undefined) return "unstated";
  return OBSERVED.includes(method as ObservedMethod) ? undefined : (method as QualifyingMethod);
}

export type ParameterBase = {
  // IDENTITY. verify/apply resolve a row by it, every review target names it,
  // and it is what the configuration file actually calls this setting.
  key: string;
  // Set when this row IS a block rather than a setting inside one —
  // `<Directory "/var/www">`, a logrotate policy, an Infinispan cache.
  //
  // A container row exists because the block's identity is a decision somebody
  // made and reviewers need somewhere to say so; its `value` is the block's own
  // subject, verbatim. Two things follow from it being a container and not a
  // setting, and both are enforced elsewhere rather than described here:
  // `bind.ts` resolves it by this `name` and never by its key (an address
  // segment read as a key binds to nonsense — see tests/container-key-binding),
  // and apply HOLDS it, because rewriting the block's own identity re-keys
  // every row inside it and would poison the rest of the batch.
  container?: { name?: string; nameFromDocs?: boolean };
  // The blocks enclosing this row, innermost LAST — each with its cumulative
  // address and what kind of block it is.
  //
  // An ARRAY rather than one joined string, because every consumer needs the
  // parts and none can recover them by splitting: a logrotate pattern contains
  // the separator, and a promoted XML element renders two steps in one segment.
  // So the length is the row's indent depth, the last entry is the block
  // directly above it, and any entry is an ancestor to keep on screen when a
  // filter would otherwise leave a row hanging under nothing.
  //
  // `name` is here because a block with no argument gets no row of its own —
  // only a block whose opening carries one is a decision worth reviewing — and
  // its level would otherwise be an indent step with nothing to explain it. The
  // viewer draws those from this, which is also why they are not rows: nothing
  // is keyed by them, no dictionary owes them a description, and they carry no
  // review target or diff presence.
  // `subject` is the block's ARGUMENT (`"/var/www"`), carried here because a
  // row separated from its container row — which happens the moment a display
  // groups rows by anything other than the file — has no other way to say WHICH
  // block it came from: the viewer redraws the block line from this chain, and a
  // bare `Directory` above two different blocks names neither.
  container_path?: { path: string; name?: string; subject?: string }[];
  // This row's value is PRESENCE — see Entry.presence. Carried on the row so
  // the viewer can say what presence MEANS here (the dictionary's word, or a
  // neutral one) instead of showing the tool's spelling of it, and so verify
  // and apply read the row the same way whatever dictionaries are on disk.
  presence?: true;
  // The product own word for presence, filled by enrich from the bound
  // dictionary — see DictionaryParam.presence. Display only: what the row IS
  // was settled at extraction.
  presence_label?: LangText;
// Where this row's `default` was read, when a distribution's shipped file
  // supplied it rather than the product's documentation — see
  // DictionaryDoc.defaults_from. Display only.
  default_from?: string;
  // WHAT THE PRODUCT'S OWN SCREEN PUTS IN AN EMPTY FORM for this setting, which
  // is a different statement from `default` and must never be read as one: a
  // console prefills a field and the product can apply something else entirely
  // when the key is absent. Measured on Keycloak's session limiter — its form
  // offers 3, and a realm that leaves the key out has no limit at all — so the
  // two are not merely distinguishable in principle. Display only, and filled
  // by enrich from the bound dictionary (DictionaryParam.prefill), whose own
  // schema admits it from a console or registry reading and from nothing else.
  prefill?: string;
  // WHICH INSTRUMENT read this row's `default` — see ReadingMethod. Filled by
  // enrich from the reading the dictionary's own `sources.default` cites, and
  // read by the test plan, which cannot otherwise tell a value measured on a
  // running product from one a manual states.
  //
  // ABSENT means nobody stated it, and that is deliberately not `manual`: an
  // unstamped dictionary and a manual-sourced one must stay distinguishable, or
  // the report that names the unstamped ones has nothing to key on. Every
  // consumer reads absence through `qualifyingMethod`, never by
  // comparing to a value.
  default_method?: ReadingMethod;
  // One control of the product's own UI whose value is a TUPLE over several
  // rows — Keycloak's brute force setting is a four-way choice the API stores
  // as three fields, and no one of them carries the choice: `permanentLockout:
  // true` is two of the four modes.
  //
  // The rows STAY. Folding them into one would put a value ("Lockout
  // temporarily") in a row whose `source` points at a file that holds no such
  // string — breaking the one thing a source map asserts, which is where the
  // value lives — and would take three real API fields out of the exhaustive
  // ledger and out of the test plan, which answers each of them from the
  // product's own document. So this is DISPLAY ONLY, exactly as `sub_category`
  // is: the viewer reads the rows' values, finds the mode they spell, and puts
  // it above them as a heading. Review targets, apply targets and diff keys are
  // untouched.
  //
  // Carried on every row of the tuple (each names the whole set in `of`), so a
  // reader of any one of them can be shown the group, and so no row is a
  // special "owner" whose removal would silently take the heading with it.
  composite?: {
    // What the product's own UI calls the control.
    control: LangText;
    // The control's OWN help — the sentence the product prints beside it.
    //
    // It belongs to the control and to none of the fields: "specify what should
    // happen to the user account if a brute force attack is detected" is not a
    // statement about `bruteForceProtected` the API field, and an extraction
    // that copies it onto each of the three leaves the sheet saying the same
    // paragraph three times while the line a reviewer is actually judging says
    // nothing. Each row keeps its own field-level help where the product has
    // one; this is the control's.
    description?: LangText;
    // Every row the control writes, by key, in the order the product's own
    // source sets them — which is the order a reader compares them in.
    of: string[];
    // What each choice writes. A tuple the values do not match is NOT resolved
    // to the nearest one: a realm somebody set through the API can hold a
    // combination the console cannot produce, and calling that "Lockout
    // temporarily" would be the sheet inventing a screen that does not exist.
    modes: { label: LangText; values: Record<string, string> }[];
  };
  // The grouping a file heading displaced (`layout: file+categories`): the
  // dictionary's own group path for this row, carried so the viewer can
  // sub-head a long flat file by it. DISPLAY ONLY — the row's identity stays
  // `sheet :: category :: key` with the file as the category, so switching the
  // layout moves no review target, no apply target and no diff key.
  sub_category?: string[];
  // The file this row is a line of, carried only on a sheet whose headings are
  // NOT files — there the heading already answers it. It marks a heading that
  // holds rows from more than one file, so a reader does not take two files'
  // settings for one file's — and testplan.ts's rowsOf reads it too, ahead of
  // the category/sheet path, for the same reason: a category mixing an
  // API-only row with a file-backed one has no single path to fall back to,
  // and this is the row's own stated one. Always the DEPLOYED file, never the
  // row's source: a value defined in a vars file and interpolated into a
  // template is a line of the template.
  deployed_file?: string;
  // What the PRODUCT calls it where a human meets it — a Keycloak admin-console
  // label. Display only, filled by enrich from the bound dictionary, and never
  // a substitute for the key: a reviewer needs both, one to recognise the
  // setting and one to find it in the file.
  label?: LangText;
  description?: LangText;
  default?: string;
  // WHAT DECIDES this row's default, when no single value is it: the product
  // makes the answer depend on another of its settings — Keycloak logs to the
  // console or not according to `log`, and its tracing sub-switches cannot even
  // be set while `tracing-enabled` is false. Filled by enrich from the bound
  // dictionary's `default_by`, and carried as a COMPOSED LangText rather than
  // the dictionary's structure, so the viewer and the markdown projection print
  // one string neither of them had to build — two renderers composing the same
  // sentence are two renderers that will disagree about it.
  //
  // Shown in place of `default`, never beside it: `default` stays the value
  // apply and diff compare against, and prose there would make every such row
  // read as changed. A row carrying this has no `default` at all, which is the
  // dictionary's own rule (`default_by` carries none).
  default_by?: LangText;
  // THE SIBLING THIS ROW DEPENDS ON, as one sentence: the product offers this
  // setting only while another of its settings holds a particular value —
  // filled by enrich from the bound dictionary's `applies_when` and composed
  // there, for the same reason `default_by` above is.
  //
  // Beside everything else rather than in place of it, which is the whole
  // difference from `default_by`: such a row has a value, a default and a
  // description, each correct in itself, and the condition is the one thing a
  // reviewer cannot read off any of them. A value that is set and in force only
  // under a condition nothing states is the failure this field exists to stop.
  applies_when?: LangText;
  // The values this setting may take, with the product's own name for each —
  // see ParamOption. Filled by enrich from the bound dictionary, and a
  // FIRST-CLASS field rather than an `extra` entry precisely because the label
  // is LangText: `extra` is a Record<string, string> baked at generate time,
  // so a label routed through it could never follow the viewer's language
  // toggle the way description and remarks do.
  options?: ParamOption[];
  // This value is a credential. Set by whoever knows: a product that declares
  // it (a Keycloak component's ProviderConfigProperty says `secret`), or the
  // project, for the far more common case where the product says nothing —
  // measured, Keycloak's SERVER option registry has no such notion at all, so
  // `https-key-store-password` is indistinguishable from `http-port` to it.
  //
  // NOT a display flag. The viewer does not mask it, deliberately: the value
  // is in the generated HTML either way, and hiding it on screen would sell a
  // safety the file does not have. What it drives is a check at generate time
  // — see `findBakedSecrets` (secrets.ts) — that a sheet about to be handed
  // around does not carry a literal where it should carry a reference.
  secret?: boolean;
  // What the vendor's SHIPPED file gives this key — not `default` (what the
  // PRODUCT documents) and genuinely not the same value: measured, a
  // dictionary built from httpd's own branch documentation says `ServerRoot`
  // defaults to `/usr/local/apache`, while the RHEL package compiles in
  // `/etc/httpd`. `default` answers "what does the product say"; `baseline`
  // answers "what did THIS DISTRIBUTION actually ship" — see the ansible
  // recipe's `baseline:` (rows: artifact only, module doc) for how this gets
  // filled in, and `Origin`'s comment for the `"baseline"` origin value a row
  // gets when the vendor shipped the key and this deliverable does not have it
  // at all (as opposed to a row we DO have, where `baseline` sits beside a
  // real `value` for comparison).
  baseline?: string;
  // WHY this row exists in some environments and not others — the `{% if %}`
  // test around the line it is, named. Display only: `instances` already says
  // WHERE, and this is the question a reviewer actually has next ("prod only —
  // because of what?"). The recipe computed it to decide the instances and then
  // dropped it; the preview panel showed it on the struck-through line while
  // the table beside it said nothing.
  //
  // Absent unless the presence really does vary: a condition that holds
  // everywhere makes no difference to the row and naming it would be noise.
  // Absent too when the condition is one the evaluator does not read — a claim
  // about a test nobody evaluated is not a claim worth printing.
  present_when?: { variable: string; negated?: boolean }[];
  // An environment missing from `instances` does not HAVE this row — the line
  // is not in that environment's file at all — as opposed to leaving it unset.
  // Two different facts, and the viewer said the second about the first: the
  // cell for a block a conditional keeps out of dev read "uses default", about
  // a line dev's file does not contain.
  //
  // Carried rather than inferred from `present_when`: that names the test and
  // is absent whenever the evaluator could not read it, or (on a block) when
  // the rows inside disagreed — while the absence itself is just as real. The
  // recipe knows this at emit time, which is the only place that does.
  absent_where_unlisted?: true;

  remarks?: LangText;
  // Mark a single parameter as not in review scope (same effect as the category
  // flag, at parameter granularity).
  out_of_scope?: OutOfScope;
  covered_by?: CoveredBy;
  origin?: Origin;
  extra?: Record<string, string>;
  // Extra definition sites related to this parameter, beyond its primary
  // `source` (or per-instance `source` on Pattern B). Two kinds, distinguished
  // by `SourceLocation.ref`:
  //   - no `ref`: the SAME value, defined again elsewhere and kept in sync on
  //     a value change (e.g. an Ansible variable defined in defaults/main.yml
  //     and overridden in several group_vars files) — apply edits the primary
  //     `source` and each of these; verify checks them all for equality.
  //     Valid only on a SimpleParameter: "the same value" is undefined
  //     without a single `value` to compare against (schema-enforced — see
  //     input.schema.json's `parameter` def).
  //   - `ref` set: the site holds a *reference expression* to this
  //     parameter's value, not the value itself (e.g. `$(env:SSO_HOST)` in a
  //     static config file) — verify checks it by containment instead of
  //     equality, and apply never writes it.
  // Use `additional_sources` (no `ref`) — not `instances` — when the value is
  // identical but defined in more than one place; `instances` is for
  // genuinely different per-environment values.
  additional_sources?: SourceLocation[];
};

export type SimpleParameter = ParameterBase & {
  value: string;
  instances?: never;
  // Where this value lives in the real configuration source, so the AI prompt
  // can target the edit precisely (source-map style).
  source?: SourceLocation;
};

export type InstanceParameter = ParameterBase & {
  value?: never;
  instances: Instance[];
};

export type Parameter = SimpleParameter | InstanceParameter;

export type Instance = {
  name: string;
  value: string;
  // Per-instance source location: instances of the same parameter usually live
  // in different files/hosts, so each carries its own pointer.
  source?: SourceLocation;
};

// One ELEMENT of the chain enclosing a value — the unit the file actually has,
// as opposed to the unit its serialized address happens to split into.
//
// The two are not the same and cannot be recovered from each other. An element
// promoted by its identity attribute renders as ONE address segment holding two
// steps (`local-cache[name=realms]`), while the same element contributes TWO
// entries to `categoryPath` (`local-cache`, then `realms`) — so a chain read
// back out of either string is a different shape depending on which string, and
// on which parser wrote it. Recording the element itself removes the question:
// `pathSeg` and the category contribution are both computed FROM this, in one
// walk, so they cannot disagree without the walk disagreeing with itself.
export type ContainerNode = {
  // What the file CALLS this kind of block — `Directory`, `local-cache`,
  // `[Service]`. The noun a dictionary would document.
  //
  // Optional because not every grammar has one. A logrotate block opens with
  // its patterns and nothing else, so there is nothing in the file to read.
  name?: string;
  // Set when `name` is what the FORMAT'S OWN DOCUMENTATION calls this kind of
  // block rather than a word the file contains — logrotate(8) says "log file
  // definition" for a block its syntax leaves unnamed.
  //
  // A parser may not simply invent one. The word must be the format's, and this
  // flag is what says so — which is also what makes the rule checkable: a name
  // absent from the file and NOT marked this way is a fabrication, and the
  // conformance suite fails on it. (The first attempt was a coined "logfiles",
  // the only piece of vocabulary in any parser that existed purely to be shown
  // to a human — everything else a parser knows, a directive list, which
  // containers are addressed positionally, which attributes identify an
  // element, is needed to PARSE.)
  //
  // The viewer marks such a name so it never reads as text from the file.
  nameFromDocs?: boolean;
  // The subject is ASSEMBLED by a template from variables, so no single place
  // in any file holds the result: the template writes `{{ dir }}/*.log` and the
  // deployed file will say `/var/log/app/*.log`, and neither contains the
  // other. The block still HAS a line — it is right there in the template — so
  // this is not the same as having none, and conflating the two cost the block
  // its way into the preview as well as its source map.
  subjectAssembled?: boolean;
  // The identity written in the block's own opening, VERBATIM — the text a
  // container row shows as its value and a reviewer judges.
  //
  // Two rules keep this honest, and they are different rules. `name` is format
  // VOCABULARY: what kind of node this is, in the grammar's own terms, which a
  // parser may state even where the file writes no such word (logrotate opens a
  // block with nothing but its patterns). `subject` is FILE TEXT: a parser may
  // never fabricate or tidy it. Stripping quotes and re-joining HCL's labels
  // with single spaces produced `aws_lb this`, a string appearing nowhere in
  // any file, while httpd had been recording its label with the quotes on all
  // along — one design, two spellings, caught only by counting.
  //
  // Always accompanied by `subjectRange`, which is what makes the rule
  // checkable rather than merely stated.
  subject?: string;
  // Where `subject` is written, as absolute offsets — the container row's own
  // definition site, and the range an edit to it would rewrite.
  //
  // Present exactly when `subject` is, so `content.slice(...) === subject` is
  // an assertion the conformance suite can run rather than a promise in a
  // comment.
  subjectRange?: [number, number];
  // Which attribute the subject came from, so the attribute's own row can be
  // suppressed — it would otherwise state the same fact twice.
  subjectField?: string;
  // Position among same-named siblings, where no identity attribute could be
  // promoted. Mutually exclusive with `subject`.
  index?: number;
  // This element's contribution to `source.path`, brackets included.
  pathSeg: string;
  // This element's contribution to `categoryPath` — the LEGACY display
  // flattening, carried verbatim so headings built before any of this stay
  // exactly what they were. Per-element and not derivable from the fields
  // above, because parsers flatten differently and always have: XML splits a
  // promoted element into two names (`local-cache`, `realms`) while httpd folds
  // the label into one (`Directory "/var/www"`). A container ROW ignores this
  // and uses `name`/`subject`, which is the same shape everywhere — this exists
  // only so the old spelling cannot drift while both are on screen.
  headings: string[];
  // Which file the opening is IN. Set by whoever knows — a template-driven row
  // is sourced at the VARIABLE that fills it, in another file entirely, while
  // the block's own opening is a line of the template; taking the row's file
  // would point a block at a variable definition that does not contain it.
  file?: string;
  // The opening tag/header's line — a container row's own definition site.
  //
  // Optional because a container is not always written down: a systemd file may
  // set keys before any `[Section]` header, and the section they belong to is
  // then an assumption the parser makes, not a line anybody typed. Pointing a
  // row's source map at a line chosen to fill this in would be a false claim
  // about the file, which is worse than having no line to offer.
  //
  // An absent line therefore means the file never writes this container at all,
  // and any row later made for it carries no source — which is a shape the
  // model already has (a documented default is exactly that) and which apply
  // already holds for every container operation regardless.
  //
  // A container with a `subject` always has one: the subject IS text in the
  // file, so something wrote it.
  line?: number;
};

// Source-map-style pointer to where a value lives in the real configuration.
// `file` + `line` give the precise spot; `anchor`/`path` let a consumer verify
// the spot and re-locate it if the line has drifted (the fallback path). When
// `file` is omitted, the nearest category/sheet `file_path` is used instead.
export type SourceLocation = {
  file?: string;
  line?: number;
  column?: number;
  end_line?: number;
  anchor?: string;
  path?: string;
  // Adapter hints produced by the jinja2 parser — informational only, not used
  // by verify/apply. `templateVar` is the variable behind a `{{ … }}` value (a
  // conversion script resolves it in the variable file); `conditional` flags a
  // line inside a `{% if %}`/`{% for %}` block (its rendered position may shift).
  // The base format this location must be READ with, when the file name cannot
  // say it. Extraction is told the format by the spec; verify/apply resolve
  // their parser from the file, so a force-only format like `space` — never
  // detected, by design — would be written by one parser and read by another.
  // Set only where a format was DECLARED; detection covers everything else.
  baseFormat?: string;
  templateVar?: string;
  conditional?: boolean;
  // True when this source location was produced by a code-generation step
  // (rather than authored/extracted from the real config) — informational only.
  generated?: boolean;
  // This site holds a *reference* to this parameter's value, not the value
  // itself — the literal reference expression (e.g. `$(env:SSO_HOST)`)
  // expected to appear in the site's own value. verify checks it by
  // containment, not equality; apply never treats it as a write target (see
  // `additional_sources` on `ParameterBase`). Meaningful only on an
  // `additional_sources` entry, never on a parameter's primary `source`.
  ref?: string;
  // The text at this site whose PRESENCE is the row's value.
  //
  // A firewall's permitted services are a list, and `- ssh` is how the file
  // writes "ssh is permitted". The row is about membership: its value is
  // presence (`true`, the spelling a bare flag already gets — see
  // line-config.ts), and the site holds the member's own text instead.
  //
  // So this is a third relation between a row and its site, beside `ref` and
  // `substituted`: verify confirms the MEMBER at the location rather than the
  // row's value, and apply holds — removing a member is a structural change to
  // a list, not a scalar edit, and writing `true` over `ssh` would corrupt the
  // file. Without it a value-keyed row could only hold the same string as its
  // own key, which states one fact in two slots and leaves the value column
  // saying nothing.
  member?: string;
  // This row's value is the ARTIFACT's line, composed by substituting the
  // value at this site into a template's text — `CustomLog "{{ x }}" proxied`
  // becomes `CustomLog "/var/log/httpd/access_log" proxied`, of which this site
  // holds only the path. See the ansible recipe's `rows: artifact`.
  //
  // The relation is therefore containment in the OTHER direction from `ref`:
  // there the site holds a reference to the value, here the site holds a PART
  // of it. verify checks that what the site says still appears in the row;
  // apply holds, because writing back means deciding which part of the line the
  // reviewer meant to change, and getting that wrong edits a template.
  substituted?: boolean;
};

export type ColumnDefinition = {
  field: string;
  header: string;
  // The same heading as a LangText, when the declaration had one. `header` is
  // the English string every existing consumer reads; this is what lets the
  // viewer print the heading in the reader's own language — an under_key
  // sub-line is unreadable without it, since the value alone ("Env var" vs the
  // row's own key) is two identifiers with no way to tell which is which.
  header_lang?: LangText;
  width?: string;
  align?: "left" | "center" | "right";
  className?: string;
  render?: "text" | "status";
  // Where the column is placed. "trailing" (default) adds a column at the right.
  // "under_key" renders the field as a muted second line inside the key cell
  // (for a provenance identity tied to the key, e.g. a backing variable name) —
  // it is not a separate column, so it costs no width and follows the key's
  // freeze behaviour.
  place?: "trailing" | "under_key";
};

// ============================================================
// review.json schema v2.0
// ============================================================

export type ReviewDocument = {
  schema_version: "2.0";
  created_at: string;
  reviews: ReviewItem[];
};

export type ReviewItem = {
  id: string;
  target: ReviewTarget;
  changes?: ReviewChange[];
  comment?: string;
  status: "pending" | "applied" | "rejected";
  // Who made this entry and when. Only meaningful for edits made in the
  // generated HTML (`status: "applied"`), where the list of items IS the
  // history: an edit never rewrites an earlier one, it appends. Both are
  // self-declared by whoever had the file open -- there is no identity in a
  // standalone HTML -- so they are a record of intent, not an audit trail.
  at?: string;          // ISO 8601, from the editor's own clock
  by?: string;          // free text; empty when nobody typed a name
  // This edit BRINGS A ROW INTO EXISTENCE: `target.param` names a key the
  // generated document does not have. Declared rather than inferred from "the
  // target does not resolve" — that reading would silently resurrect a row a
  // later regeneration deliberately removed.
  creates?: boolean;
  // This entry marks the row as no longer set (`true`) or puts it back
  // (`false`). BOTH directions are recorded — deleting a row and restoring it
  // months later are two decisions, and the second does not erase the first.
  // The newest entry that states either one decides. The row is never removed
  // from the sheet: it is struck through, because a parameter that silently
  // disappears is the failure this whole tool exists to prevent.
  deletes?: boolean;
  // Files this edit brings with it: a path, as the markdown refers to it,
  // against the image as a data URI. Only a document edit has them, and only
  // when somebody pasted a picture into it.
  //
  // Carried BESIDE the markdown rather than written into it as a `data:` URI.
  // Both work, and both travel — but a base64 blob in the middle of a
  // paragraph makes the source unreadable in the editor and in the file it
  // goes back to, and the markdown is exactly what a person is there to read.
  // It also matches what the document already does: images are files beside
  // the .md, referenced by path.
  assets?: Record<string, string>;
};

export type ReviewTarget = {
  sheet: string;
  category?: string;
  param?: string;
  instance?: string;
  field?: string;
};

export type ReviewChange = {
  field: string;
  current?: string;
  suggested: string;
  // Which language this text was written in, for prose fields (`remarks`)
  // edited in the generated HTML. Shown in the other language the edit does not
  // apply, so a note written in one language never stands in for a translation
  // that was never made. Absent on value changes, which have no language.
  lang?: "ja" | "en";
};

// ============================================================
// Generation options
// ============================================================

export type GenerateOptions = {
  title?: string;
  review?: boolean;
  lang?: "ja" | "en";
  // When true, the embedded app runs in server mode: it talks to a local
  // `review-sheet serve` backend (POST /api/apply, /api/verify) to apply
  // reviewed changes directly to local files instead of exporting review.json.
  server?: boolean;
  // Carry the markdown renderer whatever this document holds. For a VIEWER
  // written beside a markdown set: the pages it will be given are markdown and
  // none of them is in the file, so the usual "does this document need it" test
  // answers no and the prose of every dropped page would arrive unrendered.
  markdownRuntime?: boolean;
  // Offer the AI prompt (the change requests, ready to hand to an assistant).
  // Separate from the mode because it is a judgement about the AUDIENCE:
  // whoever maintains a sheet may have no use for it, or no wish to be
  // offered one. Defaults to true, which is how it behaved before it could be
  // turned off.
  prompt?: boolean;
  // Show WHERE each value is written — the file a row came from, the template a
  // sheet was rendered from, the file a preview is of.
  //
  // On by default, because a sheet that says "edit that file" is answering the
  // question a reviewer's finding turns into. Off for a reader who is judging
  // the SETTINGS and has no part in maintaining the repository: on a real sheet
  // 454 rows of 1536 carried a file name under the key, and a name that never
  // becomes an action is a column of noise.
  //
  // A display switch, not redaction: the source map stays in the file, because
  // apply and verify resolve every change through it. A document that must not
  // name the repository at all is a different question, and this is not it.
  sources?: boolean;
};
