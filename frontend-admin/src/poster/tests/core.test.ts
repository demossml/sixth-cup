/// <reference types="node" />
import { describe, expect, it } from "vitest";
import { diffWorkspace } from "@/lib/diff";
import { docChanges, priceChangesText } from "@/lib/changes";
import { changesForBatch, docDue, dueRank, fingerprint, isChanged, printStatus, sentMark } from "@/lib/fingerprint";
import { createFromTemplate, menuTemplates, templatePreview } from "@/lib/templates";
import { MENU as M, PRINTER_MARGIN } from "@/lib/layout/design";
import { FIT_MIN, layoutMenu } from "@/lib/layout/menu";
import { layoutTag } from "@/lib/layout/tag";
import { addCafe, applyPriceUpdates, cafeLabel, sameTemplate, tagTemplates, addonGroups, addonJoins, addonLine, cafeGroups, contactServes, groupAddons, splitAddons, cafeMenus, deepCopyMenu, menuFamily, migrateWorkspace, removeFormat, removeMenu, moveVariation, moveVariationTo, nestItem, resolveTag, unnestVariation, syncSharedPrices, unshareVariation, variationTitle, variationBlocks, type Group, type Item, type MenuDoc, type TagDoc, type Workspace } from "@/lib/model";
import { sceneToPdf } from "@/lib/render/pdf";
import { previewHeight, sceneToSvg } from "@/lib/render/svg";
import { changedTexts, layoutSent } from "@/lib/snapshot";
import { seedWorkspace } from "@/lib/seed";
import { coalesce } from "@/lib/changelog";
import { nodeFontBook } from "./helpers";

const fb = nodeFontBook();
const menus = (ws: Workspace) => ws.documents.filter((d): d is MenuDoc => d.kind === "menu");
const tag = (ws: Workspace) => ws.documents.find((d): d is TagDoc => d.kind === "tag")!;

describe("форматы меню", () => {
  const withFormats = () => {
    const ws = seedWorkspace();
    const root = menus(ws)[0];
    const sizes = [{ w: 148, h: 210 }, { w: 297, h: 420 }];
    const copies = sizes.map((size, i) => ({ ...structuredClone(root), id: `fmt-${i}`, size, copyOf: root.id }));
    ws.documents.push(...copies);
    return { ws, root, copies };
  };

  it("копию формата убирают, основной лист остаётся", () => {
    const { ws, root, copies } = withFormats();
    expect(removeFormat(ws, copies[0])?.id).toBe(root.id);
    expect(menuFamily(ws, root).map((d) => d.id)).toEqual([root.id, copies[1].id]);
  });

  it("основной формат тоже можно убрать — основным становится следующий, таблицы и название те же", () => {
    const { ws, root, copies } = withFormats();
    const next = removeFormat(ws, root)!;
    expect(next.id).toBe(copies[0].id);
    expect(next.copyOf).toBeUndefined();
    expect(next.groupIds).toEqual(root.groupIds);
    expect(ws.documents.some((d) => d.id === root.id)).toBe(false);
    expect(menuFamily(ws, next).map((d) => d.id)).toEqual([copies[0].id, copies[1].id]);
    expect(menus(ws).filter((d) => !d.copyOf).map((d) => d.id)).toContain(next.id);
  });

  it("последний формат так не убрать", () => {
    const ws = seedWorkspace();
    const root = menus(ws)[0];
    expect(removeFormat(ws, root)).toBeNull();
    expect(ws.documents.some((d) => d.id === root.id)).toBe(true);
  });
});

