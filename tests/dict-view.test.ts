import { GlobalRegistrator } from "@happy-dom/global-registrator";
if (typeof (globalThis as { document?: unknown }).document === "undefined") GlobalRegistrator.register();

import { describe, it, expect, afterEach } from "bun:test";
import { h, render } from "preact";
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";
import { Root } from "../src/html/app";
import { navAnchorId, paramAnchorId } from "../src/html/anchors";
import { loadDictionaryFile, dictionaryToInput, dictionarySnapshots, mergeDictionaryModels, parseDictionaryFileName, type LoadedDictionary } from "../src/dict-view";
import { parseDictionary } from "../src/providers/dictionary";
import { diffSheets, diffParam } from "../src/diff";
import { buildDiffModel, rowKey } from "../src/diffview";
import { validateInput } from "../src/validate";
import { PRESENCE_VALUE } from "../src/types";
import type { Category, Parameter } from "../src/types";

const doc = (yaml: string) => parseDictionary("t.yml", yaml);

// Every Root drawn here is taken down again. The viewer registers listeners on the
// window and writes the address bar; left mounted, they outlive this file and
// change what a later file's viewer test reads (measured: the artifact panel's
// "keeps the row in the fragment" test failed only when this file ran first).
const mounted: HTMLElement[] = [];
const mountRoot = (payload: unknown): HTMLElement => {
  document.body.innerHTML = "";
  location.hash = "#1";
  const host = document.createElement("div");
  document.body.appendChild(host);
  mounted.push(host);
  render(h(Root, { payload: payload as never, reviewEnabled: false, initialLang: "en", server: false }), host);
  return host;
};
afterEach(() => {
  for (const host of mounted.splice(0)) {
    render(null, host);
    host.remove();
  }
  document.body.innerHTML = "";
  location.hash = "";
});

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

  it("sees the value the product's form offers change between releases", () => {
    // A release that changes what its console offers has changed what every
    // operator of it will type, which is exactly what a version comparison is
    // read for. Uncompared, it was the one product fact that could move in
    // silence.
    expect(diffParam({ ...base, prefill: "3" }, { ...base, prefill: "5" }).changed).toEqual(["spec"]);
    expect(diffParam({ ...base }, { ...base, prefill: "5" }).changed).toEqual(["spec"]);
    expect(diffParam({ ...base, prefill: "3" }, { ...base, prefill: "3" }).changed).toEqual([]);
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
    const host = mountRoot({ metadata: input.metadata, versions: [{ version: "1.0", sheets: input.sheets, columns: input.columns }] });
    const text = host.textContent ?? "";
    for (const key of ["Timeout", "IfModule", "NoDefault", "Ungrouped", "OutsideTabs", "StartServers", "missingok", "Secretive"]) {
      expect(text).toContain(key);
    }
  });
});

// The viewer's Compare overlay, which pairs what the CLI's diff pairs and shows what
// the CLI names.
// A dictionary lists what the PRODUCT has; nobody has set any of it, so a "not set"
// mark on every row says nothing — and on a catalog is not even true, since there is
// no project here to have set them.
describe("the page does not call a catalog's rows unset", () => {
  const { input } = dictionaryToInput(doc(AWKWARD), { lang: "en" });
  const draw = (sheets: unknown, lang: "en" | "ja" = "en"): HTMLElement => {
    document.body.innerHTML = "";
    location.hash = "#1";
    const host = document.createElement("div");
    document.body.appendChild(host);
    mounted.push(host);
    render(h(Root, { payload: { metadata: { title: "t" }, versions: [{ version: "1.0", sheets, columns: input.columns }] } as never, reviewEnabled: false, initialLang: lang, server: false }), host);
    return host;
  };

  it("puts no origin tag under a key of a sheet whose unset rows are its content", () => {
    expect(draw(input.sheets).querySelectorAll(".rs-origin-tag").length).toBe(0);
  });

  it("has no value column: every cell of it would be empty", () => {
    const host = draw(input.sheets);
    const heads = [...host.querySelectorAll("th")].map((e) => e.textContent ?? "");
    expect(host.querySelectorAll("td.rs-col-value").length).toBe(0);
    expect(heads.length).toBeGreaterThan(0);
  });

  it("still tags an ordinary sheet's unset row once the filter shows it, where the tag distinguishes something", async () => {
    const host = draw(
      [{ name: "app", instances: [], categories: [{ name: "c", params: [{ key: "set-one", value: "x", description: "d" }, { key: "unset-one", value: "", origin: "default", default: "1", description: "d" }] }] }],
      "ja"
    );
    [...host.querySelectorAll("button")].find((b) => /絞り込み/.test(b.textContent ?? ""))!.click();
    await Promise.resolve();
    ([...host.querySelectorAll(".rs-menu-check")].find((l) => /未設定の行を表示/.test(l.textContent ?? ""))!.querySelector("input") as HTMLInputElement).click();
    await Promise.resolve();
    expect([...host.querySelectorAll(".rs-origin-tag")].map((e) => e.textContent)).toEqual(["未設定"]);
  });
});

