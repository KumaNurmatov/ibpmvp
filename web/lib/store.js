/**
 * Хранилище: данные лежат в базе, страница читает и пишет их от имени
 * вошедшего. Что ему можно, решает база; здесь — загрузка, сохранение только
 * изменившегося и фото.
 */
import { api, can, mayEdit, rpc, whoami } from "./auth.js";
import { normalizeColors } from "./colors.js";
import { SUPABASE_URL } from "./config.js";
import { normalizeModels, normalizeSuppliers } from "./models.js";
import { diff, join, rowKey, split } from "./records.js";
import { normalizeWork } from "./shops.js";
import { normalizeSupplies } from "./supplies.js";

export const canEdit = (section = "orders") => can(section, "edit");

// Записи, какими их прочитала страница, с версиями: по ним видно, что
// изменили здесь и что тем временем поменял кто-то другой.
let known = [];

async function readAll() {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const part = await api(`/rest/v1/records?select=kind,id,part,doc,pos,version,updated_at&order=kind,id,part&limit=1000&offset=${from}`);
    rows.push(...part);
    if (part.length < 1000) return rows;
  }
}

export async function load() {
  known = await readAll();
  const last = known.reduce((m, r) => (r.updated_at > m ? r.updated_at : m), "");
  return normalize({ ...join(known), updated: last ? last.slice(0, 10) : null, updated_at: last || null });
}

/** Записать изменившееся. Чужую правку, сделанную тем временем, не затирает. */
export async function save(data, message) {
  if (!whoami().member) throw new Error("нет доступа — войдите");
  const changes = diff(known, split(normalize(data)), mayEdit);
  if (!changes.length) return { count: 0 };
  let done;
  try {
    done = await rpc("save_changes", { changes, message: message || "" });
  } catch (err) {
    if (err.code === "P0409") {
      throw new Error("эту запись только что поменял кто-то другой, или на неё нет прав — обновите страницу и внесите правку заново");
    }
    if (err.code === "42501") throw new Error("на эту правку нет прав");
    throw err;
  }
  const by = new Map(known.map((r) => [rowKey(r), r]));
  changes.forEach((c, i) => {
    const key = rowKey(c);
    if (c.doc === null) by.delete(key);
    else by.set(key, { ...by.get(key), kind: c.kind, id: c.id, part: c.part, doc: structuredClone(c.doc),
      pos: c.pos ?? by.get(key)?.pos ?? 0, version: done[i].version });
  });
  known = [...by.values()];
  return { count: changes.length };
}

/** Старая или резервная копия данных в том виде, в каком их держат страницы. */
export const prepare = (raw) => normalize(raw);
/** Сравнить две копии: одинаковы ли записи, без оглядки на порядок полей. */
export function sameData(a, b) {
  return diff(split(normalize(a)).map((r) => ({ ...r, version: 1 })), split(normalize(b)));
}
export const emptyBase = () => !known.some((r) => r.kind === "order");

// ── фотографии ──────────────────────────────────────────────────────────
// Фото лежат отдельными файлами, в записи — адрес. К имени добавляется
// случайный хвост: замена видна сразу, без старой картинки из кэша.

async function upload(name, file) {
  const bytes = await shrink(file);
  const path = `${encodeURIComponent(safeFile(name))}-${crypto.randomUUID().slice(0, 8)}.jpg`;
  await api(`/storage/v1/object/photos/${path}`, {
    method: "POST", body: new Blob([bytes], { type: "image/jpeg" }), raw: true, headers: { "content-type": "image/jpeg" },
  });
  return `${SUPABASE_URL}/storage/v1/object/public/photos/${path}`;
}
export const savePhoto = (id, file, slot = 1) => upload(`order-${id}-${slot}`, file);
export const saveImage = (name, file) => upload(name, file);
/** Имя в хранилище — только латиница и цифры: кириллицу оно не принимает. */
export const safeFile = (name) => String(name).replace(/[^A-Za-z0-9._-]+/g, "-").replace(/-+/g, "-").replace(/^-+|-+$/g, "") || "photo";