describe("вёрстка меню", () => {
  it.each([
    ["A5", 148, 210],
    ["A4", 210, 297],
    ["A3", 297, 420],
    ["A2", 420, 594],
  ])("стартовое меню помещается без предупреждений в %s", (_, w, h) => {
    const ws = seedWorkspace();
    for (const doc of menus(ws)) {
      const scene = layoutMenu(ws, { ...doc, size: { w, h } }, fb);
      expect(scene.warnings).toEqual([]);
      for (const e of scene.els) if (e.kind === "text") expect(e.y).toBeLessThan(h);
    }
  });

  it("предупреждает, когда групп больше, чем влезает на лист", () => {
    const ws = seedWorkspace();
    const doc = { ...menus(ws)[0], groupIds: ws.groups.map((g) => g.id) };
    expect(layoutMenu(ws, doc, fb).warnings.join(" ")).toMatch(/не помещается/);
  });

  describe("когда не хватает места", () => {
    const grow = (ws: Workspace, extra: number) => {
      const g = ws.groups.find((x) => x.id === menus(ws)[0].groupIds[0])!;
      for (let i = 0; i < extra; i++) g.items.push({ id: `x${i}`, name: `Новый напиток ${i}`, prices: g.columns.map(() => 300 + i), variations: [] });
    };
    const sizes = (scene: ReturnType<typeof layoutMenu>, test: (t: string) => boolean) =>
      scene.els.filter((e) => e.kind === "text" && test(e.text)).map((e) => (e.kind === "text" ? +e.size.toFixed(3) : 0));

    it("уменьшает текст меню и линии, остальное не трогает", () => {
      const ws = seedWorkspace();
      const before = layoutMenu(ws, menus(ws)[0], fb);
      expect(before.fit).toBe(1);
      grow(ws, 3);
      const after = layoutMenu(ws, menus(ws)[0], fb);
      const k = after.fit!;
      expect(k).toBeLessThan(1);
      expect(k).toBeGreaterThanOrEqual(FIT_MIN);
      expect(after.warnings).toEqual([]);
      expect(after.overflow).toBe(0);
      // лист тот же
      expect([after.w, after.h]).toEqual([before.w, before.h]);
      // строки меню и линии уменьшились в одну и ту же меру
      expect(sizes(after, (t) => t === "КАПУЧИНО")).toEqual([+(M.text * k).toFixed(3)]);
      const rules = (sc: typeof after) => sc.els.filter((e) => e.kind === "line" && e.y1 === e.y2 && !e.dash).map((e) => (e.kind === "line" ? e.width : 0));
      expect(rules(after)[0]).toBeCloseTo(M.ruleSolid * k, 5);
      expect(rules(before)[0]).toBeCloseTo(M.ruleSolid, 5);
      // добавки, сноска и логотип — как в макете
      expect(sizes(after, (t) => t === "ДЕКАФ")).toEqual([M.addons.size]);
      expect(sizes(after, (t) => t.startsWith("Цены указаны"))).toEqual([M.footnote.size]);
      const paths = (sc: typeof after) => sc.els.filter((e) => e.kind === "path").map((e) => (e.kind === "path" ? [e.x, e.y, e.scale] : []));
      expect(paths(after)).toEqual(paths(before));
      // ширина блоков: линии и колонки цен стоят там же
      const xs = (sc: typeof after) => sc.els.filter((e) => e.kind === "line" && e.y1 === e.y2).map((e) => (e.kind === "line" ? [e.x1, e.x2] : []))[0];
      expect(xs(after)).toEqual(xs(before));
      const priceRight = (sc: typeof after, label = "0.40") => {
        const e = sc.els.find((x) => x.kind === "text" && x.text === label)!;
        return e.kind === "text" ? e.x + fb.measure(e.text, e.weight, e.size) - fb.bearings(e.text, e.weight, e.size).rsb : 0;
      };
      expect(priceRight(after)).toBeCloseTo(priceRight(before), 3);
      // колонки сужаются вместе с текстом: правый край последней на месте, шаг — в той же мере
      const pitch = (sc: typeof after) => (priceRight(sc) - priceRight(sc, "0.25")) / 2;
      expect(pitch(before)).toBeCloseTo(M.colPitch, 3);
      expect(pitch(after)).toBeCloseTo(M.colPitch * k, 3);
      // всё содержимое выше сноски
      expect(after.contentBottom!).toBeLessThanOrEqual(after.limitY! + 1e-6);
    });

    it("подбирает наибольший размер, при котором помещается", () => {
      const ws = seedWorkspace();
      grow(ws, 1);
      const one = layoutMenu(ws, menus(ws)[0], fb).fit!;
      grow(ws, 3);
      const four = layoutMenu(ws, menus(ws)[0], fb).fit!;
      expect(one).toBeLessThan(1);
      expect(four).toBeLessThan(one);
    });

    it("если не влезает и мелким текстом — лист не меняется, показывается, сколько вылезло", () => {
      const ws = seedWorkspace();
      grow(ws, 30);
      const doc = menus(ws)[0];
      const scene = layoutMenu(ws, doc, fb);
      expect(scene.fit).toBe(FIT_MIN);
      expect([scene.w, scene.h]).toEqual([doc.size.w, doc.size.h]);
      expect(scene.overflow!).toBeGreaterThan(0);
      expect(scene.contentBottom!).toBeGreaterThan(scene.h);
      expect(scene.warnings.join(" ")).toMatch(/не помещается на лист: вылезает \d+ мм/);
      expect(previewHeight(scene)).toBeGreaterThan(scene.h);
      expect(sceneToSvg(scene, { overflow: true })).toContain(`viewBox="0 0 ${scene.w} `);
      expect(sceneToSvg(scene)).toContain(`viewBox="0 0 ${scene.w} ${scene.h}"`);
    });

    it("в поля принтера ничего не попадает на любом формате", () => {
      const ws = seedWorkspace();
      for (const [w, h] of [[148, 210], [210, 297], [297, 420]]) {
        const scene = layoutMenu(ws, { ...menus(ws)[0], size: { w, h } }, fb);
        const m = scene.margin!;
        expect(m).toBe(PRINTER_MARGIN);
        for (const e of scene.els) if (e.kind === "text") expect(e.y + e.size * 0.25).toBeLessThanOrEqual(h - m + 1e-6);
        expect(sceneToSvg(scene, { margins: true })).toContain("evenodd");
        expect(scene.inMargin).toBe(false);
        // ничего не заехало — поля нейтральные и сами не показываются
        expect(sceneToSvg(scene, { margins: true })).not.toContain("#e5484d");
        expect(sceneToSvg(scene, { autoMargins: true })).not.toContain("evenodd");
      }
    });

    it("первая таблица без крупного заголовка встаёт верхом к верху крупного заголовка", () => {
      const ws = seedWorkspace();
      const doc = menus(ws)[0];
      const g = ws.groups.find((x) => x.id === doc.groupIds[0])!;
      const heroTop = M.hero.firstBaseline - M.hero.size * fb.capHeight;
      for (const style of ["section", "compact"] as const) {
        g.style = style;
        const scene = layoutMenu(ws, doc, fb);
        const k = scene.fit ?? 1;
        const title = scene.els.find((e) => e.kind === "text" && e.text === g.title.toUpperCase());
        expect(title?.kind).toBe("text");
        if (title?.kind !== "text") continue;
        // верх заглавных первого заголовка — там же, где был бы верх крупного (до подгонки текста)
        expect(title.y - title.size * fb.capHeight).toBeCloseTo(k === 1 ? heroTop : title.y - title.size * fb.capHeight, 3);
        expect(title.y).toBeLessThan(M.hero.firstBaseline);
      }
    });

    it("заехало в поля или лист переполнен — поля красные и видны без переключателя", () => {
      const ws = seedWorkspace();
      const base = layoutMenu(ws, menus(ws)[0], fb);
      const into = { ...base, inMargin: true };
      expect(sceneToSvg(into, { autoMargins: true })).toMatch(/evenodd[^>]*fill="#e5484d"/);
      expect(sceneToSvg(into)).not.toContain("evenodd"); // миниатюры и PDF-превью — без автополей
      grow(ws, 30);
      const over = layoutMenu(ws, menus(ws)[0], fb);
      expect(sceneToSvg(over, { autoMargins: true, overflow: true })).toMatch(/evenodd[^>]*fill="#e5484d"/);
    });
  });

  it("пунктир между колонками пропускает строки без цены", () => {
    const ws = seedWorkspace();
    const scene = layoutMenu(ws, menus(ws)[1], fb); // «Не кофе»: у чая нет 0.25
    const vertical = scene.els.filter((e) => e.kind === "line" && e.x1 === e.x2);
    expect(vertical.length).toBeGreaterThan(2);
  });

  it("узкий список с несколькими объёмами остаётся узким: цены у правого края списка", () => {
    const ws = seedWorkspace();
    const doc = menus(ws)[1]; // «Не кофе»: внизу узкий список «К кофе»
    const g = ws.groups.find((x) => doc.groupIds.includes(x.id) && x.style === "compact")!;
    const rules = (scene: ReturnType<typeof layoutMenu>) =>
      scene.els.filter((e) => e.kind === "line" && e.y1 === e.y2 && e.width === M.compact.rule * (scene.fit ?? 1)).map((e) => (e.kind === "line" ? [e.x1, e.x2] : []));
    const before = layoutMenu(ws, doc, fb);
    g.columns = ["0.2", "0.3"];
    g.items.forEach((it, i) => {
      it.name = `Позиция ${i + 1}`;
      it.prices = [911 + i, i % 2 ? null : 977 + i];
    });
    const after = layoutMenu(ws, doc, fb);
    expect(after.warnings).toEqual([]);
    // ширина линеек списка та же, а не во всю ширину листа
    expect(rules(after).length).toBeGreaterThan(0);
    expect(rules(after)).toEqual(rules(before));
    const k = after.fit ?? 1;
    const priceRight = (txt: string) => {
      const e = after.els.find((x) => x.kind === "text" && x.text === txt);
      return e?.kind === "text" ? e.x + fb.measure(e.text, e.weight, e.size) - fb.bearings(e.text, e.weight, e.size).rsb : NaN;
    };
    // вторая колонка — у правого края списка, первая — на шаг левее
    expect(priceRight("977")).toBeCloseTo(M.compact.priceRight, 3);
    expect(priceRight("911")).toBeCloseTo(M.compact.priceRight - M.compact.colPitch * k, 3);
    // подписи обоих объёмов на строке заголовка
    expect(after.els.some((e) => e.kind === "text" && e.text === "0.2")).toBe(true);
    expect(after.els.some((e) => e.kind === "text" && e.text === "0.3")).toBe(true);
    // пунктир между колонками — как в таблице, внутри списка; у позиций без второй цены он прерывается
    const inList = (scene: ReturnType<typeof layoutMenu>) => {
      const title = scene.els.find((e) => e.kind === "text" && e.text === g.title.toUpperCase());
      const top = title?.kind === "text" ? title.y - 10 : Infinity;
      return scene.els.filter((e) => e.kind === "line" && e.x1 === e.x2 && e.dash && e.y1 > top && e.x1 > M.compact.x1 && e.x1 < M.compact.x2);
    };
    expect(inList(before)).toHaveLength(0);
    const seps = inList(after);
    expect(seps.length).toBeGreaterThan(1);
    expect(new Set(seps.map((e) => (e.kind === "line" ? e.x1 : 0))).size).toBe(1);
  });

  it("вариации в узком списке: с отступом, под пунктиром в ширину списка, общая цена — одна", () => {
    const ws = seedWorkspace();
    const doc = menus(ws)[1];
    const g = ws.groups.find((x) => doc.groupIds.includes(x.id) && x.style === "compact")!;
    const it0 = g.items[0];
    it0.variations = [
      { id: "v-a", name: "С ветчиной", prices: [915] },
      { id: "v-b", name: "С сыром", prices: [915], sharePrice: true },
      { id: "v-c", name: "С лососем", prices: [935] },
    ];
    const scene = layoutMenu(ws, doc, fb);
    expect(scene.warnings).toEqual([]);
    const find = (txt: string) => scene.els.find((e) => e.kind === "text" && e.text === txt);
    const item = find(it0.name.toUpperCase());
    const a = find("С ВЕТЧИНОЙ");
    const b = find("С СЫРОМ");
    const c = find("С ЛОСОСЕМ");
    if (item?.kind !== "text" || a?.kind !== "text" || b?.kind !== "text" || c?.kind !== "text") throw new Error("нет строк вариаций");
    const k = scene.fit ?? 1;
    // вариации — правее названия позиции, по строке на каждую, ниже позиции
    expect(a.x).toBeGreaterThan(item.x + 3);
    expect(b.x).toBeCloseTo(a.x, 1);
    expect(a.y - item.y).toBeCloseTo(M.compact.pitch * k, 3);
    expect(c.y - b.y).toBeCloseTo(M.compact.pitch * k, 3);
    // общая цена у двух вариаций — одна, по центру их блока
    const shared = scene.els.filter((e) => e.kind === "text" && e.text === "915");
    expect(shared).toHaveLength(1);
    expect(shared[0].kind === "text" && shared[0].y).toBeCloseTo((a.y + b.y) / 2, 3);
    expect(scene.els.filter((e) => e.kind === "text" && e.text === "935")).toHaveLength(1);
    // над каждым блоком вариаций — пунктир в ширину списка
    const dashed = scene.els.filter((e) => e.kind === "line" && e.y1 === e.y2 && e.dash && e.x1 === M.compact.x1 && e.x2 === M.compact.x2);
    expect(dashed).toHaveLength(2);
  });

  it("пустая колонка объёма не сдвигает цены от правого края — и при уменьшенном тексте", () => {
    const priceRights = (ws: Workspace) => {
      const scene = layoutMenu(ws, menus(ws)[0], fb);
      const xs = scene.els.flatMap((e) => (e.kind === "text" && /^\d+$/.test(e.text) ? [e.x + fb.measure(e.text, e.weight, e.size, e.tracking)] : []));
      return { fit: scene.fit, right: Math.max(...xs), texts: scene.els.flatMap((e) => (e.kind === "text" ? [e.text] : [])) };
    };
    const ws = seedWorkspace();
    // много позиций — текст уменьшается
    const g = ws.groups[0];
    for (let i = 0; i < 6; i++) g.items.push({ ...structuredClone(g.items[g.items.length - 1]), id: `extra-${i}`, variations: [] });
    const before = priceRights(ws);
    expect(before.fit).toBeLessThan(1);
    // добавили объём и не заполнили: ни подписи, ни цен
    g.columns.push("");
    for (const it of g.items) {
      it.prices.push(null);
      for (const v of it.variations) v.prices.push(null);
    }
    const after = priceRights(ws);
    expect(after.fit).toBe(before.fit);
    expect(after.right).toBeCloseTo(before.right, 3);
    expect(after.texts).toEqual(before.texts);
  });
});

