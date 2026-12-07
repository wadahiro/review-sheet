import { describe, it, expect } from "bun:test";
import { parse } from "yaml";
import { renderDictionary, provenanceFor, findDictionary, parseOverlay, type DictionaryDoc, type DictionaryParam } from "../src/providers/dictionary";
import { getMetadataProvider, pickLang, type MetadataContext } from "../src/metadata";
import type { Binding } from "../src/bind";
import "../src/providers/dictionary";

function ctx(overrides: Partial<MetadataContext> = {}): MetadataContext {
  return {
    lang: "en",
    nativeLang: "en",
    readFile: () => null,
    argumentSpecs: [],
    terraformVariables: [],
    metadataDirs: [],
    dictionaries: [],
    cache: new Map(),
    ...overrides,
  };
}

// A ready-made Binding, exactly what bind.ts's bindKey() would have already
// resolved before this provider ever sees the query (see metadata.ts's
// MetadataQuery.binding). The provider itself does no key matching or file
// loading anymore — that ground is covered by tests/bind.test.ts (tier
// precedence) and its "loadBindSources" tests (metadataDirs search order,
// missing-file error).
function binding(entry: DictionaryParam, overrides: Partial<Binding> = {}): Binding {
  // The resolved readings are stated rather than omitted because Binding
  // requires them — see bind.ts for why they are not optional.
  return {
    product: "nginx",
    version: "1.26",
    dictKey: "listen",
    entry,
    method: "exact",
    defaultReading: undefined,
    appliesWhenReading: undefined,
    shippedReading: undefined,
    ...overrides,
  };
}

