// A ROW THE PRODUCT ONLY OFFERS UNDER A CONDITION.
//
// A setting whose control the product puts on the screen only while another of
// its settings holds a particular value: an SMTP user while authentication is
// on, a token-reuse limit while revocation is. Such a row has a value, a
// default and a description, each correct in itself — and the condition is the
// one thing a reviewer cannot read off any of them, so a value that is set and
// in force only under a condition nothing states is what this exists to stop.
//
// Read in full on one release of one product: the help text states the
// condition outright on 3 of the 11 settings that carry one, and the other 8
// say nothing about it at all. So this is not a second copy of what the
// description already says.
//
// It is BESIDE everything else, never in place of it — the difference from
// `default_by`, which replaces a default the row does not have.

import { describe, it, expect, beforeEach } from "bun:test";
import { stubNonBuiltInProviders } from "./only-builtin-providers.js";
import "../src/parsers/index";
import { assembleSheets, type AssembleOpts, type SheetInputs } from "../src/assemble";
import { localizeParam } from "../src/localize";
import { parseDictionary } from "../src/providers/dictionary";
import { toMarkdownSheet, renderSheetMarkdown, liftMarkdownSheet } from "../src/sheet-markdown";
import { diffParam } from "../src/diff";
import type { ParameterSheetInput, Parameter, Category } from "../src/types";
import type { CategoryData, ParamData } from "../src/prompt";

beforeEach(stubNonBuiltInProviders);

const DICT = (extra = ""): string => `product: demomail
version: "1"
provenance: extracted
coverage: full
readings:
  screen: { method: console, locator: "the product's own admin screen at 1" }
  book: { method: manual, locator: "the demomail manual at 1" }
sources:
  description: book
  applies_when: screen
parameters:
  auth:
    description: { en: Whether the server is asked to authenticate }
    default: "false"
    type: boolean
  auth_kind:
    description: { en: Which mechanism authenticates }
    default: basic
    options:
      - value: basic
      - value: token
  user:
    description: { en: The account the server authenticates as }
    default: ""
    applies_when: { key: auth, equals: ["true"] }
  token_url:
    description: { en: Where a token is fetched from }
    default: ""
    applies_when:
      any_of:
        - { key: auth_kind, equals: ["token"] }
        - { key: auth, not_equals: ["false"] }
  helo:
    description: { en: The name the server greets with }
    default: localhost
${extra}`;

