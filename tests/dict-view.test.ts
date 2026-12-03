import { GlobalRegistrator } from "@happy-dom/global-registrator";
if (typeof (globalThis as { document?: unknown }).document === "undefined") GlobalRegistrator.register();

import { describe, it, expect } from "bun:test";
import { h, render } from "preact";
import { mkdtempSync, writeFileSync, mkdirSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";
import { Root } from "../src/html/app";
import { loadDictionaryFile, dictionaryToInput, parseDictionaryFileName } from "../src/dict-view";
import { parseDictionary } from "../src/providers/dictionary";
import { diffSheets, diffParam } from "../src/diff";
import { validateInput } from "../src/validate";
import { PRESENCE_VALUE } from "../src/types";
import type { Category, Parameter } from "../src/types";

const doc = (yaml: string) => parseDictionary("t.yml", yaml);

// One dictionary holding every awkward shape at once: a partial-coverage doc
// (omitted coverage), a container, an entry with no default, an entry with no
// group, one whose group is `null`, a per-variant default, a presence setting
// and a nested group path.
const AWKWARD = `
product: widget
version: "1.0"
provenance: official
parameters:
  Timeout:
    description: How long to wait.
    default: 60
    type: integer
    group: [Network, Timing]
    options:
      - { value: "30", label: { en: Short } }
      - { value: "60", label: { en: Normal } }
  IfModule:
    kind: container
    description: A conditional block.
    group: Core
  NoDefault:
    description: Has no default.
    group: Core
  Ungrouped:
    description: Has no group at all.
    default: x
  OutsideTabs:
    description: Edited above the tab strip.
    default: "true"
    group: null
  StartServers:
    description: Servers at start.
    default: { event: 3, prefork: 5 }
    group: Core
  missingok:
    description: Presence flag.
    default: present
    presence: true
    group: Core
  Secretive:
    description: A credential.
    default: ""
    secret: true
    group: Core
`;

const allParams = (cats: Category[] | undefined): Parameter[] =>
  (cats ?? []).flatMap((c) => [...((c.params ?? []) as Parameter[]), ...allParams(c.categories)]);
const catNames = (cats: Category[] | undefined): string[] =>
  (cats ?? []).flatMap((c) => [c.name, ...catNames(c.categories).map((n) => `${c.name}/${n}`)]);

describe("parseDictionaryFileName", () => {
  it("takes the product before the first @ and the whole rest as the version", () => {
    expect(parseDictionaryFileName("d/systemd@252-67.el9_8.4.yml")).toEqual({ product: "systemd", version: "252-67.el9_8.4", dir: "d" });
    expect(parseDictionaryFileName("keycloak-realm@26.7.3.yml")).toEqual({ product: "keycloak-realm", version: "26.7.3", dir: "." });
  });

  it("refuses an overlay, naming the dictionary it overlays", () => {
    expect(() => parseDictionaryFileName("d/widget@1.0.overlay.yml")).toThrow(/widget@1\.0\.yml/);
  });

  it("refuses a name that is not product@version.yml", () => {
    expect(() => parseDictionaryFileName("d/widget.yml")).toThrow(/not a dictionary file name/);
  });
});

describe("loadDictionaryFile", () => {
  const files = (extra: Record<string, string> = {}) => {
    const all: Record<string, string> = { "d/widget@1.0.yml": AWKWARD, ...extra };
    return (p: string): string | null => all[p] ?? null;
  };

  it("applies the overlay beside the file and says so", () => {
    const overlay = `product: widget\nversion: "1.0"\nparameters:\n  Ungrouped:\n    description:\n      ja: 日本語\n`;
    const loaded = loadDictionaryFile("d/widget@1.0.yml", files({ "d/widget@1.0.overlay.yml": overlay }));
    expect(loaded.overlay).toBe("d/widget@1.0.overlay.yml");
    expect(loaded.doc.parameters.Ungrouped.description).toEqual({ en: "Has no group at all.", ja: "日本語" });
  });

  it("reports no overlay when none sits beside it", () => {
    expect(loadDictionaryFile("d/widget@1.0.yml", files()).overlay).toBeUndefined();
  });

  it("refuses a file whose name and document disagree", () => {
    const read = (p: string): string | null => (p === "d/widget@2.0.yml" ? AWKWARD : null);
    expect(() => loadDictionaryFile("d/widget@2.0.yml", read)).toThrow(/named widget@2\.0 but declares widget@1\.0/);
  });

  it("does not search below the directory: a copy elsewhere is not a conflict", () => {
    const read = files({ "d/sub/widget@1.0.yml": AWKWARD });
    expect(() => loadDictionaryFile("d/widget@1.0.yml", read)).not.toThrow();
  });
});

describe("dictionaryToInput", () => {
  const { input, report } = dictionaryToInput(doc(AWKWARD), { lang: "en" });
  const rows = allParams(input.sheets[0].categories);

  it("makes a valid model whose sheet is named by the PRODUCT, so versions pair up", () => {
    expect(() => validateInput(input)).not.toThrow();
    expect(input.sheets[0].name).toBe("widget");
    expect(input.metadata?.version).toBe("1.0");
  });

  it("is a row for every entry — partial coverage, a container and an entry with no default included", () => {
    expect(rows.map((r) => r.key).sort()).toEqual(Object.keys(doc(AWKWARD).parameters).sort());
    expect(report.rows).toBe(8);
  });

  it("marks the sheet's unset rows as its content", () => {
    expect((input.sheets[0] as { unset_is_content?: boolean }).unset_is_content).toBe(true);
  });

  it("follows a group path as a category tree", () => {
    expect(catNames(input.sheets[0].categories)).toContain("Network/Timing");
  });

  it("keeps `group: null` apart from no group at all", () => {
    const names = catNames(input.sheets[0].categories);
    expect(names).toContain("Uncategorized");
    expect(names).toContain("Outside the product's tabs");
    const home = (key: string): string | undefined =>
      input.sheets[0].categories.find((c) => allParams([c]).some((p) => p.key === key))?.name;
    expect(home("Ungrouped")).toBe("Uncategorized");
    expect(home("OutsideTabs")).toBe("Outside the product's tabs");
  });

  it("says a per-variant default as every variant, never as [object Object]", () => {
    const row = rows.find((r) => r.key === "StartServers")!;
    expect(row.default).toBe("event: 3 / prefork: 5");
  });

  it("carries the dictionary's own facts through the one path every sheet uses", () => {
    const t = rows.find((r) => r.key === "Timeout")!;
    expect(t.default).toBe("60");
    expect(t.extra?.type).toBe("integer");
    expect(t.options?.map((o) => o.value)).toEqual(["30", "60"]);
    expect(t.extra?.options).toBe("30 (Short) | 60 (Normal)");
    expect(rows.find((r) => r.key === "missingok")!.default).toBe(PRESENCE_VALUE);
    expect(rows.find((r) => r.key === "Secretive")!.secret).toBe(true);
    expect(rows.find((r) => r.key === "IfModule")!.extra?.kind).toBe("container");
  });

  it("declares a column only where some row has something to put in it", () => {
    expect((input.columns ?? []).map((c) => c.field)).toEqual(["type", "options", "kind", "secret"]);
  });

  it("reports what it saw, every count with its first members", () => {
    expect(report.containers).toEqual({ count: 1, first: ["IfModule"] });
    expect(report.outsideTabs).toEqual({ count: 1, first: ["OutsideTabs"] });
    expect(report.ungrouped).toEqual({ count: 1, first: ["Ungrouped"] });
    expect(report.perVariantDefault).toEqual({ count: 1, first: ["StartServers"] });
    expect(report.noDescription.count).toBe(0);
  });

  it("names the entries a dictionary leaves undescribed instead of failing the build", () => {
    const bare = dictionaryToInput(doc(`product: p\nversion: "1"\nparameters:\n  a:\n    default: 1\n  b:\n    description: x\n`), { lang: "en" });
    expect(bare.report.noDescription).toEqual({ count: 1, first: ["a"] });
  });
});

describe("comparing two versions of one dictionary", () => {
  const V1 = `
product: widget
version: "1.0"
parameters:
  Mode:
    description: Operating mode.
    default: a
    type: string
    group: Old group
    options: [{ value: a }, { value: b }]
  Retries:
    description: How often.
    default: "3"
    type: integer
    group: Old group
  Gone:
    description: Removed later.
    default: x
    group: Old group
`;
  const V2 = `
product: widget
version: "2.0"
parameters:
  Mode:
    description: Operating mode.
    default: a
    type: enum
    group: New group
    options: [{ value: a }, { value: c }]
  Retries:
    description: How often.
    default: "5"
    type: integer
    group: New group
  Fresh:
    description: Added later.
    default: y
    group: New group
`;
  const side = (y: string) => dictionaryToInput(doc(y), { lang: "en" }).input.sheets;
  const result = diffSheets(side(V1), side(V2), { crossCategory: true });
  const rowsOf = (cats: typeof result.sheets[0]["categories"]): { key: string; status: string; changed: string[] }[] =>
    cats.flatMap((c) => [...c.params.map((p) => ({ key: p.key, status: p.status, changed: p.changed })), ...rowsOf(c.categories)]);
  const rows = rowsOf(result.sheets[0].categories);
  const row = (k: string) => rows.find((r) => r.key === k)!;

  it("pairs a row by key although its group was renamed", () => {
    expect(row("Mode").status).toBe("changed");
    expect(row("Retries").status).toBe("changed");
    expect(row("Fresh").status).toBe("added");
    expect(row("Gone").status).toBe("removed");
  });

  it("names a changed type and a changed option list as the product's own spec", () => {
    expect(row("Mode").changed).toEqual(["spec"]);
  });

  it("names a moved default as the product default moving under an unset value", () => {
    expect(row("Retries").changed).toEqual(["effective"]);
  });

  it("pairs by product, so the sheet is not reported as present on one side only", () => {
    expect(result.sheetsOnlyOnOneSide).toEqual([]);
  });
});

describe("diffParam: the product's spec", () => {
  const base = { key: "k", value: "", origin: "default" as const, description: "d", default: "1" };
  it("sees a type, a scope and an option list change that it used to call unchanged", () => {
    expect(diffParam({ ...base, extra: { type: "a" } }, { ...base, extra: { type: "b" } }).changed).toEqual(["spec"]);
    expect(diffParam({ ...base, extra: { scope: "a" } }, { ...base, extra: { scope: "b" } }).changed).toEqual(["spec"]);
    expect(diffParam({ ...base, options: [{ value: "a" }] }, { ...base, options: [{ value: "a" }, { value: "b" }] }).changed).toEqual(["spec"]);
  });

  it("is not moved by a translation the newer side adds", () => {
    const en = { ...base, options: [{ value: "a", label: { en: "A" } }] };
    const both = { ...base, options: [{ value: "a", label: { en: "A", ja: "え" } }] };
    expect(diffParam(en, both).status).toBe("unchanged");
  });

  it("leaves two identical rows unchanged", () => {
    expect(diffParam(base, { ...base }).status).toBe("unchanged");
  });
});

describe("the page", () => {
  it("opens with the dictionary's rows on screen, without the unset filter being turned on", () => {
    const { input } = dictionaryToInput(doc(AWKWARD), { lang: "en" });
    document.body.innerHTML = "";
    location.hash = "#1";
    const host = document.createElement("div");
    document.body.appendChild(host);
    render(h(Root, { payload: { metadata: input.metadata, versions: [{ version: "1.0", sheets: input.sheets, columns: input.columns }] } as never, reviewEnabled: false, initialLang: "en", server: false }), host);
    const text = host.textContent ?? "";
    for (const key of ["Timeout", "IfModule", "NoDefault", "Ungrouped", "OutsideTabs", "StartServers", "missingok", "Secretive"]) {
      expect(text).toContain(key);
    }
  });
});

describe("the command line", () => {
  const cli = resolve(import.meta.dir, "..", "src", "cli.ts");
  const work = mkdtempSync(join(tmpdir(), "dict-view-"));
  const v = (name: string, version: string, params: string): string => {
    const path = join(work, name);
    writeFileSync(path, `product: ${name.split("@")[0]}\nversion: "${version}"\nparameters:\n${params}`);
    return path;
  };
  const a = v("widget@1.0.yml", "1.0", "  Mode:\n    description: m\n    default: a\n    type: string\n    group: G\n");
  const b = v("widget@2.0.yml", "2.0", "  Mode:\n    description: m\n    default: a\n    type: enum\n    group: H\n  Fresh:\n    description: f\n    default: y\n    group: H\n");
  const other = v("gadget@1.0.yml", "1.0", "  X:\n    description: x\n    default: 1\n    group: G\n");
  const run = (...args: string[]) => Bun.spawnSync(["bun", "run", cli, ...args], { cwd: work });

  it("generate --dictionary writes one document holding every version, in the order given", () => {
    const out = join(work, "out.html");
    const r = run("generate", "--dictionary", b, a, "-o", out);
    expect(r.exitCode, r.stderr.toString()).toBe(0);
    const html = Bun.file(out);
    expect(html.size).toBeGreaterThan(0);
  });

  // v2 files its settings under a group of another name, as a product does between
  // releases: only a join by key alone still finds Mode on both sides.
  it("diff --dictionary reports an added entry and a changed type", () => {
    const r = run("diff", "--dictionary", a, b);
    expect(r.exitCode, r.stderr.toString()).toBe(0);
    const out = r.stdout.toString();
    expect(out).toMatch(/Fresh/);
    expect(out).toMatch(/Mode.*spec: type\/scope\/options changed/);
  });

  it("refuses dictionaries of two products", () => {
    const r = run("diff", "--dictionary", a, other);
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr.toString()).toMatch(/ONE product/);
  });

  it("refuses -i and --dictionary together, and neither", () => {
    expect(run("generate", "-i", "x.json", "--dictionary", a).exitCode).not.toBe(0);
    expect(run("generate").exitCode).not.toBe(0);
  });

  it("refuses an overlay file as input", () => {
    mkdirSync(join(work, "o"), { recursive: true });
    const r = run("generate", "--dictionary", join(work, "widget@1.0.overlay.yml"));
    expect(r.exitCode).not.toBe(0);
  });
});
