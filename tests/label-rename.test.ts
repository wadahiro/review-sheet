import { describe, it, expect } from "bun:test";
import { diffSheets, labelRestyledOnly, DOC_FIELDS, SPEC_FIELDS } from "../src/diff";
import { buildDiffModel } from "../src/diffview";
import type { SheetData } from "../src/prompt";

type Sheets = SheetData["sheets"];
const sheets = (params: Record<string, unknown>[]): Sheets => [
  { name: "S", categories: [{ name: "C", params: params as never }] },
];
const only = (r: ReturnType<typeof diffSheets>) => r.sheets[0].categories[0].params[0];

// WHAT THE PRODUCT CALLS A SETTING is the heading a row is drawn under and the
// name an operator looks for in the product's own screens, so a release that
// renames one has changed something a reviewer acts on — and until this existed
// the comparison compared it not at all and reported the row unchanged.
describe("a renamed setting", () => {
  it("reports the product's new name as a spec change, naming the field", () => {
    const from = sheets([{ key: "k", value: "1", label: "Always display in console" }]);
    const to = sheets([{ key: "k", value: "1", label: "Always display in menu" }]);
    const p = only(diffSheets(from, to));
    expect(p.changed).toEqual(["spec"]);
    expect(p.fields).toContainEqual({ field: "label", from: "Always display in console", to: "Always display in menu" });
  });

  it("is not prose: a rename must not be filterable away with the translation churn", () => {
    const r = diffSheets(sheets([{ key: "k", label: "Realm id" }]), sheets([{ key: "k", label: "Realm name" }]));
    expect(only(r).changed).not.toContain("doc");
    expect(r.summary.docOnly).toBe(0);
  });

  it("compares on one language, so a translation a newer dictionary adds is not a rename", () => {
    const from = sheets([{ key: "k", label: { en: "Bind type" } }]);
    const to = sheets([{ key: "k", label: { en: "Bind type", ja: "X" } }]);
    expect(only(diffSheets(from, to)).changed).toEqual([]);
  });

  // THE INSTRUMENT, not the product. A label comes from the admin console's
  // message bundles, so a release read without them carries none at all — and a
  // present-against-absent pair would report every named setting in the corpus
  // as renamed. Measured on the reference project: of 186 label differences
  // over shared keys, 126 are one side having none.
  it("says nothing when only one side has a name at all", () => {
    const gained = diffSheets(sheets([{ key: "k", value: "1" }]), sheets([{ key: "k", value: "1", label: "Priority" }]));
    expect(only(gained).changed).toEqual([]);
    const lost = diffSheets(sheets([{ key: "k", value: "1", label: "Priority" }]), sheets([{ key: "k", value: "1" }]));
    expect(only(lost).changed).toEqual([]);
    // …and the row is still "unchanged", not quietly "changed" with no kind.
    expect(only(gained).status).toBe("unchanged");
  });

  it("still reports a rename on a row whose value also moved", () => {
    const from = sheets([{ key: "k", value: "1", label: "Old name" }]);
    const to = sheets([{ key: "k", value: "2", label: "New name" }]);
    expect(only(diffSheets(from, to)).changed).toEqual(["value", "spec"]);
  });
});

// THE SAME WORDS, RESTYLED. A console that moves its whole vocabulary from
// Title Case to sentence case renames nothing, and 44 of the 60 differences
// that survive the one-sided rule are exactly that. Quiet, never silent.
describe("a restyled label", () => {
  const restyles: [string, string][] = [
    ["Bind Type", "Bind type"],
    ["Cache Policy", "Cache policy"],
    ["KeyTab", "Key tab"],
    ["User name", "Username"],
    ["Signed Jwt", "Signed JWT"],
    ["  Spaced  out ", "Spaced out"],
  ];
  for (const [was, now] of restyles) {
    it(`calls "${was}" -> "${now}" wording, not a product fact`, () => {
      const r = diffSheets(sheets([{ key: "k", label: was }]), sheets([{ key: "k", label: now }]));
      const p = only(r);
      expect(p.changed).toEqual(["doc"]);
      expect(r.summary.docOnly).toBe(1);
    });
  }

  it("keeps a changed word out of it, however small", () => {
    // Singular to plural is a different word, and the product's own screens say
    // the other one.
    const r = diffSheets(sheets([{ key: "k", label: "Resources" }]), sheets([{ key: "k", label: "Resource" }]));
    expect(only(r).changed).toEqual(["spec"]);
  });

  // A row that has a real spec change AND a restyled label must not attribute
  // the restyle to the product: the predicate the CLI filters its field list
  // with is the same one the kind is decided by, so the two cannot disagree.
  it("is excluded from the spec field list the CLI names", () => {
    const from = sheets([{ key: "k", label: "Use Recaptcha.net", extra: { type: "string" } }]);
    const to = sheets([{ key: "k", label: "Use recaptcha.net", extra: { type: "boolean" } }]);
    const p = only(diffSheets(from, to));
    expect(p.changed).toEqual(["spec", "doc"]);
    const named = p.fields.filter((f) => (SPEC_FIELDS as readonly string[]).includes(f.field) && !labelRestyledOnly(f)).map((f) => f.field);
    expect(named).toEqual(["type"]);
  });

  it("is a label-only predicate — no other field answers to it", () => {
    expect(labelRestyledOnly({ field: "description", from: "A b", to: "a  b" })).toBe(false);
    expect(labelRestyledOnly({ field: "label", from: "A b", to: undefined })).toBe(false);
  });
});

describe("the field lists the CLI names", () => {
  it("hold label, so neither output can claim a fixed set of fields moved", () => {
    expect(SPEC_FIELDS).toContain("label");
    expect(DOC_FIELDS).toContain("label");
  });
});

// The label is not a cell; it is the heading, with the key beneath it. So the
// row carries BOTH sides — shown the old name alone, a reader is given a name
// the new release does not use with nothing saying so, and a review targeting
// `label` reaches no cell to carry the new one.
describe("the diff rendered as a sheet", () => {
  it("puts both names in the heading, and a review beside it", () => {
    const from = sheets([{ key: "k", value: "1", label: "Admin console theme" }]);
    const to = sheets([{ key: "k", value: "1", label: "Admin theme" }]);
    const m = buildDiffModel(from, to, false);
    expect(m.sheets[0].categories[0].params![0].label).toBe("Admin console theme → Admin theme");
    const rv = m.reviews.find((r) => r.target.param === "k" && r.target.field === "label")!;
    expect(rv.changes![0]).toMatchObject({ current: "Admin console theme", suggested: "Admin theme" });
  });

  it("leaves the heading alone when no name moved", () => {
    const from = sheets([{ key: "k", value: "1", label: "Bind type" }]);
    const m = buildDiffModel(from, from, false);
    expect(m.sheets[0].categories[0].params![0].label).toBe("Bind type");
    expect(m.reviews.filter((r) => r.target.field === "label")).toHaveLength(0);
  });

  // The restyle still reaches the reader: it is quiet, not hidden.
  it("shows a restyled name in the heading too", () => {
    const m = buildDiffModel(sheets([{ key: "k", label: "Bind Type" }]), sheets([{ key: "k", label: "Bind type" }]), false);
    expect(m.sheets[0].categories[0].params![0].label).toBe("Bind Type → Bind type");
  });
});
