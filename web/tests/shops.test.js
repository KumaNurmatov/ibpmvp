/** Профиль цеха: шаги, загруженность и сохранение отметок. */
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import { join, split } from "../lib/records.js";
import { ageDays, loadOf, normalizeWork, shopPieces, stepOf } from "../lib/shops.js";
import { prepare } from "../lib/store.js";

const today = new Date("2026-12-03T00:00:00Z");
const rec = (x) => prepare({ orders: [x] }).orders[0];

describe("цеха", () => {
  it("шаг — отмеченный, отправленное видно по отгрузке, остальное «не отмечено»", () => {
    const r = rec({ id: "1", workshops: ["Майрам", "Нурлан"], work: { "Майрам": { stage: "sew" } } });
    assert.equal(stepOf(r, "Майрам"), "sew");
    assert.equal(stepOf(r, "Нурлан"), "none");
    assert.equal(stepOf({ ...r, shipment: { date: "2026-11-20" } }, "Майрам"), "sent");
  });

  it("мусор и пустые отметки не хранятся", () => {
    assert.deepEqual(normalizeWork({ A: { stage: "x", ready: "-1" }, B: { stage: "sent" }, C: { ready: "5" } }), { C: { stage: "none", ready: 5, note: "" } });
    assert.deepEqual(normalizeWork(null), {});
    assert.deepEqual(normalizeWork([1]), {});
  });

  it("загрузка: общий договор отдельно, остановленный не считается", () => {
    const list = [rec({ id: "1", workshops: ["М"], ordered_qty: 100, work: { "М": { stage: "sew", ready: 30 } } }),
      rec({ id: "2", workshops: ["М", "Н"], ordered_qty: 50 }), rec({ id: "3", workshops: ["М"], ordered_qty: 9, status: "отменён" }),
      rec({ id: "4", workshops: ["М"], ordered_qty: 70, shipment: { date: "2026-11-20", qty: 60 } }),
      rec({ id: "5", workshops: ["М"], ordered_qty: 70, shipment: { date: "2026-07-01", qty: 60 } }), rec({ id: "6", workshops: ["М"] })];
    const l = loadOf(list, "М", today);
    assert.deepEqual([l.open, l.pieces, l.left, l.shared, l.sharedPieces, l.unknown, l.unmarked, l.sent], [3, 100, 70, 1, 50, 1, 2, 60]);
  });

  it("сшито больше заказанного — остаток ноль, а не минус", () => {
    assert.equal(loadOf([rec({ id: "1", workshops: ["М"], ordered_qty: 100, work: { "М": { ready: 130 } } })], "М", today).left, 0);
  });

  it("заказ делят по цветам: цеху — его цвета", () => {
    const r = rec({ id: "1", workshops: ["М", "Н"], ordered_qty: 500, colors: [{ name: "черный", qty: 200, shops: ["М"] }, { name: "белый", qty: 300, shops: ["Н", "Н"] }] });
    assert.deepEqual([shopPieces(r, "М"), shopPieces(r, "Н")], [200, 300]);
    assert.deepEqual(r.colors[1].shops, ["Н"]);
    const l = loadOf([r], "М", today);
    assert.deepEqual([l.pieces, l.shared], [200, 0]);
  });

  it("отметки переживают загрузку и сохранение; старые заказы не меняются", () => {
    const data = prepare({ orders: [{ id: "1", workshops: ["М"], work: { "М": { stage: "cut", note: "нет ниток" } } }, { id: "2" }] });
    const back = prepare(join(split(data)));
    assert.equal(back.orders[0].work["М"].note, "нет ниток");
    assert.equal("work" in back.orders[1], false);
    assert.equal(ageDays({ order_date: "2026-11-30" }, today), 3);
    assert.equal(ageDays({}, today), null);
  });
});