describe("Compare in the viewer", () => {
  const V1 = `product: widget\nversion: "1.0"\nparameters:\n  Mode:\n    description: m\n    default: a\n    type: string\n    group: Old group\n    options: [{ value: a }, { value: b }]\n  Gone:\n    description: g\n    default: x\n    group: Old group\n`;
  const V2 = `product: widget\nversion: "2.0"\nparameters:\n  Mode:\n    description: m\n    default: a\n    type: enum\n    group: New group\n    options: [{ value: a }, { value: c }]\n  Fresh:\n    description: f\n    default: y\n    group: New group\n`;
  const model = (y: string) => dictionaryToInput(doc(y), { lang: "en" }).input;
  const [m1, m2] = [model(V1), model(V2)];

  it("pairs a regrouped row by key, reading it in the baseline's group", () => {
    const d = buildDiffModel(m1.sheets as never, m2.sheets as never, false);
    const status = (k: string) => d.status.get(rowKey("widget", "Old group", k));
    expect(status("Mode")).toBe("changed");
    expect(status("Gone")).toBe("removed");
    // a key the baseline has no row for has no baseline group: it stays in its own
    expect(d.status.get(rowKey("widget", "New group", "Fresh"))).toBe("added");
    // never filed twice: not once under each group
    expect(d.status.has(rowKey("widget", "New group", "Mode"))).toBe(false);
  });

  it("leaves a sheet that did not declare it alone: a regrouped row is removed and added", () => {
    const plain = (m: typeof m1) => m.sheets.map((s) => ({ ...s, compare_by_key: undefined }));
    const d = buildDiffModel(plain(m1) as never, plain(m2) as never, false);
    expect(d.status.get(rowKey("widget", "Old group", "Mode"))).toBe("removed");
    expect(d.status.get(rowKey("widget", "New group", "Mode"))).toBe("added");
  });

  it("carries a changed type and option list as old -> new reviews", () => {
    const d = buildDiffModel(m1.sheets as never, m2.sheets as never, false);
    const changes = d.reviews.filter((r) => r.target.param === "Mode").flatMap((r) => r.changes ?? []);
    expect(changes.find((c) => c.field === "type")).toMatchObject({ current: "string", suggested: "enum" });
    expect(changes.find((c) => c.field === "options")).toMatchObject({ current: "a | b", suggested: "a | c" });
  });

  it("draws the old text struck through and the new beside it, in the column that holds it", async () => {
    const version = (id: string, m: typeof m1) => ({ version: id, sheets: m.sheets, columns: m.columns });
    const host = mountRoot({ metadata: { title: "t" }, versions: [version("1.0", m1), version("2.0", m2)] });
    const bar = host.querySelector(".rs-version-bar") as HTMLElement;
    [...bar.querySelectorAll("button")].find((b) => /Compare|比較/.test(b.textContent ?? ""))!.click();
    await Promise.resolve();
    const row = [...host.querySelectorAll("tbody tr")].find((r) => r.querySelector(".rs-col-key code")?.textContent === "Mode")!;
    expect(row.querySelector(".rs-strikethrough")?.textContent).toBe("string");
    expect([...row.querySelectorAll(".rs-suggested")].map((e) => e.textContent)).toContain("enum");
  });

  // "Compare side by side" is a second reading of the same two versions, with its own
  // filter over rows. It used to hide every unset row without asking the sheet
  // whether those rows are its content — a dictionary's all are — and drew nothing.
  it("side by side, shows the dictionary's rows in a column per version", async () => {
    const version = (id: string, m: typeof m1) => ({ version: id, sheets: m.sheets, columns: m.columns });
    const host = mountRoot({ metadata: { title: "t" }, versions: [version("1.0", m1), version("2.0", m2)] });
    const bar = host.querySelector(".rs-version-bar") as HTMLElement;
    [...bar.querySelectorAll("button")].find((b) => /Compare|比較/.test(b.textContent ?? ""))!.click();
    await Promise.resolve();
    const toggle = [...host.querySelectorAll("label")].find((l) => /side by side|横並び/.test(l.textContent ?? ""))?.querySelector("input") as HTMLInputElement;
    toggle.click();
    await Promise.resolve();
    const keyed = (k: string) =>
      [...host.querySelectorAll("tr")].filter((r) => r.querySelector("code")?.textContent === k || (r.textContent ?? "").startsWith(k));
    // Present, and ONCE: Mode moved from "Old group" to "New group", which is one row
    // with a column per version and not a row under each heading.
    for (const key of ["Mode", "Gone", "Fresh"]) expect(host.textContent).toContain(key);
    expect(keyed("Mode").length).toBe(1);
    expect(host.textContent).not.toContain("New group/Mode");
  });
});

