// What a collected file says, against what the sheet says it should.
//
// REACHING a host stays outside this tool, and that is not what this is. By the
// time anything here runs, a project has already stood on the host, decided
// what may travel, and handed over bytes. Comparing those bytes with the sheet
// is the same comparison `verify` and `apply` already make — the parsers, the
// structural addresses, the meaning of a row's `kind` are all this tool's, and
// a project re-implementing them re-implements them differently.
//
// WHAT THIS ANSWERS is every item the file alone can answer:
//
//   value             the file must carry that value at that address
//   absent            no line of the file may carry it
//   container         the block must be there (every row under it is dead if
//                     it is not), and it has no value of its own
//   default-in-force  nothing in the file may set it, so the product's own
//                     default still applies
//
// WHAT IT DOES NOT is everything that needs a second channel to be sure: a
// product that reports its own effective configuration and where each value
// came from, a binary whose compiled-in default differs from its manual, a
// file beside the configuration that injects options on the command line. Those
// are per-product, a project declares them, and it overrides this file-only
// verdict by handing its own answer back (`--answers`). Overriding is normal;
// doing it silently is not, so the count comes back with the results.

import { extractFile } from "./extract.js";
import type { Format } from "./extract.js";
import type { Collected } from "./channel.js";
import { registerKeycloakChannels, registerKeycloakRules } from "./channels/keycloak.js";
import { registerAwsRdsRouter, registerAwsRdsChannel } from "./channels/aws-rds.js";
import { registerChronyRules } from "./channels/chrony.js";
import { registerLogrotateRules } from "./channels/logrotate.js";
import { registerSystemdRules } from "./channels/systemd.js";
import { buildMismatch, buildMismatchReported, rpmVersions, packagesToQuery } from "./channels/rpm.js";
import { wordsFor } from "./channel-words.js";
import { proposedChanges } from "./channels/terraform.js";
import "./channels/reads.js"; // the product recipes (reads/addresses/defaults/versions) register on load
import { compiledInFor, injectedOptions, lineOfCompiledIn, includeSyntaxFor } from "./channels/httpd.js";
import { effectiveConfig, isProductDefault, lineOfEffective, SECRET_FIELDS, REDACTED, MASKED, LOGIN_MARKS_LIST } from "./channels/keycloak.js";
import type { TestItem, TestPlan } from "./testplan.js";
import { qualifyingMethod, type ReadingMethod, type QualifyingMethod, type LangText, type FunctionalRule } from "./types.js";
import { listChannels, listFunctionalChannels, listProbeRules, registerChannel, commandChannel, getDocumentRouter, listDocumentRouters, productVersionFor, type Channel } from "./channel.js";
import type { TestResult, TestResults } from "./testresults.js";

// One environment, as somebody collected it. The shape is a contract rather
// than a convention: it is what makes "who collects" and "who judges"
// separable, and a closed network that has only Ansible produces exactly this
// and carries the one file out.
export type Observation = {
  environment: string;
  collected_at?: string;
  hosts: Record<string, ObservedHost>;
  // DOCUMENTS THAT BELONG TO NO HOST. A `terraform plan` describes a cloud
  // account, not a machine: which workstation ran the command is provenance of
  // the FETCH and not of the values, and a reader checking `idle_timeout = 60`
  // does not care whose laptop it was.
  //
  // Before this, `documents` existed only under a host, so such a document had
  // to be filed under an invented one (`localhost`) — which then appeared in
  // the unit's "hosts checked" line and in every evidence label, naming a
  // machine that has nothing to do with what the record certifies. The host
  // was a map key the model demanded, not a fact anybody stated.
  //
  // No flag says so: where the document sits does. Everything downstream reads
  // the host as optional, so a verdict citing one of these carries no host and
  // its label is what was ASKED, with nothing in front of it.
  documents?: ObservedDocument[];
  // …and PROBES that belong to no host, for the same reason. `terraform plan`
  // run on a workstation or in CI answers "does the code still match the
  // account", which is a fact about the account: no server was asked, and
  // filing it under an invented one put a fictional machine in the record's
  // host line. Keyed by the functional item's id, exactly as a host's own
  // `probes` map is.
  //
  // Folded together with any host's probe for the same item rather than
  // replacing it — nothing is dropped, and a project that collects both gets
  // both read.
  probes?: Record<string, ProbeResult>;
  // What an importer's placeholders resolved to in THIS environment. Only the
  // project read the files the importer read, so only it can say.
  substitutions?: Record<string, string>;
};

export type ObservedHost = {
  // Deployed path -> the bytes, or null for a file the host does not have —
  // which is an answer, not an absence of one.
  files: Record<string, string | null>;
  // A configuration that NAMES other files is answerable only together with
  // them: "we do not set this, so the default applies" is a claim about all of
  // them. Which file named which, and what each holds.
  included_by?: Record<string, string[]>;
  included?: Record<string, string | null>;
  // A format a path's own name cannot state (`space` is nobody's extension).
  formats?: Record<string, Format>;
  // What the host was asked, and what it said. One entry per command — the
  // commands a CHANNEL asked for (`collect-plan` lists them), so the collector
  // does not carry a second copy of the same strings.
  commands?: Collected;
  // What a PROBE found. A functional item has no row behind it — "the service
  // comes back up", "the certificate is not about to expire" — so what answers
  // it is not a value at an address but whatever a probe produced, per host.
  //
  // Keyed by the item's id, which is the join a project already declares. The
  // shape is the COLLECTOR's to fill and its meaning is the judge's, exactly as
  // `commands` is: what ran, whether it ran at all, and what came back.
  probes?: Record<string, ProbeResult>;
  // A DOCUMENT the project fetched: a realm as a product's API describes it, a
  // resource as a cloud API returns it. Not a file on this host and not a
  // command's output — bytes that answer a whole sheet or component, addressed
  // by each row's own structural address exactly as a file is.
  //
  // The same machinery reads both, because the difference between them is where
  // the bytes came from and nothing else. A project that judged these itself
  // re-implemented the address resolution the tool already owns.
  documents?: ObservedDocument[];
};

export type ObservedDocument = {
  // What to call it, so a sheet can say which document answers its rows
  // (`documents:` in the build spec). A product that returns one document per
  // realm names them by realm; one that returns a single document needs no
  // name at all.
  name?: string;
  // …or which rows it answers directly, for a sheet whose rows carry their own
  // address and need no template.
  sheet?: string;
  component?: string;
  // How to read it. A realm comes back as JSON; nothing says another product's
  // will.
  format: Format;
  text: string;
  // What was asked, for the record's evidence — `GET /admin/realms/poc`.
  how?: string;
  // …or it could not be read at all, which is an answer about the product and
  // not a gap in the run.
  absent?: string;
};

// Where a row's value sits in one collected file, keyed by the structural
// address the sheet was built from — the same projection every other reader of
// an entry uses, so a row's own address resolves against it unchanged.
// A file, read: every value at its own address — and every BLOCK at its own.
//
// A container row is not a setting, it is the opening of a block: `<Directory
// "/var/www">`, a logrotate pattern. It has a line of its own (the opening), and
// an identity written in that opening — which the parsers all record
// (`ContainerNode.line` / `.subject`) and this used to throw away, keeping only
// the leaves. A judge could then say two things about such a row, both weaker
// than the file allows: that it EXISTS, and nothing about where.
type Parsed = Map<string, { value: string; line?: number; block?: BlockRecord }>;

// What a block's own opening says, for the row that IS the block.
type BlockRecord = {
  // The identity written in the opening, verbatim (`ContainerNode.subject`).
  subject?: string;
  // …assembled by a template from variables, so no file holds the result and a
  // comparison against the deployed text is between two spellings of one fact.
  assembled?: boolean;
};

// The same address, two spellings. A file quotes an identity when it has to —
// a URL as a client id — and a product that has no placeholder in it never
// does. Normalised on BOTH sides rather than one being taught the other's rule.
const unquoteIds = (path: string): string => path.replace(/\[([A-Za-z_][A-Za-z0-9_]*)="([^"]*)"\]/g, "[$1=$2]");

const parse = (text: string | null | undefined, path: string, format: Format | undefined, idFields?: string[]): Parsed | null => {
  if (text === undefined || text === null) return null;
  const out: Parsed = new Map();
  for (const e of extractFile(text, path, format, idFields === undefined ? undefined : { idFields })) {
    // THE BLOCKS THIS VALUE IS INSIDE, each at its own address. Every child
    // repeats the whole chain, so the first one to arrive wins — they carry the
    // same opening — and a block is recorded even where no leaf of it is, since
    // its own row asks about the opening and not about what is under it.
    let at = "";
    for (const c of e.containers ?? []) {
      at = at === "" ? c.pathSeg : `${at}.${c.pathSeg}`;
      const address = unquoteIds(at);
      if (out.has(address)) continue;
      out.set(address, {
        value: c.subject ?? "",
        ...(c.line === undefined ? {} : { line: c.line }),
        block: { ...(c.subject === undefined ? {} : { subject: c.subject }), ...(c.subjectAssembled === true ? { assembled: true } : {}) },
      });
    }
    // …and the value itself, which wins over a block of the same address: a
    // leaf is what the row asking at that address is about.
    out.set(unquoteIds(e.source?.path ?? e.key), { value: String(e.value), line: e.source?.line });
  }
  withPositionalAliases(out);
  return out;
};

// A LIST OF ONE HAS ONE ELEMENT, and both its addresses are that element.
//
// The extractor addresses a list's elements by an identifying field where every
// element has one (`parameter[name=max_connections]`) and by position where
// they do not (`route[0]`). Which of the two it picks is a property of the
// DOCUMENT, not of the list — so two documents describing the same thing can
// spell one element's address two ways, and a sheet built from the first cannot
// find the row in the second.
//
// Measured on a real pair: an optional block whose identifying field has no
// value yet in the document that PROPOSES a stack, and a value in the document
// read back from the built one. The sheet says `[0]`; the document says
// `[name=…]`; the value under both is the same value.
//
// So each element of a ONE-ELEMENT list is registered under its positional
// address as well. That is a fact, not a guess: a list with one element has one
// element, and position and identity cannot point at different things.
//
// NOT for longer lists. Matching `[0]` against the first of several identified
// elements assumes the two documents order them the same way, which this tool
// can assert about no format it reads — and a wrong answer there is silent,
// which is the one kind this module refuses to produce. Those stay unresolved,
// and the reason already says the shape differs.
//
// One extraction addresses a given list ONE way, so an alias never lands on a
// key the document already has — there is no precedence rule here because there
// is nothing to take precedence over.
function withPositionalAliases(out: Parsed): void {
  const ID_SEGMENT = /\[([A-Za-z_][A-Za-z0-9_]*)=([^\]]*)\]/g;
  // Which values each identified list holds, keyed by everything up to and
  // including its field name — so `a[x=1].b[y=2]` counts `a`'s x-values and
  // `a[x=1].b`'s y-values separately.
  const values = new Map<string, Set<string>>();
  for (const key of out.keys()) {
    ID_SEGMENT.lastIndex = 0;
    for (let m = ID_SEGMENT.exec(key); m !== null; m = ID_SEGMENT.exec(key)) {
      const at = `${key.slice(0, m.index)}\u0000${m[1]}`;
      const seen = values.get(at) ?? new Set<string>();
      seen.add(m[2]!);
      values.set(at, seen);
    }
  }
  for (const [key, entry] of [...out]) {
    ID_SEGMENT.lastIndex = 0;
    const alias = key.replace(ID_SEGMENT, (whole, field: string, value: string, index: number) =>
      values.get(`${key.slice(0, index)}\u0000${field}`)?.size === 1 ? "[0]" : whole
    );
    if (alias !== key) out.set(alias, entry);
  }
}

// A block is "there" when the file holds it, or holds anything under it: a
// parser that emits only leaves still proves the block by its children.
const holds = (file: Parsed, key: string): boolean =>
  file.get(key) !== undefined || [...file.keys()].some((k) => k.startsWith(`${key}.`));