describe("dictionary metadata provider", () => {
  const provider = getMetadataProvider("dictionary")!;

  it("returns undefined when the query carries no binding (bind.ts found no dictionary counterpart)", () => {
    expect(provider.resolve({ key: "nginx_listen_port" }, ctx())).toBeUndefined();
  });

  it("resolves description/default/type/scope/docs_url straight off the binding's entry", () => {
    const entry: DictionaryParam = {
      description: { en: "Listen port", ja: "リッスンポート" },
      default: 80,
      type: "int",
      scope: "server",
      docs_url: "https://nginx.org/en/docs/http/ngx_http_core_module.html#listen",
    };
    const result = provider.resolve({ key: "listen", binding: binding(entry) }, ctx());
    expect(result?.description).toEqual({ en: "Listen port", ja: "リッスンポート" });
    expect(result?.default).toBe("80");
    expect(result?.type).toBe("int");
    expect(result?.scope).toBe("server");
    expect(result?.docs_url).toBe("https://nginx.org/en/docs/http/ngx_http_core_module.html#listen");
  });

  it("is language-agnostic: carries the full LangText through, pickLang resolves it downstream", () => {
    const entry: DictionaryParam = { description: { en: "Listen port", ja: "リッスンポート" } };
    const result = provider.resolve({ key: "listen", binding: binding(entry) }, ctx());
    expect(pickLang(result?.description, "ja")).toBe("リッスンポート");
    expect(pickLang(result?.description, "en")).toBe("Listen port");
  });

  it("coerces a numeric default to a string", () => {
    const result = provider.resolve({ key: "max_connections", binding: binding({ default: 100 }) }, ctx());
    expect(result?.default).toBe("100");
    expect(typeof result?.default).toBe("string");
  });

  // The reading that established a value rides on the binding, resolved once in
  // bind.ts — and the FILE only reaches the row from a `packaged` reading,
  // since every other locator is a command or a document, which the method
  // itself already says.
  const pkg = { method: "packaged" as const, locator: "/etc/logrotate.conf as the package installs it" };
  it("shows a shipped value as the default, and names the file it came from", () => {
    const result = provider.resolve(
      { key: "rotate", binding: binding({ shipped: 4 }, { shippedReading: pkg }) },
      ctx()
    );
    // One column, the shipped value winning: it is what a fresh host has, and
    // logrotate's own manual says 0 while the file its package installs says 4.
    expect(result?.default).toBe("4");
    expect(result?.default_from).toBe("/etc/logrotate.conf as the package installs it");
    expect(result?.default_method).toBe("packaged");
  });

  // Otherwise the sheet would print a source beside an empty cell, naming a
  // file for a value the dictionary never gives.
  it("names no file for an entry that documents no default at all", () => {
    const result = provider.resolve(
      { key: "sharedscripts", binding: binding({ description: { en: "x" } }, { shippedReading: pkg }) },
      ctx()
    );
    expect(result?.default).toBeUndefined();
    expect(result?.default_from).toBeUndefined();
    expect(result?.default_method).toBeUndefined();
  });

  // …and a reading that is not a file names none either: a `default_from` is a
  // path a reviewer can open, and a command in that column reads as one.
  it("names no file for a default something OBSERVED by running the product", () => {
    const result = provider.resolve(
      {
        key: "rotate",
        binding: binding({ default: 4 }, { defaultReading: { method: "effective", locator: "`logrotate -d`" } }),
      },
      ctx()
    );
    expect(result?.default).toBe("4");
    expect(result?.default_from).toBeUndefined();
    expect(result?.default_method).toBe("effective");
  });

  // A dictionary's words are the PRODUCT's, copied from a screen an operator
  // opens — and Keycloak's console is English until somebody switches it, so a
  // Japanese sheet that renames every field for a team who never switched it
  // does not match what they are looking at. The document's language is a
  // different question and keeps its own answer.
  describe("the language this product's screens are read in", () => {
    const both = {
      label: { en: "Brute Force Mode", ja: "ブルートフォースモード" },
      description: { en: "What happens on a brute force attack.", ja: "ブルートフォース攻撃時の動作。" },
      options: [{ value: "true", label: { en: "On", ja: "オン" } }],
      presence: { label: { en: "present", ja: "あり" } },
    } as unknown as DictionaryParam;

    it("carries both languages when the project declares none", () => {
      const r = provider.resolve({ key: "k", binding: binding(both) }, ctx())!;
      expect(r.label).toEqual({ en: "Brute Force Mode", ja: "ブルートフォースモード" });
      expect(r.description).toEqual({ en: "What happens on a brute force attack.", ja: "ブルートフォース攻撃時の動作。" });
    });

    it("takes the declared one, for everything the product supplies", () => {
      const r = provider.resolve({ key: "k", binding: binding(both, { lang: "en" }) }, ctx())!;
      expect(r.label).toBe("Brute Force Mode");
      expect(r.description).toBe("What happens on a brute force attack.");
      expect(r.options?.[0]!.label).toBe("On");
      expect(r.presence_label).toBe("present");
    });

    it("and the other one when that is what was declared", () => {
      const r = provider.resolve({ key: "k", binding: binding(both, { lang: "ja" }) }, ctx())!;
      expect(r.label).toBe("ブルートフォースモード");
      expect(r.options?.[0]!.label).toBe("オン");
    });

    // The product may translate a field's name and not its help text. Falling
    // back is right — the English beats nothing — and is what `pickLang`
    // already does for every other reader of a dictionary.
    it("falls back rather than blanking a language the product lacks", () => {
      const r = provider.resolve(
        { key: "k", binding: binding({ label: { en: "Only English" } } as DictionaryParam, { lang: "ja" }) },
        ctx()
      )!;
      expect(r.label).toBe("Only English");
    });
  });

  it("provenance precedence: the entry's own provenance wins over the dictionary document's", () => {
    const result = provider.resolve(
      { key: "worker_connections", binding: binding({ provenance: "community" }, { docProvenance: "official" }) },
      ctx()
    );
    expect(result?.provenance).toBe("community");
  });

  it("falls back to the dictionary document's provenance when the entry declares none", () => {
    const result = provider.resolve({ key: "listen", binding: binding({}, { docProvenance: "official" }) }, ctx());
    expect(result?.provenance).toBe("official");
  });

  it("falls back to community when neither the entry nor the document declare provenance", () => {
    const result = provider.resolve({ key: "listen", binding: binding({}) }, ctx());
    expect(result?.provenance).toBe("community");
  });

  it("doc-level provenance map + a bilingual entry with no override → the doc map, verbatim", () => {
    const entry: DictionaryParam = { description: { en: "Listen port", ja: "リッスンポート" } };
    const result = provider.resolve(
      { key: "listen", binding: binding(entry, { docProvenance: { en: "official", ja: "community" } }) },
      ctx()
    );
    expect(result?.provenance).toEqual({ en: "official", ja: "community" });
  });

  it("entry-level { ja } layered over a doc scalar → { en: <doc scalar>, ja: <entry override> }", () => {
    // The real keycloak@26.7.0 "db" case from the design doc: `en` has no
    // entry-level override, so it falls through to the document's scalar
    // `extracted`; `ja` is overridden at the entry.
    const result = provider.resolve(
      { key: "db", binding: binding({ provenance: { ja: "community" } }, { docProvenance: "extracted" }) },
      ctx()
    );
    expect(result?.provenance).toEqual({ en: "extracted", ja: "community" });
  });
});

