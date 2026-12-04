/** Фурнитура: расчёт по заказу, общий список покупок, подсказка об остатке. */
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import { orderFromRecord } from "../lib/ledger.js";
import { normalizeModel } from "../lib/models.js";
import { calcFor, groupBy, leftover, normalizeSupplies, num, shoppingList, spentByDay } from "../lib/supplies.js";

const models = [normalizeModel({ id: "m4", name: "БОМБЕР", accessories: [
  { id: "f1", name: "Молния", size: "60 см", per_item: 1 }, { id: "f2", name: "Резинка", per_item: 1.2, unit: "м" },
  { id: "f3", name: "Бирка" }] })];
const order = (id, extra = {}) => orderFromRecord({ id, model: "m4", ordered_qty: 100, ...extra });
let n = 0;
const id = () => `n${++n}`;

describe("фурнитура", () => {
  it("по заказу считается норма × штуки; без нормы позиция не придумывается", () => {
    const list = calcFor(order("1199"), models, [], "Майрам", id);
    assert.deepEqual(list.map((s) => [s.name, s.qty, s.unit, s.workshop, s.status]),
      [["Молния", 100, "шт", "Майрам", "need"], ["Резинка", 120, "м", "Майрам", "need"]]);
    assert.deepEqual(calcFor(order("1199"), models, list, "Майрам", id), [], "второй раз не добавляется");
    assert.deepEqual(calcFor(orderFromRecord({ id: "1" }), models, [], "Майрам", id), []);
  });

  it("одинаковое складывается, разный размер — нет, видно кому сколько", () => {
    const list = normalizeSupplies([
      { id: "a", name: "Молния", size: "60 см", qty: 100, workshop: "Майрам" },
      { id: "b", name: "молния", size: "60 см", qty: "50,5", workshop: "Нурлан" },
      { id: "c", name: "Молния", size: "20 см", qty: 7, workshop: "Майрам" }]);
    const groups = shoppingList(list);
    assert.deepEqual(groups.map((g) => [g.size, g.total, g.items.length]), [["20 см", 7, 1], ["60 см", 150.5, 2]]);
    assert.deepEqual([...groupBy(list, (s) => s.workshop).keys()], ["Майрам", "Нурлан"]);
  });

  it("остаток — передано минус норма на отгруженное; не отгруженное не считается", () => {
    const old = order("1127", { shipment: { qty: 90 } }), waiting = order("1150"), now = order("1199");
    const given = normalizeSupplies([
      { id: "a", order: "1127", name: "Молния", size: "60 см", qty: 100, workshop: "Майрам", status: "given" },
      { id: "b", order: "1150", name: "Молния", size: "60 см", qty: 100, workshop: "Майрам", status: "given" }]);
    const [zip] = calcFor(now, models, given, "Майрам", id);
    assert.equal(leftover(zip, now, [old, waiting, now], models, given), 10);
    const [other] = calcFor(now, models, given, "Нурлан", id);
    assert.equal(leftover(other, now, [old, waiting, now], models, given), 0, "у другого цеха остатка нет");
  });

  it("сумма за день: только купленное, переданное остаётся, позиции без цены видны", () => {
    const list = normalizeSupplies([
      { id: "a", name: "Молния", status: "bought", bought_at: "2026-12-02", price: "1 200,5" },
      { id: "b", name: "Бирка", status: "given", bought_at: "2026-12-02", given_at: "2026-12-03", price: 300 },
      { id: "c", name: "Резинка", status: "bought", bought_at: "2026-12-02" },
      { id: "d", name: "Нитки", status: "bought", bought_at: "2026-12-03", price: 50 },
      { id: "e", name: "Кнопки", status: "need", price: 999 }]);
    assert.deepEqual(spentByDay(list), [
      { date: "2026-12-03", count: 1, unpriced: 0, total: 50 },
      { date: "2026-12-02", count: 3, unpriced: 1, total: 1500.5 }]);
    assert.deepEqual(spentByDay([]), []);
  });

  it("числа с запятой и пробелами", () => {
    assert.equal(num("1 200,5"), 1200.5);
    assert.equal(num(""), null);
    assert.equal(num("абв"), null);
  });
});