// ONE ENVIRONMENT, SEVERAL COLLECTORS. What reaches a fleet of hosts and what
// reaches a cloud API are different programs run at different moments, and both
// answer for the same environment — so a run is handed several observation
// files that share an `environment`.
//
// They are MERGED by host. Keying a map on the environment instead (which is
// what this did) kept whichever came last and dropped the other entirely, in
// silence: every row the lost collector answered came back "not run", which
// reads exactly like a channel that cannot ask rather than a file that was
// thrown away.
//
// A host claimed by two of them is NOT merged field-wise — two collectors
// disagreeing about one host's files is not something this can resolve — so the
// first is kept and the conflict is reported by name.
export function mergeByEnvironment(observations: Observation[]): { merged: Observation[]; conflicts: string[] } {
  const byEnv = new Map<string, Observation>();
  const conflicts: string[] = [];
  for (const obs of observations) {
    const held = byEnv.get(obs.environment);
    if (held === undefined) {
      byEnv.set(obs.environment, { ...obs, hosts: { ...obs.hosts } });
      continue;
    }
    for (const [host, one] of Object.entries(obs.hosts)) {
      if (held.hosts[host] !== undefined) {
        conflicts.push(`${obs.environment}/${host}`);
        continue;
      }
      held.hosts[host] = one;
    }
    // What the importer's placeholders resolved to is a fact about the
    // ENVIRONMENT, not about one collector's hosts, so both files may carry it.
    if (obs.substitutions !== undefined) held.substitutions = { ...obs.substitutions, ...(held.substitutions ?? {}) };
  }
  return { merged: [...byEnv.values()], conflicts };
}

// ONE PROBE ON ONE HOST, as a collector recorded it.
export type ProbeResult = {
  // What was asked, for the record's evidence — `ss -lntp`, `GET /health/ready`.
  how?: string;
  // Whether it ran at all. A probe that did not is a THIRD answer, never a
  // failure: a host with no `chronyc` did not fail the time check, it could not
  // be asked. `why` says which, in the collector's own words.
  ran?: boolean;
  why?: string;
  // A verdict the collector itself could reach (an HTTP status is not a rule,
  // it is the answer). Where the judging needs a rule, the caller supplies one
  // and this is ignored.
  ok?: boolean | null;
  // What came back, carried into the record as the material the verdict was
  // read from.
  text?: string;
};

// What a rule makes of one host's probe. `null` is "this host cannot be asked",
// which is not a failure — see ProbeResult.ran.
export type HostVerdict = {
  ok: boolean | null;
  why?: string;
  // Which line of the probe's output it was read at, so a verdict points at the
  // words rather than at the whole of an output.
  line?: number;
};

// ONE FUNCTIONAL ITEM, ACROSS EVERY HOST — the loop, and nothing about any
// product or any project.
//
// Whoever judges a functional item has to: ask every host rather than the
// first, tell "did not run" from "ran and failed" from "cannot be asked here",
// take the WORST answer (a fleet is only as configured as its least configured
// node) and name the host that produced it, and carry the bytes it was read
// from. None of that is about what is being checked, and every project doing
// infrastructure tests writes it — so it is here, and only the RULE is
// supplied by the caller.
//
// The tool's own `check:` items go through this too, with a rule that compares
// the read value against the declared one. One implementation, so the two can
// never drift.
// What a rule is told about the run it is judging.
export type ProbeContext = {
  // WHICH host answered — absent for a probe that belongs to none (see
  // Observation.probes). A rule that names the host in its own words asks
  // whether it has one; most only read `probe`.
  host?: string;
  // Everything that host holds. An EMPTY one for a hostless probe rather than
  // undefined: a rule reaching for `ctx.held.commands` finds nothing there,
  // which is the truthful answer, where `undefined` would throw inside
  // somebody's plugin.
  held: ObservedHost;
  // How many hosts THIS observation carries. See ProbeRule in channel.ts for
  // why that is not the design's node count.
  observedHosts: number;
  // The same number under the name it used to have, which read like the
  // second thing. Kept so no rule breaks in silence — a renamed field is
  // `undefined`, and a rule comparing against `undefined` does not fail, it
  // answers wrongly.
  hosts?: number;
  lang?: "ja" | "en";
};

// Said once per process, not once per host: a fleet would otherwise print it
// once per node per item.
const warnedAbout = new Set<string>();

function probeContext(
  host: string | undefined,
  held: ObservedHost,
  observedHosts: number,
  lang: "ja" | "en" | undefined,
  rule: string | undefined
): ProbeContext {
  const ctx = {
    ...(host === undefined ? {} : { host }),
    held,
    observedHosts,
    ...(lang === undefined ? {} : { lang }),
  } as ProbeContext;
  // A GETTER, so the warning fires when a rule actually reads the old name and
  // not for every rule that never touches it.
  Object.defineProperty(ctx, "hosts", {
    enumerable: true,
    get() {
      const who = rule ?? "a probe rule";
      if (!warnedAbout.has(who)) {
        warnedAbout.add(who);
        console.warn(
          `Warning: ${who} reads ctx.hosts, which is now ctx.observedHosts. Same value — the number of hosts ` +
            `THIS observation carries — under a name that says so. It is not the node count the design expects; ` +
            `where a rule needs that, it is the project's own number. ctx.hosts will be removed.`
        );
      }
      return observedHosts;
    },
  });
  return ctx;
}

export function judgeProbes(
  item: { unit: string; id?: string; text: LangText | string; instance: string; intrusive?: boolean },
  hosts: Record<string, ObservedHost>,
  verdict: (probe: ProbeResult, ctx: ProbeContext) => HostVerdict,
  opts: {
    lang?: "ja" | "en";
    sheet?: string;
    at?: string;
    // The rule's own name, so the deprecation warning on `ctx.hosts` can say
    // WHICH plugin to change. A caller that has no name (the tool's own
    // `check:` path builds its rule inline) passes none.
    rule?: string;
    // Where the probe for this item lives on a host. The default is the
    // declared `probes` map; the `check:` path reads a command's output instead.
    read?: (held: ObservedHost, id: string, host: string) => ProbeResult | undefined;
    // …and the probe for this item that belongs to NO host (see
    // `Observation.probes`). Resolved by the caller, which holds the
    // observation; `read` answers for a host and has none to be given.
    hostless?: ProbeResult;
  } = {}
): {
  answer: NonNullable<TestResults["functional"]>[number];
  documents: NonNullable<TestResults["evidence"]>;
} {
  const t = JUDGE_WORDS[opts.lang ?? "ja"];
  const at = opts.at ?? new Date().toISOString();
  const id = item.id ?? "";
  const base = {
    unit: item.unit,
    ...(item.id === undefined ? {} : { id: item.id }),
    item: typeof item.text === "string" ? item.text : (item.text.ja ?? item.text.en ?? ""),
    instance: item.instance,
  };
  const read = opts.read ?? ((held: ObservedHost) => held.probes?.[id]);
  const documents: NonNullable<TestResults["evidence"]> = [];
  const entries = Object.entries(hosts);
  const seen: { host?: string; ran: boolean; ok?: boolean; why?: string; how?: string; line?: number }[] = [];
  // ONE fold, whether the probe came from a host or from none. A hostless probe
  // is simply one more reading to fold in — which is also what keeps a project
  // that happens to collect both from losing either.
  const consider = (probe: ProbeResult | undefined, host: string | undefined, held: ObservedHost): void => {
    const whose = host === undefined ? {} : { host };
    if (probe === undefined) {
      seen.push({ ...whose, ran: false, why: t.notProbed });
      return;
    }
    if (probe.ran !== true) {
      // An INTRUSIVE item nobody ran did not fall through a gap — answering it
      // disturbs the running system, and the runner is the one that decides.
      // The collector's own words win where it gave any.
      // An EMPTY `why` is not a reason. A collector that always writes the
      // field (which is what a templating language makes easy) would otherwise
      // put a blank where the record has to say which of the two happened.
      seen.push({ ...whose, ran: false, why: probe.why || (item.intrusive === true ? t.consentNeeded : t.notProbed) });
      return;
    }
    // The document's language reaches the rule here. Nowhere else does: a rule
    // is registered once, at load, and cannot be told then which document it
    // will end up in.
    const got = verdict(probe, probeContext(host, held, entries.length, opts.lang, opts.rule));
    if (got.ok === null) {
      seen.push({ ...whose, ran: false, why: got.why || t.notProbed });
      return;
    }
    seen.push({ ...whose, ran: true, ok: got.ok, why: got.why, how: probe.how, line: got.line });
    if (typeof probe.text === "string" && probe.text !== "") {
      documents.push({
        instance: item.instance,
        ...whose,
        at,
        sheet: opts.sheet ?? "",
        ...(probe.how === undefined ? {} : { command: probe.how }),
        text: probe.text,
      });
    }
  };
  for (const [host, held] of entries) consider(read(held, id, host), host, held);
  // An EMPTY `held` for the hostless one, never undefined: a rule reaching for
  // `ctx.held.commands` finds nothing there, which is the truthful answer,
  // where undefined would throw inside somebody's plugin.
  if (opts.hostless !== undefined) consider(opts.hostless, undefined, { files: {} });
  const ran = seen.filter((x) => x.ran);
  if (ran.length === 0) {
    return { answer: { ...base, status: "not_run", reason: seen[0]?.why ?? t.notCollected }, documents };
  }
  const failed = ran.filter((x) => x.ok !== true);
  const point = failed[0] ?? ran[0]!;
  return {
    answer: {
      ...base,
      status: failed.length === 0 ? "pass" : "fail",
      // THE HOST COUNT ONLY WHERE IT SAYS SOMETHING. "ss -lntp (2 hosts)"
      // tells a reader the verdict is the worst of two readings; "(1 host)" is
      // the same sentence with the information removed, repeated down every
      // row of a single-host project. Decided here rather than in each
      // language's wording, because "a note that carries nothing" is one rule
      // and not two translations of one.
      detail: ran.length > 1 ? t.acrossHosts(point.how ?? id, ran.length) : (point.how ?? id),
      // WHICH hosts failed, where any of them has a name. A hostless probe has
      // none, so its reason is the collector's words with no prefix rather than
      // ": " hanging off nothing.
      ...(failed.length === 0
        ? {}
        : {
            reason: ((named) => (named === "" ? (failed[0]!.why ?? "") : `${named}: ${failed[0]!.why ?? ""}`))(
              failed.map((x) => x.host).filter((h): h is string => h !== undefined).join(", ")
            ),
          }),
      evidence: {
        ...(point.host === undefined ? {} : { host: point.host }),
        ...(point.how === undefined ? {} : { command: point.how }),
        ...(point.line === undefined ? {} : { line: point.line }),
        // EVERY OTHER HOST THAT ANSWERED, so the record can reach all of them.
        //
        // The documents already carried every host's bytes; only the verdict's
        // own pointer was single, so a record said "(2 hosts)" beside a link to
        // one of them and the other set of bytes — collected, carried, sitting
        // in the delivery — had nothing pointing at it. `evidenceCell` has
        // rendered a list from this field all along; it was never given one.
        //
        // Every host that RAN, not only the failing ones, which is what the file
        // channel's own fold does (`foldByTarget`: the worst, and then the rest
        // of the group). The two fields answer different questions: `reason`
        // diagnoses, so it names who failed; this is the evidence, and on a
        // failure the passing hosts' bytes are exactly what a reader diffs the
        // failure against. A host that could not be asked is left out — nothing
        // was read from it, so there is nothing to reach.
        ...(() => {
          const rest = ran
            .filter((x) => x !== point)
            .map((x) => ({
              ...(x.host === undefined ? {} : { host: x.host }),
              ...(x.how === undefined ? {} : { command: x.how }),
              ...(x.line === undefined ? {} : { line: x.line }),
            }));
          return rest.length === 0 ? {} : { also: rest };
        })(),
      },
    },
    documents,
  };
}