// provenanceFor: the layered per-language resolution the dictionary provider
// builds its result from. Tests the exact order the design specifies — entry
// map's key -> entry scalar -> doc map's key -> doc scalar -> "community" —
// and, explicitly, that a map's MISSING key falls through to the NEXT LAYER
// rather than sideways to the map's OTHER language key (the one thing
// pickLang would get wrong here: pickLang's en<->ja fallback is right for
// prose, wrong for a trust claim — see the doc comment on provenanceFor).
describe("provenanceFor", () => {
  it("entry map's key wins outright when present", () => {
    expect(provenanceFor("ja", { en: "official", ja: "community" }, "extracted")).toBe("community");
  });

  it("entry scalar applies to every language", () => {
    expect(provenanceFor("en", "machine", { en: "official", ja: "community" })).toBe("machine");
    expect(provenanceFor("ja", "machine", { en: "official", ja: "community" })).toBe("machine");
  });

  it("entry map missing this language falls through to the doc map's key — NOT to the entry map's other key", () => {
    // If this fell back to the entry's own `en` (pickLang's behavior), it
    // would wrongly answer "official" instead of consulting the document.
    expect(provenanceFor("ja", { en: "official" }, { en: "extracted", ja: "community" })).toBe("community");
  });

  it("entry map missing this language, no doc map key either, falls through to the doc scalar", () => {
    expect(provenanceFor("ja", { en: "official" }, "extracted")).toBe("extracted");
  });

  it("no entry provenance at all falls straight to the doc layer", () => {
    expect(provenanceFor("en", undefined, { en: "official", ja: "community" })).toBe("official");
    expect(provenanceFor("en", undefined, "extracted")).toBe("extracted");
  });

  it("nothing at any layer defaults to community", () => {
    expect(provenanceFor("en", undefined, undefined)).toBe("community");
    // A doc map present but silent on THIS language still falls through to
    // "community" — not to the doc map's other language key.
    expect(provenanceFor("ja", undefined, { en: "official" })).toBe("community");
  });
});

// The dictionary SHAPE belongs to this package, so the per-product normalizers
// (a pg_settings dump, reflection over a container image, a docs scrape) should
// not each re-derive it from an example.
describe("renderDictionary", () => {
  const doc: DictionaryDoc = {
    product: "demo",
    version: "1",
    provenance: "extracted",
    readings: { dump: { method: "registry", locator: "a dump" } },
    sources: { description: "dump" },
    docs_url: "https://example.test/docs",
    parameters: {
      b_key: { description: { en: "B", ja: "ビー" }, default: "off", group: "Group B" },
      a_key: { description: "A", type: "string", scope: "runtime" },
      c_container: { description: "A syntax container", kind: "container" },
    },
  };

  it("round-trips through the loader", () => {
    const parsed = parse(renderDictionary(doc)) as DictionaryDoc;
    expect(parsed.product).toBe("demo");
    expect(parsed.parameters.b_key.description).toEqual({ en: "B", ja: "ビー" });
    expect(parsed.parameters.b_key.group).toBe("Group B");
    expect(parsed.parameters.a_key.scope).toBe("runtime");
  });

  // `kind` is optional (omitted == "value", see the doc comment on
  // DictionaryParam) but must survive a round-trip when an entry does set it
  // — that's the only signal materializeDrafts() has to skip a syntax
  // container (see assemble.ts / materialize.test.ts).
  it("round-trips kind: container, and leaves kind unset (value) when omitted", () => {
    const parsed = parse(renderDictionary(doc)) as DictionaryDoc;
    expect(parsed.parameters.c_container.kind).toBe("container");
    expect(parsed.parameters.a_key.kind).toBeUndefined();
  });

  it("marks the file generated and cites where it came from", () => {
    const out = renderDictionary(doc, { generator: "normalize-x.ts", notes: ["English is the product's own."] });
    expect(out.startsWith("# GENERATED by normalize-x.ts — do not edit by hand.")).toBe(true);
    // One header line per instrument: a document routinely has two readings
    // answering different fields, which the single prose line this replaced
    // could not say.
    expect(out).toContain("# Reading dump (registry): a dump");
    expect(out).toContain("# English is the product's own.");
  });

  it("is deterministic, so a regenerated dictionary is an empty diff", () => {
    expect(renderDictionary(doc)).toBe(renderDictionary(doc));
  });

  it("does not wrap long prose (one value per line keeps diffs readable)", () => {
    const long = "x".repeat(200);
    const out = renderDictionary({ product: "p", version: "1", parameters: { k: { description: long } } });
    expect(out).toContain(long);
  });
});

