// A ROW FOR A DEFAULT THAT DEPENDS ON ANOTHER SETTING.
//
// The product sometimes makes the answer to "what holds when nobody sets this"
// depend on a second option: Keycloak logs to the console or not according to
// `log`, and its tracing sub-switches cannot even be set while tracing is off.
// A dictionary says so with `default_by` and carries no `default`.
//
// materialize used to EXCLUDE such an entry, so three real settings of one
// release were off the sheet entirely — among them a logging switch whose
// published default was measured wrong. The build named them, which is not the
// same as a reviewer seeing them. So the row exists, and the cell that would
// hold a default holds what decides it instead.

import { describe, it, expect, beforeEach } from "bun:test";
import { stubNonBuiltInProviders } from "./only-builtin-providers.js";
import "../src/parsers/index";
import { assembleSheets, type AssembleOpts, type SheetInputs } from "../src/assemble";
import { localizeParam } from "../src/localize";
import { toMarkdownSheet, renderSheetMarkdown } from "../src/sheet-markdown";
import type { ParameterSheetInput, Parameter, Category } from "../src/types";

beforeEach(stubNonBuiltInProviders);

const DICT = `product: demodb
version: "1"
provenance: extracted
coverage: full
readings:
  book: { method: manual, locator: "the demodb manual at 1" }
sources:
  description: book
parameters:
  log:
    description: { en: Which log handlers are on }
    default: console
  log_console_enabled:
    description: { en: Whether anything reaches the console }
    default_by:
      key: log
      values: { console: "true", file: "false" }
      absent: "true"
`;

const model = (): ParameterSheetInput => {
  const files: Record<string, string> = { "project.yml": "params: {}\n", "meta/demodb@1.yml": DICT };
  const inputs: SheetInputs[] = [
    {
      name: "db",
      filePath: "/etc/demodb/demodb.conf",
      sourceFile: "base.yml",
      instances: ["stg"],
      layers: [{ kind: "base", entries: new Map([["log", { value: "console", source: { file: "base.yml", line: 1 } }]]) }],
      embedded: [],
    },
  ];
  const opts: AssembleOpts = {
    projectPath: "project.yml",
    metadataDirs: ["meta"],
    readFile: (p) => files[p] ?? null,
    strictMetadata: false,
    dictionaries: { db: [{ product: "demodb", version: "1", materialize: true }] },
  };
  return assembleSheets(inputs, opts);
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

describe("a default that depends on another setting", () => {
  it("is a row at all", () => {
    expect(rowOf(model(), "log_console_enabled")).toBeDefined();
  });

  // The whole point: no value and no default, so without this the row is blank
  // where a reviewer looks for the answer.
  it("carries what decides it, naming the deciding setting and every branch", () => {
    const row = rowOf(model(), "log_console_enabled")!;
    expect(row.default).toBeUndefined();
    const en = localizeParam(row, "en").default_by as string;
    expect(en).toContain("log");
    expect(en).toContain("console");
    expect(en).toContain("true");
    expect(en).toContain("file");
    expect(en).toContain("false");
    // …and what holds when the deciding setting is itself unset, which the
    // dictionary states separately and only when somebody measured it.
    expect(en).toContain("unset");
  });

  it("says it in the reader's language", () => {
    const row = rowOf(model(), "log_console_enabled")!;
    expect(localizeParam(row, "ja").default_by as string).toContain("の値による");
    expect(localizeParam(row, "en").default_by as string).toContain("decided by");
  });

  // ONE composition, printed by both readings of the document. The two used to
  // be two renderers; a sentence built in each is a sentence they will disagree
  // about, which `set-parity` exists to stop.
  it("prints the same cell in the markdown projection as the viewer shows", () => {
    const input = model();
    const row = rowOf(input, "log_console_enabled")!;
    const shown = localizeParam(row, "en").default_by as string;
    const md = renderSheetMarkdown(toMarkdownSheet(input.sheets[0]!, "en"));
    const line = md.split("\n").find((l) => l.includes("log_console_enabled"))!;
    expect(line).toContain(shown);
  });

  // A row the dictionary DOES give a single default for must not grow one: the
  // two would answer one question twice.
  it("is absent from a row that has a plain default", () => {
    expect(rowOf(model(), "log")!.default_by).toBeUndefined();
    expect(rowOf(model(), "log")!.default).toBe("console");
  });
});