// WHEN each environment was last looked at, and by which hosts — derived from
// the observations that were judged rather than restated by whoever ran them.
//
// A record whose "run on" column is written by the caller is a record that can
// disagree with the answers beside it, and it did: a project computing this
// from its own host map left out an environment that only a cloud collector
// had reached, so a record carrying 444 answers for it said it had been tested
// by nobody. What a project still knows and this does not — which program
// collected, against which model — it supplies, and that is merged on top.
export function runsFrom(observations: Observation[]): Record<string, { at?: string; hosts?: string[] }> {
  const out: Record<string, { at?: string; hosts?: string[] }> = {};
  for (const obs of mergeByEnvironment(observations).merged) {
    const hosts = Object.keys(obs.hosts);
    if (hosts.length === 0) continue;
    out[obs.environment] = { ...(obs.collected_at === undefined ? {} : { at: obs.collected_at }), hosts };
  }
  return out;
}

// The project's own statement about a row nothing here checks — see
// `answerTheRest`'s options. Built once per run because `carried` counts
// across the whole plan.
function notCheckedFor(
  plan: TestPlan,
  rules: { sheet?: string; keys?: string[]; carried?: boolean; reason: string }[],
  substitute: string | undefined,
  t: JudgeWords
): (item: TestItem) => string | undefined {
  const carriedBy = (item: TestItem): number => {
    if (substitute === undefined || item.file !== undefined || item.address !== undefined) return 0;
    // The declared pattern with its capture group replaced by this row's key:
    // `\$\(env:([A-Za-z_]\w*)\)` becomes `\$\(env:SSO_HOST\)`. The group is the
    // first UNESCAPED `(...)` — the pattern's own `\(` is a literal paren the
    // importer writes, not the name it captures.
    const wrapped = substitute.replace(/(?<!\\)\((?!\?)[^)]*\)/, item.target.key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const re = new RegExp(wrapped);
    return plan.items.filter(
      (x) =>
        x.target.instance === item.target.instance &&
        x.target.sheet === item.target.sheet &&
        typeof x.expected === "string" &&
        re.test(x.expected)
    ).length;
  };
  return (item) => {
    for (const rule of rules) {
      if (rule.sheet !== undefined && rule.sheet !== item.target.sheet) continue;
      if (rule.keys !== undefined && !rule.keys.includes(item.target.key)) continue;
      if (rule.carried === true) {
        const n = carriedBy(item);
        if (n === 0) continue;
        return `${rule.reason}${t.carriedBy(n)}`;
      }
      return rule.reason;
    }
    return undefined;
  };
}

export type JudgeOutcome = {
  results: TestResult[];
  evidence: NonNullable<TestResults["evidence"]>;
  // Items this could say nothing about — no `file` on them at all. Returned
  // rather than answered `not_run`: a project's own channels answer these, and
  // an answer invented here would be one they then have to fight.
  unanswered: TestItem[];
  // Files the sheet says are deployed that a host does not have. One line per
  // (environment, host, file) — every row of that file says the same thing, so
  // the rows say it once each and this says it once.
  missing: string[];
  // One host claimed by two observations of the same environment. See
  // `mergeByEnvironment`.
  conflicts: string[];
};

export type JudgeWords = {
  notCollected: string;
  notProbed: string;
  carriedBy: (n: number) => string;
  consentNeeded: string;
  noFile: (host: string, path: string) => string;
  noValueHere: string;
  noDefaultStated: string;
  noDefaultReported: (seen: string) => string;
  // One line per way a default can fall short of having been observed, plus
  // the case nobody stated — see types.ts's QualifyingMethod. Keyed off that
  // type so a method added to the enum fails to COMPILE here rather than
  // silently rendering no qualification at all, which is the direction that
  // goes wrong quietly.
  basisNote: Record<QualifyingMethod, string>;
  secretNoExpectation: string;
  absentPass: string;
  absentFail: (path: string) => string;
  containerPass: string;
  containerFail: (path: string) => string;
  containerIs: (subject: string) => string;
  containerIsNot: (subject: string) => string;
  setHere: (path: string) => string;
  setElsewhere: (path: string, by: string) => string;
  fromFile: string;
  noCommand: (host: string, command: string) => string;
  channelSilent: (host: string, how: string) => string;
  unreached: string;
  otherBuild: (what: string) => string;
  injected: (path: string, what: string) => string;
  builtDiffers: (value: string, how: string) => string;
  setBySource: (source: string, how: string) => string;
  docUnreadable: string;
  docProposes: (n: number, addresses: string) => string;
  noAddress: string;
  addressNotInDocument: (address: string) => string;
  fromDocument: string;
  notInDocument: (how: string) => string;
  emptyAndAbsent: string;
  // What was asked, and across how many hosts the answer was folded. Never
  // called with one: the caller drops the note instead, since at one host it
  // states nothing.
  acrossHosts: (how: string, hosts: number) => string;
  expected: (got: string, want: string) => string;
};

export const JUDGE_WORDS: Record<"ja" | "en", JudgeWords> = {
  ja: {
    notCollected: "この環境はまだ収集していない",
    notProbed: "この実行では確認していない",
    carriedBy: (n) => `。この値そのものは、これを含む ${n} 項目の判定に、環境ごとに解決した形で含まれている`,
    consentNeeded: "実行者が明示的に許可したときだけ実施する",
    noFile: (host, path) => `${host} に ${path} がない`,
    noValueHere: "この環境について、シートは値を述べていない",
    noDefaultStated: "誰も設定していないが、設定しない場合にどうなるかも辞書に記載がない（確認できるのは「設定されていない」ことだけ）",
    noDefaultReported: (seen) =>
      `設定しない場合にどうなるかが辞書に記載されていないため、製品が報告した ${seen} と突き合わせる相手がない（製品の報告には未設定の項目も含まれる）`,
    basisNote: {
      registry: "（設定されていないことは確認済み。ただし既定値そのものは製品内の宣言を読んだ値で、未設定時に実際に適用される値として検証したものではない）",
      source: "（設定されていないことは確認済み。ただし既定値そのものはソースを静的に読んだ値で、稼働中の製品で検証したものではない）",
      manual: "（設定されていないことは確認済み。ただし既定値そのものは製品のドキュメント記載に基づく値で、稼働中の製品で検証したものではない）",
      console: "（設定されていないことは確認済み。ただし既定値そのものは製品の画面が空のフォームに表示する値で、未設定時に適用される値ではない）",
      other: "（設定されていないことは確認済み。ただし既定値そのものの出どころは上記のいずれにも当てはまらない）",
      unstated: "（設定されていないことは確認済み。ただし既定値そのものをどう調べた値なのか、辞書に記載がない）",
    },
    secretNoExpectation: "値は秘密として印されているため、この記録は期待値を持たない",
    absentPass: "削除されていることを確認（配布物にあり、この案件では設定しない）",
    absentFail: (path) => `${path} にまだ存在する（配布物から削除したはずの設定）`,
    containerPass: "この設定ブロックがデプロイ済みファイルにあることを確認（ブロック自体に値は無い）",
    containerIs: (subject) => `この設定ブロックがデプロイ済みファイルにあり、開きが ${subject} であることを確認`,
    containerIsNot: (subject) => `この設定ブロックはあるが、開きは ${subject}`,
    containerFail: (path) => `${path} にこの設定ブロックが無い — 配下の設定はどれも効かない`,
    setHere: (path) => `${path} で設定している`,
    setElsewhere: (path, by) => `${path} が読み込む ${by} で設定している`,
    fromFile: "デプロイ済みファイル",
    noCommand: (host, command) => `${host} に ${command} が無い（この設定を適用しない環境）`,
    channelSilent: (host, how) => `${host} の ${how} はこの設定について何も報告していない`,
    unreached: "デプロイ済みファイルを持たず、これを答えるチャネルも宣言されていない",
    otherBuild: (what) => `このホストはシートが記述するビルドではない（${what}）ので、既定値のままとは言えない`,
    injected: (path, what) => `${path} がコマンドラインで設定を渡している（${what}）ため、ファイルだけでは既定値のままとは言えない`,
    builtDiffers: (value, how) => `このビルドの既定値は ${value}（${how}）で、シートが示す製品既定値と異なる`,
    setBySource: (source, how) => `${source} が設定している（${how} が報告）ので、製品の既定値のままではない`,
    docUnreadable: "取得した文書を読めない",
    docProposes: (n, addresses) =>
      `判定に使えない: この plan は ${n} 件の変更を提案している（after は Terraform が作ろうとしている値で、` +
      `いま存在する値ではない）— ${addresses}`,
    noAddress: "この行は文書内の住所を持たない（シートがどこから来たか記録していない）",
    addressNotInDocument: (address) =>
      `取得した文書はこの住所を持たない（${address}）— 値が無いのではなく、文書の形が違う`,
    fromDocument: "取得した文書",
    notInDocument: (how) => `${how} が返す文書にこの設定が無い`,
    emptyAndAbsent: "シートが空を述べ、文書もこの設定を保持していない",
    acrossHosts: (how, hosts) => `${how}（${hosts} ホスト）`,
    expected: (got, want) => `${got} — ${want} を期待`,
  },
  en: {
    notCollected: "this environment has not been collected",
    notProbed: "this run did not check it",
    carriedBy: (n) => `. Its value is judged inside the ${n} item(s) built from it, as each environment resolved it`,
    consentNeeded: "run only when the operator explicitly allows it",
    noFile: (host, path) => `${host} does not have ${path}`,
    noValueHere: "the sheet states no value for this environment",
    noDefaultStated: "nobody sets it, and no default is stated for it either — the only thing confirmable here is that it is unset",
    noDefaultReported: (seen) =>
      `no default is stated for it, so there is nothing to compare the ${seen} the product reports against (a product reports the fields nobody set, too)`,
    basisNote: {
      registry: " (confirmed unset; the default itself was read from a declaration inside the product, not verified as the value it applies when the key is absent)",
      source: " (confirmed unset; the default itself was read statically from the source, not verified on a running product)",
      manual: " (confirmed unset; the default itself is what the product's documentation states, not a value verified on a running product)",
      console: " (confirmed unset; the default itself is what the product's own screen puts in an empty form, which is not what it applies when the key is absent)",
      other: " (confirmed unset; how the default itself was established is none of the above)",
      unstated: " (confirmed unset; the dictionary does not say how the default itself was established)",
    },
    secretNoExpectation: "the value is marked secret, so the plan carries no expectation to check it against",
    absentPass: "confirmed gone (shipped by the distribution, not set by this project)",
    absentFail: (path) => `still present in ${path} (a setting this project removes)`,
    containerPass: "the block is in the deployed file (a block holds no value of its own)",
    containerIs: (subject) => `the block is in the deployed file, opening with ${subject}`,
    containerIsNot: (subject) => `the block is there, but it opens with ${subject}`,
    containerFail: (path) => `${path} does not hold this block — nothing under it applies`,
    setHere: (path) => `set in ${path}`,
    setElsewhere: (path, by) => `set in ${by}, which ${path} reads`,
    fromFile: "deployed file",
    noCommand: (host, command) => `${host} has no ${command} (an environment this setting does not apply to)`,
    channelSilent: (host, how) => `${how} on ${host} reports nothing about this setting`,
    unreached: "no deployed file, and no channel declared that answers it",
    otherBuild: (what) => `this host is not the build the sheet describes (${what}), so nothing here can say the default still applies`,
    injected: (path, what) => `${path} passes configuration on the command line (${what}), so the file alone cannot say the default is in force`,
    builtDiffers: (value, how) => `this build's own default is ${value} (${how}), which is not the product default the sheet states`,
    setBySource: (source, how) => `${source} sets it (${how} reports), so the product's default is not what applies`,
    docUnreadable: "the collected document could not be read",
    docProposes: (n, addresses) =>
      `not judgeable: this plan proposes ${n} change(s), so its "after" is what Terraform would make true rather ` +
      `than what the stack holds — ${addresses}`,
    noAddress: "this row carries no address inside a document",
    addressNotInDocument: (address) =>
      `the collected document has no such address (${address}) — not a value that is absent, a document of another shape`,
    fromDocument: "the collected document",
    notInDocument: (how) => `${how} returns a document without this setting`,
    emptyAndAbsent: "the sheet states emptiness and the document holds nothing here",
    acrossHosts: (how, hosts) => `${how} (${hosts} host(s))`,
    expected: (got, want) => `${got} — expected ${want}`,
  },
};

