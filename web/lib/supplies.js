/**
 * Фурнитура: что купить, кому из цехов и по какому договору.
 *
 * Позиция либо рассчитана по заказу (норма модели × штуки), либо дозаказана
 * цехом. Запаса без договора не бывает. Путь: нужно → куплено → передано.
 */
import { accessoryRows, modelOf, orderQty } from "./models.js";

export const STATUS = { need: "нужно", bought: "куплено", given: "передано" };
export const BUYERS = ["Каныкей", "Айзада"];

const str = (v) => (v === null || v === undefined ? "" : String(v).trim());
export function num(v) {
  if (v === null || v === undefined || str(v) === "") return null;
  const n = Number(str(v).replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
}
const round = (v) => Math.round(v * 100) / 100;

export function normalizeSupply(s) {
  return {
    id: str(s?.id), order: str(s?.order), workshop: str(s?.workshop),
    name: str(s?.name), size: str(s?.size), color: str(s?.color),
    qty: num(s?.qty), unit: str(s?.unit) || "шт",
    source: s?.source === "request" ? "request" : "calc",
    accessory: str(s?.accessory),          // ключ позиции в модели, если рассчитано
    today: Boolean(s?.today), due: str(s?.due),
    status: STATUS[s?.status] ? s.status : "need",
    buyer: str(s?.buyer), bought_at: str(s?.bought_at), given_at: str(s?.given_at),
    photo: str(s?.photo), note: str(s?.note), price: num(s?.price),
  };
}
export const normalizeSupplies = (raw) =>
  (Array.isArray(raw) ? raw : []).map(normalizeSupply).filter((s) => s.id && s.name);

/** Что купить: одинаковое складывается, но видно, сколько кому. */
export function shoppingList(supplies) {
  const groups = new Map();
  for (const s of supplies) {
    const key = [s.name, s.size, s.color, s.unit].map((v) => v.toLowerCase()).join("\u0000");
    if (!groups.has(key)) groups.set(key, { key, name: s.name, size: s.size, color: s.color, unit: s.unit, photo: "", total: 0, items: [] });
    const g = groups.get(key);
    g.photo ||= s.photo;
    g.total = round(g.total + (s.qty || 0));
    g.items.push(s);
  }
  return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name, "ru") || a.size.localeCompare(b.size, "ru"));
}

/**
 * Покупки по дням, новые сверху. Цена необязательна, поэтому рядом с суммой
 * видно, сколько позиций без цены: иначе неполная сумма выглядит полной.
 */
export function spentByDay(supplies) {
  const days = groupBy(supplies.filter((s) => s.status !== "need" && s.bought_at), (s) => s.bought_at);
  return [...days].sort((a, b) => b[0].localeCompare(a[0])).map(([date, items]) => ({
    date, count: items.length, unpriced: items.filter((s) => s.price === null).length,
    total: round(items.reduce((n, s) => n + (s.price ?? 0), 0)),
  }));
}

/** Собрать по полю: цех, модель — с сохранением порядка появления. */
export function groupBy(list, keyOf) {
  const out = new Map();
  for (const x of list) {
    const k = keyOf(x);
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(x);
  }
  return out;
}

/** Позиции по норме модели, которых у этого заказа ещё нет. */
export function calcFor(order, models, supplies, workshop, newId) {
  const model = modelOf(models, order);
  if (!model) return [];
  const have = new Set(supplies.filter((s) => s.order === order.key && s.source === "calc").map((s) => s.accessory));
  return accessoryRows(model, orderQty(order)).filter((a) => a.total && !have.has(a.id)).map((a) => normalizeSupply({
    id: newId(), order: order.key, workshop, name: a.name, size: a.size, qty: a.total, unit: a.unit,
    source: "calc", accessory: a.id, photo: a.photo,
  }));
}

/**
 * Сколько примерно могло остаться у цеха от прошлых заказов этой модели:
 * передано минус норма × отгружено. Это подсказка «спросите», а не склад:
 * брак и потери здесь не видны. Неотгруженные заказы не считаются.
 */
export function leftover(item, order, orders, models, supplies) {
  const model = modelOf(models, order);
  const acc = model?.accessories.find((a) => a.id === item.accessory);
  if (!acc?.per_item) return 0;
  let left = 0;
  for (const o of orders) {
    if (o.key === order.key || modelOf(models, o)?.id !== model.id) continue;
    const shipped = o.get("shipped_qty");
    if (!Number.isFinite(shipped)) continue;
    const given = supplies.filter((s) => s.order === o.key && s.workshop === item.workshop && s.status === "given"
      && s.name === acc.name && s.size === acc.size).reduce((n, s) => n + (s.qty || 0), 0);
    if (given) left += given - acc.per_item * shipped;
  }
  return Math.max(0, round(left));
}
