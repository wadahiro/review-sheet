// THE BASIS, FROM THE DICTIONARY TO THE RECORD.
//
// `default` says what is in force when nobody sets the key; `default_basis`
// says how strongly that is known (types.ts's DefaultBasis). The claim is only
// worth what the evidence behind it is worth, and for as long as one field
// carried both, a value measured on a running product and a value copied out of
// a manual were the same cell on the sheet — measured on one product's own
// component registry, 6 of 36 declared defaults were not what it applies.
//
// So the fact has to travel: dictionary -> binding -> enrich -> the row -> the
// plan item -> the words of the verdict. Each hop is a place it was silently
// dropped before this test existed.

import { describe, it, expect, beforeEach } from "bun:test";
import { stubNonBuiltInProviders } from "./only-builtin-providers.js";
import "../src/parsers/index";
import { assembleSheets, type AssembleOpts, type SheetInputs } from "../src/assemble";
import { buildTestPlan } from "../src/testplan";
import { judgeFiles, type Observation } from "../src/judge";
import { renderTestDoc } from "../src/testdoc";
import type { ParameterSheetInput, Parameter, Category } from "../src/types";

beforeEach(stubNonBuiltInProviders);

const CONF = "/etc/demodb/demodb.conf";

const dict = (docBasis: string, entryBasis = ""): string => `
product: demodb
version: "1"
provenance: extracted
coverage: full
${docBasis}
parameters:
  max_conn:
    description: { en: Maximum connections }
    default: 100
    group: Connections
  work_mem:
    description: { en: Working memory }
    default: 4MB
    group: Connections
  shared_buffers:
    description: { en: Shared buffers }
    default: 128MB
    group: Connections
${entryBasis}
`;

const model = (docBasis: string, entryBasis = ""): ParameterSheetInput => {
  const files: Record<string, string> = {
    "project.yml": "params:\n  db_port:\n    category: Tuning\n  db_max_conn:\n    category: Tuning\n",
    "meta/demodb@1.yml": dict(docBasis, entryBasis),
  };
  const inputs: SheetInputs[] = [
    {
      name: "db",
      filePath: CONF,
      sourceFile: "base.yml",
      instances: ["stg"],
      layers: [
        {
          kind: "base",
          entries: new Map([
            ["db_port", { value: "5432", source: { file: "base.yml", line: 1 } }],
            // Bound to the dictionary's `max_conn` by the key prefix, so this
            // row reaches its entry through bindKey — the OTHER of the two
            // paths a binding is built on, and the one materialize never takes.
            ["db_max_conn", { value: "200", source: { file: "base.yml", line: 2 } }],
          ]),
        },
      ],
      embedded: [],
    },
  ];
  const opts: AssembleOpts = {
    projectPath: "project.yml",
    metadataDirs: ["meta"],
    readFile: (p) => files[p] ?? null,
    strictMetadata: false,
    dictionaries: { db: [{ product: "demodb", version: "1", key_prefix: "db_", materialize: true }] },
  };
  const input = assembleSheets(inputs, opts);
  input.sheets[0]!.test = { method: { en: "read the deployed file" } };
  return input;
};

const rowOf = (input: ParameterSheetInput, key: string): Parameter | undefined => {
  const out: Parameter[] = [];
  const walk = (cs: Category[]): void => {
    for (const c of cs) {
      out.push(...(c.params ?? []));
      walk(c.categories ?? []);
    }
  };
  walk(input.sheets[0]!.categories ?? []);
  return out.find((p) => p.key === key);
};

const obs = (): Observation[] => [
  { environment: "stg", collected_at: "2026-12-04T00:00:00Z", hosts: { web01: { files: { [CONF]: "port = 5432\nother = 1\n" } } } },
];

const verdict = (input: ParameterSheetInput, key: string) =>
  judgeFiles(buildTestPlan(input).plan, obs(), { at: "X", lang: "en" }).results.find((r) => r.target.key === key)!;