describe("вариации", () => {
  describe("позиция, перетащенная на товар, становится его вариацией", () => {
    it("встаёт последней вариацией, цены — по колонкам товара, ценник идёт за ней", () => {
      const ws = seedWorkspace();
      const coffee = ws.groups.find((g) => g.style === "hero")!;
      const flat = coffee.items.find((i) => i.variations.length === 0)!;
      const target = coffee.items[0];
      const before = target.variations.length;
      ws.documents.push({ id: "t-nest", kind: "tag", cafeId: ws.cafes[0].id, name: "", size: { w: 89.3, h: 45.2 }, showInfo: false, createdAt: "", ref: { groupId: coffee.id, itemId: flat.id, column: 0 } });
      expect(nestItem(ws, coffee.id, flat.id, coffee.id, target.id)).toBe(true);
      expect(coffee.items.some((i) => i.id === flat.id)).toBe(false);
      const v = target.variations[target.variations.length - 1];
      expect(target.variations).toHaveLength(before + 1);
      expect(v).toMatchObject({ id: flat.id, name: flat.name });
      expect(v.prices).toHaveLength(coffee.columns.length);
      expect(v.sharePrice).toBeUndefined(); // своя цена, а не общая с вариацией выше
      const tag = ws.documents.find((d) => d.id === "t-nest");
      expect(tag?.kind === "tag" && tag.ref).toMatchObject({ groupId: coffee.id, itemId: target.id, variationId: flat.id });
    });

    it("добавка на товар — её цена в первой колонке; на добавку и на саму себя — нельзя", () => {
      const ws = seedWorkspace();
      const addons = ws.groups.find((g) => g.style === "addons")!;
      const coffee = ws.groups.find((g) => g.style === "hero")!;
      const syrup = addons.items[0];
      const target = coffee.items[0];
      expect(nestItem(ws, coffee.id, target.id, addons.id, syrup.id)).toBe(false);
      expect(nestItem(ws, coffee.id, target.id, coffee.id, target.id)).toBe(false);
      expect(nestItem(ws, addons.id, syrup.id, coffee.id, target.id)).toBe(true);
      const v = target.variations[target.variations.length - 1];
      expect(v.prices).toEqual([syrup.prices[0], ...Array(coffee.columns.length - 1).fill(null)]);
    });

    it("вариации позиции идут следом, первая — без общей цены с ней", () => {
      const ws = seedWorkspace();
      const coffee = ws.groups.find((g) => g.style === "hero")!;
      const [a, b] = coffee.items.filter((i) => i.variations.length > 0);
      const n = a.variations.length;
      expect(nestItem(ws, coffee.id, a.id, coffee.id, b.id)).toBe(true);
      const tail = b.variations.slice(-(n + 1));
      expect(tail.map((v) => v.name)).toEqual([a.name, ...a.variations.map((v) => v.name)]);
      expect(tail[1].sharePrice).toBeUndefined();
    });
  });

  describe("вариацию переносят к другому товару или выносят в позицию", () => {
    it("на другой товар — встаёт последней, своей ценой; блок с общей ценой у прежнего товара не рвётся", () => {
      const ws = seedWorkspace();
      const coffee = ws.groups.find((g) => g.style === "hero")!;
      const [a, b] = coffee.items.filter((i) => i.variations.length > 1);
      const head = a.variations[0];
      const second = a.variations[1];
      const blockPrice = [...head.prices];
      ws.documents.push({ id: "t-v", kind: "tag", cafeId: ws.cafes[0].id, name: "", size: { w: 89.3, h: 45.2 }, showInfo: false, createdAt: "", ref: { groupId: coffee.id, itemId: a.id, variationId: head.id, column: 1 } });
      expect(moveVariationTo(ws, coffee.id, a.id, head.id, coffee.id, b.id)).toBe(true);
      const moved = b.variations[b.variations.length - 1];
      expect(moved).toMatchObject({ id: head.id, name: head.name, prices: blockPrice });
      expect(moved.sharePrice).toBeUndefined();
      // во главе блока у прежнего товара — следующая, с той же ценой
      expect(a.variations[0].id).toBe(second.id);
      expect(a.variations[0].sharePrice).toBeUndefined();
      expect(a.variations[0].prices).toEqual(blockPrice);
      const tag = ws.documents.find((d) => d.id === "t-v");
      expect(tag?.kind === "tag" && tag.ref).toMatchObject({ itemId: b.id, variationId: head.id, column: 1 });
      expect(moveVariationTo(ws, coffee.id, b.id, moved.id, coffee.id, b.id)).toBe(false); // на свой же товар — нет
    });

    it("в список позиций — становится отдельной позицией на месте, ценник — на неё", () => {
      const ws = seedWorkspace();
      const coffee = ws.groups.find((g) => g.style === "hero")!;
      const a = coffee.items.find((i) => i.variations.length > 0)!;
      const v = a.variations[a.variations.length - 1];
      const anchor = coffee.items[coffee.items.length - 1];
      ws.documents.push({ id: "t-u", kind: "tag", cafeId: ws.cafes[0].id, name: "", size: { w: 89.3, h: 45.2 }, showInfo: false, createdAt: "", ref: { groupId: coffee.id, itemId: a.id, variationId: v.id, column: 0 } });
      const id = unnestVariation(ws, coffee.id, a.id, v.id, coffee.id, anchor.id, true);
      expect(id).toBeTruthy();
      expect(a.variations.some((x) => x.id === v.id)).toBe(false);
      const last = coffee.items[coffee.items.length - 1];
      expect(last).toMatchObject({ id, name: v.name, variations: [] });
      expect(last.prices).toHaveLength(coffee.columns.length);
      const tag = ws.documents.find((d) => d.id === "t-u");
      expect(tag?.kind === "tag" && tag.ref).toEqual({ groupId: coffee.id, itemId: id, column: 0 });
    });

    it("в добавки — одна цена, первая непустая", () => {
      const ws = seedWorkspace();
      const coffee = ws.groups.find((g) => g.style === "hero")!;
      const addons = ws.groups.find((g) => g.style === "addons")!;
      const a = coffee.items.find((i) => i.variations.length > 0)!;
      const v = a.variations[0];
      const p = v.prices.find((x) => x != null);
      const id = unnestVariation(ws, coffee.id, a.id, v.id, addons.id);
      expect(addons.items[addons.items.length - 1]).toMatchObject({ id, prices: [p] });
    });
  });

  describe("общая цена при перестановке и своей цене", () => {
    // «Капучино»: Овсяное 260 и Безлактозное — общая цена; новая вариация без цены — внизу
    const make = (): Item => {
      const it: Item = {
        id: "i", name: "Капучино", prices: [200, 230, 260],
        variations: [
          { id: "a", name: "Овсяное", prices: [260, 290, 320] },
          { id: "b", name: "Безлактозное", prices: [260, 290, 320], sharePrice: true },
          { id: "n", name: "Кокосовое", prices: [null, null, null] },
        ],
      };
      return it;
    };
    const names = (it: Item) => variationBlocks(it.variations).map((b) => b.map((v) => v.id).join("+"));
    const price = (it: Item, id: string) => it.variations.find((v) => v.id === id)!.prices;

    it("новая, поставленная между двумя с общей ценой, присоединяется и берёт их цену", () => {
      const it = make();
      moveVariation(it, 2, 1);
      expect(names(it)).toEqual(["a+n+b"]);
      expect(price(it, "n")).toEqual([260, 290, 320]);
    });

    it("её можно сдвинуть последней — связь не обрывается", () => {
      const it = make();
      moveVariation(it, 2, 1);
      moveVariation(it, 1, 2);
      expect(names(it)).toEqual(["a+b+n"]);
      expect(price(it, "n")).toEqual([260, 290, 320]);
    });

    it("своя цена у последней отключает только её связь", () => {
      const it = make();
      moveVariation(it, 2, 1);
      moveVariation(it, 1, 2);
      unshareVariation(it, "n");
      it.variations[2].prices = [270, 300, 330];
      syncSharedPrices(it);
      expect(names(it)).toEqual(["a+b", "n"]);
      expect(price(it, "b")).toEqual([260, 290, 320]);
    });

    it("своя цена у вариации в середине блока не меняет цены вариаций ниже", () => {
      const it = make();
      moveVariation(it, 2, 1); // a+n+b
      unshareVariation(it, "n");
      it.variations[1].prices = [270, 300, 330];
      syncSharedPrices(it);
      expect(names(it)).toEqual(["a", "n", "b"]);
      expect(price(it, "b")).toEqual([260, 290, 320]);
    });

    it("вынесенная из блока отвязывается и сохраняет свою цену; без первой блок не прилипает к чужой цене", () => {
      const it = make();
      it.variations.unshift({ id: "x", name: "Обычное", prices: [200, 230, 260] }); // x, a+b, n
      moveVariation(it, 2, 3); // b — вниз, под n
      expect(names(it)).toEqual(["x", "a", "n", "b"]);
      expect(price(it, "b")).toEqual([260, 290, 320]);

      const it2 = make();
      it2.variations.unshift({ id: "x", name: "Обычное", prices: [200, 230, 260] }); // x, a+b, n
      moveVariation(it2, 1, 3); // первую блока (a) — в конец
      expect(names(it2)).toEqual(["x", "b", "n", "a"]);
      expect(price(it2, "b")).toEqual([260, 290, 320]);
    });
  });

  const priceTexts = (ws: Workspace) =>
    layoutMenu(ws, menus(ws)[0], fb).els.filter((e) => e.kind === "text" && /^\d+$/.test(e.text)).length;

  it("виды молока — отдельные вариации, но на листе один блок с общей ценой", () => {
    const ws = seedWorkspace();
    const cap = ws.groups[0].items[0];
    expect(cap.variations.map((v) => v.name)).toEqual(["Овсяное", "Безлактозное", "Миндальное", "Кокосовое"]);
    const before = priceTexts(ws);
    // своя цена у кокосового — отдельная строка со своими ценами
    const coco = cap.variations[3];
    coco.sharePrice = undefined;
    coco.prices = [260, 290, 320];
    syncSharedPrices(cap);
    expect(priceTexts(ws)).toBe(before + 3);
    expect(layoutMenu(ws, menus(ws)[0], fb).warnings).toEqual([]);
  });

  it("правка цены блока доходит до всех присоединённых вариаций и ценников", () => {
    const ws = seedWorkspace();
    const cap = ws.groups[0].items[0];
    cap.variations[0].prices[0] = 245;
    syncSharedPrices(cap);
    expect(cap.variations.map((v) => v.prices[0])).toEqual([245, 245, 245, 245]);
    const t: TagDoc = { id: "t", kind: "tag", name: "", cafeId: "c-main", size: { w: 90, h: 45 }, showInfo: false, createdAt: "", ref: { groupId: "g-coffee", itemId: cap.id, variationId: cap.variations[2].id, column: 0 } };
    expect(resolveTag(ws, t)).toMatchObject({ name: "Капучино миндальное", price: 245 });
  });

  it("старые данные: строки с общей ценой становятся отдельными вариациями", () => {
    const ws = seedWorkspace();
    const legacy = { id: "v1", lines: [{ name: "Овсяное" }, { name: "Миндальное", allergen: true }], prices: [240, 270, 300] };
    (ws.groups[0].items[0] as unknown as { variations: unknown[] }).variations = [legacy];
    migrateWorkspace(ws);
    expect(ws.groups[0].items[0].variations).toEqual([
      { id: "v1", name: "Овсяное", prices: [240, 270, 300] },
      { id: "v1-1", name: "Миндальное", allergen: true, prices: [240, 270, 300], sharePrice: true },
    ]);
  });

  it("название ценника вариации", () => {
    expect(variationTitle("Раф", "Раф халва")).toBe("Раф халва");
    expect(variationTitle("Капучино", "Овсяное")).toBe("Капучино овсяное");
  });
});

