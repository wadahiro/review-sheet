// THE THINGS AN ENTRY CAN SAY ABOUT ABSENCE that are not a default.
//
// One value slot carried several different claims at once across the shipped
// dictionaries, and three states had no expression at all and were being
// published AS defaults: a key the write path refuses to omit, a key whose
// absence the product passes through untouched, and a value that depends on
// another setting.
//
// WHICH INSTRUMENT read a default is a separate question, answered by the
// document's `readings` — see dictionary-readings.test.ts, which covers it and
// every way the statement can be wrong.

import { describe, it, expect } from "bun:test";
import { parseDictionary, renderDictionary, type DictionaryDoc } from "../src/providers/dictionary";

const doc = (body: string): string => `product: demodb\nversion: "1"\n${body}`;
const load = (body: string): DictionaryDoc => parseDictionary("d.yml", doc(body));
const refuses = (body: string): string => {
  try {
    load(body);
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error("expected this dictionary to be refused, and it was accepted");
};

describe("what the product does with the key absent", () => {
  it("is one of two OBSERVED outcomes, and carries no default", () => {
    expect(load(`parameters:\n  a: { description: { en: A }, absence: refused }\n`).parameters.a!.absence).toBe("refused");
    expect(load(`parameters:\n  a: { description: { en: A }, absence: passed_through }\n`).parameters.a!.absence).toBe(
      "passed_through"
    );
    expect(refuses(`parameters:\n  a: { description: { en: A }, absence: refused, default: "1" }\n`)).toContain("absence");
  });

  // The two are different facts and a dictionary must not be able to blur them
  // into "something happens": `passed_through` means every consumer downstream
  // sees nothing, `refused` means the product will not start.
  it("is one of those two words and nothing else", () => {
    expect(refuses(`parameters:\n  a: { description: { en: A }, absence: true }\n`)).toContain("absence");
    expect(refuses(`parameters:\n  a: { description: { en: A }, absence: mandatory }\n`)).toContain("absence");
  });
});

describe("a value another setting decides", () => {
  it("names the deciding key and what each of its values yields", () => {
    const d = load(`parameters:
  vendor: { description: { en: Vendor }, default: other }
  member_attr:
    description: { en: Membership attribute }
    default_by:
      key: vendor
      values: { ad: cn, other: uid }
      absent: uid
`);
    expect(d.parameters.member_attr!.default_by).toEqual({ key: "vendor", values: { ad: "cn", other: "uid" }, absent: "uid" });
    expect(d.parameters.member_attr!.default).toBeUndefined();
  });

  it("refuses it beside a single default, which would pick one branch", () => {
    expect(refuses(`parameters:
  vendor: { default: other }
  a: { default: uid, default_by: { key: vendor, values: { ad: cn } } }
`)).toContain("default_by");
  });

  // The schema cannot ask this: it is a reference INTO the same document. A
  // dangling one publishes "depends on something" with nothing able to say on
  // what — the silent-typo failure the dictionary schema exists to remove.
  it("refuses a deciding key this dictionary does not have, naming it", () => {
    const msg = refuses(`parameters:
  a: { description: { en: A }, default_by: { key: vendr, values: { ad: cn } } }
`);
    expect(msg).toContain("vendr");
    expect(msg).toContain("default_by");
  });

  it("accepts a deciding key reached by one of its aliases", () => {
    const d = load(`parameters:
  vendor: { description: { en: Vendor }, default: other, aliases: [ldap_vendor] }
  a: { description: { en: A }, default_by: { key: ldap_vendor, values: { ad: cn } } }
`);
    expect(d.parameters.a!.default_by!.key).toBe("ldap_vendor");
  });
});

// The generator writes the file; a field it drops is a field the dictionary
// loses between being built and being read. Two were being dropped once, which
// is why the order is derived from the one pinned list rather than spelled out
// again here — and why `readings`/`sources` are asserted through a round trip
// rather than trusted: a document that loses them loads as unstamped, which is
// the shape that reads as a weaker claim than it is.
describe("what the renderer carries", () => {
  it("writes every document-level field it was given", () => {
    const written = renderDictionary({
      product: "demodb",
      version: "1",
      coverage: "full",
      provenance: "extracted",
      readings: {
        pkg: { method: "packaged", locator: "/etc/demodb/demodb.conf as the package installs it" },
        book: { method: "manual", locator: "the demodb manual at 1" },
      },
      sources: { shipped: "pkg", description: "book" },
      block_label: { en: "section" },
      parameters: { a: { description: { en: "A" }, shipped: "4" } },
    });
    const back = parseDictionary("d.yml", written);
    expect(back.readings!.pkg!.method).toBe("packaged");
    expect(back.readings!.pkg!.locator).toBe("/etc/demodb/demodb.conf as the package installs it");
    expect(back.sources).toEqual({ shipped: "pkg", description: "book" });
    // The header says what was run, so a reader knows before reading any entry.
    expect(written).toContain("# Reading pkg (packaged):");
    expect(back.block_label).toEqual({ en: "section" });
    expect(back.coverage).toBe("full");
  });
});