/**
 * Ужать снимок до разумного: с телефона прилетает 4–8 МБ, а в карточке он
 * показывается размером со спичечный коробок. 1200 px по длинной стороне
 * хватает и для карточки, и для «открыть покрупнее».
 */
export async function shrink(file, { side = 1200, quality = 0.82 } = {}) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise((done) => canvas.toBlob(done, "image/jpeg", quality));
  return new Uint8Array(await blob.arrayBuffer());
}

/** Данные могут прийти от старой версии страницы — приводим к одной форме. */
function normalize(data) {
  const orders = Array.isArray(data?.orders) ? data.orders : [];
  return {
    version: data?.version ?? 1,
    updated: data?.updated ?? null,
    updated_at: data?.updated_at ?? null,
    backup: data?.backup ?? null,
    contractor: data?.contractor ?? "",
    workshops: normalizeWorkshops(data?.workshops),
    orders: orders.map((o, i) => ({
      id: String(o.id ?? o.contract_no ?? i + 1),
      order_no: o.order_no ?? "",
      contract_no: o.contract_no ?? "",
      order_date: o.order_date ?? "",
      item: o.item ?? "",
      item_article: o.item_article ?? "",
      material: o.material ?? "",
      // Какие размеры шьются по заказу: «38–60», «42–60».
      sizes: o.sizes ?? "",
      // Ключ модели из базы моделей: из неё берутся ткань, расход и фурнитура.
      model: o.model ?? "",
      // Оттенков у изделия бывает несколько: название как у заказчика и цвет метки.
      colors: normalizeColors(o.colors),
      tnved: o.tnved ?? "",
      ordered_qty: o.ordered_qty ?? null,
      unit_price: o.unit_price ?? null,
      // Цехов у заказа бывает несколько: раньше это было одно текстовое поле.
      workshops: toList(o.workshops ?? o.workshop),
      // Шаг пошива по цехам, его отмечают на странице «Цеха».
      ...(Object.keys(normalizeWork(o.work)).length ? { work: normalizeWork(o.work) } : {}),
      photo: o.photo ?? "",
      photo2: o.photo2 ?? "",
      shipment: {
        date: o.shipment?.date ?? "", qty: o.shipment?.qty ?? null,
        places: o.shipment?.places ?? null, weight_gross: o.shipment?.weight_gross ?? null,
        driver: o.shipment?.driver ?? "", driver_phone: o.shipment?.driver_phone ?? "",
      },
      // Приёмка: сколько заказчик принял, сколько завернул и почему. От неё
      // зависит, можно ли считать сделку закрытой при ненулевом остатке.
      acceptance: {
        accepted_qty: o.acceptance?.accepted_qty ?? null,
        rejected_qty: o.acceptance?.rejected_qty ?? null,
        date: o.acceptance?.date ?? "",
        reason: o.acceptance?.reason ?? "",
      },
      payments: (o.payments || []).map((p) => ({
        kind: p.kind ?? "неизвестно", date: p.date ?? "", amount: p.amount ?? null,
        doc_number: p.doc_number ?? "", purpose: p.purpose ?? "",
      })),
      terms: {
        prepay_percent: o.terms?.prepay_percent ?? 50,
        // Срок не подставляется: без него просрочка просто не считается, а
        // подставленный «обычный» срок означал бы выдуманную претензию.
        lead_time_days: o.terms?.lead_time_days ?? null,
        postpay_days: o.terms?.postpay_days ?? null,
      },
      links: (o.links || []).filter((l) => l?.url).map((l) => ({
        title: l.title || "Ссылка", url: l.url,
        // Вид документа: договор, спецификация… Пусто — угадывается по названию.
        ...(l.kind ? { kind: l.kind } : {}),
      })),
      // «отменён» и «заморожен» нельзя вывести из цифр: у такого заказа есть
      // предоплата и нет отгрузки — по деньгам он не отличим от того, что
      // шьётся прямо сейчас. Поэтому это отдельное поле, а не расчёт.
      status: o.status ?? "",
      // Груз лежит на складе временного хранения: такие долги показываются отдельно.
      ...(o.svh === true ? { svh: true } : {}),
      note: o.note ?? "",
    })),
    shipments: (Array.isArray(data?.shipments) ? data.shipments : []).map(normalizeShipment),
    // Оплаты за доставку из выписки банка: пока не разнесены по отгрузкам,
    // лежат здесь. Разносятся в карточке отгрузки одним нажатием.
    // База моделей и справочник поставщиков ткани и фурнитуры.
    models: normalizeModels(data?.models),
    suppliers: normalizeSuppliers(data?.suppliers),
    supplies: normalizeSupplies(data?.supplies),
    carriage: (Array.isArray(data?.carriage) ? data.carriage : []).map((p) => ({
      date: p.date ?? "", amount: p.amount ?? null, act_no: p.act_no ?? "",
      act_date: p.act_date ?? "", doc_number: p.doc_number ?? "", purpose: p.purpose ?? "",
    })),
  };
}