// findDictionary: the overlay merge (T3). The base is written wholesale by a
// generator; an overlay (`<product>@<version>.overlay.yml`) is hand-authored
// and merged in HERE — the one function bind.ts's loadBindSources,
// assemble.ts's materialize, and (via Binding) this provider's resolve() all
// load a whole dictionary through, so this is the ONLY place these tests need
// to exercise to cover all three consumers.
describe("findDictionary: overlay merge", () => {
  // The design doc's own worked example, trimmed: `db` has English-only base
  // text (a bare string, per this repo's extraction convention — see
  // baseDescLangs's doc comment in dictionary.ts) that the overlay
  // gap-fills with `ja`; `db-dialect` has NO base description at all, and the
  // overlay supplies both languages under its own doc-level `provenance:
  // community`; `untouched` is never mentioned by any overlay.
  const BASE_YAML = `
product: widget
version: "1"
provenance: extracted
parameters:
  db:
    description: The database vendor.
    default: dev-file
  db-dialect:
    default: postgresql
  untouched:
    description: Never touched by any overlay.
    default: x
`;
  const OVERLAY_YAML = `
product: widget
version: "1"
provenance: community
parameters:
  db:
    description:
      ja: 使用するデータベースベンダー。
  db-dialect:
    description:
      en: JDBC dialect Hibernate uses.
      ja: Hibernate が使う JDBC ダイアレクト。
`;

  function filesWith(overrides: Record<string, string>): (p: string) => string | null {
    const files: Record<string, string> = { "dir1/widget@1.yml": BASE_YAML, ...overrides };
    return (p: string) => files[p] ?? null;
  }

  it("no overlay file present -> behaves exactly as before (regression)", () => {
    const readFile = filesWith({});
    const doc = findDictionary("widget", "1", ["dir1"], readFile)!;
    expect(doc.parameters.db.description).toBe("The database vendor.");
    expect(doc.parameters.db.provenance).toBeUndefined();
  });

  it("happy merge: fills the missing language; untouched entries stay bit-identical (same object reference)", () => {
    const base = parse(BASE_YAML) as DictionaryDoc;
    const readFile = filesWith({ "dir1/widget@1.overlay.yml": OVERLAY_YAML });
    const doc = findDictionary("widget", "1", ["dir1"], readFile)!;

    expect(doc.parameters.db.description).toEqual({
      en: "The database vendor.",
      ja: "使用するデータベースベンダー。",
    });
    // en falls through to the doc's "extracted" (provenanceFor's job, not
    // this merge's) — the merge itself only ever records the ja override.
    expect(doc.parameters.db.provenance).toEqual({ ja: "community" });

    expect(doc.parameters["db-dialect"].description).toEqual({
      en: "JDBC dialect Hibernate uses.",
      ja: "Hibernate が使う JDBC ダイアレクト。",
    });
    // Both languages filled under the SAME doc-level "community" claim ->
    // uniform -> collapses to the bare scalar, byte-identical to a plain
    // `provenance: community` entry.
    expect(doc.parameters["db-dialect"].provenance).toBe("community");

    expect(doc.parameters.untouched.description).toBe("Never touched by any overlay.");
    expect(doc.parameters.untouched.provenance).toBeUndefined();
  });

  it("base-now-supplies-ja -> error naming the key and language, verbatim wording", () => {
    const readFile = filesWith({
      "dir1/widget@1.overlay.yml": OVERLAY_YAML,
      // The regenerated base now ships its own ja for `db` too.
      "dir1/widget@1.yml": `
product: widget
version: "1"
provenance: extracted
parameters:
  db:
    description: { en: The database vendor., ja: 使用するデータベースベンダー（製品公式）。 }
  db-dialect:
    default: postgresql
  untouched:
    description: Never touched by any overlay.
`,
    });
    expect(() => findDictionary("widget", "1", ["dir1"], readFile)).toThrow(
      'the dictionary now supplies ja for "db" — drop it from the overlay.'
    );
  });

  it("unknown key -> error naming the key (renamed/removed upstream)", () => {
    const readFile = filesWith({
      "dir1/widget@1.overlay.yml": `
product: widget
version: "1"
parameters:
  db-charset:
    description: { en: Stale key., ja: 存在しないキー。 }
`,
    });
    expect(() => findDictionary("widget", "1", ["dir1"], readFile)).toThrow(
      'overlay names a key widget@1 no longer has: "db-charset"'
    );
  });

  it("overlay-sets-default -> rejected as an unknown field", () => {
    const readFile = filesWith({
      "dir1/widget@1.overlay.yml": `
product: widget
version: "1"
parameters:
  db:
    default: mysql
`,
    });
    expect(() => findDictionary("widget", "1", ["dir1"], readFile)).toThrow(/unknown field "default"/);
  });

  it("two overlays supplying the SAME language of the SAME key -> rejected", () => {
    const readFile = filesWith({
      "dir1/widget@1.overlay.yml": OVERLAY_YAML,
      "dir2/widget@1.overlay.yml": `
product: widget
version: "1"
parameters:
  db:
    description:
      ja: 二重翻訳。
`,
    });
    expect(() => findDictionary("widget", "1", ["dir1", "dir2"], readFile)).toThrow(/two overlays both supply ja for "db"/);
  });

  it("two overlays supplying DIFFERENT languages of the SAME key -> merge, not an error", () => {
    const readFile = filesWith({
      "dir1/widget@1.overlay.yml": `
product: widget
version: "1"
parameters:
  db:
    description:
      ja: 使用するデータベースベンダー。
`,
      "dir2/widget@1.overlay.yml": `
product: widget
version: "1"
provenance: official
parameters:
  db:
    docs_url: https://widget.example/docs#db
`,
    });
    const doc = findDictionary("widget", "1", ["dir1", "dir2"], readFile)!;
    expect(doc.parameters.db.description).toEqual({ en: "The database vendor.", ja: "使用するデータベースベンダー。" });
    expect(doc.parameters.db.docs_url).toBe("https://widget.example/docs#db");
  });

  it("overlay in a SECOND metadataDir overlays a base found in the FIRST", () => {
    const readFile = filesWith({ "dir2/widget@1.overlay.yml": OVERLAY_YAML });
    const doc = findDictionary("widget", "1", ["dir1", "dir2"], readFile)!;
    expect(doc.parameters.db.description).toEqual({ en: "The database vendor.", ja: "使用するデータベースベンダー。" });
  });

  it("overlay with no base -> hard error", () => {
    const readFile = (p: string): string | null => (p === "dir1/ghost@1.overlay.yml" ? OVERLAY_YAML.replace(/widget/g, "ghost") : null);
    expect(() => findDictionary("ghost", "1", ["dir1"], readFile)).toThrow(/no base dictionary ghost@1\.yml exists/);
  });

  it("overlay declaring a different product/version than its base -> error", () => {
    const readFile = filesWith({
      "dir1/widget@1.overlay.yml": `
product: widget
version: "2"
parameters: {}
`,
    });
    expect(() => findDictionary("widget", "1", ["dir1"], readFile)).toThrow(/product\/version must match its base/);
  });
});

