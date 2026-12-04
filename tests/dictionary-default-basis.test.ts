// WHAT A DEFAULT IS, and HOW IT IS KNOWN, as two fields.
//
// One value slot carried several different claims at once across the shipped
// dictionaries — a value read off a running product, a value read from a file
// the distribution installs, a value a registry in the product's code declares,
// a value a manual states — and the weakest was indistinguishable from the
// strongest on the sheet. Measured on one component registry: 6 of 36 DECLARED
// defaults were not what the product applies when the key is absent.
//
// So the claim stays in `default` ("this is in force when nobody sets the key")
// and the evidence class travels beside it. Two further states had no
// expression at all and were being published AS defaults: a key the write path
// refuses to omit, and a value that depends on another setting.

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

describe("the evidence class beside the value", () => {
  it("takes a document-level basis, and an entry that overrides it", () => {
    const d = load(`defaults_basis: applied
parameters:
  a: { description: { en: A }, default: "1" }
  b: { description: { en: B }, default: "2", default_basis: declared }
`);
    expect(d.defaults_basis).toBe("applied");
    expect(d.parameters.a!.default_basis).toBeUndefined();
    expect(d.parameters.b!.default_basis).toBe("declared");
  });

  it("refuses a class nobody defined", () => {
    expect(refuses(`defaults_basis: measured\nparameters:\n  a: { default: "1" }\n`)).toContain("defaults_basis");
  });

  // A basis is how a DEFAULT is known, so it says nothing without one — and a
  // stamp on an entry that states no default is exactly how a dictionary would
  // look measured without having measured anything.
  it("refuses a basis on an entry that states no default", () => {
    expect(refuses(`parameters:\n  a: { description: { en: A }, default_basis: applied }\n`)).toContain("default");
  });

  // `shipped` is the one class whose evidence is a FILE, so the document must
  // say which file — otherwise the strongest-looking claim after `applied` is
  // the one nobody can check.
  it("requires the file when the basis is what a distribution ships", () => {
    expect(refuses(`defaults_basis: shipped\nparameters:\n  a: { default: "4" }\n`)).toContain("defaults_from");
    expect(load(`defaults_basis: shipped\ndefaults_from: /etc/demodb/demodb.conf\nparameters:\n  a: { default: "4" }\n`).defaults_from)
      .toBe("/etc/demodb/demodb.conf");
  });

  it("refuses a file named beside a basis that did not come from one", () => {
    expect(refuses(`defaults_basis: documented\ndefaults_from: /etc/demodb/demodb.conf\nparameters:\n  a: { default: "4" }\n`))
      .toContain("defaults_basis");
  });

  // Every dictionary written before the field exists names its file without a
  // basis, and must keep loading: absent is read as the weakest class, not
  // refused.
  it("leaves a dictionary that names a file and no basis alone", () => {
    const d = load(`defaults_from: /etc/demodb/demodb.conf\nparameters:\n  a: { default: "4" }\n`);
    expect(d.defaults_basis).toBeUndefined();
    expect(d.defaults_from).toBe("/etc/demodb/demodb.conf");
  });
});

describe("a key the product refuses to leave out", () => {
  it("is stated as such, and carries no default", () => {
    expect(load(`parameters:\n  a: { description: { en: A }, required: true }\n`).parameters.a!.required).toBe(true);
    expect(refuses(`parameters:\n  a: { description: { en: A }, required: true, default: "1" }\n`)).toContain("required");
  });

  it("is only ever true — a key that merely looks mandatory says nothing", () => {
    expect(refuses(`parameters:\n  a: { description: { en: A }, required: false }\n`)).toContain("required");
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
// loses between being built and being read. `defaults_from` and `block_label`
// were both being dropped, which is why the order is now derived from the one
// pinned list rather than spelled out again here.
describe("what the renderer carries", () => {
  it("writes every document-level field it was given", () => {
    const written = renderDictionary({
      product: "demodb",
      version: "1",
      coverage: "full",
      provenance: "extracted",
      defaults_basis: "shipped",
      defaults_from: "/etc/demodb/demodb.conf",
      block_label: { en: "section" },
      parameters: { a: { description: { en: "A" }, default: "4" } },
    });
    const back = parseDictionary("d.yml", written);
    expect(back.defaults_basis).toBe("shipped");
    expect(back.defaults_from).toBe("/etc/demodb/demodb.conf");
    expect(back.block_label).toEqual({ en: "section" });
    expect(back.coverage).toBe("full");
  });
});