export function judgeFiles(
  plan: TestPlan,
  observations: Observation[],
  opts: {
    lang?: "ja" | "en";
    at?: string;
    documents?: DocumentTemplate[];
    idFields?: string[];
    // Which build each sheet describes, and the command whose output says which
    // one this host has.
    builds?: { sheet: string; product: string; version: string }[];
    rpmCommand?: string;
    defaultsCheckedBy?: { product: "httpd" | "keycloak"; file: string; command?: string; aside?: string }[];
    notChecked?: { sheet?: string; keys?: string[]; carried?: boolean; reason: string }[];
    substitute?: string;
  } = {}
): JudgeOutcome {
  // A `documents:` entry naming a router NOTHING registered used to be
  // indistinguishable from a router deliberately handing a row back: both left
  // `documentFor` with nothing, and every row of that sheet came out
  // unanswered. A record then says the sheet could not be answered, which is
  // the same sentence it would say if the sheet genuinely had no document —
  // and the actual cause, a misspelled name or a plugin file that never
  // loaded, appears nowhere. Named, with what IS registered beside it, because
  // the usual cause of one is the spelling of the other.
  const missingRouters = (opts.documents ?? []).filter(
    (d) => d.router !== undefined && getDocumentRouter(d.router) === undefined
  );
  if (missingRouters.length > 0) {
    const have = listDocumentRouters().map((r) => r.name);
    throw new Error(
      `documents: names ${missingRouters.length} router(s) nothing registered: ` +
        missingRouters.map((d) => `"${d.router}" (sheet "${d.sheet}")`).join(", ") +
        `. Registered: ${have.length === 0 ? "none" : have.map((n) => `"${n}"`).join(", ")}. ` +
        `A product router is registered by the plugin that owns it; a project's own is registered by a module ` +
        `under the probe-rule directory (--rules-dir, default ./.review-sheet/rules) calling ` +
        `registerDocumentRouter. Left unregistered, every row of that sheet would come back unanswered with ` +
        `nothing saying why.`
    );
  }
  const t = JUDGE_WORDS[opts.lang ?? "ja"];
  const { merged, conflicts } = mergeByEnvironment(observations);
  const byEnv = new Map(merged.map((o) => [o.environment, o]));
  // WHEN THE MACHINE WAS READ, which is the observation's own moment and not
  // this process's. A record answers "when was the deployed system checked",
  // and the bytes being judged were collected by something else, possibly days
  // earlier — stamping every verdict with the judge's wall clock dates the
  // paperwork to the day somebody re-ran a build.
  //
  // PER ENVIRONMENT, because this walk spans them and each was collected at its
  // own moment; the fallback (nothing said) is computed ONCE so two rows of one
  // run cannot disagree by milliseconds. The functional walk below already does
  // exactly this — it was fixed there and not here, so one record carried two
  // different answers to "when" depending on which half a reader read, and the
  // run's own heading (taken from `collected_at`) disagreed with every row
  // under it. Hence the per-row column appearing at all: `dayOf` prints a row's
  // date only when it differs from the run's.
  const judgedAt = opts.at ?? new Date().toISOString();
  const atOf = (instance: string): string => byEnv.get(instance)?.collected_at ?? judgedAt;
  const out: JudgeOutcome = { results: [], evidence: [], unanswered: [], missing: [], conflicts };
  // Parsed once per (environment, host, path): a file holds hundreds of rows,
  // and parsing it per row is the same work several hundred times over.
  const cache = new Map<string, Parsed | null>();
  // One parse per document, not per row: a realm is a few thousand entries and
  // several hundred rows address into it.
  const docCache = new Map<ObservedDocument, Map<string, Parsed | null>>();
  // Per document AND per identity field set: a router states the field the API
  // identifies a list by (`ParameterName`), which is the product's knowledge and
  // not every document's, so a second reading of the same bytes is a different
  // parse and must not answer from the first one's cache.
  const parsedDoc = (d: ObservedDocument, extraIds: string[] = []): Parsed | null => {
    const k = extraIds.join("\u0000");
    let per = docCache.get(d);
    if (per === undefined) {
      per = new Map<string, Parsed | null>();
      docCache.set(d, per);
    }
    if (!per.has(k)) {
      const ids = extraIds.length === 0 ? opts.idFields : [...(opts.idFields ?? []), ...extraIds];
      per.set(k, d.absent !== undefined ? null : parse(d.text, `document.${d.format}`, d.format, ids));
    }
    return per.get(k) ?? null;
  };
  // Whether a document is a Terraform plan describing what WOULD be true rather
  // than what is. Asked once per document — the text is parsed to answer it, and
  // a plan runs to megabytes. Reported as well as answered per row: a sheet
  // quietly going all-not_run looks exactly like a sheet nobody collected.
  const proposalCache = new Map<ObservedDocument, string[] | undefined>();
  const proposalsOf = (d: ObservedDocument): string[] | undefined => {
    if (!proposalCache.has(d)) {
      const moving = d.absent !== undefined ? undefined : proposedChanges(d.text);
      proposalCache.set(d, moving);
      if (moving !== undefined && moving.length > 0) {
        console.error(
          `judge: ${d.how ?? d.name ?? d.sheet ?? "a collected document"} is a plan proposing ${moving.length} ` +
            `change(s), so its "after" is what Terraform would make true rather than what the stack holds — ` +
            `every row it would answer is left unchecked (${moving.slice(0, 3).join(", ")}${moving.length > 3 ? ", …" : ""})`
        );
      }
    }
    return proposalCache.get(d);
  };
  const parsedOf = (env: string, host: string, path: string, text: string | null | undefined, fmt: Format | undefined): Parsed | null => {
    const k = `${env}\u0000${host}\u0000${path}`;
    if (!cache.has(k)) cache.set(k, parse(text, path, fmt));
    return cache.get(k) ?? null;
  };

  const channels = listChannels();
  // WHAT THIS PROCESS DOES NOT CHECK, asked FIRST. It is a statement about the
  // process, so it outranks every channel — including one that would otherwise
  // answer the row and be wrong about it: a row this project builds other
  // values from is not a field the product has, and a document asked for it
  // says "not there", which is true and misleading.
  const notChecked = notCheckedFor(plan, opts.notChecked ?? [], opts.substitute, t);
  for (const item of plan.items) {
    const at = atOf(item.target.instance);
    const stated = notChecked(item);
    if (stated !== undefined) {
      out.results.push({
        target: { sheet: item.target.sheet, path: item.target.path, key: item.target.key, instance: item.target.instance },
        status: "not_run",
        reason: stated,
      });
      continue;
    }
    // A CHANNEL first, where one claims the row: it is the stronger witness by
    // construction — a file says what was written, a channel says what the host
    // or the product is doing — and it is the only one that can answer a row no
    // file backs at all.
    const channel = channels.find((c) => c.covers(item));
    if (channel !== undefined) {
      const obs = byEnv.get(item.target.instance);
      // A channel covers it and the environment was never collected: that is
      // "nobody has been here yet", not "nothing can answer this". Falling
      // through said the second, which is a different fix for a reader.
      if (obs === undefined || Object.keys(obs.hosts).length === 0) {
        out.results.push({
          target: { sheet: item.target.sheet, path: item.target.path, key: item.target.key, instance: item.target.instance },
          status: "not_run",
          reason: t.notCollected,
        });
        continue;
      }
      const answered = answerByChannel(item, channel, obs, at, t);
      if (answered.length > 0) {
        out.results.push(...answered);
        continue;
      }
    }
    // A DOCUMENT the project fetched, where one covers this row. Read with the
    // same machinery a file is, because the difference between them is where
    // the bytes came from and nothing else.
    const obs0 = byEnv.get(item.target.instance);
    const doc = obs0 === undefined ? undefined : documentFor(obs0, item, opts.documents ?? [], obs0.substitutions ?? {}, plan.items, plan.unchecked ?? []);
    if (doc !== undefined) {
      // A row saying "the product's own default applies" is a claim about ONE
      // build here exactly as it is on the file path below, and the document
      // branch returned before ever asking. That is the half that mattered
      // most: a realm's and a client's untouched fields are precisely the rows
      // an upgrade moves, and they are answered from a document, never a file.
      // A build pin is answered by asking the host what it has installed, so a
      // document belonging to no host cannot be checked against one — there is
      // nothing to ask. Not a gap: such a document describes a cloud account or
      // a plan, which no `rpm -q` speaks for.
      const heldDoc = doc.host === undefined ? undefined : obs0?.hosts?.[doc.host];
      const wrongBuildDoc =
        defaultRow(item) && heldDoc !== undefined
          ? buildOf(heldDoc, item.target.sheet, opts.builds ?? [], opts.rpmCommand, opts.defaultsCheckedBy ?? [], opts.lang)
          : undefined;
      if (wrongBuildDoc !== undefined) {
        out.results.push({
          target: { sheet: item.target.sheet, path: item.target.path, key: item.target.key, instance: item.target.instance },
          at,
          evidence: { ...(doc.host === undefined ? {} : { host: doc.host }) },
          status: "not_run",
          reason: t.otherBuild(wrongBuildDoc),
        });
        continue;
      }
      out.results.push(
        ...answerByDocument(item, doc.doc, doc.host, doc.address, doc.expected, at, t, parsedDoc, proposalsOf, doc.idFields)
      );
      continue;
    }
    const path = item.file;
    if (path === undefined) {
      out.unanswered.push(item);
      continue;
    }
    const obs = byEnv.get(item.target.instance);
    const target = { sheet: item.target.sheet, path: item.target.path, key: item.target.key, instance: item.target.instance };
    if (obs === undefined || Object.keys(obs.hosts).length === 0) {
      // No `at`: nothing was run against this environment, and the record's
      // "run on" column would otherwise carry today's date for a row nobody
      // touched — a date is a claim, and this run has no standing to make it.
      out.results.push({ target, status: "not_run", reason: t.notCollected });
      continue;
    }
    // EVERY host that holds the file, not the first: a fleet is only as
    // configured as its least configured node, and a verdict read off one node
    // says nothing about the others.
    //
    // …but only the hosts a FILE COLLECTOR reached. One environment is answered
    // by several collectors (see `mergeByEnvironment`), and the one that reaches
    // a cloud API records a "host" that is an account and a region: it reads no
    // files and never will, so asking it for one produces "this host does not
    // have it" for every row of every file — a fleet-wide finding invented by
    // the shape of the run. A host that collected files and found none of them
    // there records each path as `null` and is judged exactly as before; only a
    // collector that read no files at all is skipped.
    //
    // Where NO host of the environment read any, the answer is the same one an
    // environment nobody collected gets: nothing has been here to look at a
    // file yet. Reporting it per host instead said that an ACCOUNT does not
    // have /etc/systemd/system/keycloak.service — a fleet-wide finding, and a
    // line in `missing`, invented by which collector happened to run.
    const readFiles = Object.entries(obs.hosts).filter(([, h]) => Object.keys(h.files).length > 0);
    if (readFiles.length === 0) {
      out.results.push({ target, status: "not_run", reason: t.notCollected });
      continue;
    }
    for (const [host, held] of readFiles) {
      const file = parsedOf(item.target.instance, host, path, held.files[path], held.formats?.[path]);
      const evidence = { host, file: path };
      if (file === null) {
        out.results.push({ target, at, evidence, status: "not_run", reason: t.noFile(host, path) });
        out.missing.push(`${item.target.instance}/${host} ${path}`);
        continue;
      }
      const key = item.target.key;
      if (item.kind === "absent") {
        const there = holds(file, key);
        out.results.push({ target, at, evidence, status: there ? "fail" : "pass", detail: there ? t.absentFail(path) : t.absentPass });
        continue;
      }
      if (item.container === true) {
        const block = file.get(key);
        if (!holds(file, key)) {
          out.results.push({ target, at, evidence, status: "fail", detail: t.containerFail(path) });
          continue;
        }
        // Where the opening is, so the verdict points at the block rather than
        // at the file. A parser that does not record it leaves this out rather
        // than borrowing a child's line: a row pointed at a line that is not
        // its own is a false claim about the file, and the first attempt at
        // this (the earliest child's line) pointed at an unrelated setting.
        const where = { ...evidence, ...(block?.line === undefined ? {} : { line: block.line }) };
        // A block's IDENTITY is what its opening says. Where the row states
        // one, it is a value and is compared; where it states none — a
        // `<LocationMatch>` the sheet lists by address alone — the old sentence
        // is the true one and is kept for exactly that case.
        const want = item.expected;
        if (want === undefined || want === "") {
          out.results.push({ target, at, evidence: where, status: "pass", detail: t.containerPass });
          continue;
        }
        const said = block?.block?.subject;
        // Assembled by a template from variables: no file holds the result, so
        // the deployed text and the row's value are two spellings of one fact
        // and only the ADDRESS can be compared — which `holds` just did.
        if (said === undefined || block?.block?.assembled === true) {
          out.results.push({ target, at, evidence: where, status: "pass", detail: t.containerPass });
          continue;
        }
        // Compared as the file wrote it, on both sides. A parser records the
        // opening VERBATIM — httpd keeps `"/var/www"` with its quotes, which is
        // what the sheet's own row carries too — and a judge that tidied either
        // side would be comparing a spelling neither file nor sheet holds.
        // (Measured across the parsers: subject and row value agree
        // character for character wherever both exist.)
        const same = String(want) === said;
        out.results.push({
          target, at, evidence: where,
          status: same ? "pass" : "fail",
          detail: same ? t.containerIs(said) : t.containerIsNot(said),
          ...(same || item.quiet === true ? {} : { actual: said }),
        });
        continue;
      }
      // The files this one NAMES are part of the claim: "nothing sets it" is
      // false if one of them does, and the verdict must point at the file that
      // answered rather than at the one it was asked about.
      const named = (held.included_by?.[path] ?? [])
        .map((p) => ({ path: p, entries: parsedOf(item.target.instance, host, p, held.included?.[p], held.formats?.[p]) }))
        .filter((x): x is { path: string; entries: Parsed } => x.entries !== null);
      const here = file.get(key);
      const elsewhere = named.find((x) => x.entries.get(key) !== undefined);

      if (defaultRow(item)) {
        // …but only if this host IS the build the sheet describes. A default is
        // a fact about one build, and reading another one's file answers the
        // row with a product the sheet never described — indistinguishable from
        // a correct answer.
        // …and whether anything OTHER than this file decides the value. A
        // binary whose compiled-in default differs from the manual the
        // dictionary was written from is a finding; a file beside the
        // configuration injecting options means the file alone cannot say.
        const also = (opts.defaultsCheckedBy ?? []).find((d) => d.file === path);
        if (also?.product === "httpd") {
          const injected = also.aside === undefined ? undefined : injectedOptions(held.files[also.aside]);
          if (injected !== undefined) {
            out.results.push({ target, at, evidence: { host, file: also.aside! }, status: "not_run", reason: t.injected(also.aside!, injected) });
            continue;
          }
          const built = also.command === undefined ? undefined : compiledInFor(held.commands?.[also.command], key);
          if (built !== undefined && item.expected !== undefined && built !== String(item.expected)) {
            out.results.push({
              target, at,
              evidence: { host, command: also.command!, ...(lineOfCompiledIn(held.commands?.[also.command!], key) === undefined ? {} : { line: lineOfCompiledIn(held.commands?.[also.command!], key)! }) },
              status: "fail",
              detail: t.builtDiffers(built, also.command!),
              ...(item.quiet === true ? {} : { actual: built }),
            });
            continue;
          }
        }
        const wrongBuild = buildOf(held, item.target.sheet, opts.builds ?? [], opts.rpmCommand, opts.defaultsCheckedBy ?? [], opts.lang);
        if (wrongBuild !== undefined) {
          out.results.push({
            target, at,
            evidence: opts.rpmCommand === undefined ? evidence : { host, command: opts.rpmCommand },
            status: "not_run",
            reason: t.otherBuild(wrongBuild),
          });
          continue;
        }
        // …and, LAST, what the product says about itself — only where our own
        // files have already come up empty. That is the whole case this channel
        // exists for: a launcher, a build option or an environment variable
        // sets values no file we read holds, and the product names the source
        // of every value it is using. A file that DOES set it is answered by
        // the line below, which points at the words rather than at a report.
        if (also?.product === "keycloak" && also.command !== undefined && here === undefined && elsewhere === undefined) {
          const reported = held.commands?.[also.command];
          const seen = effectiveConfig(reported).get(key);
          if (seen !== undefined && !isProductDefault(seen.source)) {
            const line = lineOfEffective(reported, key);
            out.results.push({
              target, at,
              evidence: { host, command: also.command, ...(line === undefined ? {} : { line }) },
              status: "fail",
              detail: t.setBySource(seen.source, also.command),
              ...(item.quiet === true ? {} : { actual: seen.value }),
            });
            continue;
          }
        }
        const setBy =
          here !== undefined ? { why: t.setHere(path), where: evidence, value: here.value, line: here.line } :
          elsewhere !== undefined
            ? {
                why: t.setElsewhere(path, elsewhere.path),
                where: { host, file: elsewhere.path },
                value: elsewhere.entries.get(key)!.value,
                line: elsewhere.entries.get(key)!.line,
              }
            : undefined;
        out.results.push(
          setBy === undefined
            ? unstatedDefault(item)
              ? { target, at, evidence, status: "not_run", reason: t.noDefaultStated }
              : { target, at, evidence, status: "pass", detail: t.fromFile + basisNoteFor(item, t) }
            : {
                target, at,
                evidence: { ...setBy.where, ...(setBy.line === undefined ? {} : { line: setBy.line }) },
                status: "fail",
                detail: setBy.why,
                ...(item.quiet === true ? {} : { actual: setBy.value }),
              }
        );
        continue;
      }
      if (item.expected === undefined) {
        // TWO REASONS, and they were one sentence. A row the sheet says nothing
        // about in this environment genuinely has no value here. A SECRET row
        // does — the sheet states `${vault.corp-ldap-bind}` — and what it does
        // not have is an expectation, because the plan refuses to carry one
        // (testplan.ts, `quiet`). Saying "the sheet states no value" of a row
        // whose value is right there in the sheet sends a reader to look for a
        // gap that is not there.
        out.results.push({
          target, at, evidence,
          status: "not_run",
          reason: item.quiet === true ? t.secretNoExpectation : t.noValueHere,
        });
        continue;
      }
      const seen = here ?? elsewhere?.entries.get(key);
      const from = here !== undefined ? { host, file: path, ...(here.line === undefined ? {} : { line: here.line }) }
        : elsewhere !== undefined
          ? { host, file: elsewhere.path, ...(elsewhere.entries.get(key)!.line === undefined ? {} : { line: elsewhere.entries.get(key)!.line }) }
          : evidence;
      if (seen === undefined) {
        out.results.push({ target, at, evidence, status: "fail", detail: t.noFile(host, `${path} (${key})`) });
        continue;
      }
      const ok = seen.value === String(item.expected);
      out.results.push({
        target, at, evidence: from,
        status: ok ? "pass" : "fail",
        detail: t.fromFile,
        ...(ok || item.quiet === true ? {} : { actual: seen.value }),
      });
    }
  }
  return out;
}