// parseOverlay: strict structural validation, independent of the merge — a
// new format with no installed base to break, so unlike parseDictionary's lax
// four-field check it rejects anything it doesn't recognize outright.
describe("parseOverlay", () => {
  it("round-trips a well-formed overlay", () => {
    const doc = parseOverlay(
      "o.yml",
      `
product: widget
version: "1"
provenance: community
parameters:
  db:
    description: { ja: 訳 }
`
    );
    expect(doc.product).toBe("widget");
    expect(doc.parameters.db.description).toEqual({ ja: "訳" });
  });

  it("rejects an unknown top-level field, with a did-you-mean hint for a close typo", () => {
    expect(() =>
      parseOverlay(
        "o.yml",
        `
product: widget
version: "1"
provenence: community
parameters: {}
`
      )
    ).toThrow(/unknown field "provenence".*did you mean "provenance"/s);
  });

  it("rejects an unknown per-entry field (e.g. scope, group — product facts the overlay may not set)", () => {
    expect(() =>
      parseOverlay(
        "o.yml",
        `
product: widget
version: "1"
parameters:
  db:
    group: Database
`
      )
    ).toThrow(/parameter "db" has unknown field "group"/);
  });
});

// One control of the product's own screen, writing several settings — see
// types.ts's `composite`. A product fact, so it travels the same way every
// other product fact does.
describe("a control the dictionary states", () => {
  const provider = getMetadataProvider("dictionary")!;
  const CONTROL = {
    control: { en: "Brute Force Mode", ja: "ブルートフォースモード" },
    description: { en: "What happens when one is detected.", ja: "検出時に何が起きるかを指定します。" },
    of: ["bruteForceProtected", "permanentLockout"],
    modes: [
      { label: { en: "Disabled", ja: "無効" }, values: { bruteForceProtected: "false", permanentLockout: "false" } },
      { label: { en: "Lockout", ja: "ロックアウト" }, values: { bruteForceProtected: "true", permanentLockout: "false" } },
    ],
  };

  it("carries it to the row, values untouched", () => {
    const r = provider.resolve({ key: "bruteForceProtected", binding: binding({ composite: CONTROL }) }, ctx());
    expect(r!.composite!.of).toEqual(["bruteForceProtected", "permanentLockout"]);
    expect(r!.composite!.modes[0]!.values).toEqual({ bruteForceProtected: "false", permanentLockout: "false" });
  });

  it("resolves its words to the language this product's screens are read in", () => {
    // The control's name, its help and every choice's name are the PRODUCT's
    // own words, read off the same screen as the label beside them — so a
    // binding that declares `lang` moves them with everything else it supplies.
    const r = provider.resolve(
      { key: "bruteForceProtected", binding: binding({ composite: CONTROL }, { lang: "en" }) },
      ctx({ lang: "ja" })
    );
    expect(r!.composite!.control).toBe("Brute Force Mode");
    expect(r!.composite!.description).toBe("What happens when one is detected.");
    expect(r!.composite!.modes.map((m) => m.label)).toEqual(["Disabled", "Lockout"]);
    // …and a value is not a word.
    expect(r!.composite!.modes[0]!.values.bruteForceProtected).toBe("false");
  });

  it("keeps both languages when the project declared none", () => {
    const r = provider.resolve({ key: "bruteForceProtected", binding: binding({ composite: CONTROL }) }, ctx());
    expect(pickLang(r!.composite!.control, "ja")).toBe("ブルートフォースモード");
    expect(pickLang(r!.composite!.control, "en")).toBe("Brute Force Mode");
  });

  it("is the extraction's to state and never an overlay's", () => {
    // A community guess at which fields a control writes, and at what values,
    // is indistinguishable from the product's own list — the same rule
    // `options` follows.
    expect(() =>
      parseOverlay(
        "o.yml",
        `
product: widget
version: "1"
parameters:
  bruteForceProtected:
    composite:
      control: { en: Brute Force Mode }
      of: [bruteForceProtected, permanentLockout]
      modes: []
`
      )
    ).toThrow(/composite/);
  });
});

