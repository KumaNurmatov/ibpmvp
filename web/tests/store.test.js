/**
 * Хранилище: разложить данные на записи, собрать обратно, найти изменённое.
 *
 * Главное, что проверяется: ничего не теряется по дороге, а человек без прав
 * на часть данных не может её случайно стереть — страница видит её пустой.
 */
import { strict as assert } from "node:assert";
import { afterEach, describe, it } from "node:test";

import { mayEdit, setMe } from "../lib/auth.js";
import { canon, diff, join, split } from "../lib/records.js";
import { blankOrder, prepare, safeFile, sameData } from "../lib/store.js";

const sample = () => prepare({
  contractor: "Айзада", workshops: [{ name: "Майрам", color: "#111", address: "Дордой 1", phone: "+996" }],
  orders: [
    { id: "1127", contract_no: "1127/1-1", item: "Костюм", unit_price: 1100, note: "итого 1 320 000", model: "m1",
      shipment: { date: "2026-11-20", qty: 10, driver: "Баяман", driver_phone: "+996 1" },
      payments: [{ kind: "предоплата", date: "2026-10-16", amount: 462000 }], links: [{ title: "договор", url: "https://d/1" }] },
    { id: "1150", item: "Костюм" }],
  shipments: [{ id: "2026-11-20", date: "2026-11-20", orders: ["1127"], act_no: "17", payments: [{ amount: 5 }] }],
  models: [{ id: "m1", name: "ФОБУС", fabric: { name: "Фобус", price_per_m: 300 } }],
  suppliers: [{ id: "s1", name: "Дордой" }],
  supplies: [{ id: "x", order: "1127", name: "Молния", qty: 5, price: 900 }],
  carriage: [{ date: "2026-11-11", amount: 5, doc_number: "1" }, { date: "2026-11-11", amount: 5, doc_number: "1" }],
});
const stored = (data) => split(data).map((r) => ({ ...r, version: 1 }));
afterEach(() => setMe({}));

describe("записи базы", () => {
  it("туда и обратно — без потерь, даже для двух одинаковых оплат", () => {
    const data = sample();
    const back = prepare(join(split(data)));
    assert.equal(canon(back), canon(data));
    assert.equal(back.carriage.length, 2);
    assert.deepEqual(sameData(data, back), []);
  });

  it("отметка СВХ доходит до страницы и не стирается при сохранении", () => {
    const data = prepare({ orders: [{ id: "1", svh: true }, { id: "2" }] });
    assert.equal(data.orders[0].svh, true);
    assert.equal("svh" in data.orders[1], false);
    assert.deepEqual(diff(stored(data), split(prepare(data))), []);
  });

  it("деньги, документы, водитель и адреса — в отдельных частях", () => {
    const rows = split(sample());
    const main = JSON.stringify(rows.filter((r) => r.part === "main"));
    for (const secret of ["1100", "1 320 000", "462000", "https://d/1", "Баяман", "Дордой 1", "300", "900"]) {
      assert.ok(!main.includes(secret), `${secret} попало в общую часть`);
    }
  });

  it("порядок полей ничего не значит, изменение — значит", () => {
    const known = stored(sample()).map((r) => ({ ...r, doc: Object.fromEntries(Object.entries(r.doc).reverse()) }));
    assert.deepEqual(diff(known, split(sample())), []);
    const next = sample();
    next.orders[0].unit_price = 1200;
    const changes = diff(known, split(next));
    assert.equal(changes.length, 1);
    assert.deepEqual([changes[0].kind, changes[0].id, changes[0].part, changes[0].version], ["order", "1127", "money", 1]);
  });

  it("новый заказ встаёт в конец, удалённый удаляется целиком", () => {
    const known = stored(sample());
    const next = sample();
    next.orders = [next.orders[0], prepare({ orders: [{ id: "1199" }] }).orders[0]];
    const changes = diff(known, split(next));
    const added = changes.filter((c) => c.version === null);
    assert.equal(added.length, 4);
    assert.ok(added.every((c) => c.id === "1199" && c.pos === 2));
    assert.deepEqual(changes.filter((c) => c.doc === null).map((c) => c.id), ["1150", "1150", "1150", "1150"]);
  });

  it("одинаковый номер дважды — ошибка, а не тихая потеря", () => {
    const next = sample();
    next.orders.push(next.orders[0]);
    assert.throws(() => diff([], split(next)), /повторяется/);
  });
});

describe("права", () => {
  it("правка без денег не стирает цены и платежи, которых страница не видела", () => {
    setMe({ member: true, grants: { orders: "edit" } });
    const known = stored(sample()).filter((r) => r.part !== "money");
    const page = prepare(join(known));
    page.orders[0].item = "Бомбер";
    const changes = diff(known, split(page), mayEdit);
    assert.deepEqual(changes.map((c) => [c.kind, c.part]), [["order", "main"]]);
  });

  it("человек по фурнитуре пишет только фурнитуру, поставщиков и адреса", () => {
    setMe({ member: true, grants: { supplies: "edit" } });
    const may = split(sample()).filter((r) => mayEdit(r.kind, r.part)).map((r) => `${r.kind}.${r.part}`);
    assert.deepEqual([...new Set(may)].sort(), ["supplier.main", "supply.main", "workshop.contacts"]);
  });

  it("просмотр и выключенный доступ не пишут ничего", () => {
    setMe({ member: true, money: true, grants: { orders: "view", supplies: "view" } });
    assert.ok(split(sample()).every((r) => !mayEdit(r.kind, r.part)));
    setMe({ member: false, admin: true });
    assert.ok(split(sample()).every((r) => !mayEdit(r.kind, r.part)));
  });
});

describe("имя файла фото", () => {
  it("только латиница и цифры", () => {
    assert.equal(safeFile("order-Аи 13.04.26/4-1"), "order-13.04.26-4-1");
    assert.equal(safeFile("ФОБУС"), "photo");
  });
});

describe("пустая карточка", () => {
  it("приходит с готовыми разделами, а не голым объектом", () => {
    const blank = blankOrder();
    assert.deepEqual(blank.payments, []);
    assert.deepEqual(blank.links, []);
    assert.deepEqual(blank.workshops, []);
    assert.equal(blank.acceptance.accepted_qty, null);
    assert.equal(blank.terms.prepay_percent, 50);
    // Срок не подставляется: иначе сайт заявит просрочку по выдуманному условию.
    assert.equal(blank.terms.lead_time_days, null);
  });
});