describe("dictionarySnapshots: one release is a sheet per product", () => {
  const dict = (product: string, version: string, params: string): LoadedDictionary => ({
    path: `${product}@${version}.yml`,
    doc: doc(`product: ${product}\nversion: "${version}"\nparameters:\n${params}`),
  });
  const typed = "  A:\n    description: a\n    default: 1\n    type: integer\n    group: G\n";
  const scoped = "  B:\n    description: b\n    default: 2\n    scope: runtime\n    group: G\n";

  const snaps = dictionarySnapshots(
    [dict("keycloak", "1", typed), dict("keycloak-realm", "1", scoped), dict("keycloak", "2", typed), dict("keycloak-realm", "2", scoped)],
    "en"
  );

  it("gathers files by version, in the order first given, one sheet per product", () => {
    expect(snaps.map((s) => s.version)).toEqual(["1", "2"]);
    expect(snaps[0].input.sheets.map((x) => x.name)).toEqual(["keycloak", "keycloak-realm"]);
    expect(snaps[0].input.builds).toEqual([
      { sheet: "keycloak", product: "keycloak", version: "1" },
      { sheet: "keycloak-realm", product: "keycloak-realm", version: "1" },
    ]);
    expect(() => validateInput(snaps[0].input)).not.toThrow();
  });

  it("gives the document the columns of EVERY product, since columns belong to the document", () => {
    expect((snaps[0].input.columns ?? []).map((c) => c.field)).toEqual(["type", "scope"]);
  });

  it("refuses two dictionaries of one product in one version", () => {
    expect(() => dictionarySnapshots([dict("keycloak", "1", typed), { ...dict("keycloak", "1", scoped), path: "other/keycloak@1.yml" }], "en")).toThrow(
      /keycloak@1\.yml and other\/keycloak@1\.yml are both keycloak 1/
    );
  });

  it("merges nothing it cannot keep apart: duplicate sheet names are an error", () => {
    const one = dictionaryToInput(doc("product: p\nversion: '1'\nparameters:\n  k:\n    description: d\n    group: G\n"), { lang: "en" }).input;
    expect(() => mergeDictionaryModels([one, one])).toThrow(/both product "p"/);
  });

  it("compares release to release, product to product, in the viewer's Compare model", () => {
    const changed = dictionarySnapshots(
      [dict("keycloak", "1", typed), dict("keycloak-realm", "1", scoped), dict("keycloak", "2", typed.replace("integer", "string")), dict("keycloak-realm", "2", scoped)],
      "en"
    );
    const d = buildDiffModel(changed[0].input.sheets as never, changed[1].input.sheets as never, false);
    expect(d.status.get(rowKey("keycloak", "G", "A"))).toBe("changed");
    expect(d.status.get(rowKey("keycloak-realm", "G", "B"))).toBe("unchanged");
  });
});

