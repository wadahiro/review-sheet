// How a dictionary says it was READ, and every way that statement can be wrong.
//
// Each of these fails SILENTLY without the loader rule it exercises: a field
// citing a reading that is not there resolves to `undefined`, which every
// consumer reads as "nobody said", so a typo in an id turns a measured
// dictionary back into an unstamped one with no error at all.
import { describe, expect, test } from "bun:test";
import { parseDictionary, readingFor } from "../src/providers/dictionary.js";
import { qualifyingMethod } from "../src/types.js";

const doc = (body: string) => `product: p\nversion: "1"\n${body}`;

const measured = doc(`readings:
  run:
    method: effective
    locator: "\`p --dump\` on p-1"
sources:
  default: run
parameters:
  a:
    default: "1"
`);

describe("a dictionary names its instruments", () => {
  test("a field's reading resolves, and the method reaches the row", () => {
    const d = parseDictionary("d.yml", measured);
    const r = readingFor(d, d.parameters.a, "default");
    expect(r?.method).toBe("effective");
    expect(r?.locator).toBe("`p --dump` on p-1");
    // The whole point of the method: this one needs no qualifying on a sheet.
    expect(qualifyingMethod(r?.method)).toBeUndefined();
  });

  test("an entry's own source beats the document's", () => {
    const d = parseDictionary(
      "d.yml",
      doc(`readings:
  run: { method: effective, locator: "ran it" }
  book: { method: manual, locator: "the manual" }
sources:
  default: run
parameters:
  a: { default: "1" }
  b: { default: "2", sources: { default: book } }
`)
    );
    expect(readingFor(d, d.parameters.a, "default")?.method).toBe("effective");
    expect(readingFor(d, d.parameters.b, "default")?.method).toBe("manual");
    // And the one that fell back to a manual is the one a sheet must qualify.
    expect(qualifyingMethod(readingFor(d, d.parameters.b, "default")?.method)).toBe("manual");
  });

  test("a field nobody credited is unstated, which is not the strongest case", () => {
    const d = parseDictionary("d.yml", doc(`parameters:\n  a: { default: "1" }\n`));
    expect(readingFor(d, d.parameters.a, "default")).toBeUndefined();
    expect(qualifyingMethod(undefined)).toBe("unstated");
  });

  test("a dangling reading id is refused, not resolved to nothing", () => {
    expect(() =>
      parseDictionary(
        "d.yml",
        doc(`readings:
  run: { method: effective, locator: "ran it" }
sources:
  default: runn
parameters:
  a: { default: "1" }
`)
      )
    ).toThrow(/cites reading "runn".*does not declare/s);
  });

  test("a reading nothing cites is refused", () => {
    expect(() =>
      parseDictionary(
        "d.yml",
        doc(`readings:
  run: { method: effective, locator: "ran it" }
  unused: { method: manual, locator: "the manual" }
sources:
  default: run
parameters:
  a: { default: "1" }
`)
      )
    ).toThrow(/reading "unused" is declared and nothing cites it/);
  });
});

