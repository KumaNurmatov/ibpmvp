/** Запросы на закуп: проверки на путаницу, статусы, сводка «что купить». */
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import { loginEmail, setMe, can, mayEdit, SECTIONS, signInEmail } from "../lib/auth.js";
import { KY, WORDS } from "../lib/ceh-words.js";
import { COMMON, buyList, byColor, duplicate, num, overNorm, packingText, readBags, readGrid, sizesOf, statusOf, strangeColor } from "../lib/requests.js";

const q = (x = {}) => ({ id: "a", kind: "supply", workshop: "Майрам", order_id: "1147", name: "Молния", size: "60 см", color: "черный", qty: 400, unit: "шт", status: "new", ...x });

describe("запросы на закуп", () => {
  it("размеры раскладываются через два, перечисление — как есть", () => {
    assert.deepEqual(sizesOf("38–44"), ["38", "40", "42", "44"]);
    assert.deepEqual(sizesOf("40-42"), ["40", "42"]);
    assert.deepEqual(sizesOf("S, M"), ["S", "M"]);
    assert.deepEqual(sizesOf(""), []);
    assert.equal(num("1 200,5"), 1200.5);
  });

  it("сетка: пустое и нули выпадают, не целое — ошибка", () => {
    const g = readGrid({ черный: { 38: "24", 40: "", 42: "0" }, белый: { 38: "3" } });
    assert.deepEqual(g.items, [{ color: "черный", size: "38", qty: 24 }, { color: "белый", size: "38", qty: 3 }]);
    assert.equal(g.total, 27);
    assert.deepEqual(readGrid({ черный: { 38: "2,5", 40: "-1" } }).bad, ["черный 38", "черный 40"]);
    assert.deepEqual(byColor(g.items).map((c) => [c.color, c.qty]), [["черный", 24], ["белый", 3]]);
  });

  it("мешки: сумма без копеечных ошибок, незаполненные видны", () => {
    assert.equal(readBags(["41,15", "34.75", "0.1"]).total, 76);
    assert.deepEqual(readBags(["41", "", "0", "абв"]).empty, [2, 3, 4]);
    assert.equal(packingText({ items: [{ color: "черный", size: "38", qty: 24 }], qty: 24, bags: [41.15], weight: 41.15 }, "1126/1-1"),
      "1126/1-1\n\nчерный\n38-24\nИтого 24\n\nВсего 24 шт\nМешков 1\nВес 41.15 кг");
  });

  it("дубль — тот же цех, договор и вещь; закрытое и отменённое не мешает", () => {
    assert.equal(duplicate(q({ id: "b", name: " молния ", color: "Чёрный" }), [q()])?.id, "a");
    assert.equal(duplicate(q({ id: "b", size: "20 см" }), [q()]), null);
    assert.equal(duplicate(q({ id: "b", workshop: "Нурлан" }), [q()]), null);
    assert.equal(duplicate(q({ id: "b" }), [q({ status: "cancelled" }), q({ id: "c", status: "given" })]), null);
    assert.equal(duplicate(q(), [q()]), null, "сама себе не дубль");
  });

  it("больше расчёта — только когда есть норма и та же единица", () => {
    const order = { ordered_qty: 400, colors: [{ name: "черный", qty: 100 }], rate: 1.5, accessories: [{ name: "Молния", size: "60 см", per_item: 1, unit: "шт" }] };
    assert.equal(overNorm(q({ qty: 400 }), order).norm, 100, "по цвету");
    assert.equal(overNorm(q({ color: "", qty: 440 }), order), null, "запас 15% — обычно");
    assert.equal(overNorm(q({ color: "", qty: 800 }), order).ratio, 2);
    assert.equal(overNorm(q({ unit: "пакет", qty: 9999 }), order), null);
    assert.equal(overNorm(q({ kind: "fabric", name: "Фукра", color: "", unit: "м", qty: 900 }), order).norm, 600);
    assert.equal(overNorm(q({ kind: "fabric", color: "", unit: "кг", qty: 9000 }), order), null);
    assert.equal(overNorm(q(), null), null);
  });

  it("чужой цвет виден, если в договоре есть перечень", () => {
    assert.equal(strangeColor(q({ color: "Чёрный" }), { colors: [{ name: "черный" }] }), false);
    assert.equal(strangeColor(q({ color: "розовый" }), { colors: [{ name: "черный" }] }), true);
    assert.equal(strangeColor(q({ color: "розовый" }), { colors: [] }), false);
  });

  it("принятую фурнитуру ведёт раздел «Фурнитура»", () => {
    assert.equal(statusOf(q({ status: "accepted" }), [{ id: "a", status: "bought" }]), "bought");
    assert.equal(statusOf(q({ status: "accepted" }), [{ id: "a", status: "need" }]), "accepted");
    assert.equal(statusOf(q({ kind: "fabric", status: "accepted" }), [{ id: "a", status: "given" }]), "accepted");
  });

  it("что купить: одинаковое складывается, купленное уходит", () => {
    const g = buyList([q({ status: "accepted" }), q({ id: "b", workshop: "Нурлан", qty: 60.5, status: "accepted" }), q({ id: "c", status: "accepted", qty: 7 }), q({ id: "d" })],
      [{ id: "c", status: "bought" }]);
    assert.equal(g.length, 1);
    assert.equal(g[0].total, 460.5);
    assert.deepEqual(g[0].items.map((x) => x.workshop), ["Майрам", "Нурлан"]);
  });

  it("два языка: у каждого слова есть перевод, кнопки переведены", () => {
    assert.deepEqual(Object.keys(WORDS.ky).sort(), Object.keys(WORDS.ru).sort());
    for (const v of COMMON.flat()) assert.ok(KY[v], `нет перевода: ${v}`);
  });

  it("вход цеха уходит на сервер со служебным адресом, а не голым логином", async () => {
    const real = globalThis.fetch, sent = [];
    globalThis.fetch = async (url, init) => { sent.push(JSON.parse(init.body)); return new Response(JSON.stringify({ access_token: "t", refresh_token: "r", expires_in: 1 })); };
    try { await signInEmail("Mairam", "p"); await signInEmail("a@b.kg", "p"); } finally { globalThis.fetch = real; }
    assert.deepEqual(sent.map((x) => x.email), ["mairam@ceh.invalid", "a@b.kg"]);
  });

  it("логин цеха — без почты; прав по разделам у него нет", () => {
    assert.equal(loginEmail(" Mairam "), "mairam@ceh.invalid");
    assert.equal(loginEmail("a@b.kg"), "a@b.kg");
    setMe({ signed: true, member: true, workshop: "Майрам" });
    assert.ok(SECTIONS.every(([s]) => !can(s)));
    assert.equal(mayEdit("order", "main"), false);
    assert.equal(mayEdit("supply", "main"), false);
    setMe({});
  });
});
