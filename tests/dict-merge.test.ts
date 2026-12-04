// Two readings of one product, merged.
//
// Checked against the real pair this was built for: `sshd -T` reports 100
// settings with every default and no description; sshd_config(5) documents 112
// with every description and no default. Merged, 112 entries carry both. The
// numbers below are fixtures, but each rule here is one the real pair exercised
// — including the one that only showed up ON the real pair, that the two
// channels spell the same setting differently.

import { describe, it, expect } from "bun:test";
import { mergeDictionaries, DictionaryMergeError } from "../src/dict-merge";
import type { DictionaryDoc } from "../src/providers/dictionary";

const doc = (parameters: DictionaryDoc["parameters"], over: Partial<DictionaryDoc> = {}): DictionaryDoc => ({
  product: "p",
  version: "1",
  parameters,
  ...over,
});

describe("merging two readings of one product", () => {
  it("takes the field the other reading left empty", () => {
    const { doc: out, report } = mergeDictionaries(
      doc({ Port: { description: { en: "The port" } } }),
      doc({ Port: { default: "22", type: "int" } })
    );
    expect(out.parameters.Port).toEqual({ description: { en: "The port" }, default: "22", type: "int" });
    expect(report.filled).toEqual({ default: 1, type: 1 });
  });

  it("keeps the first reading's field where both have one", () => {
    const { doc: out } = mergeDictionaries(doc({ Port: { default: "22" } }), doc({ Port: { default: "22" } }));
    expect(out.parameters.Port!.default).toBe("22");
  });

  // Two readings of ONE build disagreeing about a default means one of them is
  // wrong about it, and picking silently is how a sheet asserts a default the
  // product does not have.
  it("refuses when they disagree, naming every field", () => {
    expect(() =>
      mergeDictionaries(
        doc({ Port: { default: "22" }, X11Forwarding: { default: "no" } }),
        doc({ Port: { default: "2222" }, X11Forwarding: { default: "yes" } })
      )
    ).toThrow(/disagree about 2 field/);
  });

  // The rule the real pair forced: `sshd -T` says `addressfamily`,
  // sshd_config(5) says `AddressFamily`. Matched exactly as the binder matches,
  // or the dictionary would hold two entries the binder considers one key.
  it("matches a setting the two readings spell differently", () => {
    const { doc: out, report } = mergeDictionaries(
      doc({ AddressFamily: { description: { en: "which family" } } }),
      doc({ addressfamily: { default: "any" } })
    );
    expect(Object.keys(out.parameters)).toEqual(["AddressFamily"]);
    expect(out.parameters.AddressFamily!.default).toBe("any");
    expect(report.matchedByNormalization).toBe(1);
  });

  it("reports what only one reading had, rather than dropping it", () => {
    const { doc: out, report } = mergeDictionaries(
      doc({ Port: { default: "22" } }),
      doc({ AcceptEnv: { description: { en: "list-valued, unreported when unset" } } })
    );
    expect(report.onlyInFirst).toEqual(["Port"]);
    expect(report.onlyInSecond).toEqual(["AcceptEnv"]);
    expect(Object.keys(out.parameters).sort()).toEqual(["AcceptEnv", "Port"]);
  });

  // Two keys of the second reading collapsing onto one of the first is a
  // question only its author can settle — the same refusal an ambiguous bind
  // makes.
  it("refuses when normalization makes two keys of the second one", () => {
    expect(() =>
      mergeDictionaries(doc({ log_level: { description: { en: "x" } } }), doc({ LogLevel: { default: "INFO" }, loglevel: { default: "INFO" } }))
    ).toThrow(/match more than one key/);
  });

  it("refuses two products", () => {
    expect(() => mergeDictionaries(doc({}), doc({}, { product: "other" }))).toThrow(DictionaryMergeError);
  });

  // A dictionary is pinned to one build, and two builds' defaults are not
  // interchangeable — merging them would produce a document true of neither.
  it("refuses two builds", () => {
    expect(() => mergeDictionaries(doc({}), doc({}, { version: "2" }))).toThrow(/one build/);
  });

  // A merge adds entries; it never proves the union covers the product, so the
  // weaker claim has to survive it.
  it("does not promote a coverage claim", () => {
    const { doc: out } = mergeDictionaries(
      doc({ Port: {} }, { coverage: "partial" }),
      doc({ Port: {} }, { coverage: "full" })
    );
    expect(out.coverage).toBe("partial");
  });

  // The case the test above passed for the wrong reason: a first reading that
  // claims nothing must not come out claiming what the second did.
  it("makes no coverage claim the first reading did not make", () => {
    const { doc: out } = mergeDictionaries(doc({ Port: {} }), doc({ Port: {} }, { coverage: "full" }));
    expect(out.coverage).toBeUndefined();
  });
});

