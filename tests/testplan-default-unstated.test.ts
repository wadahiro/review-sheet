// A row that says "the product's own default is in force" while NOBODY STATED
// what that default is.
//
// `materialize`'s no-default gate (assemble.ts) normally drops such an entry,
// and `DictionaryMaterialize.includeNoDefault` opts a binding back in — for the
// honest reason recorded in materialize.test.ts: some entries have a real
// behaviour the dictionary merely failed to record. What was never decided is
// what the TEST PLAN should then claim about them, and the answer it gave was
// the worst available one: `kindOf` filed them as `default-in-force`, whose
// verdict for "the file does not carry the key" is PASS. So an unset row with
// nothing behind it collected a green check, from a file that says nothing and
// from a document that says nothing alike.
//
// Seen red before the fix, through the real path — materialize builds the row,
// buildTestPlan derives the item, judgeFiles reads a collected file:
//
//   file branch     -> {"status":"pass","detail":"deployed file"}
//   document branch -> {"status":"pass","detail":"GET /c"}

import { describe, it, expect, beforeEach } from "bun:test";
import { stubNonBuiltInProviders } from "./only-builtin-providers.js";
import "../src/parsers/index";
import { assembleSheets, type AssembleOpts, type SheetInputs } from "../src/assemble";
import { buildTestPlan } from "../src/testplan";
import { judgeFiles, type Observation } from "../src/judge";
import type { ParameterSheetInput, Parameter, Category } from "../src/types";

beforeEach(stubNonBuiltInProviders);

const CONF = "/etc/demodb/demodb.conf";

// One entry WITH a documented default and one WITHOUT, so every assertion below
// has its own control: whatever happens to `accept_filter` must not happen to
// `max_conn`.
const DICT = `
product: demodb
version: "1"
provenance: extracted
coverage: full
parameters:
  max_conn:
    description: { en: Maximum connections }
    default: 100
    group: Connections
  accept_filter:
    description: { en: OS-specific accept filter — no documented default }
    group: Connections
`;

const PROJECT = `
params:
  db_port:
    category: Tuning
`;

const files: Record<string, string> = { "project.yml": PROJECT, "meta/demodb@1.yml": DICT };

const opts = (): AssembleOpts => ({
  projectPath: "project.yml",
  metadataDirs: ["meta"],
  readFile: (p) => files[p] ?? null,
  strictMetadata: false,
  dictionaries: { db: [{ product: "demodb", version: "1", key_prefix: "db_", materialize: { includeNoDefault: true } }] },
});

const inputs = (withFile = true): SheetInputs[] => [
  {
    name: "db",
    ...(withFile ? { filePath: CONF, sourceFile: "base.yml" } : {}),
    instances: ["stg"],
    layers: [{ kind: "base", entries: new Map([["db_port", { value: "5432", source: { file: "base.yml", line: 1 } }]]) }],
    embedded: [],
  },
];

// `test:` is a DECLARATION a spec makes about the sheet (how this unit is
// tested), not anything the assembler derives, so it is set on the model the
// way the spec layer sets it — buildTestPlan refuses a unit nobody declared.
const model = (withFile = true): ParameterSheetInput => {
  const input = assembleSheets(inputs(withFile), opts());
  input.sheets[0]!.test = { method: { en: "read the deployed file" } };
  return input;
};

const paramsOf = (input: ParameterSheetInput): Parameter[] => {
  const out: Parameter[] = [];
  const walk = (cats: Category[]): void => {
    for (const c of cats) {
      out.push(...(c.params ?? []));
      walk(c.categories ?? []);
    }
  };
  for (const sh of input.sheets) walk(sh.categories ?? []);
  return out;
};

const obs = (text: string): Observation[] => [
  { environment: "stg", collected_at: "2026-12-04T00:00:00Z", hosts: { web01: { files: { [CONF]: text } } } },
];