// Whether this host is running something OTHER than the build the sheet
// describes, said in one line. Undefined when it is the right build, when the
// sheet pins nothing, or when nobody asked — silence is not a claim.
function buildOf(
  held: ObservedHost,
  sheet: string,
  builds: { sheet: string; product: string; version: string }[],
  command: string | undefined,
  // The `defaults_checked_by` entries, so a product that reports its own
  // configuration can also be held to its pin — `rpm -q` answers for a package
  // and says nothing about a tarball, an image or a cloud API, which on one
  // real project was eight of fourteen pinned products (see ProductVersion).
  defaultsCheckedBy: { product: string; command?: string }[] = [],
  lang?: "ja" | "en"
): string | undefined {
  if (builds.length === 0) return undefined;
  const w = wordsFor(lang);
  const bad: string[] = [];
  if (command !== undefined) {
    const out = held.commands?.[command];
    if (typeof out === "string") bad.push(...buildMismatch(builds, sheet, rpmVersions(out), {}, w));
  }
  // What each product's own configuration command reported, keyed by the
  // product whose entry asked for it.
  const asked = new Map<string, string>();
  for (const d of defaultsCheckedBy) {
    const out = d.command === undefined ? undefined : held.commands?.[d.command];
    if (typeof out === "string") asked.set(d.product, out);
  }
  bad.push(...buildMismatchReported(builds, sheet, asked, productVersionFor, w).mismatch);
  return bad.length === 0 ? undefined : bad.join(", ");
}

// Which document answers this row, if any: the one filed under the same sheet
// and, where the sheet has components, the same component. A document naming no
// component answers the whole sheet.
function documentFor(
  obs: Observation,
  item: TestItem,
  templates: DocumentTemplate[],
  subs: Record<string, string>,
  // The plan's own items, for a router that answers this row from another one…
  allItems: TestItem[] = [],
  // …and the rows the plan states a value for without testing them, which a
  // reference must resolve through just the same. See DocumentRouter.
  unchecked: NonNullable<TestPlan["unchecked"]> = []
): { doc: ObservedDocument; host?: string; address: string | undefined; expected: string | undefined; idFields?: string[] } | undefined {
  // A TEMPLATE, where the sheet declares one: it says which document answers
  // the row and where the value sits in it, and both can depend on the row's
  // component. That is the whole of "which realm does this sheet describe, and
  // how is a client of it addressed" — a table, not a program.
  const tpl = templates.find((t) => t.sheet === item.target.sheet);
  // A placeholder an importer resolved, replaced with what it resolved TO in
  // this environment. Its own step, because it applies on both branches: the
  // router one used to return early, so a `documents:` entry declaring both a
  // `router:` and a `substitute:` had the substitution silently do nothing.
  const resolved = (s: string): string =>
    tpl?.substitute === undefined
      ? s
      : s.replace(new RegExp(tpl.substitute, "g"), (whole, name: string) => subs[name] ?? whole);
  // A ROUTER answers both halves at once, for a sheet whose rows the API does
  // not address the way their source does. A row it does not name is left
  // unanswered — never filed at a guessed address.
  if (tpl?.router !== undefined) {
    const here = (x: { target: { instance: string } }): boolean => x.target.instance === item.target.instance;
    const to = getDocumentRouter(tpl.router)?.route(item, {
      items: allItems.filter(here),
      // WHAT EVERY ROW STATES, tested or not: the items' own expected values
      // plus the rows the plan covers with none (out of scope, covered
      // elsewhere). One list, so a router resolving a reference never has to
      // know which of the two a row ended up in — and so taking a row out of
      // review scope cannot break a different row's reference.
      stated: [
        ...allItems.filter((x) => here(x) && x.expected !== undefined).map((x) => ({ target: x.target, expected: x.expected as string })),
        // A `quiet` entry carries no value (a secret row — see TestPlan), so it
        // cannot answer a reference and is not offered as though it could.
        ...unchecked.filter((x) => here(x) && x.expected !== undefined).map((x) => ({ target: x.target, expected: x.expected as string })),
      ],
    });
    if (to === undefined) return undefined;
    for (const { doc: d, host } of documentsOf(obs)) {
      {
        if (d.name !== to.document) continue;
        // The router's own answer wins where it gave one, and the observation's
        // substitution applies after either. The two resolve different things —
        // one reads the model, the other reads what the importer did — and each
        // is a no-op where its own pattern does not match, so the order costs
        // nothing and applying only one would.
        const want = to.expected ?? item.expected;
        return {
          doc: d,
          host,
          address: resolved(to.address),
          expected: want === undefined ? undefined : resolved(want),
          ...(to.idFields === undefined ? {} : { idFields: to.idFields }),
        };
      }
    }
    return undefined;
  }
  const fill = (s: string): string =>
    resolved(
      s
        .replace(/\{component\}/g, item.component ?? "")
        .replace(/\{key\}/g, item.target.key)
        .replace(/\{address\}/g, item.address ?? item.target.key)
    );
  // A template that names only its sheet declares what the fall-through below
  // already did: the rows carry their own addresses, so the document naming
  // this sheet answers them where they say they sit. Saying it and leaving the
  // entry out are the same thing — and only one of them is findable.
  const bare = tpl !== undefined && tpl.document === undefined && tpl.router === undefined && tpl.address === undefined;
  for (const { doc: d, host } of documentsOf(obs)) {
    {
      if (tpl !== undefined && !bare) {
        if (tpl.document === undefined || tpl.address === undefined) continue;
        if (d.name !== fill(tpl.document)) continue;
        // The EXPECTED value carries the same placeholder the address does —
        // a row whose value is a URL built from the environment — and the
        // document holds what the importer resolved. Both sides, or the
        // comparison is between two spellings of one value.
        // The ROW'S OWN address wins where it has one: the template exists for
        // the rows that have none (a sheet materialized them from a
        // dictionary, so nothing wrote them anywhere). Stated beats derived,
        // the same order every other resolution here follows.
        const where = item.address === undefined ? fill(tpl.address) : fill(item.address);
        return { doc: d, host, address: where, expected: item.expected === undefined ? undefined : fill(item.expected) };
      }
      if (d.sheet !== item.target.sheet) continue;
      if (d.component !== undefined && d.component !== item.component) continue;
      return { doc: d, host, address: item.address ?? item.target.key, expected: item.expected };
    }
  }
  return undefined;
}