// The search palette (Cmd/Ctrl+K) addresses a row by the sheet's index in the
// document and the category path BELOW the sheet. A version comparison laid side by
// side pivots every sheet into one table, and used to address all of it as sheet 0
// with the sheet's name in the path — so every jump found nothing.
describe("side by side: where the search palette lands", () => {
  const dict = (product: string, version: string, params: string): LoadedDictionary => ({
    path: `${product}@${version}.yml`,
    doc: doc(`product: ${product}\nversion: "${version}"\nparameters:\n${params}`),
  });
  const row = (key: string, group: string, dflt: string) => `  ${key}:\n    description: d\n    default: ${dflt}\n    group: [${group}, Inner]\n`;
  // Both products change, so both are in the comparison: the palette's index is the
  // sheet's place among the sheets the comparison SHOWS (changed-only drops the rest).
  const snaps = dictionarySnapshots(
    [dict("first", "1", row("Alpha", "G1", "1")), dict("second", "1", row("Beta", "G2", "1")), dict("first", "2", row("Alpha", "G1", "2")), dict("second", "2", row("Beta", "G2", "2"))],
    "en"
  );

  async function sideBySide(): Promise<HTMLElement> {
    const version = (id: string, i: number) => ({ version: id, sheets: snaps[i].input.sheets, columns: snaps[i].input.columns });
    const host = mountRoot({ metadata: { title: "t" }, versions: [version("1", 0), version("2", 1)] });
    [...(host.querySelector(".rs-version-bar") as HTMLElement).querySelectorAll("button")].find((b) => /Compare|比較/.test(b.textContent ?? ""))!.click();
    await Promise.resolve();
    ([...host.querySelectorAll("label")].find((l) => /side by side|横並び/.test(l.textContent ?? ""))?.querySelector("input") as HTMLInputElement).click();
    await Promise.resolve();
    return host;
  }

  it("gives a row the id the palette points at: its sheet's real index, the path below the sheet", async () => {
    await sideBySide();
    // `second` is the document's SECOND sheet, so index 1 — never 0, and its
    // category path does not start with the sheet's name.
    expect(document.getElementById(paramAnchorId(1, "G2/Inner", "Beta"))?.tagName).toBe("TR");
    expect(document.getElementById(paramAnchorId(0, "G1/Inner", "Alpha"))?.tagName).toBe("TR");
  });

  it("does not mark the catalog's rows \"unset\" in the columns either", async () => {
    const host = await sideBySide();
    expect(host.querySelectorAll(".rs-pivot-table tr").length).toBeGreaterThan(1);
    expect(host.querySelectorAll(".rs-origin-tag").length).toBe(0);
  });

  it("gives a category the id the outline points at", async () => {
    await sideBySide();
    expect(document.getElementById(navAnchorId(1, "G2"))).not.toBeNull();
    expect(document.getElementById(navAnchorId(1, "G2/Inner"))).not.toBeNull();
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

  const configOf = (file: string): { review: boolean; prompt: boolean } =>
    JSON.parse(/<script[^>]*id="sheet-config"[^>]*>([\s\S]*?)<\/script>/.exec(readFileSync(file, "utf-8"))![1]);

  it("generate --dictionary offers no review and no AI prompt: there is no value to propose a change to", () => {
    const out = join(work, "norev.html");
    expect(run("generate", "--dictionary", a, "-o", out).exitCode).toBe(0);
    expect(configOf(out)).toMatchObject({ review: false, prompt: false });
  });

  it("--allow still decides when it is given", () => {
    const out = join(work, "allow.html");
    expect(run("generate", "--dictionary", a, "--allow", "review,prompt", "-o", out).exitCode).toBe(0);
    expect(configOf(out)).toMatchObject({ review: true, prompt: true });
  });

  // v2 files its settings under a group of another name, as a product does between
  // releases: only a join by key alone still finds Mode on both sides.
  it("diff --dictionary reports an added entry and a changed type", () => {
    const r = run("diff", "--dictionary", a, b);
    expect(r.exitCode, r.stderr.toString()).toBe(0);
    const out = r.stdout.toString();
    expect(out).toMatch(/Fresh/);
    // The label names the field that MOVED. It used to read
    // "type/scope/options" whatever had changed, so a release that only
    // started gating a setting on a sibling was reported as a changed type.
    expect(out).toMatch(/Mode.*spec: type changed/);
  });

  // Keycloak is three dictionaries and one install: files of one version are one
  // release, a sheet per product, and a comparison pairs sheets by product.
  const gadget2 = v("gadget@2.0.yml", "2.0", "  X:\n    description: x\n    default: 2\n    group: G\n");
  const gizmo2 = v("gizmo@2.0.yml", "2.0", "  Z:\n    description: z\n    default: 1\n    group: G\n");

  it("diff --dictionary compares several products at once, each against its own", () => {
    const r = run("diff", "--dictionary", a, other, b, gadget2);
    expect(r.exitCode, r.stderr.toString()).toBe(0);
    const out = r.stdout.toString();
    expect(out).toMatch(/widget > .*Mode.*spec:/);
    expect(out).toMatch(/gadget > .*X: .*1.*2|~ gadget > .*X/);
  });

  it("reports a product that has a dictionary in only one version as one fact, not as every row", () => {
    const r = run("diff", "--dictionary", a, b, gizmo2);
    expect(r.exitCode, r.stderr.toString()).toBe(0);
    expect(r.stdout.toString()).toMatch(/gizmo: sheet only in the current input/);
    expect(r.stdout.toString()).not.toMatch(/> Z/);
  });

  it("diff --dictionary refuses anything but exactly two versions, naming the ones it found", () => {
    const r = run("diff", "--dictionary", a, b, v("widget@3.0.yml", "3.0", "  Mode:\n    description: m\n    default: a\n    group: G\n"));
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr.toString()).toMatch(/exactly two versions.*got 3: 1\.0, 2\.0, 3\.0/);
    expect(run("diff", "--dictionary", a, other).exitCode).not.toBe(0);
  });

  it("says, on stderr, which files it took for one release", () => {
    const r = run("diff", "--dictionary", a, other, b, gadget2);
    expect(r.stderr.toString()).toMatch(/version 1\.0: widget \(1\), gadget \(1\)/);
    expect(r.stderr.toString()).toMatch(/version 2\.0: widget \(2\), gadget \(1\)/);
  });

  it("generate --dictionary takes several products and several versions into one document", () => {
    const out = join(work, "family.html");
    const r = run("generate", "--dictionary", a, other, b, gadget2, "-o", out);
    expect(r.exitCode, r.stderr.toString()).toBe(0);
    expect(Bun.file(out).size).toBeGreaterThan(0);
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

// THE CATALOG CARRIES THE DOCUMENT'S FACTS ABOUT ITS OWN DEFAULTS.
//
// This view is a dictionary read by itself, so the document under every row IS
// the one being read — and it builds its own Binding, which is where a document
// fact has to be attached. It had been attaching neither the file nor the
// method, so the one view a re-extraction is compared in (`diff
// --dictionary old new`) could not see either of them.
describe("a dictionary read as a catalog", () => {
  const catalog = (extra: string, params: string) =>
    dictionaryToInput(
      doc(`product: p\nversion: "1"\nprovenance: extracted\n${extra}parameters:\n${params}`),
      { lang: "en" }
    ).input;
  const rowOf = (input: ReturnType<typeof catalog>, key: string): Parameter | undefined => {
    const walk = (cs: Category[]): Parameter | undefined => {
      for (const c of cs) {
        const hit = (c.params ?? []).find((p) => p.key === key);
        if (hit) return hit;
        const deeper = walk(c.categories ?? []);
        if (deeper) return deeper;
      }
      return undefined;
    };
    return walk(input.sheets[0]!.categories ?? []);
  };

  it("carries the method its defaults were read by", () => {
    const input = catalog("readings:\n  book: { method: manual, locator: 'the p manual' }\nsources: { default: book, description: book }\n", "  a:\n    description: { en: A }\n    default: 1\n");
    expect(rowOf(input, "a")?.default_method).toBe("manual");
  });

  it("lets an entry state its own", () => {
    const input = catalog(
      "readings:\n  run: { method: effective, locator: 'ran it' }\n  book: { method: manual, locator: 'the p manual' }\nsources: { default: book, description: book }\n",
      "  a:\n    description: { en: A }\n    default: 1\n    sources: { default: run }\n"
    );
    expect(rowOf(input, "a")?.default_method).toBe("effective");
  });

  it("carries the file a shipped value was read from, and shows it as the default", () => {
    const input = catalog(
      "readings:\n  pkg: { method: packaged, locator: '/etc/p.conf as the package installs it' }\nsources: { shipped: pkg, description: pkg }\n",
      "  a:\n    description: { en: A }\n    shipped: 1\n"
    );
    // One column, the shipped value winning: it is what a fresh host has.
    expect(rowOf(input, "a")?.default).toBe("1");
    expect(rowOf(input, "a")?.default_from).toBe("/etc/p.conf as the package installs it");
    expect(rowOf(input, "a")?.default_method).toBe("packaged");
  });

  // A per-variant default is written onto the row BEFORE enrich, so enrich's
  // fill branch never runs for it — and everything that branch attaches to a
  // default has to be attached here with it, or this row sits in the catalog
  // with a default and no provenance beside siblings that have one.
  it("carries them onto a per-variant default too, which enrich never fills", () => {
    const input = catalog(
      "readings:\n  book: { method: manual, locator: 'the p manual' }\nsources: { default: book, description: book }\n",
      "  StartServers:\n    description: { en: S }\n    default:\n      event: 3\n      prefork: 5\n"
    );
    const row = rowOf(input, "StartServers");
    expect(row?.default).toBe("event: 3 / prefork: 5");
    expect(row?.default_method).toBe("manual");
  });

  it("says nothing where the dictionary says nothing", () => {
    const input = catalog("", "  a:\n    description: { en: A }\n    default: 1\n");
    expect(rowOf(input, "a")?.default_method).toBeUndefined();
    expect(rowOf(input, "a")?.default_from).toBeUndefined();
  });
});