describe("which instrument may answer which question", () => {
  test("a console reading may not supply a default — the failure this exists for", () => {
    expect(() =>
      parseDictionary(
        "d.yml",
        doc(`readings:
  forms: { method: console, locator: "the admin console's form definitions" }
sources:
  default: forms
parameters:
  a: { default: "1" }
`)
      )
    ).toThrow(/console.*for its default.*prefill/s);
  });

  test("a registry reading supplies a default only with corroboration", () => {
    const body = (corr: string) =>
      doc(`readings:
  reg: { method: registry, locator: "the option registry"${corr} }
  run: { method: effective, locator: "ran it" }
sources:
  default: reg
  shipped: pkg
parameters:
  a: { default: "1" }
`).replace("  shipped: pkg\n", "");
    expect(() => parseDictionary("d.yml", body(""))).toThrow(/registry.*no `corroborated_by`/s);
    // With it, and with the observing reading it was compared against, it loads.
    const ok = parseDictionary(
      "d.yml",
      body(`, corroborated_by: { reading: run, compared: 36, agreed: 30, disagreed: [a] } `).replace(
        "  a: { default: \"1\" }",
        "  a: { default: \"1\", sources: { default: run } }\n  b: { default: \"2\" }"
      )
    );
    expect(readingFor(ok, ok.parameters.b, "default")?.method).toBe("registry");
  });

  test("a key the corroboration measured WRONG may not take its default from that reading", () => {
    expect(() =>
      parseDictionary(
        "d.yml",
        doc(`readings:
  reg:
    method: registry
    locator: "the option registry"
    corroborated_by: { reading: run, compared: 36, agreed: 30, disagreed: [pagination] }
  run: { method: effective, locator: "ran it" }
sources:
  default: reg
parameters:
  pagination: { default: "true" }
`)
      )
    ).toThrow(/"pagination" takes its default from "reg".*WRONG/s);
  });

  test("corroboration arithmetic must hold", () => {
    expect(() =>
      parseDictionary(
        "d.yml",
        doc(`readings:
  reg:
    method: registry
    locator: "r"
    corroborated_by: { reading: run, compared: 2, agreed: 2, disagreed: [a] }
  run: { method: effective, locator: "ran it" }
sources:
  default: reg
parameters:
  a: { default: "1" }
`)
      )
    ).toThrow(/claims 2 agreed and names 1 that did not, out of 2 compared/);
  });

  test("a reading cannot be corroborated by the same method", () => {
    expect(() =>
      parseDictionary(
        "d.yml",
        doc(`readings:
  reg:
    method: registry
    locator: "r"
    corroborated_by: { reading: reg2, compared: 1, agreed: 1, disagreed: [] }
  reg2: { method: registry, locator: "r2" }
sources:
  default: reg
  prefill: reg2
parameters:
  a: { default: "1", prefill: "2" }
`)
      )
    ).toThrow(/corroborated by "reg2", which used the same method \(registry\)/);
  });

  test("`shipped` must come from a file the package installs", () => {
    expect(() =>
      parseDictionary(
        "d.yml",
        doc(`readings:
  book: { method: manual, locator: "the manual" }
sources:
  shipped: book
parameters:
  a: { shipped: "4" }
`)
      )
    ).toThrow(/for `shipped`, which is by definition/);
  });
});

describe("a per-language source", () => {
  test("is allowed on a field that has languages", () => {
    const d = parseDictionary(
      "d.yml",
      doc(`readings:
  own: { method: console, locator: "this release's own console bundle" }
  later: { method: other, locator: "a later release's bundle", note: "this release's console is English-only" }
sources:
  description: { en: own, ja: later }
parameters:
  a:
    description: { en: "what it does", ja: "いまの説明" }
`)
    );
    expect(readingFor(d, d.parameters.a, "description", "en")?.method).toBe("console");
    expect(readingFor(d, d.parameters.a, "description", "ja")?.method).toBe("other");
    // Asked without a language, a split field cannot answer: crediting either
    // instrument with the other's work is the thing this shape exists to stop.
    expect(readingFor(d, d.parameters.a, "description")).toBeUndefined();
  });

  test("is refused on a field that has none", () => {
    expect(() =>
      parseDictionary(
        "d.yml",
        doc(`readings:
  run: { method: effective, locator: "ran it" }
sources:
  default: { en: run }
parameters:
  a: { default: "1" }
`)
      )
    ).toThrow(/gives `default` a per-language source.*no languages/s);
  });
});

describe("what is in force when nobody sets the key", () => {
  test("an observed outcome for absence is not a default, and not the lack of one", () => {
    const d = parseDictionary(
      "d.yml",
      doc(`readings:
  run: { method: effective, locator: "ran it" }
sources:
  absence: run
parameters:
  a: { absence: passed_through }
  b: { absence: refused }
`)
    );
    expect(d.parameters.a.absence).toBe("passed_through");
    expect(d.parameters.b.absence).toBe("refused");
    expect(d.parameters.a.default).toBeUndefined();
  });

  test("two answers to it is an error naming both", () => {
    expect(() =>
      parseDictionary("d.yml", doc(`parameters:\n  a: { default: "1", absence: refused }\n`))
    ).toThrow(/absence/);
  });

  // This USED to be refused, on the grounds that a prefill with no default
  // claims the console's value is all there is to know. Real data refuted it: an
  // audit of one product's 48 settings came back with 11 keys where a reader was
  // sought and NONE answered, and the console's value is the only thing known
  // about them. Refusing that shape forced a choice between dropping what the
  // console shows — which is real information — and asserting a default nobody
  // measured. The rule conflated "nobody tried" with "tried and nothing
  // answered"; the row is REPORTED as having no default, which is this
  // project's standing answer to a gap, rather than the file being rejected.
  test("a prefill is all a dictionary knows about some keys, and that is allowed", () => {
    const d = parseDictionary(
      "d.yml",
      doc(`readings:
  forms: { method: console, locator: "the console" }
sources:
  prefill: forms
parameters:
  a: { prefill: "1" }
`)
    );
    expect(d.parameters.a.prefill).toBe("1");
    expect(d.parameters.a.default).toBeUndefined();
  });
});