// EVERY DOCUMENT THIS OBSERVATION HOLDS, with the host it belongs to or none.
// One walk, because three readers ask the same question — the router branch,
// the template branch, and the pass that carries the bytes into the record —
// and three walks that must agree are three walks that will not.
//
// Host documents first, so a project that has both keeps the resolution order
// it had before the hostless kind existed.
function documentsOf(obs: { hosts: Record<string, ObservedHost>; documents?: ObservedDocument[] }): {
  doc: ObservedDocument;
  host?: string;
}[] {
  const out: { doc: ObservedDocument; host?: string }[] = [];
  for (const [host, held] of Object.entries(obs.hosts)) for (const doc of held.documents ?? []) out.push({ doc, host });
  for (const doc of obs.documents ?? []) out.push({ doc });
  return out;
}

// Which document answers a sheet's rows, and where in it each row sits.
// WHAT A PASS ON SILENCE ESTABLISHED, in the words of the record.
//
// An unset row's check has two halves: the deployed system does not set the key
// (observed, every time) and therefore value V applies (only ever as strong as
// where V came from). A verdict that says "OK" and nothing else asserts both,
// and the second half was measured wrong for 6 of 36 keys of one product whose
// dictionary took its defaults from a registry in the product's code.
//
// So the verdict stays — what was checked WAS checked, and turning 91% of a
// real delivery's unset-row checks into "not run" would leave a reader with
// nothing to act on, including for the products where no instrument to do
// better exists — and the detail says which half it covers. `applied` and
// `shipped` add nothing: those ARE statements about a running system and a
// shipped file, which is what the plain wording already claims.
// The UNSTATED case is deliberately NOT noted here, and it is the one case
// where this differs from the viewer's tooltip. Every dictionary written before
// `readings` existed says nothing, so the clause would land on every row at once
// — thousands on a full-inventory sheet — and bury the handful that have
// something particular to say. It is said ONCE instead, in the record's own
// summary (testdoc.ts), which counts them apart from the rest and can therefore
// be acted on: the fix is to stamp the dictionary, not to read a row.
//
// A tooltip is pulled by a reader who is already asking about one row; a
// verdict's detail is pushed into a document somebody signs. The same fact is
// worth saying in the first and is noise in the second.
const basisNoteFor = (item: TestItem, t: JudgeWords): string => {
  if (item.kind !== "default-in-force") return "";
  const q = qualifyingMethod(item.basis);
  return q === undefined || q === "unstated" ? "" : t.basisNote[q];
};

// An unset row and the DEFAULT it falls back to, as two separate questions.
//
// `defaultRow` is "nobody set this" — every check an unset row goes through
// (the build pin, the compiled-in cross-check, "does the file set it after
// all") is about that and holds whatever the default is.
//
// `unstatedDefault` is the narrower "...and nothing says what applies then",
// which disqualifies exactly ONE arm: the pass that reads the file's silence
// as confirmation. Asked of the EXPECTATION and not only of the kind, because
// a plan is a file that travels — one written before `default-unstated`
// existed says `default-in-force` with nothing to check, and the claim it
// makes is the same either way. A `quiet` row is excluded: the plan withheld
// a secret's expectation deliberately (testplan.ts), which is not the same
// fact as nobody having stated one.
const defaultRow = (it: TestItem): boolean => it.kind === "default-in-force" || it.kind === "default-unstated";
const unstatedDefault = (it: TestItem): boolean =>
  defaultRow(it) && it.expected === undefined && it.quiet !== true;

export type DocumentTemplate = {
  sheet: string;
  // …or a PRODUCT plugin that says both, for a sheet whose rows are addressed
  // the way their source addresses them and not the way the API answering them
  // does. See `channel.ts`'s `DocumentRouter`.
  router?: string;
  document?: string;
  address?: string;
  // A placeholder an importer resolves at apply time, which a row's address
  // therefore still carries: the SAML client is identified by a URL that
  // differs per environment, so the placeholder is the one identity the row can
  // hold across all of them. The regex captures the NAME; the observation
  // supplies what it resolved to, per environment, because only the project
  // read the files the importer read. Same shape as `static_files`'
  // `substitution.pattern`, which is the same problem one stage earlier.
  substitute?: string;
};

// A row, resolved against the document that holds it. The row's OWN structural
// address, never its key: two components of one sheet share a key space by
// design, and the address is what the sheet was built from.
function answerByDocument(
  item: TestItem,
  doc: ObservedDocument,
  // Absent for a document that belongs to no host — see Observation.documents.
  host: string | undefined,
  address: string | undefined,
  expected: string | undefined,
  at: string,
  t: JudgeWords,
  parsedDoc: (d: ObservedDocument, extraIds?: string[]) => Parsed | null,
  proposals: (d: ObservedDocument) => string[] | undefined,
  idFields: string[] = []
): TestResult[] {
  const target = { sheet: item.target.sheet, path: item.target.path, key: item.target.key, instance: item.target.instance };
  // No host segment where there is no host: the label is then what was ASKED,
  // which is the whole of what such a document can be identified by.
  const evidence = { ...(host === undefined ? {} : { host }), ...(doc.how === undefined ? {} : { command: doc.how }) };
  if (doc.absent !== undefined) {
    return [{ target, at, evidence, status: "not_run", reason: doc.absent }];
  }
  // A PLAN THAT PROPOSES CHANGES IS NOT A THING TO JUDGE AGAINST. It parses, it
  // holds an `after` at every address the sheet asks for, and every row would
  // read OK — for values nothing has yet. See channels/terraform.ts for why the
  // two cases cannot be told apart from `after` alone. Refused per row rather
  // than thrown: one stale document must not take the whole record with it, the
  // same stance a document that could not be read takes.
  const moving = proposals(doc);
  if (moving !== undefined && moving.length > 0) {
    const shown = moving.slice(0, 3).join(", ") + (moving.length > 3 ? ", …" : "");
    return [{ target, at, evidence, status: "not_run", reason: t.docProposes(moving.length, shown) }];
  }
  const parsed = parsedDoc(doc, idFields);
  if (parsed === null) return [{ target, at, evidence, status: "not_run", reason: t.docUnreadable }];
  // A row the sheet MATERIALIZED from a dictionary carries no source — nothing
  // wrote it anywhere — and its key IS the address the dictionary names it by
  // (`smtpServer.host`). So the key is the fallback, and it is a fallback
  // rather than the rule: an authored row's own source is the stronger fact.
  // (the address the caller resolved: a template's, or the row's own)
  if (address === undefined) return [{ target, at, evidence, status: "not_run", reason: t.noAddress }];
  const seen = address === undefined ? undefined : parsed.get(unquoteIds(address));

  // NOT THERE, versus NOT ADDRESSABLE HERE. Two different facts, and the whole
  // module read them as one.
  //
  // "The key is absent" is an answer: a product that omits what nobody set says
  // "still the default" by leaving it out. "The document's shape has no such
  // address" is not an answer at all — the document was parsed with a different
  // idea of how its lists are addressed, or it is simply another document, and
  // every row under that address then reads as absent.
  //
  // Which side that lands on was the hazard. A `default-in-force` row PASSED,
  // silently, on a document that could not have answered it — the exact
  // "looks tested but isn't" shape this record must never have. Measured on a
  // real model whose observed document was parsed without the id field its
  // lists are keyed by: over half the sheet's rows confirmed a default that
  // nothing had looked at.
  //
  // Asked of the address's OWN FIRST ELEMENT — the identified thing it sits
  // inside, `resource_changes[address=…]` or `clients[clientId=…]` — and not of
  // its immediate parent. A nested block that is simply not configured has no
  // keys under it either, and that absence IS the answer this branch reads; a
  // shape mismatch loses the element itself, which no ordinary absence does.
  const addressable = (where: string): boolean => {
    const at = unquoteIds(where);
    const close = at.indexOf("]");
    const dot = at.indexOf(".");
    // No identified element and no nesting: a top-level key, whose container is
    // the document root. Always there, so nothing is claimed.
    const end = close >= 0 ? close + 1 : dot;
    if (end <= 0) return true;
    const head = at.slice(0, end);
    for (const k of parsed.keys()) if (k === head || k.startsWith(close >= 0 ? head : `${head}.`)) return true;
    return false;
  };
  if (!addressable(address)) {
    return [{ target, at, evidence, status: "not_run", reason: t.addressNotInDocument(address) }];
  }

  if (defaultRow(item)) {
    // The product OMITS what nobody set: a key absent from the map it returns
    // is the confirmation, not a gap. Where it always reports the field, the
    // value it reports is compared with the default instead.
    if (seen === undefined) {
      return unstatedDefault(item)
        ? [{ target, at, evidence, status: "not_run", reason: t.noDefaultStated }]
        : [{ target, at, evidence, status: "pass", detail: (doc.how ?? t.fromDocument) + basisNoteFor(item, t) }];
    }
    if (expected === undefined) {
      // A product's report is NOT a file: it includes the fields nobody set,
      // reported at whatever the product applies, so a value here does not say
      // somebody wrote it (unlike the file branch, where a line we author is
      // exactly that). With no default to compare it against there is nothing
      // to judge — but the value is carried into the record, because what the
      // product reports is the one thing a reader could decide this row on.
      return [{
        target, at,
        evidence: { ...evidence, ...(seen.line === undefined ? {} : { line: seen.line }) },
        status: "not_run",
        reason: unstatedDefault(item) ? t.noDefaultReported(seen.value) : t.noValueHere,
        ...(item.quiet === true ? {} : { actual: seen.value }),
      }];
    }
    const same = seen.value === String(expected);
    return [{
      target, at, evidence: { ...evidence, ...(seen.line === undefined ? {} : { line: seen.line }) },
      status: same ? "pass" : "fail",
      detail: doc.how ?? t.fromDocument,
      ...(same || item.quiet === true ? {} : { actual: seen.value }),
    }];
  }
  if (item.kind === "absent" || item.container === true) {
    const there = seen !== undefined || [...parsed.keys()].some((k) => k.startsWith(`${unquoteIds(address ?? "")}.`));
    const want = item.container === true;
    return [{ target, at, evidence, status: there === want ? "pass" : "fail", detail: doc.how ?? t.fromDocument }];
  }
  if (expected === undefined) return [{ target, at, evidence, status: "not_run", reason: t.noValueHere }];
  if (seen === undefined) {
    // A row that expects EMPTINESS is satisfied by the key being absent: a
    // producer that omits what is unset spells "no value" by leaving it out,
    // and the two are the same fact told two ways. Anything else missing is a
    // finding.
    if (String(expected) === "") return [{ target, at, evidence, status: "pass", detail: t.emptyAndAbsent }];
    return [{ target, at, evidence, status: "fail", detail: t.notInDocument(doc.how ?? t.fromDocument) }];
  }
  const ok = seen.value === String(expected);
  return [{
    target, at, evidence: { ...evidence, ...(seen.line === undefined ? {} : { line: seen.line }) },
    status: ok ? "pass" : "fail",
    detail: doc.how ?? t.fromDocument,
    ...(ok || item.quiet === true ? {} : { actual: seen.value }),
  }];
}