describe("вёрстка ценника", () => {
  it.each([
    [90, 45], [70, 35], [120, 60], [58, 40], [60, 30],
  ])("название влезает в %i×%i", (w, h) => {
    const ws = seedWorkspace();
    const scene = layoutTag(ws, { ...tag(ws), size: { w, h } }, fb);
    expect(scene.warnings).toEqual([]);
    for (const e of scene.els) {
      if (e.kind !== "text") continue;
      expect(e.x + fb.measure(e.text, e.weight, e.size)).toBeLessThanOrEqual(w + 0.01);
    }
  });

  it("полоса слева одной ширины при любом размере", () => {
    const ws = seedWorkspace();
    const widths = [[90, 45], [120, 60], [58, 40]].map(([w, h]) => {
      const bar = layoutTag(ws, { ...tag(ws), size: { w, h } }, fb).els.find((e) => e.kind === "rect");
      return bar && bar.kind === "rect" ? bar.w : 0;
    });
    expect(new Set(widths).size).toBe(1);
  });
});

describe("отпечатки и статус «изменён»", () => {
  it("меняется от цены и только у затронутых документов", () => {
    const ws = seedWorkspace();
    const before = Object.fromEntries(ws.documents.map((d) => [d.id, fingerprint(ws, d)]));
    for (const d of ws.documents) d.lastSent = { hash: before[d.id], at: "x", sendId: "s" };
    ws.groups.find((g) => g.id === "g-food")!.items[0].prices[0] = 170; // круассан
    const changed = ws.documents.filter((d) => isChanged(ws, d)).map((d) => d.id).sort();
    expect(changed).toEqual(["d-menu-notcoffee", "d-tag-croissant", "d-tag-croissant-small"]);
  });

  it("не зависит от порядка документов в списке", () => {
    const ws = seedWorkspace();
    const a = fingerprint(ws, ws.documents[0]);
    ws.documents.reverse();
    expect(fingerprint(ws, ws.documents.find((d) => d.id === "d-menu-coffee")!)).toBe(a);
  });
});