const model = (dict = DICT()): ParameterSheetInput => {
  const files: Record<string, string> = { "project.yml": "params: {}\n", "meta/demomail@1.yml": dict };
  const inputs: SheetInputs[] = [
    {
      name: "mail",
      filePath: "/etc/demomail/demomail.conf",
      sourceFile: "base.yml",
      instances: ["stg"],
      layers: [
        {
          kind: "base",
          entries: new Map([
            ["user", { value: "relay", source: { file: "base.yml", line: 1 } }],
            ["auth", { value: "false", source: { file: "base.yml", line: 2 } }],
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
    dictionaries: { mail: [{ product: "demomail", version: "1", materialize: true }] },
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

describe("a setting the product only offers under a condition", () => {
  it("names the sibling and the value it has to hold", () => {
    const en = localizeParam(rowOf(model(), "user")!, "en").applies_when as string;
    expect(en).toContain("auth");
    expect(en).toContain("true");
  });

  // The whole reason it is not `default_by`: the row keeps its own answers.
  it("keeps the row's own value and default beside it", () => {
    const row = rowOf(model(), "user")!;
    expect(row.value).toBe("relay");
    expect(row.default).toBe("");
    expect(row.applies_when).toBeDefined();
  });

  it("is absent from a row nothing governs", () => {
    expect(rowOf(model(), "helo")!.applies_when).toBeUndefined();
  });

  it("says it in the reader's language", () => {
    const row = rowOf(model(), "user")!;
    expect(localizeParam(row, "ja").applies_when as string).toContain("ときだけ");
    expect(localizeParam(row, "en").applies_when as string).toContain("only when");
  });

  // WHAT THE READING WITNESSED, and not more. A condition read off the
  // product's own screen says where the control appears; it is not a
  // measurement that the setting has no effect otherwise.
  it("claims only what a console reading saw", () => {
    const en = localizeParam(rowOf(model(), "user")!, "en").applies_when as string;
    expect(en).toContain("shows this only when");
    // …and a reading of anything else is not given the console's words.
    const told = DICT()
      .replace('  screen: { method: console, locator: "the product\'s own admin screen at 1" }\n', "")
      .replace("  applies_when: screen", "  applies_when: book");
    const other = localizeParam(rowOf(model(told), "user")!, "en").applies_when as string;
    expect(other).not.toContain("shows this");
    expect(other).toContain("applies only when");
  });

  it("joins a disjunction without inventing a conjunction", () => {
    const en = localizeParam(rowOf(model(), "token_url")!, "en").applies_when as string;
    expect(en).toContain("auth_kind is token");
    expect(en).toContain("auth is not false");
    expect(en).toContain(", or ");
    expect(en).not.toContain(" and ");
  });

  // ONE composition, printed by both readings of the document — the rule
  // `set-parity` exists to hold.
  it("survives the markdown projection and comes back as the same sentence", () => {
    const input = model();
    const shown = localizeParam(rowOf(input, "user")!, "en").applies_when as string;
    const md = renderSheetMarkdown(toMarkdownSheet(input.sheets[0]!, "en"));
    expect(md).toContain(shown);
    const back = liftMarkdownSheet(md, ["stg"], "en");
    const all = (cs: CategoryData[]): ParamData[] => cs.flatMap((c) => [...(c.params ?? []), ...all(c.categories ?? [])]);
    expect(all(back.categories).find((p) => p.key === "user")?.applies_when).toBe(shown);
  });

  // A version comparison exists to show a condition that MOVED: nothing about
  // the value changed, and what the product does with it did.
  it("is a spec change when the condition moves", () => {
    const was = { key: "user", value: "relay", applies_when: "applies only when auth is true" };
    const now = { key: "user", value: "relay", applies_when: "applies only when auth_kind is token" };
    expect(diffParam(was, now).changed).toContain("spec");
    expect(diffParam(was, was).changed).toEqual([]);
    // A release that only started carrying a TRANSLATION has not changed it.
    const en = { key: "user", value: "relay", applies_when: { en: "applies only when auth is true" } };
    const both = { key: "user", value: "relay", applies_when: { en: "applies only when auth is true", ja: "auth is true only-then (any token)" } };
    expect(diffParam(en, both).changed).toEqual([]);
  });

  // ONE SIDE HAVING NONE IS UNMEASURED, NOT A CHANGE. A release with no console
  // source carries no condition at all, so a present-against-absent pair would
  // report every condition in the corpus as one the product gained — the
  // instrument arriving, not the product moving. Measured: on the 19.0.2
  // against 26.7.3 realm comparison that is all 23 of them, landing in the same
  // count as a moved default.
  it("says nothing where one side was never read for a condition", () => {
    const none = { key: "user", value: "relay" };
    const has = { key: "user", value: "relay", applies_when: "applies only when auth is true" };
    expect(diffParam(none, has).changed).toEqual([]);
    expect(diffParam(has, none).changed).toEqual([]);
  });
});

// THE TWO GATES, each watched failing. A condition is written by a generator
// matching two instruments up, so both of its halves can drift silently: a key
// that is not here describes nothing, and a value the sibling cannot hold is a
// condition that can never be true.
describe("a condition this dictionary cannot support", () => {
  const load = (dict: string): void => {
    parseDictionary("demomail@1.yml", dict);
  };

  it("is refused when the sibling is not a key of this dictionary", () => {
    const bad = DICT().replace("{ key: auth, equals: [\"true\"] }", "{ key: autth, equals: [\"true\"] }");
    expect(() => load(bad)).toThrow(/autth/);
    expect(() => load(DICT())).not.toThrow();
  });

  it("is refused when the value is not one the sibling offers", () => {
    const bad = DICT().replace("- { key: auth_kind, equals: [\"token\"] }", "- { key: auth_kind, equals: [\"Token\"] }");
    expect(() => load(bad)).toThrow(/"Token"/);
  });

  // A sibling that enumerates nothing cannot refuse anything, and saying so is
  // not the same as letting the first case through.
  it("accepts any value where the sibling lists none", () => {
    expect(() => load(DICT().replace('equals: ["true"]', 'equals: ["yes"]'))).not.toThrow();
  });
});
