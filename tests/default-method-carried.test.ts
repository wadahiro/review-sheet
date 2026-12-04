// WHICH INSTRUMENT READ A DEFAULT, FROM THE DICTIONARY TO THE RECORD.
//
// `default` says what is in force when nobody sets the key; `default_method`
// says what was DONE to find that out (types.ts's ReadingMethod). The claim is
// only worth what the reading behind it is worth, and for as long as one field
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

// The instruments a case needs, by the id it cites them under. Only the ones
// CITED are declared: a reading nothing cites is refused by the loader, and
// rightly — it is an instrument nobody used.
const READING: Record<string, string> = {
  run: `  run: { method: effective, locator: "\`demodb --dump\` on demodb-1" }`,
  pkg: `  pkg: { method: packaged, locator: "/etc/demodb/demodb.conf as the package installs it" }`,
  book: `  book: { method: manual, locator: "the demodb manual at 1" }`,
  // A registry reading is admissible for a default only with corroboration, so
  // it brings the observing reading it was checked against with it — which is
  // why this one declares two.
  reg: `  reg:
    method: registry
    locator: "the option registry inside demodb-1"
    corroborated_by: { reading: run, compared: 3, agreed: 3, disagreed: [] }
  run: { method: effective, locator: "\`demodb --dump\` on demodb-1" }`,
};

// `which` is the reading ids the document cites, in a `sources:` block; the
// whole dictionary is then assembled so that exactly those are declared.
const dict = (docBasis: string, entryBasis = ""): string => {
  const ids = Object.keys(READING).filter((id) => (docBasis + entryBasis).includes(id));
  const readings = ids.length === 0 ? "" : `readings:\n${ids.map((id) => READING[id]).join("\n")}\n`;
  // A document citing a reading for `shipped` carries SHIPPED values, not
  // defaults — the loader refuses a `packaged` reading credited for a default,
  // which is the logrotate conflation (a man page documents `rotate` as 0 and
  // the file the package installs sets 4). The value in force is still the
  // shipped one, so these rows keep saying `packaged`; what changed is that the
  // document no longer claims the product applies it when the key is absent.
  const field = (docBasis + entryBasis).includes("shipped:") ? "shipped" : "default";
  const body = `
product: demodb
version: "1"
provenance: extracted
coverage: full
${readings}${docBasis}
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
  return field === "default" ? body : body.replace(/^(    )default:/gm, `$1${field}:`);
};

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
    expect(rowOf(model("sources: { default: run }"), "work_mem")!.default_method).toBe("effective");
  });

  it("lets an entry override it, which is what a partly-measured dictionary needs", () => {
    const m = model("sources: { default: run }", "    sources: { default: book }");
    expect(rowOf(m, "work_mem")!.default_method).toBe("effective");
    expect(rowOf(m, "shared_buffers")!.default_method).toBe("manual");
  });

  // TWO paths build a binding: `bindKey` matches a project key to an entry,
  // and materialize invents a row from an entry nobody matched. A document's
  // facts have to arrive on both, and they were attached on one — which is how
  // `defaults_from` came to be missing on every materialized row while working
  // perfectly on the authored ones beside them.
  it("fills it onto a row the project sets, which binds by key", () => {
    const m = model("sources: { default: run }");
    const authored = rowOf(m, "db_max_conn")!;
    expect(authored.value).toBe("200");
    expect(authored.default).toBe("100");
    expect(authored.default_method).toBe("effective");
  });

  // The bug this constructor was extracted over, pinned: `defaults_from` names
  // the shipped file a default was read from (logrotate's `rotate 4` comes from
  // /etc/logrotate.conf, not from the man page's 0), and it reached authored
  // rows while being dropped from every materialized one — which is where a
  // full-inventory dictionary's rows come from in the first place.
  it("carries the file a shipped default was read from onto a materialized row", () => {
    const m = model("sources: { shipped: pkg }");
    const file = "/etc/demodb/demodb.conf as the package installs it";
    expect(rowOf(m, "work_mem")!.default_from).toBe(file);
    expect(rowOf(m, "db_max_conn")!.default_from).toBe(file);
    // …and ONLY from a packaged reading: every other locator is a command or a
    // document, which the method itself already says, so putting it in this
    // field would make the sheet claim a file that is not one.
    expect(rowOf(model("sources: { default: run }"), "work_mem")!.default_from).toBeUndefined();
  });

  it("leaves the row saying nothing when the dictionary says nothing", () => {
    expect(rowOf(model(""), "work_mem")!.default_method).toBeUndefined();
  });
});

describe("onto the plan, which travels without the model", () => {
  const itemFor = (input: ParameterSheetInput, key: string) =>
    buildTestPlan(input).plan.items.find((i) => i.target.key === key);

  it("carries the basis on the item that rests on it", () => {
    expect(itemFor(model("sources: { shipped: pkg }"), "work_mem")!.basis).toBe("packaged");
  });

  // A row this project SETS is checked against its own value, so no default is
  // behind its verdict and a basis on it would be a fact about nothing.
  it("does not put one on a row the project sets", () => {
    expect(itemFor(model("sources: { default: run }"), "db_port")!.basis).toBeUndefined();
  });
});

describe("into the words of the verdict", () => {
  // The pass stays — what was checked WAS checked — and the detail says which
  // half of the claim it covers.
  it("says a default read from the product's own declarations was not verified in force", () => {
    const v = verdict(model("sources: { default: reg }"), "work_mem");
    expect(v.status).toBe("pass");
    expect(v.detail).toContain("read from a declaration inside the product");
    expect(v.detail).toContain("not verified as the value it applies when the key is absent");
  });

  it("says the same of a default taken from the documentation", () => {
    expect(verdict(model("sources: { default: book }"), "work_mem").detail).toContain("documentation states");
  });

  // `applied` and `shipped` ARE statements about a running system and a shipped
  // file, which is what the plain wording already claims — a note there would
  // be the tool explaining itself on every row for no gain.
  it("adds nothing to a default something OBSERVED", () => {
    expect(verdict(model("sources: { default: run }"), "work_mem").detail).toBe("deployed file");
    expect(verdict(model("sources: { shipped: pkg }"), "work_mem").detail).toBe("deployed file");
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
    const s = summary("sources: { default: reg }");
    expect(s).toContain("確認したのは「設定されていない」ことであり");
    expect(s).toContain("2 項目は製品のコード内の宣言またはドキュメント記載に基づく");
  });

  it("counts the ones whose basis the dictionary never stated", () => {
    expect(summary("")).toContain("2 項目は既定値の根拠が辞書に記載されていない");
  });

  it("says nothing of the kind when every default was measured", () => {
    expect(summary("sources: { default: run }")).not.toContain("確認したのは「設定されていない」ことであり");
  });
});