// WHICH READING ESTABLISHED A DEFAULT, kept through the merge.
//
// This merge exists because one product answers two questions through two
// channels: the product itself says what a setting defaults to, its
// documentation says what it means. Those two channels are two different
// INSTRUMENTS, which is what `readings` is for — and this function is the one
// place in the tool where two readings of one product meet, so BOTH travel into
// the merged document and every field taken from the second says so.
//
// The document-level `sources` is not inherited, exactly as `coverage` is not.
// Without that, merging a `pg_settings` dump with a man page credited the man
// page's defaults to the dump, or the reverse — and the sheet shows a reading
// wearing another's appearance, which is the failure all of this removes.
describe("which instrument answered, through a merge", () => {
  const ran = (): DictionaryDoc => ({
    product: "p",
    version: "1",
    readings: { run: { method: "effective", locator: "ran it" } },
    sources: { default: "run" },
    parameters: { a: { default: "1" }, b: { description: { en: "B" } } },
  });
  const read = (): DictionaryDoc => ({
    product: "p",
    version: "1",
    readings: { book: { method: "manual", locator: "the manual" } },
    sources: { default: "book", description: "book" },
    parameters: { b: { default: "2", description: { en: "B" } }, c: { default: "3" } },
  });

  it("credits a field the other reading supplied to that reading", () => {
    const { doc } = mergeDictionaries(ran(), read());
    // Both instruments travel, under the ids they were declared with.
    expect(doc.readings!.run!.method).toBe("effective");
    expect(doc.readings!.book!.method).toBe("manual");
    // The document still credits the FIRST reading, which names it.
    expect(doc.sources).toEqual({ default: "run" });
    // …filled into an entry the first reading already had
    expect(doc.parameters.b!.default).toBe("2");
    expect(doc.parameters.b!.sources!.default).toBe("book");
    // …and in an entry only the second reading has
    expect(doc.parameters.c!.sources!.default).toBe("book");
    // The first reading's own default needs no override.
    expect(doc.parameters.a!.sources).toBeUndefined();
  });

  it("never inherits the document-level credit from the second reading", () => {
    const first = ran();
    delete first.sources;
    const { doc } = mergeDictionaries(first, read());
    expect(doc.sources).toBeUndefined();
    // …and the entries the second reading answered for still say so.
    expect(doc.parameters.c!.sources!.default).toBe("book");
  });

  // Two readings of one product plausibly both call theirs `manpage`, so the
  // ids are kept where free and suffixed where they collide — deterministically,
  // because a credit that silently pointed at the OTHER document's instrument
  // would be the same wrong claim one layer in.
  it("keeps both instruments when the two documents name theirs alike", () => {
    const a: DictionaryDoc = {
      product: "p",
      version: "1",
      readings: { src: { method: "effective", locator: "ran it" } },
      sources: { default: "src" },
      parameters: { a: { default: "1" } },
    };
    const b: DictionaryDoc = {
      product: "p",
      version: "1",
      readings: { src: { method: "manual", locator: "the manual" } },
      sources: { default: "src" },
      parameters: { c: { default: "3" } },
    };
    const { doc } = mergeDictionaries(a, b);
    expect(doc.readings!.src!.method).toBe("effective");
    expect(doc.readings!["src:2"]!.method).toBe("manual");
    expect(doc.parameters.c!.sources!.default).toBe("src:2");
  });
});