describe("журнал изменений", () => {
  it("описывает цены, вариации, группы и документы", () => {
    const a = seedWorkspace();
    const b = structuredClone(a);
    const coffee = b.groups[0];
    coffee.items[0].prices[2] = 360;
    coffee.items[2].variations[0].name = "Раф лаванда";
    coffee.title = "Кофе и эспрессо";
    b.groups.push({ id: "g-new", title: "Сезонное", style: "section", columns: ["0.35"], items: [] });
    b.documents[2].size = { w: 70, h: 35 };
    const log = diffWorkspace(a, b);
    expect(log).toContain("Капучино 0.40: 350 → 360");
    expect(log).toContain("«Раф»: вариация «Раф халва» → «Раф лаванда»");
    expect(log).toContain("Группа «Кофе» переименована в «Кофе и эспрессо»");
    expect(log).toContain("Добавлена группа «Сезонное»");
    expect(log.some((l) => l.includes("размер 90×45 → 70×35"))).toBe(true);
  });

  it("склеивает набор цены по цифрам в одну строку", () => {
    const t = (s: number) => new Date(Date.UTC(2026, 10, 15, 10, 0, s)).toISOString();
    let log = coalesce([], [{ at: t(0), text: "Капучино 0.40: 350 → 3" }]);
    log = coalesce(log, [{ at: t(1), text: "Капучино 0.40: 3 → 36" }]);
    log = coalesce(log, [{ at: t(2), text: "Капучино 0.40: 36 → 360" }]);
    expect(log.map((l) => l.text)).toEqual(["Капучино 0.40: 350 → 360"]);
    log = coalesce(log, [{ at: t(3), text: "Капучино 0.40: 360 → 350" }]);
    expect(log).toEqual([]);
  });
});

describe("PDF", () => {
  it("лёгкий, с вылетами и обрезным форматом", async () => {
    const ws = seedWorkspace();
    const scene = layoutMenu(ws, menus(ws)[0], fb);
    const bytes = await sceneToPdf(scene, fb, { print: true, title: "Кофе" });
    expect(bytes.byteLength).toBeLessThan(60_000);
    expect(new TextDecoder("latin1").decode(bytes.slice(0, 5))).toBe("%PDF-");
  });
});

describe("кафе, статусы, перенос", () => {
  it("новое кафе с копией меню: свои группы и позиции, ценники привязаны к копиям", () => {
    const ws = seedWorkspace();
    const id = addCafe(ws, "ул. Ленина, 12", "c-main");
    const menus = cafeMenus(ws, id);
    expect(menus.map((m) => m.name)).toEqual(["Кофе", "Не кофе"]);
    const orig = new Set(cafeGroups(ws, "c-main").map((g) => g.id));
    expect(cafeGroups(ws, id).every((g) => !orig.has(g.id))).toBe(true);
    const tags = ws.documents.filter((d): d is TagDoc => d.kind === "tag" && d.cafeId === id);
    expect(tags).toHaveLength(2);
    expect(tags.every((t) => !resolveTag(ws, t).broken && resolveTag(ws, t).price === 160)).toBe(true);
    // цена в копии не трогает оригинал
    const food = cafeGroups(ws, id).find((g) => g.title === "К кофе")!;
    food.items[0].prices[0] = 175;
    expect(resolveTag(ws, tags[0]).price).toBe(175);
    expect(resolveTag(ws, tag(ws)).price).toBe(160);
  });

  it("копия меню независима, удаление убирает её группы", () => {
    const ws = seedWorkspace();
    const before = ws.groups.length;
    const id = deepCopyMenu(ws, menus(ws)[0], "c-main", "Кофе зима");
    expect(ws.groups.length).toBe(before + 2);
    removeMenu(ws, ws.documents.find((d): d is MenuDoc => d.id === id)!);
    expect(ws.groups.length).toBe(before);
  });

  it("статус: ожидает печати → заказ отправлен → без изменений", () => {
    const ws = seedWorkspace();
    const t = tag(ws);
    expect(printStatus(ws, t)).toBe("pending");
    ws.sends.push({ id: "s1", at: "2026-11-16T00:00:00Z", to: "x", docIds: [t.id], files: [], bytes: 0, changes: 0 });
    t.lastSent = { hash: fingerprint(ws, t), at: "2026-11-16T00:00:00Z", sendId: "s1" };
    expect(printStatus(ws, t)).toBe("ordered");
    ws.sends.push({ id: "s2", at: "2026-11-17T00:00:00Z", to: "x", docIds: [], files: [], bytes: 0, changes: 0 });
    expect(printStatus(ws, t)).toBe("ok");
    ws.groups.find((g) => g.id === "g-food")!.items[0].prices[0] = 165;
    expect(printStatus(ws, t)).toBe("pending");
  });

  it("перенос позиции в другую таблицу: журнал и ценник идут за ней", () => {
    const prev = seedWorkspace();
    const next = structuredClone(prev);
    const food = next.groups.find((g) => g.title === "К кофе")!;
    const cold = next.groups.find((g) => g.title === "Холодные")!;
    const [croissant] = food.items.splice(0, 1);
    cold.items.push(croissant);
    expect(diffWorkspace(prev, next)).toContain("«Круассан классический» перенесена в «Холодные»");
    expect(resolveTag(next, tag(next)).broken).toBe(false);
  });

  it("старые данные без кафе получают одно кафе", () => {
    const ws = seedWorkspace() as unknown as { cafes?: unknown; documents: { cafeId?: string }[] };
    delete ws.cafes;
    for (const d of ws.documents) delete d.cafeId;
    const m = migrateWorkspace(ws as unknown as Workspace);
    expect(m.cafes).toHaveLength(1);
    expect(m.documents.every((d) => d.cafeId === m.cafes[0].id)).toBe(true);
  });
});

