// Build a render-ready diff overlay for the *normal* sheet view: instead of a
// separate diff layout, we produce a merged SheetData (the union of the two
// versions, full content, removed rows/instances kept in place) plus:
//   - synthetic "reviews" that encode each changed value/field as old -> new, so
//     the existing cell renderer shows the delta inline (the same strikethrough
//     + suggested styling reviewers already know);
//   - a status map (row / instance / category / sheet -> status) used only to
//     tint and badge, not to compute values.
// This keeps ONE table renderer (ParamTable) and the whole app chrome (tabs,
// outline, search, freeze, transpose) for the diff.

import type { SheetData, CategoryData, ParamData, ReviewItem } from "./prompt.js";
import { pickLang } from "./types.js";
import { alignValues, diffParam, optionsText, realignByKey, type AmbiguousKey, type DiffStatus, type ParamChangeKind } from "./diff.js";

export type DiffStatusMap = Map<string, DiffStatus>;

export type DiffModel = {
  sheets: SheetData["sheets"];
  reviews: ReviewItem[];
  status: DiffStatusMap;
  // Which KINDS changed, per row, keyed like `status`. The overlay tints on
  // `status` as before; this is what lets it tell "the product default moved
  // under a value nobody sets" from "the dictionary reworded a sentence",
  // which across two product versions is most of what it is showing.
  kinds: Map<string, ParamChangeKind[]>;
  summary: { changed: number; docOnly: number; added: number; removed: number; unchanged: number };
};

export const sheetKey = (sheet: string): string => `sheet:${sheet}`;
export const catKey = (sheet: string, path: string): string => `cat:${sheet}::${path}`;
export const rowKey = (sheet: string, path: string, key: string): string => `row:${sheet}::${path}::${key}`;
export const instKey = (sheet: string, path: string, key: string, inst: string): string => `inst:${sheet}::${path}::${key}::${inst}`;

function merge<T>(fromArr: T[], toArr: T[], keyOf: (t: T) => string): { from?: T; to?: T; key: string }[] {
  const fromByKey = new Map(fromArr.map((f) => [keyOf(f), f] as const));
  const out: { from?: T; to?: T; key: string }[] = [];
  const seen = new Set<string>();
  for (const t of toArr) {
    const k = keyOf(t);
    seen.add(k);
    out.push({ from: fromByKey.get(k), to: t, key: k });
  }
  for (const f of fromArr) {
    const k = keyOf(f);
    if (!seen.has(k)) out.push({ from: f, key: k });
  }
  return out;
}

const status4 = (from: string | undefined, to: string | undefined): DiffStatus =>
  from === undefined && to !== undefined ? "added"
  : from !== undefined && to === undefined ? "removed"
  : from !== to ? "changed"
  : "unchanged";

