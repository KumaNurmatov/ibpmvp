/**
 * Запросы на закуп: что просит цех и что с этим делать.
 *
 * Цех заполняет форму (ceh.html), закуп разбирает панель (requests.html).
 * Здесь общее: виды, статусы, проверки на путаницу и сводка «что купить».
 */
export const KINDS = { supply: "Фурнитура", chz: "ЧЗ", fabric: "Ткань", other: "Другое" };
export const REQ_STATUS = { new: "новая", question: "уточнить", accepted: "принято", bought: "куплено",
  given: "передано", declined: "отклонено", cancelled: "отменил цех" };
/** Запасной список, пока у модели не заполнена фурнитура: название и единица. */
export const COMMON = [["Молния", "шт"], ["Резинка", "м"], ["Нитки", "бобина"], ["Пуговица", "шт"], ["Кнопка", "шт"], ["Шнурок", "шт"],
  ["Бирка", "шт"], ["Размерник", "шт"], ["Пломба", "пакет"], ["Пакет", "шт"], ["Флизелин", "м"]];

const text = (v) => String(v ?? "").trim().toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ");
export const num = (v) => {
  const s = String(v ?? "").replace(/\s/g, "").replace(",", ".");
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

/** Одна и та же вещь: вид, договор, название, размер и цвет. */
export const sameThing = (a, b) => a.kind === b.kind && (a.order_id || "") === (b.order_id || "")
  && ["name", "size", "color"].every((k) => text(a[k]) === text(b[k]));

const LIVE = new Set(["new", "question", "accepted", "bought"]);
/** Похожая незакрытая заявка того же цеха. */
export const duplicate = (q, list) => list.find((x) => x.id !== q.id && LIVE.has(x.status)
  && (x.workshop || "") === (q.workshop || "") && sameThing(q, x)) || null;

/**
 * Во сколько раз просят больше, чем выходит по расчёту. null — сравнить не с
 * чем: нормы нет или единицы разные. Запас до 15% — обычное дело.
 * `order`: ordered_qty, colors, accessories, rate.
 */
export function overNorm(q, order) {
  if (!order || !(q.qty > 0)) return null;
  const byColor = q.color ? (order.colors || []).find((c) => text(c.name) === text(q.color))?.qty : null;
  const pieces = byColor ?? order.ordered_qty ?? ((order.colors || []).reduce((n, c) => n + (c.qty || 0), 0) || null);
  if (!(pieces > 0)) return null;
  let norm = null;
  if (q.kind === "supply") {
    const a = (order.accessories || []).find((x) => text(x.name) === text(q.name) && (!x.size || text(x.size) === text(q.size)));
    if (a?.per_item && text(a.unit || "шт") === text(q.unit)) norm = a.per_item * pieces;
  } else if (q.kind === "fabric" && order.rate && text(q.unit) === "м") norm = order.rate * pieces;
  if (!norm) return null;
  const ratio = q.qty / norm;
  return ratio > 1.15 ? { norm: Math.round(norm * 100) / 100, ratio } : null;
}

/** Цвета нет в договоре: у договора с перечнем цветов это повод переспросить. */
export const strangeColor = (q, order) => Boolean(q.color && order?.colors?.length
  && !order.colors.some((c) => text(c.name) === text(q.color)));

/** Заказ для проверок: из посчитанного заказа и его модели. */
export const normsOf = (order, model) => order && { ordered_qty: order.get?.("ordered_qty") ?? order.ordered_qty ?? null,
  colors: order.colors || [], accessories: model?.accessories || [], rate: model?.rate ?? null };

/** Настоящий статус: у принятой фурнитуры путь ведёт раздел «Фурнитура». */
export function statusOf(q, supplies = []) {
  if (q.kind !== "supply" || q.status !== "accepted") return q.status;
  const s = supplies.find((x) => x.id === q.id);
  return s && (s.status === "bought" || s.status === "given") ? s.status : q.status;
}

/** Что купить: принятое и не купленное, одинаковое сложено, видно кому сколько. */
export function buyList(list, supplies = []) {
  const groups = new Map();
  for (const q of list) {
    if (statusOf(q, supplies) !== "accepted") continue;
    const key = [q.kind, text(q.name), text(q.size), text(q.color), text(q.unit)].join("\u0000");
    if (!groups.has(key)) groups.set(key, { kind: q.kind, name: q.name, size: q.size, color: q.color, unit: q.unit, total: 0, items: [] });
    const g = groups.get(key);
    g.total = Math.round((g.total + Number(q.qty)) * 100) / 100;
    g.items.push(q);
  }
  return [...groups.values()].sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name, "ru"));
}

// ── сетка «цвет × размер» и мешки ───────────────────────────────────────

/** «38–56» → 38, 40 … 56; перечисление через запятую — как есть. */
export function sizesOf(text_) {
  const s = String(text_ ?? "").trim();
  const m = s.match(/^(\d{2})\s*[–—-]\s*(\d{2})$/);
  if (!m) return s ? s.split(/[,;\s]+/).filter(Boolean) : [];
  const out = [];
  for (let n = Number(m[1]); n <= Number(m[2]); n += 2) out.push(String(n));
  return out;
}

/** Клетки сетки { "цвет": { "38": "24" } } → список, пустые и нули выпадают. Ошибки — отдельно. */
export function readGrid(cells) {
  const items = [], bad = [];
  for (const [color, row] of Object.entries(cells || {})) for (const [size, v] of Object.entries(row || {})) {
    const s = String(v ?? "").trim();
    if (!s || s === "0") continue;
    if (!/^\d{1,5}$/.test(s)) { bad.push(`${color} ${size}`); continue; }
    items.push({ color, size, qty: Number(s) });
  }
  return { items, bad, total: items.reduce((n, x) => n + x.qty, 0) };
}

/** Вес мешков: сумма и незаполненные (номера с единицы). Вес с запятой читается. */
export function readBags(list) {
  const bags = [], empty = [];
  (list || []).forEach((v, i) => { const n = num(v); if (n > 0 && n < 1000) bags.push(n); else empty.push(i + 1); });
  return { bags, empty, total: Math.round(bags.reduce((s, n) => s + n, 0) * 100) / 100 };
}

/** Штуки по цветам, порядок — как встретились. */
export function byColor(items) {
  const out = new Map();
  for (const x of items || []) { if (!out.has(x.color)) out.set(x.color, { color: x.color, qty: 0, sizes: [] }); const c = out.get(x.color); c.qty += x.qty; c.sizes.push(x); }
  return [...out.values()];
}

/** Список отправки текстом — как его пересылают в группу. */
export function packingText(p, contract) {
  return [contract, ...byColor(p.items).flatMap((c) => ["", c.color, ...c.sizes.map((s) => `${s.size}-${s.qty}`), `Итого ${c.qty}`]),
    "", `Всего ${p.qty} шт`, `Мешков ${p.bags.length}`, `Вес ${p.weight} кг`].join("\n");
}