describe("таблицы: рамка «А», группы добавок", () => {
  it("рамка аллергена без подгонки — как в макете, у любой строки", () => {
    const ws = seedWorkspace();
    const g = ws.groups[0];
    g.items[0].allergen = true;
    g.items[3].allergen = true;
    const boxes = layoutMenu(ws, menus(ws)[0], fb).els.filter((e) => e.kind === "rect" && e.stroke);
    expect(boxes.length).toBeGreaterThanOrEqual(2);
    // габарит рамки (с линией) — как в макете: высотой с прописную букву строки, линия как штрих букв
    for (const b of boxes)
      if (b.kind === "rect") {
        expect(b.w + b.strokeWidth!).toBeCloseTo(M.allergen.w, 5);
        expect(b.h + b.strokeWidth!).toBeCloseTo(M.allergen.h, 5);
        expect([M.allergen.stroke.Medium, M.allergen.stroke.Regular]).toContain(+b.strokeWidth!.toFixed(5)); // у позиции — Medium, у вариации — Regular
      }
  });

  it("соседние добавки с одной ценой печатаются одной строкой через запятую, вперемешку — нет", () => {
    const ws = seedWorkspace();
    const addons = ws.groups.find((g) => g.style === "addons")!;
    const texts = () => layoutMenu(ws, menus(ws)[0], fb).els.flatMap((e) => (e.kind === "text" ? [e.text] : []));
    const groups = () => addonGroups(addons.items).map((grp) => grp.map((i) => i.name));
    expect(groups()[0]).toEqual(["Сироп ваниль", "Карамель", "Лесной орех", "Кокос", "Шоколад"]);
    // за пределами списка — не группа (редактор спрашивает про строку после последней)
    expect(addonJoins(addons.items, addons.items.length)).toBe(false);
    expect(addonJoins(addons.items, 0)).toBe(false);
    expect(addonLine(addonGroups(addons.items)[0]).name).toBe("Сироп ваниль, карамель, лесной орех, кокос, шоколад");
    // одна цена на всю группу; «Взбитые сливки» с той же ценой стоят не рядом — отдельной строкой
    expect(texts().filter((t) => t === "+40" || t.startsWith("+40 ")).length).toBe(2);
    expect(texts().join(" ")).toContain("+40 СИРОП ВАНИЛЬ,");
    expect(groups()).toContainEqual(["Взбитые сливки"]);
    // пометка последней в группе печатается у группы
    expect(addonLine(addonGroups(addons.items).find((g) => g[0].name === "Корица")!)).toMatchObject({ name: "Корица, какао", note: "сверху" });

    // разделить: «Кокос» своей строкой, остальные остаются группами по соседству
    const before = fingerprint(ws, menus(ws)[0]);
    splitAddons(addons, [addons.items.find((i) => i.name === "Кокос")!.id]);
    expect(groups().slice(0, 3)).toEqual([["Сироп ваниль", "Карамель", "Лесной орех"], ["Кокос"], ["Шоколад"]]);
    expect(fingerprint(ws, menus(ws)[0])).not.toBe(before);

    // объединить вручную то, что стояло вперемешку: встают подряд, цена — первой
    const cream = addons.items.find((i) => i.name === "Взбитые сливки")!;
    const decaf = addons.items.find((i) => i.name === "Декаф")!;
    groupAddons(addons, [cream.id, decaf.id]);
    expect(decaf.prices[0]).toBe(cream.prices[0]);
    expect(groups()).toContainEqual(["Взбитые сливки", "Декаф"]);
  });

  it("старая запись добавок через запятую один раз делится на отдельные позиции, лист и отпечаток не меняются", () => {
    const fresh = seedWorkspace();
    const old = seedWorkspace();
    delete old.schema;
    const g = old.groups.find((x) => x.style === "addons")!;
    g.items = [
      { id: "a1", name: "Сироп ваниль, карамель, лесной орех, кокос, шоколад", prices: [40], variations: [] },
      { id: "a2", name: "Доп. эспрессо", prices: [50], variations: [] },
      { id: "a3", name: "Взбитые сливки", prices: [40], variations: [] },
      { id: "a4", name: "Маршмеллоу", prices: [35], variations: [] },
      { id: "a5", name: "Корица, какао", prices: [20], variations: [], note: "сверху" },
      { id: "a6", name: "Декаф", prices: [30], variations: [] },
    ];
    const hashBefore = fingerprint(old, menus(old)[0]);
    migrateWorkspace(old);
    expect(g.items.map((i) => i.name)).toEqual(fresh.groups.find((x) => x.style === "addons")!.items.map((i) => i.name));
    expect(g.items[0].id).toBe("a1"); // ценники, привязанные к позиции, остаются при ней
    expect(fingerprint(old, menus(old)[0])).toBe(hashBefore);
    expect(layoutMenu(old, menus(old)[0], fb).els).toEqual(layoutMenu(fresh, menus(fresh)[0], fb).els);
    // второй раз не делит
    g.items[1].name = "Сливки, корица";
    migrateWorkspace(old);
    expect(g.items[1].name).toBe("Сливки, корица");
  });
});

describe("колонки объёма", () => {
  it("лишняя колонка не сталкивается с крупным заголовком: текст листа уменьшается", () => {
    const ws = seedWorkspace();
    const doc = menus(ws)[1]; // «Не кофе» — самая широкая надпись
    const g = ws.groups.find((x) => x.id === doc.groupIds[0])!;
    expect(layoutMenu(ws, doc, fb)).toMatchObject({ fit: 1, warnings: [] });
    g.columns.push("0.50");
    for (const it of g.items) it.prices.push(300);
    const scene = layoutMenu(ws, doc, fb);
    expect(scene.fit!).toBeLessThan(1);
    expect(scene.warnings).toEqual([]);
  });
});

describe("длинные названия", () => {
  it("название, которое налезает на цены, уменьшает текст листа, а не печатается поверх цен", () => {
    const ws = seedWorkspace();
    const doc = menus(ws)[1]; // «Не кофе» — самая широкая таблица
    const g = ws.groups.find((x) => x.id === doc.groupIds[0])!;
    expect(layoutMenu(ws, doc, fb)).toMatchObject({ fit: 1, warnings: [] });
    g.items[0].name = "Опаленный маршмеллоу";
    const scene = layoutMenu(ws, doc, fb);
    expect(scene.warnings.join(" ")).not.toMatch(/название наезжает/);
    expect(scene.fit!).toBeLessThan(1);
    expect(scene.fit!).toBeGreaterThanOrEqual(FIT_MIN);
  });
});

describe("«Было / Будет»", () => {
  it("отметка об отправке хранит копию листа, и она верстается так же", () => {
    const ws = seedWorkspace();
    const doc = menus(ws)[0];
    const now = layoutMenu(ws, doc, fb);
    doc.lastSent = sentMark(ws, doc, fingerprint(ws, doc), "2026-01-01T00:00:00Z", "s1");
    expect(doc.lastSent.snap).toBeTruthy();
    const was = layoutSent(doc, fb)!;
    expect(was.els).toEqual(now.els);
    expect(changedTexts(now, was).size).toBe(0);
    // чужой отпечаток — копию не пишем: она была бы не тем, что ушло в печать
    expect(sentMark(ws, doc, "другой", "2026-01-01T00:00:00Z", "s1").snap).toBeUndefined();
    // документ без копии (отправлен раньше)
    expect(layoutSent({ ...doc, lastSent: { hash: "x", at: "", sendId: "s0" } }, fb)).toBeNull();
  });

  it("подсвечивает только изменившееся, даже если такая же цена есть в другой строке", () => {
    const ws = seedWorkspace();
    const doc = menus(ws)[0];
    doc.lastSent = sentMark(ws, doc, fingerprint(ws, doc), "2026-01-01T00:00:00Z", "s1");
    const g = ws.groups[0];
    const same = g.items[g.items.length - 1].prices.find((p) => p != null)!; // цена, которая уже есть ниже
    g.items.splice(1, 0, { id: "new", name: "Какао", prices: [same, same, same], variations: [] });
    g.items[0].prices[0] = 999;
    const now = layoutMenu(ws, doc, fb);
    const was = layoutSent(doc, fb)!;
    const marked = [...changedTexts(now, was)].map((i) => {
      const e = now.els[i];
      return e.kind === "text" ? e.text : "";
    });
    expect(marked.sort()).toEqual(["999", "КАКАО", String(same), String(same), String(same)].sort());
    // и в обратную сторону: в «Было» подсвечено то, что уйдёт
    const gone = [...changedTexts(was, now)].map((i) => {
      const e = was.els[i];
      return e.kind === "text" ? e.text : "";
    });
    expect(gone.length).toBe(1);
    // ценник тоже
    const t = tag(ws);
    t.lastSent = sentMark(ws, t, fingerprint(ws, t), "2026-01-01T00:00:00Z", "s1");
    expect(layoutSent(t, fb)!.els).toEqual(layoutTag(ws, t, fb).els);
  });
});

describe("кафе: общее название и адрес", () => {
  it("старое «Кафе 6.7» в поле адреса становится пустым адресом, настоящий адрес остаётся", () => {
    const ws = seedWorkspace();
    delete ws.schema;
    ws.cafes = [
      { id: "a", address: "Кафе 6.7" },
      { id: "b", address: "ул. Мира, 5" },
    ];
    migrateWorkspace(ws);
    expect(ws.cafes.map((c) => c.address)).toEqual(["", "ул. Мира, 5"]);
    expect(ws.cafes.map((c) => cafeLabel(c))).toEqual(["Кафе 6.7", "ул. Мира, 5"]);
  });
});