// One item, asked of a channel on every host that was collected. Empty when
// nothing can be said — no observation, or no host that could answer — and the
// caller falls through to the file, or hands the item back.
function answerByChannel(
  item: TestItem,
  channel: Channel,
  obs: Observation | undefined,
  at: string,
  t: JudgeWords
): TestResult[] {
  if (obs === undefined || Object.keys(obs.hosts).length === 0) return [];
  const target = { sheet: item.target.sheet, path: item.target.path, key: item.target.key, instance: item.target.instance };
  const command = channel.needs(item);
  const out: TestResult[] = [];
  for (const [host, held] of Object.entries(obs.hosts)) {
    const collected = held.commands ?? {};
    const evidence = { host, ...(command === undefined ? {} : { command }) };
    // A command this host does not have is an ANSWER about the host, not a gap
    // in the run: a container with no `getenforce` does not apply SELinux, and
    // saying "not run, because the host has no such command" is the honest form
    // — never a pass.
    if (command !== undefined && collected[command] === null) {
      out.push({ target, at, evidence, status: "not_run", reason: t.noCommand(host, command) });
      continue;
    }
    const got = channel.answer(item, collected);
    if (got === undefined) {
      out.push({ target, at, evidence, status: "not_run", reason: t.channelSilent(host, command ?? channel.name) });
      continue;
    }
    const where = { ...evidence, ...(got.line === undefined ? {} : { line: got.line }) };
    if (item.expected === undefined) {
      out.push({ target, at, evidence: where, status: "not_run", reason: t.noValueHere });
      continue;
    }
    const ok = got.value === String(item.expected);
    out.push({
      target, at, evidence: where,
      status: ok ? "pass" : "fail",
      detail: command ?? channel.name,
      ...(ok || item.quiet === true ? {} : { actual: got.value }),
    });
  }
  return out;
}