describe("from the dictionary to the row", () => {
  it("fills the document's basis onto every materialized row", () => {
    expect(rowOf(model("defaults_basis: applied"), "work_mem")!.default_basis).toBe("applied");
  });

  it("lets an entry override it, which is what a partly-measured dictionary needs", () => {
    const m = model("defaults_basis: applied", "    default_basis: declared");
    expect(rowOf(m, "work_mem")!.default_basis).toBe("applied");
    expect(rowOf(m, "shared_buffers")!.default_basis).toBe("declared");
  });

  // TWO paths build a binding: `bindKey` matches a project key to an entry,
  // and materialize invents a row from an entry nobody matched. A document's
  // facts have to arrive on both, and they were attached on one — which is how
  // `defaults_from` came to be missing on every materialized row while working
  // perfectly on the authored ones beside them.
  it("fills it onto a row the project sets, which binds by key", () => {
    const m = model("defaults_basis: applied");
    const authored = rowOf(m, "db_max_conn")!;
    expect(authored.value).toBe("200");
    expect(authored.default).toBe("100");
    expect(authored.default_basis).toBe("applied");
  });

  // The bug this constructor was extracted over, pinned: `defaults_from` names
  // the shipped file a default was read from (logrotate's `rotate 4` comes from
  // /etc/logrotate.conf, not from the man page's 0), and it reached authored
  // rows while being dropped from every materialized one — which is where a
  // full-inventory dictionary's rows come from in the first place.
  it("carries the file a shipped default was read from onto a materialized row", () => {
    const m = model("defaults_basis: shipped\ndefaults_from: /etc/demodb/demodb.conf");
    expect(rowOf(m, "work_mem")!.default_from).toBe("/etc/demodb/demodb.conf");
    expect(rowOf(m, "db_max_conn")!.default_from).toBe("/etc/demodb/demodb.conf");
  });

  it("leaves the row saying nothing when the dictionary says nothing", () => {
    expect(rowOf(model(""), "work_mem")!.default_basis).toBeUndefined();
  });
});

describe("onto the plan, which travels without the model", () => {
  const itemFor = (input: ParameterSheetInput, key: string) =>
    buildTestPlan(input).plan.items.find((i) => i.target.key === key);

  it("carries the basis on the item that rests on it", () => {
    expect(itemFor(model("defaults_basis: shipped\ndefaults_from: /etc/demodb/demodb.conf"), "work_mem")!.basis).toBe("shipped");
  });

  // A row this project SETS is checked against its own value, so no default is
  // behind its verdict and a basis on it would be a fact about nothing.
  it("does not put one on a row the project sets", () => {
    expect(itemFor(model("defaults_basis: applied"), "db_port")!.basis).toBeUndefined();
  });
});

describe("into the words of the verdict", () => {
  // The pass stays — what was checked WAS checked — and the detail says which
  // half of the claim it covers.
  it("says a weak default was not verified on a running product", () => {
    const v = verdict(model("defaults_basis: declared"), "work_mem");
    expect(v.status).toBe("pass");
    expect(v.detail).toContain("declared in the product's code");
    expect(v.detail).toContain("not one verified on a running product");
  });

  it("says the same of a default taken from the documentation", () => {
    expect(verdict(model("defaults_basis: documented"), "work_mem").detail).toContain("documentation states");
  });

  // `applied` and `shipped` ARE statements about a running system and a shipped
  // file, which is what the plain wording already claims — a note there would
  // be the tool explaining itself on every row for no gain.
  it("adds nothing to a measured or shipped default", () => {
    expect(verdict(model("defaults_basis: applied"), "work_mem").detail).toBe("deployed file");
    expect(verdict(model("defaults_basis: shipped\ndefaults_from: /etc/x"), "work_mem").detail).toBe("deployed file");
  });

  // …and nothing per row when nobody stated a basis, which is EVERY row of
  // every dictionary written before the field: the clause would land on all of
  // them at once (2,396 on one real delivery) and bury the few that matter. It
  // is said once, in the summary below.
  it("adds nothing per row when the dictionary states no basis", () => {
    expect(verdict(model(""), "work_mem").detail).toBe("deployed file");
  });
});

describe("and said once, where the record stands in for these rows", () => {
  const summary = (docBasis: string): string => {
    const input = model(docBasis);
    const plan = buildTestPlan(input).plan;
    const results = judgeFiles(plan, obs(), { at: "X", lang: "en" });
    return renderTestDoc(plan, { results: results.results }, plan.units[0]!.name, {})["test:summary"]!;
  };

  // Asserted in the language the record is written in by default, which is the
  // one a reader of this document holds.
  it("counts the confirmations resting on a declaration or on prose", () => {
    const s = summary("defaults_basis: declared");
    expect(s).toContain("確認したのは「設定されていない」ことであり");
    expect(s).toContain("2 項目は製品のコード内の宣言またはドキュメント記載に基づく");
  });

  it("counts the ones whose basis the dictionary never stated", () => {
    expect(summary("")).toContain("2 項目は既定値の根拠が辞書に記載されていない");
  });

  it("says nothing of the kind when every default was measured", () => {
    expect(summary("defaults_basis: applied")).not.toContain("確認したのは「設定されていない」ことであり");
  });
});