describe("получатели по кафе", () => {
  it("получатель без списка кафе печатает для всех, со списком — только для своих", () => {
    expect(contactServes({ id: "a", name: "A", email: "a@x.ru" }, "c1")).toBe(true);
    expect(contactServes({ id: "a", name: "A", email: "a@x.ru", cafeIds: ["c2"] }, "c1")).toBe(false);
    expect(contactServes({ id: "a", name: "A", email: "a@x.ru", cafeIds: ["c2"] }, "c2")).toBe(true);
  });

  it("письма разным типографиям из одной отправки — один заказ, и журнал правок у них общий", () => {
    const ws = seedWorkspace();
    const [a, b] = menus(ws);
    ws.changeLog.push({ at: "2026-01-01T10:00:00Z", text: "Капучино 0.25: 190 → 200" });
    ws.sends.push({ id: "s1", at: "2026-01-02T10:00:00Z", to: "a@x.ru", docIds: [a.id], files: [], bytes: 0, changes: 1, batch: "b1" });
    ws.changeLog.push({ at: "2026-01-02T10:00:00Z", text: "Отправлено в типографию: 1 файл(ов) → a@x.ru" });
    a.lastSent = { hash: fingerprint(ws, a), at: "2026-01-02T10:00:00Z", sendId: "s1" };
    // второму получателю той же партии журнал приходит тот же, без строки про первое письмо
    expect(changesForBatch(ws, "b1").map((c) => c.text)).toEqual(["Капучино 0.25: 190 → 200"]);
    ws.sends.push({ id: "s2", at: "2026-01-02T10:00:05Z", to: "b@x.ru", docIds: [b.id], files: [], bytes: 0, changes: 1, batch: "b1" });
    b.lastSent = { hash: fingerprint(ws, b), at: "2026-01-02T10:00:05Z", sendId: "s2" };
    expect(printStatus(ws, a)).toBe("ordered");
    expect(printStatus(ws, b)).toBe("ordered");
    // следующая отправка — прошлый заказ считается напечатанным
    ws.sends.push({ id: "s3", at: "2026-02-01T10:00:00Z", to: "a@x.ru", docIds: [], files: [], bytes: 0, changes: 0, batch: "b2" });
    expect(printStatus(ws, a)).toBe("ok");
  });
});

describe("цены из базы: срочно или к дате", () => {
  const sendAll = (ws: Workspace, at: string) => {
    ws.sends.push({ id: "s1", at, to: "a@x.ru", docIds: ws.documents.map((d) => d.id), files: [], bytes: 0, changes: 0 });
    for (const d of ws.documents) d.lastSent = { hash: fingerprint(ws, d), at, sendId: "s1" };
  };

  it("цена без даты активации — срочно; с датой в будущем — к этой дате; ручная правка — без срока", () => {
    const ws = seedWorkspace();
    sendAll(ws, "2026-01-01T00:00:00Z");
    const [coffee, notCoffee] = menus(ws);
    const cap = ws.groups[0].items[0];
    expect(docDue(ws, coffee, "2026-01-10")).toBeNull(); // всё напечатано

    // ручная правка: документ ждёт печати, но срока нет
    cap.prices[0] = 191;
    expect(printStatus(ws, coffee)).toBe("pending");
    expect(docDue(ws, coffee, "2026-01-10")).toBeNull();

    // из базы с датой в будущем
    expect(applyPriceUpdates(ws, [{ itemId: cap.id, column: 1, price: 999, activeFrom: "2026-02-01" }], "2026-01-10T09:00:00Z")).toBe(1);
    expect(cap.prices[1]).toBe(999);
    expect(docDue(ws, coffee, "2026-01-10")).toEqual({ urgent: false, date: "2026-02-01" });
    expect(docDue(ws, notCoffee, "2026-01-10")).toBeNull(); // другого листа не касается
    // дата наступила — уже срочно
    expect(docDue(ws, coffee, "2026-02-01")).toEqual({ urgent: true });

    // из базы без даты — срочно, и это важнее любой даты
    applyPriceUpdates(ws, [{ itemId: ws.groups[0].items[1].id, column: 0, price: 555 }], "2026-01-10T10:00:00Z");
    expect(docDue(ws, coffee, "2026-01-10")).toEqual({ urgent: true });
    // та же цена второй раз — не изменение
    expect(applyPriceUpdates(ws, [{ itemId: ws.groups[0].items[1].id, column: 0, price: 555 }])).toBe(0);
  });

  it("ценник помечается по своей позиции, а после отправки срок снимается", () => {
    const ws = seedWorkspace();
    sendAll(ws, "2026-01-01T00:00:00Z");
    const t = tag(ws);
    applyPriceUpdates(ws, [{ itemId: t.ref!.itemId, column: t.ref!.column, price: 321 }], "2026-01-10T09:00:00Z");
    expect(resolveTag(ws, t).price).toBe(321);
    expect(docDue(ws, t, "2026-01-10")).toEqual({ urgent: true });
    expect(dueRank(docDue(ws, t, "2026-01-10"))).toBe("0");
    expect(dueRank({ urgent: false, date: "2026-02-01" }) < dueRank(null)).toBe(true);
    // отправили — срока больше нет
    t.lastSent = { hash: fingerprint(ws, t), at: "2026-01-11T00:00:00Z", sendId: "s2" };
    expect(docDue(ws, t, "2026-01-12")).toBeNull();
  });
});

describe("шаблоны", () => {
  it("шаблоны ценников — встроенные размеры плюс добавленные; свой размер не дублируется", () => {
    const ws = seedWorkspace();
    const base = tagTemplates(ws);
    expect(base.map((t) => `${t.size.w}×${t.size.h}`)).toEqual(["90×45", "70×35", "120×60", "58×40"]);
    ws.tagTemplates = [
      { id: "t1", size: { w: 100, h: 50 }, design: "classic" },
      { id: "t2", size: { w: 90, h: 45 }, design: "classic" }, // такой уже есть
    ];
    expect(tagTemplates(ws).length).toBe(base.length + 1);
    expect(sameTemplate({ size: { w: 90, h: 45 } }, { size: { w: 90, h: 45 }, design: "classic" })).toBe(true);
    // дизайн «основной» не меняет отпечаток уже отправленных ценников
    const t = tag(ws);
    const before = fingerprint(ws, t);
    t.design = "classic";
    expect(fingerprint(ws, t)).toBe(before);
  });

  it("меню из шаблона — своя копия таблиц; все шаблоны верстаются без предупреждений", () => {
    const ws = seedWorkspace();
    const groupsBefore = ws.groups.length;
    for (const t of menuTemplates()) {
      const p = templatePreview(ws, t);
      expect(layoutMenu(p.ws, p.doc, fb).warnings).toEqual([]);
    }
    const tpl = menuTemplates()[0];
    const id = createFromTemplate(ws, tpl, ws.cafes[0].id);
    const doc = ws.documents.find((d) => d.id === id) as MenuDoc;
    expect(doc.size).toEqual(tpl.size);
    expect(ws.groups.length).toBe(groupsBefore + tpl.groups.length);
    expect(doc.groupIds.some((g) => tpl.groups.some((x) => x.id === g))).toBe(false);
    // правка нового меню шаблон не трогает
    ws.groups.find((g) => g.id === doc.groupIds[0])!.items[0].name = "Другое";
    expect(tpl.groups[0].items[0].name).not.toBe("Другое");
  });

  it("новое меню из шаблона сразу считается по каталогу, а не по старым ценам seed", () => {
    const ws = seedWorkspace();
    const catalog = {
      products: [
        {
          id: "g:capp",
          name: "Капучино",
          category: "Кофе",
          addon: false,
          available: true,
          milk: [],
          sizes: [
            { key: "p:200", label: "200 мл", price: 180 },
            { key: "p:300", label: "300 мл", price: 210 },
            { key: "p:400", label: "400 мл", price: 300 },
          ],
        },
      ],
    };
    const tpl = menuTemplates()[0];
    const id = createFromTemplate(ws, tpl, ws.cafes[0].id, catalog);
    const doc = ws.documents.find((d) => d.id === id) as MenuDoc;
    const group = ws.groups.find((g) => g.id === doc.groupIds[0])!;
    expect(group.columns).toEqual(["0.20", "0.30", "0.40"]);
    const cappuccino = group.items.find((it) => it.name === "Капучино")!;
    expect(cappuccino.prices).toEqual([180, 210, 300]);
    expect(cappuccino.link).toMatchObject({ ref: "g:capp", sizes: ["p:200", "p:300", "p:400"] });
    // шаблон остаётся нетронутым со своими исходными ценами
    expect(tpl.groups[0].columns).toEqual(["0.25", "0.35", "0.40"]);
  });
});

