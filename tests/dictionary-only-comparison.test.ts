// A COMPARISON WHOSE BOTH SIDES ARE DICTIONARIES.
//
// A migration replaces one product with another, and neither side's settings
// are in the repository: the incumbent's config file was never checked in, the
// replacement is a managed service whose settings its provider passes through.
// The sheet's two columns can then only come from the two dictionaries.
//
// Two things stood in the way, and each was a silent wrong answer rather than
// an error. A `component:` on a binding SCOPED to a component the sheet already
// had and was otherwise dead wiring — correct for a binding that answers
// existing rows, wrong for one whose ledger IS those rows. And the components
// were counted before materialize ran, so a sheet whose only components come
// from dictionaries had them collapsed away and read as a single column.

import { describe, it, expect, beforeEach } from "bun:test";
import { stubNonBuiltInProviders } from "./only-builtin-providers.js";
import "../src/parsers/index";
import { assembleSheets, type AssembleOpts, type SheetInputs } from "../src/assemble";
import type { ParameterSheetInput, Parameter, Category } from "../src/types";

beforeEach(stubNonBuiltInProviders);

// The incumbent: its own grouping, which is the only side that has one.
const OLD = `
product: oldstore
version: "1"
provenance: extracted
coverage: full
parameters:
  naptime:
    description: { en: How long between runs }
    default: 60
    group: Autovacuum
  shared_buffers:
    description: { en: How much memory }
    default: 1024
    group: Memory
  archive_mode:
    description: { en: Whether archiving runs }
    default: "off"
    group: Archiving
`;

// The replacement: the same two settings under no grouping at all, which is
// what a managed service's engine defaults actually look like, plus one of its
// own. `archive_mode` is simply absent — the setting does not exist there.
const NEW = `
product: newstore
version: "2"
provenance: official
coverage: full
parameters:
  naptime:
    description: { en: How long between runs }
    default: 5
  shared_buffers:
    description: { en: How much memory }
    default: 1024
  instance_class_memory:
    description: { en: Sized from the instance }
    default: "GREATEST({Memory/64},3)"
`;

const PROJECT = `sheets:
  db:
    layout: categories
    categories_from: "1"
    compare_by_key: true
    compare_components: always
    unset_is_content: true
`;

// A sheet with NO files: the recipe produces one empty base and every row comes
// from a dictionary. That is the shape under test — not an edge case but the
// only shape this comparison can have.
const model = (project = PROJECT): ParameterSheetInput => {
  const files: Record<string, string> = {
    "project.yml": project,
    "meta/oldstore@1.yml": OLD,
    "meta/newstore@2.yml": NEW,
  };
  const inputs: SheetInputs[] = [
    {
      name: "db",
      filePath: "",
      sourceFile: "base.yml",
      instances: [],
      // The sheet LISTS its columns. That second statement is what tells a
      // deliberate dictionary-supplied column from a typo'd scope, which by
      // name alone is the same thing — see the guard in assemble.ts.
      componentOrder: ["1", "2"],
      layers: [{ kind: "base", entries: new Map() }],
      embedded: [],
    },
  ];
  const opts: AssembleOpts = {
    projectPath: "project.yml",
    metadataDirs: ["meta"],
    readFile: (p) => files[p] ?? null,
    strictMetadata: false,
    dictionaries: {
      db: [
        { product: "oldstore", version: "1", component: "1", materialize: true },
        { product: "newstore", version: "2", component: "2", materialize: true },
      ],
    },
  };
  return assembleSheets(inputs, opts);
};

const byComponent = (input: ParameterSheetInput): Map<string, Map<string, string | undefined>> => {
  const out = new Map<string, Map<string, string | undefined>>();
  for (const comp of input.sheets[0]!.categories ?? []) {
    const seen = new Map<string, string | undefined>();
    const walk = (cs: Category[] | undefined): void => {
      for (const c of cs ?? []) {
        for (const p of c.params ?? []) seen.set(p.key, p.default);
        walk(c.categories);
      }
    };
    for (const p of (comp as { params?: Parameter[] }).params ?? []) seen.set(p.key, p.default);
    walk(comp.categories);
    out.set(comp.name, seen);
  }
  return out;
};

describe("both columns from dictionaries", () => {
  it("makes a component the sheet had no rows for", () => {
    const sides = byComponent(model());
    expect([...sides.keys()].sort()).toEqual(["1", "2"]);
  });

  // The whole document, not one column: the component level is decided before
  // materialize runs, so a single component would have been collapsed and the
  // two ledgers stacked into one undifferentiated list.
  it("keeps both as components rather than collapsing to one", () => {
    expect(model().sheets[0]!.compare_components).toBe("always");
    expect(model().sheets[0]!.compare_by_key).toBe(true);
  });

  it("puts each dictionary's ledger in its own column", () => {
    const sides = byComponent(model());
    expect(sides.get("1")!.get("naptime")).toBe("60");
    expect(sides.get("2")!.get("naptime")).toBe("5");
    // Only the old side has it, which IS the migration finding.
    expect(sides.get("1")!.has("archive_mode")).toBe(true);
    expect(sides.get("2")!.has("archive_mode")).toBe(false);
    // …and only the new side has its own.
    expect(sides.get("1")!.has("instance_class_memory")).toBe(false);
    expect(sides.get("2")!.has("instance_class_memory")).toBe(true);
  });

  // Every row of such a sheet is unset — both columns are ledgers and neither
  // product's file is in the repository — and the viewer hides unset rows
  // behind a toggle. Without this the page opens blank under its own title,
  // which is what it did: the model had 535 rows and the reader saw none.
  it("says its unset rows are its content, or the page opens blank", () => {
    expect(model().sheets[0]!.unset_is_content).toBe(true);
    // …and only where the sheet says so: the toggle is the right default for
    // a sheet whose rows are values somebody set.
    expect(model("sheets: { db: {} }\n").sheets[0]!.unset_is_content).toBeUndefined();
  });

  // A binding naming a component the sheet has no rows for is still dead
  // wiring when it does NOT materialize — the guard this carved an exception
  // out of, kept for the case it was written for.
  it("still refuses a non-materializing binding scoped to a component that has no rows", () => {
    const inputs: SheetInputs[] = [
      { name: "db", filePath: "", sourceFile: "base.yml", instances: [], layers: [{ kind: "base", entries: new Map() }], embedded: [] },
    ];
    const files: Record<string, string> = { "project.yml": "sheets: { db: {} }\n", "meta/oldstore@1.yml": OLD };
    expect(() =>
      assembleSheets(inputs, {
        projectPath: "project.yml",
        metadataDirs: ["meta"],
        readFile: (p) => files[p] ?? null,
        strictMetadata: false,
        dictionaries: { db: [{ product: "oldstore", version: "1", component: "nope" }] },
      })
    ).toThrow(/has no rows for/);
  });
});