export function buildDiffModel(
  fromSheets: SheetData["sheets"],
  toSheets: SheetData["sheets"],
  changedOnly: boolean
): DiffModel {
  const status: DiffStatusMap = new Map();
  const reviews: ReviewItem[] = [];
  const kinds = new Map<string, ParamChangeKind[]>();
  const summary = { changed: 0, docOnly: 0, added: 0, removed: 0, unchanged: 0 };

  const FIELDS = ["description", "default", "remarks"] as const;

  const mergeParam = (sheet: string, path: string, from: ParamData | undefined, to: ParamData | undefined): { param: ParamData; st: DiffStatus } => {
    const key = (to ?? from)!.key;
    // The rendered param shows the *old* value on every changed cell/field and a
    // synthetic review supplies the *new* one, so the existing cell renderer
    // draws "old -> new" in place. Unchanged cells show the current value;
    // added rows show the new value; removed rows show the old value.
    const param: ParamData = { ...(to ?? from)! };

    // Classified by diff.ts, not here. `alignValues` was already shared so the
    // CLI and this overlay could never disagree about which cells pair up; the
    // STATUS was not, and the second copy of the rule is what left the viewer
    // unable to tell a moved product default from a reworded description.
    const classified = diffParam(from, to);
    const { perInstance, cells } = alignValues(from, to);

    if (perInstance) {
      param.instances = cells.map((c) => {
        const name = c.instance!;
        const cs = status4(c.from, c.to);
        if (cs !== "unchanged") status.set(instKey(sheet, path, key, name), cs);
        if (cs === "changed") {
          reviews.push({ id: `diff:${path}:${key}:${name}`, status: "pending", target: { sheet, category: path, param: key, instance: name, field: "value" }, changes: [{ field: "value", current: c.from, suggested: c.to! }] });
          return { name, value: c.from! }; // show old; the review supplies new
        }
        return { name, value: (c.to ?? c.from)! }; // added: new; removed: old; unchanged: new
      });
      // A side that was Pattern A is now rendered per instance; leaving its
      // single `value` set would make the row claim to be both shapes at once.
      param.value = undefined;
    }

    const st = classified.status;

    // For rows present in both, replace each changed value/field with its old
    // value and emit a synthetic review carrying the new one.
    if (from && to) {
      if (!perInstance && classified.changed.includes("value")) {
        param.value = from.value;
        reviews.push({ id: `diff:${path}:${key}:value`, status: "pending", target: { sheet, category: path, param: key, field: "value" }, changes: [{ field: "value", current: from.value, suggested: to.value! }] });
      }
      // The product's own description of the setting. Shown as the same old -> new
      // a changed description is, on the column that carries it — `type` and
      // `scope` are `extra` columns and `options` the one built from the option
      // list. Gated on what diffParam found, so the two can never disagree
      // about whether something changed.
      for (const f of classified.fields) {
        if (
          f.field !== "type" &&
          f.field !== "scope" &&
          f.field !== "options" &&
          f.field !== "prefill" &&
          f.field !== "applies_when" &&
          f.field !== "label"
        )
          continue;
        const text = (p: ParamData): string | undefined =>
          f.field === "options"
            ? optionsText(p.options, "en")
            : f.field === "prefill"
              ? p.prefill
              : f.field === "applies_when"
                ? (pickLang(p.applies_when, "en") ?? undefined)
                : f.field === "label"
                  ? (pickLang(p.label, "en") ?? undefined)
                  : p.extra?.[f.field];
        const was = text(from) ?? "";
        const now = text(to) ?? "";
        if (was === now) continue;
        // The cell carries the OLD text and the review the new one, as for every
        // other changed field. Only where the row has a column for it: `options`
        // is a structured list on a row that has no text column for it, and a
        // stray `extra` entry there would be a value nothing displays.
        // …and `prefill` carries BOTH SIDES, unlike every other field here.
        //
        // The rule elsewhere is "the cell shows the old value, the review
        // supplies the new", and it works because the cell IS the field: the
        // viewer draws the suggestion on the cell whose own field the review
        // targets. This one renders as an annotation inside the DEFAULT cell,
        // so a review targeting `prefill` reaches no cell at all — measured on
        // a real two-release comparison, which counted the change and showed
        // the reader an unchanged dash. An em dash stands for the side that
        // offers nothing, because "the form started offering this" and "the
        // form offers this" are different statements and a bare value is the
        // second.
        if (f.field === "prefill") {
          param.prefill = `${was === "" ? "—" : was} → ${now === "" ? "—" : now}`;
        } else if (f.field === "applies_when") {
          // BOTH SIDES, for `prefill`'s reason exactly: this renders under the
          // description rather than as a cell of its own, so a review targeting
          // it reaches nothing and the reader would be shown the old condition
          // with no sign it had moved. A setting that BECAME conditional is the
          // more important half of this, and its old side offers nothing — an
          // em dash, never a blank, since "it gained a condition" and "it has
          // one" are different statements.
          param.applies_when = `${was === "" ? "—" : was} → ${now === "" ? "—" : now}`;
        } else if (f.field === "label") {
          // BOTH SIDES AGAIN, and for a third variant of the same reason: the
          // label is not a cell at all, it is the HEADING this row is drawn
          // under, with the key as a subline beneath it. Showing only the old
          // name would present the row under a name the new release does not
          // use, with nothing saying so — and a review targeting `label`
          // reaches no cell to carry the new one. No em dash is needed here:
          // diffParam reports this field only where both sides have a name, so
          // neither half is ever empty.
          param.label = `${was} → ${now}`;
        } else if (to.extra?.[f.field] !== undefined || from.extra?.[f.field] !== undefined) {
          param.extra = { ...(param.extra ?? {}), [f.field]: was };
        }
        reviews.push({ id: `diff:${path}:${key}:${f.field}`, status: "pending", target: { sheet, category: path, param: key, field: f.field }, changes: [{ field: f.field, current: was, suggested: now }] });
      }
      for (const f of FIELDS) {
        // Prose fields (description/remarks) are LangText; the sheets fed here are
        // already localized to a single language, so resolve to plain strings.
        const fromF = pickLang(from[f], "en");
        const toF = pickLang(to[f], "en");
        if (fromF !== toF) {
          param[f] = fromF;
          reviews.push({ id: `diff:${path}:${key}:${f}`, status: "pending", target: { sheet, category: path, param: key, field: f }, changes: [{ field: f, current: fromF, suggested: toF ?? "" }] });
        }
      }
    }

    status.set(rowKey(sheet, path, key), st);
    if (classified.changed.length > 0) {
      kinds.set(rowKey(sheet, path, key), classified.changed);
      if (classified.changed.every((k) => k === "doc")) summary.docOnly++;
    }
    summary[st]++;
    return { param, st };
  };

  const mergeCategory = (sheet: string, parentPath: string, from: CategoryData | undefined, to: CategoryData | undefined): { cat: CategoryData; st: DiffStatus } | null => {
    const name = (to ?? from)!.name;
    const path = parentPath ? `${parentPath}/${name}` : name;
    const onlyAdded = !from;
    const onlyRemoved = !to;

    const params: ParamData[] = [];
    let anyChangedParam = false;
    for (const pair of merge(from?.params ?? [], to?.params ?? [], (p) => p.key)) {
      const { param, st } = mergeParam(sheet, path, pair.from, pair.to);
      if (st !== "unchanged") anyChangedParam = true;
      if (changedOnly && st === "unchanged") continue;
      params.push(param);
    }

    const categories: CategoryData[] = [];
    let anyChangedSub = false;
    for (const pair of merge(from?.categories ?? [], to?.categories ?? [], (c) => c.name)) {
      const sub = mergeCategory(sheet, path, pair.from, pair.to);
      if (sub) {
        if (sub.st !== "unchanged") anyChangedSub = true;
        categories.push(sub.cat);
      }
    }

    const st: DiffStatus = onlyAdded ? "added" : onlyRemoved ? "removed" : (anyChangedParam || anyChangedSub ? "changed" : "unchanged");
    status.set(catKey(sheet, path), st);
    if (changedOnly && st === "unchanged" && params.length === 0 && categories.length === 0) return null;
    return { cat: { name, params, categories }, st };
  };

  const sheets: SheetData["sheets"] = [];
  for (const pair of merge(fromSheets, toSheets, (s) => s.name)) {
    const name = (pair.to ?? pair.from)!.name;
    const onlyAdded = !pair.from;
    const onlyRemoved = !pair.to;
    const categories: CategoryData[] = [];
    let anyChanged = false;
    // A sheet that declares its rows the same from one version to the next is
    // joined by key, read in the baseline's organisation — a regrouped row is a
    // moved row and not a removed one and an added one. A key filed in two places
    // cannot be joined and stays where it is (never merged silently).
    const toCategories =
      pair.from && pair.to && pair.to.compare_by_key === true
        ? realignByKey(pair.from, pair.to, name, [] as AmbiguousKey[])
        : (pair.to?.categories ?? []);
    for (const cp of merge(pair.from?.categories ?? [], toCategories, (c) => c.name)) {
      const sub = mergeCategory(name, "", cp.from, cp.to);
      if (sub) {
        if (sub.st !== "unchanged") anyChanged = true;
        categories.push(sub.cat);
      }
    }
    const st: DiffStatus = onlyAdded ? "added" : onlyRemoved ? "removed" : (anyChanged ? "changed" : "unchanged");
    status.set(sheetKey(name), st);
    if (changedOnly && st === "unchanged") continue;
    const shown = (pair.to ?? pair.from)!;
    sheets.push({
      name,
      role: shown.role,
      file_path: shown.file_path,
      // What the sheet is ABOUT travels with it: without this a sheet whose unset
      // rows are its content opened empty in a comparison — every row of a
      // dictionary is unset, so its comparison showed a title and nothing under it.
      ...(shown.unset_is_content === true ? { unset_is_content: true } : {}),
      categories,
    });
  }

  return { sheets, reviews, status, kinds, summary };
}