// A shared dictionary repository arranges its files as it likes; the loader
// finds them by NAME below each metadata dir.
describe("findDictionary: subdirectories of a metadata dir", () => {
  const dict = (product: string, mark: string): string =>
    `product: ${product}\nversion: "1"\nparameters:\n  k:\n    description: ${mark}\n`;
  const overlay = (product: string, lang: "en" | "ja", mark: string): string =>
    `product: ${product}\nversion: "1"\nparameters:\n  k:\n    description:\n      ${lang}: ${mark}\n`;

  // A fake tree: a path is a directory when some file lives beneath it.
  function tree(files: Record<string, string>) {
    const readFile = (p: string): string | null => files[p] ?? null;
    const listDir = (p: string): string[] | null => {
      const prefix = p + "/";
      const names = new Set<string>();
      for (const f of Object.keys(files)) if (f.startsWith(prefix)) names.add(f.slice(prefix.length).split("/")[0]);
      return names.size === 0 ? null : [...names];
    };
    return { readFile, listDir };
  }

  it("finds a dictionary at any depth, whatever the directories are called", () => {
    const { readFile, listDir } = tree({ "d/a/b/c/widget@1.yml": dict("widget", "deep") });
    expect(findDictionary("widget", "1", ["d"], readFile, listDir)?.parameters.k.description).toBe("deep");
  });

  it("without listDir only the top level is opened, as before", () => {
    const { readFile } = tree({ "d/sub/widget@1.yml": dict("widget", "x") });
    expect(findDictionary("widget", "1", ["d"], readFile)).toBeUndefined();
  });

  it("two copies under one dir are an error naming both paths", () => {
    const { readFile, listDir } = tree({
      "d/a/widget@1.yml": dict("widget", "one"),
      "d/b/widget@1.yml": dict("widget", "two"),
    });
    expect(() => findDictionary("widget", "1", ["d"], readFile, listDir)).toThrow(/d\/a\/widget@1\.yml, d\/b\/widget@1\.yml/);
  });

  it("a top-level copy and a nested one under the same dir are also ambiguous", () => {
    const { readFile, listDir } = tree({
      "d/widget@1.yml": dict("widget", "one"),
      "d/a/widget@1.yml": dict("widget", "two"),
    });
    expect(() => findDictionary("widget", "1", ["d"], readFile, listDir)).toThrow(/2 copies/);
  });

  it("between dirs the earlier one still wins, nested or not", () => {
    const { readFile, listDir } = tree({
      "shared/x/widget@1.yml": dict("widget", "shared"),
      "local/widget@1.yml": dict("widget", "local"),
    });
    expect(findDictionary("widget", "1", ["shared", "local"], readFile, listDir)?.parameters.k.description).toBe("shared");
    expect(findDictionary("widget", "1", ["local", "shared"], readFile, listDir)?.parameters.k.description).toBe("local");
  });

  it("gathers every overlay, from every dir and several under one", () => {
    const { readFile, listDir } = tree({
      "d/widget@1.yml": dict("widget", "base").replace("description: base", "description: base"),
      "d/a/widget@1.overlay.yml": overlay("widget", "ja", "日本語"),
      "d/b/widget@1.overlay.yml": overlay("widget", "en", "unused"),
    });
    // en is already supplied by the base string, so the second overlay is
    // reported — proving it was read — and the first alone would merge fine.
    expect(() => findDictionary("widget", "1", ["d"], readFile, listDir)).toThrow(/d\/b\/widget@1\.overlay\.yml/);
  });

  it("does not enter dot-directories", () => {
    const { readFile, listDir } = tree({ "d/.git/widget@1.yml": dict("widget", "x") });
    expect(findDictionary("widget", "1", ["d"], readFile, listDir)).toBeUndefined();
  });

  it("an overlay below a dir with no base anywhere is still reported", () => {
    const { readFile, listDir } = tree({ "d/a/widget@1.overlay.yml": overlay("widget", "ja", "x") });
    expect(() => findDictionary("widget", "1", ["d"], readFile, listDir)).toThrow(/no base dictionary/);
  });
});
