/** Общая обвязка страниц: шапка, роль, загрузка данных, мелкое форматирование. */
import { orderFromRecord } from "./ledger.js";
import { anyAccess, api, can, loadMe, signOut, whoami } from "./auth.js";
import { canEdit, load } from "./store.js";
import { stage, stageOf } from "./stages.js";

// Иконки рисуются здесь, а не грузятся шрифтом: одна зависимость меньше,
// и в офлайне меню не превращается в столбик квадратиков.
const ICONS = {
  dash: "M4 13h7V4H4zM13 20h7v-9h-7zM4 20h7v-5H4zM13 9h7V4h-7z",
  orders: "M5 4h10l4 4v12H5zM15 4v4h4M8 12h8M8 16h5",
  cards: "M4 5h16v14H4zM4 10h16M10 10v9",
  ship: "M3 8l3-3h7l3 3v8H3zM16 10h3l2 3v3h-5M6 19a1.5 1.5 0 100-3 1.5 1.5 0 000 3M18 19a1.5 1.5 0 100-3 1.5 1.5 0 000 3",
  parse: "M7 3h7l5 5v13H7zM14 3v5h5M10 13h6M10 17h4",
  docs: "M3 6h6l2 2h10v11H3zM3 11h18",
  sun: "M12 8a4 4 0 100 8 4 4 0 000-8M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4",
  moon: "M20 14.5A8 8 0 119.5 4 6.5 6.5 0 0020 14.5z",
  supplies: "M4 8l8-4 8 4v8l-8 4-8-4zM4 8l8 4 8-4M12 12v8",
  cart: "M3 4h2l2.500 11h10l2-8H6M9 20a1.500 1.500 0 100-3 1.500 1.500 0 000 3M16 20a1.500 1.500 0 100-3 1.500 1.500 0 000 3",
  people: "M9 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7M2.5 20c.6-4 3-6 6.500-6s5.900 2 6.500 6M16 4.500a3.500 3.500 0 010 6.500M18 14.500c2 .8 3.200 2.600 3.500 5.500",
  shops: "M3 20V9l6 3V9l6 3V5h6v15zM7 16h2M12 16h2M17 16h2",
  models: "M9 4l3 2 3-2 5 3-2 4-2-1v10H8V10l-2 1-2-4z",
};

// Раздел видит тот, кому он открыт: последняя колонка — правило доступа.
const PAGES = [
  ["index.html", "Дашборд", "dash", () => can("orders") && whoami().money],
  ["orders.html", "Заказы", "orders", () => can("orders")],
  ["shops.html", "Цеха", "shops", () => can("orders")],
  ["shipments.html", "Отправки", "ship", () => can("shipments")],
  ["documents.html", "Документы", "docs", () => can("documents")],
  ["models.html", "Модели", "models", () => can("models")],
  ["supplies.html", "Фурнитура", "supplies", () => can("supplies")],
  ["requests.html", "Запросы на закуп", "cart", () => can("requests")],
  ["admin.html", "Карточки", "cards", () => can("orders", "edit")],
  ["parse.html", "Разбор документов", "parse", () => can("orders", "edit")],
  ["access.html", "Доступы", "people", () => whoami().admin],
];

/**
 * Левое меню и каркас страницы.
 *
 * Разделы всегда на виду и всегда на одном месте: в верхней полосе они
 * разъезжались, а на телефоне переносились второй строкой. Содержимое
 * страницы (.wrap) переезжает внутрь каркаса — сами страницы об этом не
 * знают и остаются обычной разметкой.
 */
// Подстраницы раздела: в меню они веточкой под своим пунктом, доступ — как у него.
const SUBPAGES = { "index.html": [["index.html?view=debt", "Остаток к перечислению"]] };
const parentOf = (page) => Object.keys(SUBPAGES).find((p) => SUBPAGES[p].some(([h]) => h === page)) || page;

export function mountShell(current) {
  const admin = canEdit();
  const open = PAGES.filter(([, , , allowed]) => allowed());
  const section = parentOf(current);
  if (!open.some(([href]) => href === section)) {
    location.replace(`./${open[0]?.[0] || "login.html"}`);
    throw new Error("раздел закрыт");
  }
  document.body.classList.toggle("no-money", !whoami().money);
  const app = document.createElement("div");
  app.className = "app";
  app.innerHTML = `
    <aside class="side">
      <a class="brand" href="./index.html">
        <span class="logo">Az</span>
        <span><b>Айзада</b><span class="src">заказы и расчёты</span></span>
      </a>
      <nav>
        ${open.map(([href, name, icon]) => `
          <a href="./${href}"${href === section ? ' aria-current="page"' : ""}>
            ${svgIcon(icon)}<span>${name}</span></a>${
              href === "models.html" && current === href ? '<div class="sub-nav" id="nav-models"></div>' : ""}${
              SUBPAGES[href] && section === href ? `<div class="sub-nav">${SUBPAGES[href].map(([h, n]) =>
                `<a href="./${h}"${location.search.includes("view=debt") && h.includes("view=debt") ? ' aria-current="true"' : ""}><span>${n}</span></a>`).join("")}</div>` : ""}`).join("")}
      </nav>
      <div class="side-foot">
        ${admin ? '<a class="btn primary new" href="./admin.html?new=1">+ Новый заказ</a>' : ""}
        <button type="button" class="theme" id="theme" title="Светлая или тёмная тема"></button>
        <div class="role ${admin ? "admin" : ""}" title="${escapeHtml(whoami().email)}">${escapeHtml(whoami().name || whoami().email)}</div>
        <button type="button" id="sign-out">Выйти</button>
        <p class="src mark">версия: из исходников</p>
      </div>
    </aside>
    <main class="main"></main>`;

  const wrap = document.querySelector(".wrap");
  document.body.prepend(app);
  app.querySelector(".main").append(wrap);

  app.querySelector("#sign-out").onclick = () => signOut();
  if (can("requests")) countRequests(app);
  const button = app.querySelector("#theme");
  const paint = () => {
    const dark = document.documentElement.dataset.theme === "dark";
    button.innerHTML = `${svgIcon(dark ? "sun" : "moon")}<span>${dark ? "Светлая тема" : "Тёмная тема"}</span>`;
    button.setAttribute("aria-label", dark ? "Включить светлую тему" : "Включить тёмную тему");
  };
  button.onclick = () => { window.ibpTheme?.toggle(); paint(); };
  paint();
}