describe("materialize emits the row this is about", () => {
  it("carries accept_filter as origin default with no default of its own", () => {
    const p = paramsOf(model()).find((x) => x.key === "accept_filter");
    expect(p).toBeDefined();
    expect(p!.origin).toBe("default");
    expect(p!.default).toBeUndefined();
    // Its control: the same ledger's entry that DOES state one.
    expect(paramsOf(model()).find((x) => x.key === "max_conn")!.default).toBe("100");
  });
});

describe("the plan's claim about such a row", () => {
  const itemFor = (key: string) => buildTestPlan(model()).plan.items.find((i) => i.target.key === key);

  it("does not call it a default-in-force check", () => {
    const i = itemFor("accept_filter");
    expect(i).toBeDefined();
    expect(i!.kind).toBe("default-unstated");
    expect(i!.expected).toBeUndefined();
  });

  it("still calls the entry that HAS a default a default-in-force check", () => {
    const i = itemFor("max_conn");
    expect(i!.kind).toBe("default-in-force");
    expect(i!.expected).toBe("100");
  });
});

describe("the judge's verdict on such a row", () => {
  const verdict = (key: string, text: string) => {
    const got = judgeFiles(buildTestPlan(model()).plan, obs(text), { at: "X", lang: "en" });
    return got.results.find((r) => r.target.key === key)!;
  };

  // THE HOLE. A file that says nothing cannot establish a default nobody
  // stated, and "pass" is the one answer that claims it did.
  it("does not pass on a file that says nothing", () => {
    const v = verdict("accept_filter", "port = 5432\nmax_conn = 100\n");
    expect(v.status).toBe("not_run");
    expect(v.reason).toContain("no default");
  });

  // …and the fail arm is NOT thrown away with it: a row the sheet says nobody
  // set, which the file DOES set, is wrong whatever the default is.
  it("still fails when the file sets the key after all", () => {
    const v = verdict("accept_filter", "port = 5432\naccept_filter = httpready\n");
    expect(v.status).toBe("fail");
    expect(v.actual).toBe("httpready");
  });

  // The control, unmoved: a stated default IS confirmed by the file's silence.
  it("leaves a stated default passing on the same silence", () => {
    expect(verdict("max_conn", "port = 5432\nother = 1\n").status).toBe("pass");
  });
});

// The judge answers an unset row from a FILE or from a DOCUMENT (a product that
// reports its own configuration), and the two are separate code paths with the
// same hole: silence read as confirmation. A sheet bound to a document is the
// common shape for exactly the products this came up on — a component's
// settings are returned by an API, never written in a file we author.
describe("the same row, judged from a document", () => {
  // A sheet with NO deployed file of its own: its rows are answered by the
  // product's own report of its configuration, which is the only channel a
  // component's settings have.
  const docModel = (): ParameterSheetInput => model(false);
  const docObs = (body: Record<string, string>): Observation[] => [
    {
      environment: "stg",
      collected_at: "2026-12-04T00:00:00Z",
      hosts: { h1: { files: {}, documents: [{ sheet: "db", format: "json", how: "GET /config", text: JSON.stringify(body) }] } },
    },
  ];
  const verdict = (key: string, body: Record<string, string>) => {
    const got = judgeFiles(buildTestPlan(docModel()).plan, docObs(body), { at: "X", lang: "en" });
    return got.results.find((r) => r.target.key === key)!;
  };

  it("does not pass on a document that does not carry the key", () => {
    const v = verdict("accept_filter", { max_conn: "100" });
    expect(v.status).toBe("not_run");
    expect(v.reason).toContain("no default");
  });

  // NOT the file branch's fail arm, and the difference is the channel's: a
  // product's report carries the fields nobody set, at the value it applies to
  // them, so a value here is not evidence anybody wrote it. There is nothing to
  // judge — and the value still reaches the record, which is what lets a reader
  // settle the row the dictionary could not.
  it("carries what the product reports, and judges nothing against it", () => {
    const v = verdict("accept_filter", { accept_filter: "httpready" });
    expect(v.status).toBe("not_run");
    expect(v.actual).toBe("httpready");
    expect(v.reason).toContain("httpready");
  });

  it("leaves a stated default passing on a document that omits it", () => {
    expect(verdict("max_conn", { other: "1" }).status).toBe("pass");
  });
});