describe("что изменилось с прошлой отправки", () => {
  const send = (ws: Workspace, d: MenuDoc | TagDoc) => (d.lastSent = sentMark(ws, d, fingerprint(ws, d), "2026-01-01T00:00:00Z", "s1"));

  it("меню: цены отдельно (было → стало), остальное — словами", () => {
    const ws = seedWorkspace();
    const doc = menus(ws)[0];
    expect(docChanges(ws, doc).state).toBe("new");
    send(ws, doc);
    expect(docChanges(ws, doc).state).toBe("same");

    const g = ws.groups[0];
    g.items[0].prices[0] = 200; // Капучино 0.25
    let c = docChanges(ws, doc);
    expect(c.state).toBe("changed");
    expect(c.prices).toEqual([{ what: "Капучино 0.25", from: 190, to: 200 }]);
    expect(priceChangesText(c)).toBe("Капучино 0.25: 190 → 200");
    expect(c.other).toEqual([]);

    // переставили строки и добавили позицию — цены тех же строк не считаются изменёнными
    g.items.reverse();
    g.items.push({ id: "n", name: "Какао", prices: [180, 210, 240], variations: [] });
    c = docChanges(ws, doc);
    expect(c.prices.length).toBe(1);
    expect(c.other).toContain("добавлено: Какао");
    expect(c.other).toContain("порядок позиций");
  });

  it("ценник: цена, размер и дата; без копии прошлой отправки — «изменён» без подробностей", () => {
    const ws = seedWorkspace();
    const t = tag(ws);
    send(ws, t);
    const item = ws.groups.flatMap((x) => x.items).find((i) => i.id === t.ref!.itemId)!;
    const old = item.prices[t.ref!.column];
    item.prices[t.ref!.column] = 185;
    t.size = { w: 70, h: 35 };
    t.date = "2026-03-01";
    const c = docChanges(ws, t);
    expect(c.prices).toEqual([{ what: "Цена", from: old, to: 185 }]);
    expect(c.other).toEqual(["размер 90×45 → 70×35", "дата"]);
    delete t.lastSent!.snap;
    expect(docChanges(ws, t).state).toBe("unknown");
  });
});

describe("шрифты: кэш свесов", () => {
  it("bearings из кэша совпадают с первым замером и масштабируются по кеглю", () => {
    const fb = nodeFontBook();
    const a = fb.bearings("Капучино", "Medium", 10);
    const b = fb.bearings("Капучино", "Medium", 10); // второй раз — из кэша
    const c = fb.bearings("Капучино", "Medium", 20);
    expect(b).toEqual(a);
    expect(c.lsb).toBeCloseTo(a.lsb * 2, 6);
    expect(c.rsb).toBeCloseTo(a.rsb * 2, 6);
    expect(fb.bearings("", "Medium", 10)).toEqual({ lsb: 0, rsb: 0 });
  });
});

describe("сезонные карточки", () => {
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nXsAAAAASUVORK5CYII=";
  const seasonal = () => {
    const ws = seedWorkspace();
    const doc = menus(ws)[0];
    const g: import("@/lib/model").Group = {
      id: "g-seasonal",
      title: "Сезон",
      style: "seasonalCards",
      columns: ["1 шт"],
      items: [{
        id: "i-seasonal",
        name: "Тыквенный латте",
        description: "Тыква, корица, эспрессо",
        badge: "Новинка",
        prices: [320],
        variations: [],
        photo: {
          assetId: "pm-test",
          previewUrl: png,
          printUrl: png,
          width: 1,
          height: 1,
          crop: { zoom: 1, x: 0.5, y: 0.5, rotation: 0, aspect: "4:5", background: "#fff" },
        },
      }],
    };
    ws.groups.push(g);
    doc.groupIds = [g.id];
    return { ws, doc };
  };

  it("кладёт фото в сцену и в SVG, фон остаётся белым", () => {
    const { ws, doc } = seasonal();
    const scene = layoutMenu(ws, doc, fb);
    const image = scene.els.find((e) => e.kind === "image");
    expect(image).toMatchObject({ kind: "image", background: "#fff" });
    const svg = sceneToSvg(scene);
    expect(svg).toContain("<image");
    expect(svg).toContain('fill="#fff"');
    expect(scene.warnings).toEqual([]);
  });

  it("без фото предупреждает, но не роняет лист", () => {
    const { ws, doc } = seasonal();
    delete ws.groups.find((g) => g.id === "g-seasonal")!.items[0]!.photo;
    expect(layoutMenu(ws, doc, fb).warnings.join(" ")).toMatch(/нет фото/);
  });

  it("PDF встраивает PNG-фото", async () => {
    const { ws, doc } = seasonal();
    const scene = layoutMenu(ws, doc, fb);
    const pdf = await sceneToPdf(scene, fb, { print: false, title: "Сезон" });
    expect(pdf.length).toBeGreaterThan(1000);
    expect(new TextDecoder().decode(pdf.slice(0, 5))).toBe("%PDF-");
  });
});

describe("сезонность в модели", () => {
  it("schema 3 сохраняет фото, описание и даты сезона", () => {
    const ws = seedWorkspace();
    ws.schema = 2;
    const g = ws.groups[0]!;
    g.season = { badge: "Сезон", startsAt: "2026-12-01", endsAt: "2027-02-28" };
    g.items[0]!.description = "Тыква и корица";
    g.items[0]!.photo = {
      assetId: "pm-1",
      previewUrl: "/uploads/a.webp",
      printUrl: "/uploads/a.png",
      width: 1200,
      height: 1500,
      crop: { zoom: 1, x: 0.5, y: 0.5, rotation: 0, aspect: "4:5", background: "#fff" },
    };
    const out = migrateWorkspace(ws);
    expect(out.schema).toBe(3);
    expect(out.groups[0]!.season).toEqual({ badge: "Сезон", startsAt: "2026-12-01", endsAt: "2027-02-28" });
    expect(out.groups[0]!.items[0]!.photo?.assetId).toBe("pm-1");
    expect(out.groups[0]!.items[0]!.description).toBe("Тыква и корица");
  });

  it("смена фото меняет fingerprint, возврат — восстанавливает", () => {
    const ws = seedWorkspace();
    const doc = menus(ws)[0];
    const item = ws.groups.find((x) => doc.groupIds.includes(x.id))!.items[0]!;
    const before = fingerprint(ws, doc);
    item.photo = {
      assetId: "pm-2",
      previewUrl: "/uploads/b.webp",
      printUrl: "/uploads/b.png",
      width: 1200,
      height: 1500,
      crop: { zoom: 1.2, x: 0.4, y: 0.5, rotation: 3, aspect: "4:5", background: "#fff" },
    };
    const withPhoto = fingerprint(ws, doc);
    expect(withPhoto).not.toBe(before);
    delete item.photo;
    expect(fingerprint(ws, doc)).toBe(before);
  });
});

describe("ручное размещение фото на листе", () => {
  it("сдвигает и масштабирует картинку, сохраняя привязку к позиции и меняя fingerprint", () => {
    const ws = seedWorkspace();
    const doc = menus(ws)[0];
    const group: Group = {
      id: "g-season", title: "Сезон", style: "seasonalCards", columns: ["1 шт"],
      items: [{
        id: "i-season", name: "Тыквенный латте", prices: [320], variations: [],
        photo: {
          assetId: "asset-1", previewUrl: "data:image/png;base64,AA==", printUrl: "data:image/png;base64,AA==",
          width: 1200, height: 1500,
          crop: { zoom: 1, x: 0.5, y: 0.5, rotation: 0, aspect: "4:5" as const, fit: "contain" as const, background: "#fff" as const },
        },
      }],
    };
    ws.groups.push(group);
    doc.groupIds.push(group.id);
    const baseHash = fingerprint(ws, doc);
    const base = layoutMenu(ws, doc, fb).els.find((e) => e.kind === "image" && e.itemId === "i-season")!;
    expect(base.kind).toBe("image");
    group.items[0]!.photo!.placement = { dx: 8, dy: -4, scale: 1.25 };
    const moved = layoutMenu(ws, doc, fb).els.find((e) => e.kind === "image" && e.itemId === "i-season")!;
    expect(moved.kind).toBe("image");
    if (moved.kind !== "image" || base.kind !== "image") throw new Error("not image");
    expect(moved.x).toBeCloseTo(base.x + 8, 5);
    expect(moved.y).toBeCloseTo(base.y - 4, 5);
    expect(moved.w).toBeCloseTo(base.w * 1.25, 5);
    expect(fingerprint(ws, doc)).not.toBe(baseHash);
  });
});