/** Сколько новых заявок от цехов: число у пункта меню. Не узнали — просто нет числа. */
export async function countRequests(root = document) {
  try {
    const list = await api("/rest/v1/requests?status=eq.new&select=id&limit=100");
    const link = root.querySelector('nav a[href="./requests.html"]');
    link?.querySelector("i")?.remove();
    if (link && list.length) link.insertAdjacentHTML("beforeend", `<i class="count">${list.length}</i>`);
  } catch { /* меню работает и без числа */ }
}

/** Подразделы «Моделей» в меню: каждая модель — отдельный пункт. */
export function paintModelMenu(models, currentId = "") {
  const box = document.querySelector("#nav-models");
  if (!box) return;
  box.innerHTML = (models || []).map((m) =>
    `<a href="./models.html?id=${encodeURIComponent(m.id)}" data-model="${escapeHtml(m.id)}"${
      m.id === currentId ? ' aria-current="true"' : ""}><span>${escapeHtml(m.name)}</span></a>`).join("");
}

const svgIcon = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[name]}"/></svg>`;

/** Данные + посчитанные заказы. Одна точка входа для всех страниц. */
export async function loadOrders() {
  const data = await load();
  setWorkshops(data.workshops);
  const orders = data.orders.map(orderFromRecord);
  return { data, orders };
}

// ── цеха ────────────────────────────────────────────────────────────────
// Справочник общий для всех страниц: цвет метки должен быть одинаковым в
// списке, в карточке и в редакторе, иначе метка перестаёт работать как метка.
let WORKSHOPS = [];

export function setWorkshops(list) {
  WORKSHOPS = Array.isArray(list) ? list : [];
}

export const workshops = () => WORKSHOPS;

export const workshopColor = (name) =>
  WORKSHOPS.find((w) => w.name === name)?.color || "var(--faint)";

/** Метки цехов заказа. Нет цехов — ничего не рисуем, пустых мест не надо. */
export function workshopChips(order) {
  return (order.workshops || []).map((name) =>
    `<span class="chip" style="--chip:${escapeHtml(workshopColor(name))}">${escapeHtml(name)}</span>`
  ).join("");
}

export function showUpdated(node, data) {
  const at = data?.updated_at;
  node.textContent = at ? `Данные обновлены ${new Date(at).toLocaleString("ru-RU",
    { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" })}` : "";
}

export function fatal(message) {
  const box = document.createElement("div");
  box.className = "card";
  box.innerHTML = `<div class="flag error">${escapeHtml(message)}</div>`;
  (document.querySelector(".wrap") || document.body).prepend(box);
}

// ── форматирование ──────────────────────────────────────────────────────
export const qty = (v) => (v === null || v === undefined ? "—" : v.toLocaleString("ru-RU"));

export const dateRu = (v) => {
  if (!v) return "—";
  const d = v instanceof Date ? v : new Date(`${v}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? String(v)
    : d.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" });
};

export const escapeHtml = (s) => String(s ?? "").replace(/[&<>"']/g, (ch) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));

/**
 * Статус заказа — это его стадия в процессе. Два названия из пяти совпадают
 * с листами книги («нет постоплат», «недоплата» → «К сверке»), остальные три
 * в таблице приходилось держать в голове.
 */
export const status = (order) => {
  // Стадии считаются по платежам. Кому деньги закрыты, тот видит только,
  // уехал заказ или нет: стадия без платежей была бы неправдой.
  if (!whoami().money) {
    if (order.status) return { key: "stopped", name: "Остановлен", cls: "" };
    return order.get("shipment_date") ? { key: "sent", name: "Отправлен", cls: "ok" } : { key: "work", name: "В работе", cls: "" };
  }
  return stage(stageOf(order));
};

export const severity = (order) =>
  order.flags.some((f) => f.level === "error") ? 2
    : order.flags.some((f) => f.level === "warn") ? 1 : 0;

// Кто вошёл, узнаём до того, как страница начнёт рисоваться (и после всех объявлений выше): код страницы
// выполняется после этого модуля. Не вошёл или прав нет — на страницу входа.
if (typeof document !== "undefined") {
  try {
    await loadMe();
    if (!whoami().signed || !anyAccess()) {
      try { sessionStorage.setItem("ibp.next", location.href); } catch { /* вернёмся на главную */ }
      location.replace("./login.html");
      await new Promise(() => {});          // страница уходит, дальше не рисуем
    }
  } catch (err) {
    fatal(`Не удалось проверить вход: ${err.message}`);
    await new Promise(() => {});
  }
}
