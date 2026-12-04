/**
 * Данные сайта ↔ записи базы.
 *
 * Страницы работают с одним объектом (заказы, отгрузки, модели…), а в базе он
 * разложен на записи (kind, id, part): деньги, документы и водитель лежат
 * отдельно, чтобы сервер мог их не отдавать. Здесь — разложить, собрать
 * обратно и найти, что изменилось.
 */

// Какие поля уходят из основной части. Не названное здесь остаётся в main.
const PARTS = {
  order: { money: ["unit_price", "payments", "terms", "note"], docs: ["links"] },
  shipment: {
    money: ["rate_per_kg", "act_no", "act_date", "links", "payments", "note"],
    driver: ["driver", "driver_phone"],
  },
  model: { money: ["price_per_m"] },
  supply: { money: ["price"] },
  workshop: { contacts: ["address", "phone"] },
};

const LISTS = [["workshops", "workshop"], ["orders", "order"], ["shipments", "shipment"],
  ["models", "model"], ["suppliers", "supplier"], ["supplies", "supply"]];

export const rowKey = (r) => `${r.kind}\u0000${r.id}\u0000${r.part}`;

/** Одинаковый текст для одинаковых данных: база переставляет поля. */
export function canon(v) {
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v).filter((k) => v[k] !== undefined).sort()
      .map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}

function flat(kind, item) {
  const x = structuredClone(item);
  if (kind === "order") {
    const { driver = "", driver_phone = "", ...shipment } = x.shipment || {};
    x.shipment = shipment;
    return { x, driver: { driver, driver_phone } };
  }
  if (kind === "model") {
    const { price_per_m = null, ...fabric } = x.fabric || {};
    x.fabric = fabric;
    x.price_per_m = price_per_m;
  }
  return { x };
}

/** Разложить данные страницы на записи. */
export function split(data) {
  const rows = [];
  const put = (kind, id, part, doc, pos) => rows.push({ kind, id: String(id), part, doc, pos });
  put("meta", "site", "main", { version: data.version ?? 1, contractor: data.contractor ?? "", backup: data.backup ?? null }, 0);
  for (const [list, kind] of LISTS) {
    (data[list] || []).forEach((item, pos) => {
      const id = kind === "workshop" ? item.name : item.id;
      const { x, driver } = flat(kind, item);
      for (const [part, fields] of Object.entries(PARTS[kind] || {})) {
        const doc = {};
        for (const f of fields) { if (x[f] !== undefined) doc[f] = x[f]; delete x[f]; }
        put(kind, id, part, doc, pos);
      }
      if (driver) put(kind, id, "driver", driver, pos);
      put(kind, id, "main", x, pos);
    });
  }
  const seen = new Map();
  (data.carriage || []).forEach((c, pos) => {
    // У оплаты карго нет своего номера; одинаковые различаются порядком.
    const base = `${c.date}|${c.doc_number}|${c.amount}`;
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    put("carriage", n === 1 ? base : `${base}|${n}`, "money", c, pos);
  });
  return rows;
}

/** Собрать данные страницы из записей. Чего сервер не отдал, того и нет. */
export function join(rows) {
  const by = new Map(rows.map((r) => [rowKey(r), r]));
  const of = (kind, part) => rows.filter((r) => r.kind === kind && r.part === part)
    .sort((a, b) => a.pos - b.pos || a.id.localeCompare(b.id));
  const meta = by.get(rowKey({ kind: "meta", id: "site", part: "main" }))?.doc || {};
  const data = { version: meta.version ?? 1, contractor: meta.contractor ?? "", backup: meta.backup ?? null };
  for (const [list, kind] of LISTS) {
    data[list] = of(kind, "main").map((row) => {
      const item = structuredClone(row.doc);
      for (const part of ["money", "docs", "driver", "contacts"]) {
        const extra = by.get(rowKey({ kind, id: row.id, part }))?.doc;
        if (!extra) continue;
        if (kind === "order" && part === "driver") item.shipment = { ...item.shipment, ...extra };
        else if (kind === "model") item.fabric = { ...item.fabric, ...extra };
        else Object.assign(item, extra);
      }
      return item;
    });
  }
  data.carriage = of("carriage", "money").map((r) => r.doc);
  return data;
}

/**
 * Что записать: список правок для save_changes. `known` — записи, которые
 * страница читала (с версиями), `may(kind, part)` — что этому человеку можно
 * править. Закрытую от него часть страница видит пустой, и писать эту пустоту
 * нельзя: стёрлось бы чужое.
 */
export function diff(known, rows, may = () => true) {
  const before = new Map(known.map((r) => [rowKey(r), r]));
  const now = new Set();
  const top = new Map();
  for (const r of known) top.set(r.kind, Math.max(top.get(r.kind) ?? -1, r.pos));
  const added = new Map();      // новая запись получает одно место на все части
  const out = [];
  for (const r of rows) {
    const key = rowKey(r);
    if (now.has(key)) throw new Error(`запись ${r.id} повторяется`);
    now.add(key);
    if (!may(r.kind, r.part)) continue;
    const old = before.get(key);
    if (old) {
      if (canon(old.doc) !== canon(r.doc)) out.push({ kind: r.kind, id: r.id, part: r.part, doc: r.doc, version: old.version });
      continue;
    }
    const who = `${r.kind}\u0000${r.id}`;
    if (!added.has(who)) {
      const sibling = known.find((k) => k.kind === r.kind && k.id === r.id);
      const pos = sibling ? sibling.pos : (top.get(r.kind) ?? -1) + 1;
      if (!sibling) top.set(r.kind, pos);
      added.set(who, pos);
    }
    out.push({ kind: r.kind, id: r.id, part: r.part, doc: r.doc, version: null, pos: added.get(who) });
  }
  for (const r of known) {
    if (!now.has(rowKey(r)) && may(r.kind, r.part)) out.push({ kind: r.kind, id: r.id, part: r.part, doc: null, version: r.version });
  }
  return out;
}