/**
 * Отгрузка: в один день уезжает несколько заказов, документы на каждый свои,
 * а акт карго и оплата по нему — одни на всю машину. Поэтому состав отгрузки
 * (ключи заказов) и общие сведения хранятся отдельно от заказов.
 *
 * Чего здесь нет — веса, мест, количества и суммы: они складываются из
 * заказов. Хранить их второй раз значит разойтись с ними при первой правке.
 */
function normalizeShipment(s, i = 0) {
  const date = s?.date ?? "";
  return {
    id: String(s?.id ?? date ?? i + 1),
    date,
    driver: s?.driver ?? "",
    driver_phone: s?.driver_phone ?? "",
    // Доставка считается по весу: обычно 80 ₽ за килограмм.
    rate_per_kg: s?.rate_per_kg ?? DEFAULT_RATE_PER_KG,
    // На приёмке груз перевзвешивают, и акт карго выставляют по этому весу.
    // Он один на машину, поэтому хранится здесь, а не в заказах.
    weight_accepted: s?.weight_accepted ?? null,
    orders: toList(s?.orders).map(String),
    act_no: s?.act_no ?? "",
    act_date: s?.act_date ?? "",
    links: (s?.links || []).filter((l) => l?.url).map((l) => ({
      title: l.title || "Ссылка", url: l.url,
    })),
    payments: (s?.payments || []).map((p) => ({
      date: p.date ?? "", amount: p.amount ?? null,
      doc_number: p.doc_number ?? "", purpose: p.purpose ?? "",
    })),
    note: s?.note ?? "",
  };
}

/** Ставка доставки по умолчанию: 80 ₽ за килограмм брутто. */
export const DEFAULT_RATE_PER_KG = 80;

export function blankShipment(date = "") {
  return normalizeShipment({ date, id: date });
}

/**
 * Цеха, которые есть всегда. Заводить их руками в каждой новой базе не надо;
 * список правится в админке, и если в данных он уже есть — берётся оттуда.
 */
export const DEFAULT_WORKSHOPS = [
  { name: "Венера", color: "#5e30eb" },
  { name: "Сулайман", color: "#0ca30c" },
  { name: "Майрам", color: "#eb6834" },
  { name: "Нурлан", color: "#0061ff" },
  { name: "Дача-суу", color: "#c9a800" },
];

/** Справочник цехов: список правится в админке, цвет — у каждого свой. */
function normalizeWorkshops(raw) {
  const list = Array.isArray(raw) && raw.length ? raw : DEFAULT_WORKSHOPS;
  return list
    .map((w) => (typeof w === "string" ? { name: w, color: "" } : w))
    .filter((w) => w?.name)
    .map((w) => ({ name: String(w.name).trim(), color: w.color || WORKSHOP_COLORS[0],
      address: w.address ?? "", phone: w.phone ?? "" }));
}

/** Палитра справочника: проверенные цвета, различимые и в тёмной теме. */
export const WORKSHOP_COLORS = [
  "#2a78d6", "#eb6834", "#0ca30c", "#8b5cf6", "#b35c00", "#0f9b9b", "#d03b3b", "#6b7280",
];

const toList = (value) =>
  (Array.isArray(value) ? value : String(value || "").split(","))
    .map((v) => String(v).trim()).filter(Boolean);

export function blankOrder() {
  return normalize({ orders: [{ id: "", terms: {} }] }).orders[0];
}
