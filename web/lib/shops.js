/**
 * Профиль цеха: какие договоры у него на каком шаге и насколько он загружен.
 *
 * Шаг отмечают руками и хранят в заказе: work = { "Майрам": { stage, ready, note } }.
 * У договора на два цеха у каждого свой шаг. Отправленное видно по дате отгрузки.
 * Чего не отметили, то так и называется: «Не отмечено» — а не «не начато».
 */
export const STEPS = [["none", "Не отмечено"], ["wait", "Ждёт ткань"], ["cut", "Крой"], ["sew", "Пошив"],
  ["pack", "Упаковка"], ["ready", "Готово"], ["sent", "Отправлено"]];
const KEYS = new Set(STEPS.map(([k]) => k));
const str = (v) => (v === null || v === undefined ? "" : String(v).trim());
const DAY = 86_400_000;

export function normalizeWork(raw) {
  const out = {};
  for (const [shop, w] of Object.entries(raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {})) {
    const ready = Number(w?.ready);
    const row = { stage: KEYS.has(w?.stage) && w.stage !== "sent" ? w.stage : "none",
      ready: w?.ready !== null && w?.ready !== "" && Number.isFinite(ready) && ready >= 0 ? ready : null, note: str(w?.note) };
    if (shop && (row.stage !== "none" || row.ready !== null || row.note)) out[shop] = row;
  }
  return out;
}

export const workOf = (record, shop) => record.work?.[shop] || { stage: "none", ready: null, note: "" };
export const stepOf = (record, shop) => (record.shipment?.date ? "sent" : workOf(record, shop).stage);

/** Штуки договора: заказано, а если не указано — сумма по цветам. */
export function piecesOf(record) {
  if (Number.isFinite(record.ordered_qty)) return record.ordered_qty;
  return (record.colors || []).reduce((n, c) => n + (Number.isFinite(c.qty) ? c.qty : 0), 0) || null;
}

/** Разделён ли заказ по цветам: хотя бы у одного цвета стоит цех. */
export const isDivided = (record) => (record.colors || []).some((c) => c.shops?.length);

/** Штуки, которые шьёт этот цех: по его цветам, если заказ разделён. null — не знаем. */
export function shopPieces(record, shop) {
  if (!isDivided(record)) return piecesOf(record);
  const own = (record.colors || []).filter((c) => c.shops?.includes(shop));
  return own.every((c) => Number.isFinite(c.qty)) ? own.reduce((n, c) => n + c.qty, 0) : null;
}

/** Договоры цеха, остановленные не считаются. */
export const ordersOfShop = (records, shop) => records.filter((r) => (r.workshops || []).includes(shop) && !r.status);

/**
 * Загруженность. left — сколько ещё сшить по отмеченному «готово»; договор на
 * несколько цехов делить не по чему, поэтому он идёт отдельной строкой.
 */
export function loadOf(records, shop, today = new Date()) {
  const own = ordersOfShop(records, shop), open = own.filter((r) => stepOf(r, shop) !== "sent");
  const mine = (r) => r.workshops.length === 1 || isDivided(r);
  const solo = open.filter(mine), shared = open.filter((r) => !mine(r));
  const left = (r) => Math.max(0, (shopPieces(r, shop) ?? 0) - (workOf(r, shop).ready ?? 0));
  const since = new Date(today - 90 * DAY).toISOString().slice(0, 10);
  const recent = own.filter((r) => (r.shipment?.date || "") >= since && Number.isFinite(r.shipment?.qty));
  return {
    open: open.length, pieces: solo.reduce((n, r) => n + (shopPieces(r, shop) ?? 0), 0), left: solo.reduce((n, r) => n + left(r), 0),
    shared: shared.length, sharedPieces: shared.reduce((n, r) => n + (piecesOf(r) ?? 0), 0),
    unknown: open.filter((r) => (mine(r) ? shopPieces(r, shop) : piecesOf(r)) === null).length,
    unmarked: open.filter((r) => stepOf(r, shop) === "none").length,
    sent: recent.filter((r) => r.workshops.length === 1).reduce((n, r) => n + r.shipment.qty, 0),
    sentShared: recent.filter((r) => r.workshops.length > 1).reduce((n, r) => n + r.shipment.qty, 0),
  };
}

/** Сколько дней прошло с даты заказа; null — даты нет. */
export function ageDays(record, today = new Date()) {
  const t = Date.parse(`${record.order_date || ""}T00:00:00Z`);
  return Number.isFinite(t) ? Math.max(0, Math.floor((today - t) / DAY)) : null;
}
