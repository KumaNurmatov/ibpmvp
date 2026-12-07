/**
 * База моделей: ткань и фурнитура модели, привязка заказов, заказ фурнитуры.
 *
 * Главное, что проверяется, — модели переживают загрузку и сохранение:
 * страница пропускает данные через normalize, и всё, чего он не знает,
 * при первой же правке заказа на сайте стёрлось бы.
 */
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { orderFromRecord } from "../lib/ledger.js";
import { accessoriesPdf, accessoryRows, fabricText, findModels, hasAccessories, modelOf, modelQty, newId, normalizeModel,
  normalizeModels, normalizeSuppliers, orderQty, ordersOf, supplierName } from "../lib/models.js";
import { fabricRows } from "../lib/fabric.js";
import { join, split } from "../lib/records.js";
import { prepare } from "../lib/store.js";

const metrics = JSON.parse(readFileSync(new URL("../assets/blank/metrics.json", import.meta.url)));
const fonts = Object.fromEntries(Object.entries(metrics).map(([style, info]) =>
  [style, { ...info, bytes: readFileSync(new URL(`../assets/blank/${info.file}`, import.meta.url)) }]));

const bomber = normalizeModel({
  id: "m4", name: "БОМБЕР_ЛИНИНГ",
  fabric: { name: "Лининг", composition: "полиэстер 62%, хлопок 36%, эластан 2%", supplier: "s1" },
  rate: "1,9",
  accessories: [
    { id: "f1", name: "Молния разъёмная", size: "60 см", per_item: 1, unit: "шт", supplier: "s1" },
    { id: "f2", name: "Резинка", size: "40 мм", per_item: 1.2, unit: "м" },
    { name: "" },
  ],
});

describe("модели", () => {
  it("пустые позиции фурнитуры отбрасываются, числа читаются и через запятую", () => {
    assert.equal(bomber.rate, 1.9);
    assert.equal(bomber.accessories.length, 2);
    assert.equal(bomber.accessories[1].per_item, 1.2);
    assert.equal(hasAccessories(bomber), true);
    assert.equal(hasAccessories(normalizeModel({ name: "X" })), false);
  });

  it("модели и поставщики без названия не сохраняются", () => {
    assert.equal(normalizeModels([{ name: "" }, { name: "ФОБУС" }]).length, 1);
    assert.equal(normalizeSuppliers([{ name: " " }, { name: "Рынок Дордой", phone: "+996" }]).length, 1);
  });

  it("материал — ткань и состав одной строкой", () => {
    assert.equal(fabricText(bomber), "Лининг: полиэстер 62%, хлопок 36%, эластан 2%");
    assert.equal(fabricText(null), "");
  });

  it("новый ключ не занимает существующий", () => {
    assert.equal(newId("m", ["m1", "m2", "m4"]), "m3");
    assert.equal(newId("s", []), "s1");
  });

  it("заказ находит свою модель, модель — свои договоры", () => {
    const orders = [{ id: "1127", model: "m4" }, { id: "1150", model: "m4" }, { id: "1084", model: "m1" }]
      .map(orderFromRecord);
    assert.equal(modelOf([bomber], orders[0]).name, "БОМБЕР_ЛИНИНГ");
    assert.equal(modelOf([bomber], orders[2]), null);
    assert.deepEqual(ordersOf(orders, bomber).map((o) => o.key), ["1127", "1150"]);
  });

  it("на папке — штуки всех договоров модели, включая заказ без общего количества", () => {
    const orders = [{ id: "1127", model: "m4", ordered_qty: 1200 }, { id: "1084", model: "m1", ordered_qty: 5 },
      { id: "1199", model: "m4", colors: [{ name: "графит", hex: "", qty: 200 }] }].map(orderFromRecord);
    assert.equal(modelQty(orders, bomber), 1400);
    assert.equal(modelQty([], bomber), 0);
  });

  it("поиск по папкам: название без подчёркивания, состав, номер договора, ткань", () => {
    const fukra = normalizeModel({ id: "m1", name: "ФУКРА_ПОЛНЫЙЗАМОК", fabric: { name: "Фукра", composition: "хлопок 35%" } });
    const orders = [{ id: "1127", contract_no: "1127/1-1", model: "m4" }].map(orderFromRecord);
    const names = (f) => findModels([fukra, bomber], orders, f).map((m) => m.id);
    assert.deepEqual(names({}), ["m1", "m4"]);
    assert.deepEqual(names({ query: "фукра полный" }), ["m1"]);
    assert.deepEqual(names({ query: "1127" }), ["m4"]);
    assert.deepEqual(names({ query: "эластан" }), ["m4"]);
    assert.deepEqual(names({ fabric: "Лининг" }), ["m4"]);
    assert.deepEqual(names({ query: "фукра", fabric: "Лининг" }), []);
  });

  it("фурнитура на заказ — норма × штуки", () => {
    const order = orderFromRecord({ id: "1199", ordered_qty: 800, model: "m4" });
    assert.equal(orderQty(order), 800);
    const rows = accessoryRows(bomber, orderQty(order));
    assert.equal(rows[0].total, 800);
    assert.equal(rows[1].total, 960);
    assert.equal(supplierName([{ id: "s1", name: "Дордой" }], rows[0].supplier), "Дордой");
  });

  it("в закупке ткани материал берётся из модели, если в заказе пусто", () => {
    const order = orderFromRecord({ id: "1199", colors: [{ name: "графит", hex: "", qty: 200 }] });
    assert.equal(fabricRows(order, fabricText(bomber))[0].material, fabricText(bomber));
  });

  it("PDF заказа фурнитуры собирается", () => {
    const order = orderFromRecord({ id: "1199", contract_no: "1199/1-1", ordered_qty: 800 });
    const text = new TextDecoder("latin1").decode(accessoriesPdf(order, bomber, [], fonts));
    assert.match(text, /^%PDF-1\.4/);
  });

  it("модели, поставщики и модель заказа переживают загрузку и сохранение", () => {
    const data = prepare({ orders: [{ id: "1127", model: "m4" }], models: [bomber],
      suppliers: [{ id: "s1", name: "Дордой", container: "А-12" }] });
    const back = prepare(join(split(data)));
    assert.equal(back.orders[0].model, "m4");
    assert.equal(back.models[0].accessories.length, 2);
    assert.equal(back.suppliers[0].container, "А-12");
  });

  it("размеры и состав заказа переживают загрузку и сохранение", () => {
    const data = prepare({ orders: [{ id: "1313", sizes: "42–60", material: "лён 100%" }] });
    const back = prepare(join(split(data)));
    assert.equal(back.orders[0].sizes, "42–60");
    assert.equal(back.orders[0].material, "лён 100%");
    assert.equal(orderFromRecord(back.orders[0]).get("sizes"), "42–60");
  });

  it("размеры заказа собираются из размеров цветов", async () => {
    const { orderSizes } = await import("../lib/colors.js");
    assert.equal(orderSizes([{ name: "белый", sizes: "38–60" }, { name: "черный", sizes: "38–60" }]), "38–60");
    assert.equal(orderSizes([{ name: "белый", sizes: "46–56, 62" }, { name: "черный", sizes: "42–62" }]), "42–62");
    assert.equal(orderSizes([{ name: "белый" }], "40–52"), "40–52");
  });
});