// The raw material every verdict above was read from. One document per
// (environment, host, file): the moment they were taken differs between hosts,
// so a merged one can no longer say which host a verdict was read from.
export function evidenceFrom(
  observations: Observation[],
  plan: TestPlan,
  templates: DocumentTemplate[] = [],
  defaults: { file: string; command?: string }[] = [],
  // A command nothing else can trace to a sheet — the build check asks `rpm -q`
  // on behalf of whichever sheets pinned a package, and a document filed
  // nowhere is one a reader of those rows cannot open from them.
  also?: { command?: string; sheet?: string }
): NonNullable<TestResults["evidence"]> {
  const sheetOf = new Map<string, string>();
  for (const i of plan.items) if (i.file !== undefined && !sheetOf.has(i.file)) sheetOf.set(i.file, i.target.sheet);
  // A command is asked FOR some rows, and those rows are in a sheet — which is
  // the chapter a reader of the verdict citing it is standing in. Derived from
  // what actually asked (a channel, for its own items; a default check, for the
  // file it stands beside) rather than declared a second time.
  const sheetOfCommand = new Map<string, string>();
  const channels = listChannels();
  for (const i of plan.items) {
    const asked = channels.find((c) => c.covers(i))?.needs(i);
    if (asked !== undefined && !sheetOfCommand.has(asked)) sheetOfCommand.set(asked, i.target.sheet);
  }
  for (const d of defaults) {
    const sheet = sheetOf.get(d.file);
    if (d.command !== undefined && sheet !== undefined && !sheetOfCommand.has(d.command)) sheetOfCommand.set(d.command, sheet);
  }
  if (also?.command !== undefined && also.sheet !== undefined && !sheetOfCommand.has(also.command)) {
    sheetOfCommand.set(also.command, also.sheet);
  }
  const out: NonNullable<TestResults["evidence"]> = [];
  const seen = new Set<string>();
  for (const obs of mergeByEnvironment(observations).merged) {
    for (const [host, held] of Object.entries(obs.hosts)) {
      const at = obs.collected_at ?? new Date().toISOString();
      const add = (path: string, text: string | null | undefined, sheet: string): void => {
        if (typeof text !== "string" || text === "") return;
        const k = `${obs.environment}\u0000${host}\u0000${path}`;
        if (seen.has(k)) return;
        seen.add(k);
        out.push({ instance: obs.environment, host, at, sheet, path, text });
      };
      for (const [path, text] of Object.entries(held.files)) add(path, text, sheetOf.get(path) ?? "");
      // …and the documents, which are evidence for exactly the same reason a
      // file is: a verdict names an address, and the record has to carry what
      // that address names. Keyed by what was ASKED, since a document has no
      // path on any host.
      // The commands, each one document. A channel asked for it, a verdict
      // cites it, and the record has to carry what that citation names — the
      // same contract a file's verdict has.
      for (const [command, text] of Object.entries(held.commands ?? {})) {
        if (typeof text !== "string" || text === "") continue;
        const k = `${obs.environment} ${host} ${command}`;
        if (seen.has(k)) continue;
        seen.add(k);
        out.push({ instance: obs.environment, host, at, sheet: sheetOfCommand.get(command) ?? "", command, text });
      }
      for (const [owner, paths] of Object.entries(held.included_by ?? {})) {
        for (const p of paths) add(p, held.included?.[p], sheetOf.get(owner) ?? "");
      }
    }
    // THE DOCUMENTS, outside the host loop — one copy per ENVIRONMENT, not per
    // host. A document is asked of a PRODUCT: every node answers the same API,
    // and only the node a verdict names can be cited, so the others are weight
    // in a delivered file, carried for a reader with no way to open them. (A
    // file is different — it is a fact about the host that holds it, and every
    // host's copy is cited by that host's own verdicts.)
    //
    // It used to sit INSIDE that loop and achieve the same thing with a key
    // that left the host out, which worked and read as an accident. Out here
    // the shape says it — and it is what lets a document belonging to no host
    // be carried at all, including in an observation that has no hosts.
    const docAt = obs.collected_at ?? new Date().toISOString();
    for (const { doc: d, host } of documentsOf(obs)) {
      if (d.absent !== undefined || d.text === "") continue;
      const k = `${obs.environment} ${d.how ?? d.name ?? d.sheet ?? ""}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({
        instance: obs.environment,
        ...(host === undefined ? {} : { host }),
        at: docAt,
        // Filed under the first sheet a template sends to this document —
        // where a reader of the rows it answers is standing.
        sheet: d.sheet ?? templates.find((t) => t.document === d.name)?.sheet ?? "",
        ...(d.name === undefined ? {} : { component: d.name }),
        command: d.how ?? d.name ?? "",
        text: d.text,
      });
    }
  }
  return out;
}

// WHAT TO COLLECT, derived from the plan.
//
// The point of a channel declaring `needs`: the commands exist once, here, and
// the collector loops over this list. Written twice — in the judge and in the
// playbook that reaches the hosts — nothing checked the two agreed, and a
// command corrected in one of them made its rows quietly "not collected".
export type CollectPlan = {
  // Every deployed file the sheets describe, per environment.
  files: Record<string, string[]>;
  // …and every command a channel asked for. Not per environment: a channel
  // covers a row, and a row's environments are the sheet's.
  commands: string[];
  // …and what a collector must remove before anything travels, where the
  // sheets bind a product that answers with secrets in the clear. The list is
  // the product's (see channels/keycloak.ts); applying it is the node's, which
  // is the only place it can happen before the bytes leave.
  redact?: { fields: string[]; mask: string; masked: string };
  // …and the marks that make a page the login page, so a collector looks for
  // exactly what the judge will ask about.
  login_marks?: string[];
  // …and how to find the files a deployed file NAMES. "We set nothing, so the
  // default applies" is a claim about those too, and WHICH syntax names them is
  // the product's: httpd's `Include`/`IncludeOptional`, resolved against its
  // `ServerRoot` when the path is relative. A collector cannot know that, and
  // every project that wrote it out was writing httpd's manual into a playbook.
  includes: { file: string; pattern: string; root?: string }[];
};

// The one command that says which build a host has. Named in one place, so the
// plan that asks for it and the judge that reads it cannot drift apart.
export const rpmQuery = (builds: { sheet: string; product: string; version: string }[] | undefined): string | undefined =>
  builds === undefined || packagesToQuery(builds).length === 0
    ? undefined
    : `rpm -q --qf '%{NAME} %{VERSION}-%{RELEASE}\n' ${packagesToQuery(builds).join(" ")}`;

export function collectPlan(
  plan: TestPlan,
  builds?: { sheet: string; product: string; version: string }[],
  defaults?: { file: string; command?: string; aside?: string }[],
  // Which product plugins this project bound — what a collector must redact is
  // the product's knowledge, and only the binding says which products are here.
  products: string[] = []
): CollectPlan {
  const files: Record<string, Set<string>> = {};
  const commands = new Set<string>();
  const channels = listChannels();
  for (const item of plan.items) {
    const channel = channels.find((c) => c.covers(item));
    const needs = channel?.needs(item);
    if (needs !== undefined) commands.add(needs);
    if (item.file === undefined) continue;
    (files[item.target.instance] ??= new Set()).add(item.file);
  }
  // …and the commands the items with no row behind them declare.
  for (const f of plan.functional) if (f.check !== undefined) commands.add(f.check.command);
  // …and the one that says which build this host has, where the sheets pin one.
  const rpm = rpmQuery(builds);
  if (rpm !== undefined) commands.add(rpm);
  // …and whatever else decides a default: the binary's own report, and the file
  // beside the configuration.
  for (const d of defaults ?? []) {
    if (d.command !== undefined) commands.add(d.command);
    if (d.aside !== undefined) for (const inst of Object.keys(files)) files[inst]!.add(d.aside);
  }
  return {
    files: Object.fromEntries(Object.entries(files).map(([k, v]) => [k, [...v].sort()])),
    commands: [...commands].sort(),
    ...(products.includes("keycloak")
      ? { redact: { fields: SECRET_FIELDS, mask: REDACTED, masked: MASKED }, login_marks: LOGIN_MARKS_LIST }
      : {}),
    includes: [...new Set(Object.values(files).flatMap((v) => [...v]))]
      .sort()
      .flatMap((f) => includeSyntaxFor(f).map((x) => ({ file: f, ...x }))),
  };
}

// The channels a MODEL declares, registered so the judge and the collect plan
// both see them. Called by the commands that read a model, because the spec
// that declared them is not in their hands.
export function registerModelChannels(model: {
  channels?: import("./types.js").ChannelSpec[];
  functional_channels?: { channel: string; sheet?: string; login_page?: string; login_assets?: string; ldap_connection?: string; parameters_authored?: string }[];
  documents?: { router?: string }[];
  functional_rules?: FunctionalRule[];
}): number {
  for (const c of model.channels ?? []) {
    registerChannel(commandChannel(c, `${c.channel}:${c.sheet}:${c.command}`));
  }
  // …and the product plugins a project binds. Their knowledge is the product's
  // and lives in channels/; which of this project's items they answer is the
  // project's, and lives here.
  for (const f of model.functional_channels ?? []) {
    if (f.channel === "keycloak") registerKeycloakChannels(f);
    if (f.channel === "aws-rds") registerAwsRdsChannel(f);
  }
  // …and the plugins that only say WHERE a row sits in what a product's API
  // returned. A router named by no `documents:` entry is never registered: a
  // plugin that claims rows nobody asked it to is the same failure as one that
  // answers none.
  // …and the rules that contain no project fact at all: what a readiness body,
  // a logrotate dry run and `systemctl is-enabled` MEAN. The project names its
  // own items, so it binds them, exactly as it binds a channel.
  for (const r of model.functional_rules ?? []) {
    if (r.rule === "chrony") registerChronyRules(r);
    if (r.rule === "keycloak") registerKeycloakRules(r);
    if (r.rule === "logrotate") registerLogrotateRules(r);
    if (r.rule === "systemd") registerSystemdRules(r);
  }
  const routed = (model.documents ?? []).filter((d) => d.router !== undefined);
  for (const d of routed) {
    if (d.router === "aws-rds") registerAwsRdsRouter();
  }
  return (model.channels ?? []).length + (model.functional_channels ?? []).length + routed.length + (model.functional_rules ?? []).length;
}

// EVERY plan item ends with an answer. What is left after the files, the
// channels and whatever a project handed back is what no route reaches at all,
// and saying so is not a formality: an item with no answer leaves no trace in a
// document that prints the answers it has, so a record looks complete because
// what is missing from it is missing.
//
// It belongs here rather than in each project's judge, where it used to sit:
// there it could not tell an item nobody reaches from one the TOOL had just
// answered, and it filed "not attempted" over verdicts that had been attempted.
export function answerTheRest(
  plan: TestPlan,
  results: TestResult[],
  observations: Observation[] = [],
  opts: {
    lang?: "ja" | "en";
    // WHAT TO SAY about a row nothing reached — declared by the project,
    // because "this process does not check that, and here is what does" is a
    // statement about the process, not about the product or the row. Without
    // it every unreached row gets the tool's own "nobody has been here yet",
    // which is true and useless where the project has a better answer.
    notChecked?: { sheet?: string; keys?: string[]; carried?: boolean; reason: string }[];
    // The importer's placeholder, as the sheet already declares it: it is what
    // makes "this row's value is judged inside the rows that carry it"
    // answerable rather than a claim.
    substitute?: string;
  } = {}
): TestResult[] {
  const t = JUDGE_WORDS[opts.lang ?? "ja"];
  // WHY it was not reached, and the two are different fixes: an environment
  // nobody collected is waiting for a run, while one that WAS collected and
  // still has no answer is waiting for a channel that can ask.
  const collected = new Set(
    mergeByEnvironment(observations).merged.filter((o) => Object.keys(o.hosts).length > 0).map((o) => o.environment)
  );
  const key = (x: { sheet: string; path?: string[]; key: string; instance: string }): string =>
    [x.sheet, (x.path ?? []).join("\u0001"), x.key, x.instance].join("\u0000");
  const seen = new Set(results.map((r) => key(r.target)));
  const stated = notCheckedFor(plan, opts.notChecked ?? [], opts.substitute, t);
  const out: TestResult[] = [];
  for (const item of plan.items) {
    if (seen.has(key(item.target))) continue;
    seen.add(key(item.target));
    const reason = stated(item) ?? (collected.has(item.target.instance) ? t.unreached : t.notCollected);
    out.push({
      target: { sheet: item.target.sheet, path: item.target.path, key: item.target.key, instance: item.target.instance },
      status: "not_run",
      reason,
    });
  }
  return out;
}

// The items with no row behind them, where a command answers them. Everything
// the value items already get: one verdict per host, the line of the output it
// was read at, and the three ways a host can fail to answer told apart — a
// command it does not have, an output that says nothing about this, an
// environment nobody collected.
//
// A project writes the rule for an item a command cannot settle (a date
// compared with now, a count compared with the fleet's size) and hands it back
// with `-a`. What it no longer writes is the loop around it.
export function judgeFunctional(
  plan: TestPlan,
  observations: Observation[],
  opts: { lang?: "ja" | "en"; at?: string } = {}
): { answers: NonNullable<TestResults["functional"]>; evidence: NonNullable<TestResults["evidence"]> } {
  const t = JUDGE_WORDS[opts.lang ?? "ja"];
  const byEnv = new Map(mergeByEnvironment(observations).merged.map((o) => [o.environment, o]));
  // WHEN THE HOST WAS READ — the observation's own moment, not this run's.
  //
  // Evidence is the raw material a verdict was read from, and its stamp is the
  // one thing about it a reader checks against a log on the machine. Taken from
  // the clock, it was rewritten to "now" on every judge, so re-running the
  // judge over a month-old collection moved every functional item's evidence to
  // today — the record then says the host was read at a moment nobody read it.
  // `judgeFiles` has always used `collected_at` for the documents it carries;
  // this path did not, so one observation produced two different answers to
  // "when" depending on which half of the record you read.
  //
  // PER ENVIRONMENT, because this walk spans them and each was collected at its
  // own moment — a single stamp for the whole call cannot be right even when it
  // comes from an observation. The fallback is computed ONCE so two items of
  // one run cannot disagree by milliseconds.
  const judgedAt = opts.at ?? new Date().toISOString();
  const atOf = (instance: string): string => byEnv.get(instance)?.collected_at ?? judgedAt;
  const out: NonNullable<TestResults["functional"]> = [];
  // The bytes a product channel read its answer from, for the record to carry.
  const channelDocuments: NonNullable<TestResults["evidence"]> = [];
  const fchannels = listFunctionalChannels();
  for (const f of plan.functional) {
    // A PRODUCT channel first, where one claims the item: it knows what the
    // product's own answer means, which no declaration could carry.
    const fc = f.id === undefined ? undefined : fchannels.find((c) => c.covers(f.id!));
    if (fc !== undefined) {
      const base = {
        unit: f.unit,
        ...(f.id === undefined ? {} : { id: f.id }),
        item: typeof f.text === "string" ? f.text : (f.text.ja ?? f.text.en ?? ""),
        instance: f.instance,
      };
      const obs = byEnv.get(f.instance);
      if (obs === undefined || Object.keys(obs.hosts).length === 0) {
        out.push({ ...base, status: "not_run", reason: t.notCollected });
        continue;
      }
      const got = fc.answer(f.id!, obs.hosts, f.instance, {
        items: plan.items.filter((i) => i.target.instance === f.instance),
        ...(opts.lang === undefined ? {} : { lang: opts.lang }),
      });
      if (got !== undefined) {
        out.push({
          ...base,
          status: got.status,
          ...(got.detail === undefined ? {} : { detail: got.detail }),
          ...(got.reason === undefined ? {} : { reason: got.reason }),
          ...(got.evidence === undefined ? {} : { evidence: got.evidence }),
        });
        for (const d of got.documents ?? []) {
          // One document per address. Two items can be read from the same bytes
          // — a login page answers both its theme and its assets — and pushing
          // it twice puts two documents where a verdict's link resolves to
          // whichever came first.
          if (channelDocuments.some((x) => x.instance === f.instance && x.host === d.host && x.command === d.command)) continue;
          channelDocuments.push({ instance: f.instance, host: d.host, at: atOf(f.instance), sheet: d.sheet, ...(d.component === undefined ? {} : { component: d.component }), command: d.command, text: d.text });
        }
        continue;
      }
    }
    // …and a RULE, where the project registered one for this item. The fold is
    // this tool's either way; what a rule adds is the one thing a declaration
    // cannot carry — what counts as a pass when the answer is not a value at
    // an address.
    const rule = f.id === undefined ? undefined : listProbeRules().find((r) => r.covers(f.id!));
    if (rule !== undefined) {
      const obs = byEnv.get(f.instance);
      const { answer, documents } = judgeProbes(f, obs?.hosts ?? {}, (probe, ctx) => rule.verdict(probe, ctx), {
        lang: opts.lang,
        at: atOf(f.instance),
        rule: rule.name,
        ...(obs?.probes?.[f.id ?? ""] === undefined ? {} : { hostless: obs.probes[f.id ?? ""]! }),
        ...((rule.sheet ?? f.sheet) === undefined ? {} : { sheet: (rule.sheet ?? f.sheet)! }),
      });
      out.push(answer);
      for (const d of documents) {
        if (channelDocuments.some((x) => x.instance === d.instance && x.host === d.host && x.command === d.command)) continue;
        channelDocuments.push(d);
      }
      continue;
    }
    if (f.check === undefined) {
      // NO RULE, NO CHANNEL, NO `check:` — and still an item of the plan. A
      // collector that could decide for itself put its verdict in the probe (an
      // HTTP status code is not a rule, it is the answer), and where it could
      // not, the fold says which of the three ways this host failed to answer.
      // Leaving it out instead made the plan's own coverage check fail on an
      // item nobody had declined to answer.
      const obs = byEnv.get(f.instance);
      const { answer, documents } = judgeProbes(f, obs?.hosts ?? {}, (probe) => ({ ok: probe.ok === true }), {
        lang: opts.lang,
        at: atOf(f.instance),
        ...(obs?.probes?.[f.id ?? ""] === undefined ? {} : { hostless: obs.probes[f.id ?? ""]! }),
        ...(f.sheet === undefined ? {} : { sheet: f.sheet }),
      });
      out.push(answer);
      for (const d of documents) {
        if (channelDocuments.some((x) => x.instance === d.instance && x.host === d.host && x.command === d.command)) continue;
        channelDocuments.push(d);
      }
      continue;
    }
    const obs = byEnv.get(f.instance);
    if (obs === undefined || Object.keys(obs.hosts).length === 0) {
      out.push({
        unit: f.unit,
        ...(f.id === undefined ? {} : { id: f.id }),
        item: typeof f.text === "string" ? f.text : (f.text.ja ?? f.text.en ?? ""),
        instance: f.instance,
        status: "not_run",
        reason: t.notCollected,
      });
      continue;
    }
    // The SAME fold every other functional item goes through — every host, the
    // worst answer, the failing host named — with a rule that compares the
    // channel's reading against the declared value. The loop used to be written
    // out here, and a project whose item needs a rule instead of a literal
    // wrote it out again.
    const command = f.check.command;
    const channel = commandChannel({ sheet: "", command, read: f.check.read }, `functional:${f.id ?? ""}`);
    const { answer } = judgeProbes(
      f,
      obs.hosts,
      (_probe, ctx) => {
        // The channel reads by the ROW's key; a functional item has none, so it
        // is asked with its own id — which is what `{key}` in a pattern means
        // here, and why an item that needs no key can leave the pattern plain.
        const got = channel.answer(
          { target: { sheet: "", path: [], key: f.id ?? "", instance: f.instance } } as never,
          ctx.held.commands ?? {}
        );
        // Always a host here: a `check:` runs a command ON one, and this path
        // is never given a hostless probe.
        if (got === undefined) return { ok: null, why: t.channelSilent(ctx.host ?? "", command) };
        return { ok: got.value === f.check!.expect, why: t.expected(String(got.value), String(f.check!.expect)), line: got.line };
      },
      {
        lang: opts.lang,
        at: atOf(f.instance),
        // A command's output is already carried as evidence by `evidenceFrom`;
        // emitting it again would put two documents at one address.
        read: (held, _id, host) => {
          const held0 = held.commands ?? {};
          if (held0[command] === null) return { how: command, ran: false, why: t.noCommand(host, command) };
          return { how: command, ran: true };
        },
      }
    );
    out.push(answer);
  }
  return { answers: out, evidence: channelDocuments };
}
