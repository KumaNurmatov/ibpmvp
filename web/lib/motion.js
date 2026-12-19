/**
 * Движение: появление карточек, набегающие цифры, рисующиеся графики.
 *
 * Страницы ничего об этом не знают: они рисуют разметку как раньше, а здесь
 * наблюдатель ловит новые узлы и оживляет их. Поэтому одинаково работают и
 * первая отрисовка, и перерисовка после фильтра или поиска.
 *
 * Кто просил систему убрать анимацию, тот её не видит: всё сразу на месте.
 */

const reduce = () => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

// Что появляется по очереди. Таблицы — только первые строки: длинный хвост,
// въезжающий по одной строке, раздражает, а не помогает.
const ITEMS = ".tile, .step, .ocard, .folder, .dcard, .todo .item, .card, figure.chart, tr.row, .pilltab, details.shutter";
const STAGGER = 32;          // мс между соседями
const MAX_STAGGER = 14;      // дальше — без задержки, всё разом
const ROWS = 40;             // строк таблицы с анимацией

const seen = new WeakSet();
let queue = [];
let scheduled = false;

/** Число из текста: «4 519 103,33 ₽», «5,1 млн ₽», «42». */
const NUMBER = /-?\d{1,3}(?:[\s  ]\d{3})+(?:,\d+)?|-?\d+(?:,\d+)?/;

export function countUp(node, { duration = 900, delay = 0 } = {}) {
  if (seen.has(node) || node.children.length) return;
  seen.add(node);
  const text = node.textContent;
  const found = text.match(NUMBER);
  if (!found) return;
  const raw = found[0];
  const decimals = raw.includes(",") ? raw.split(",")[1].length : 0;
  const end = Number(raw.replace(/[\s  ]/g, "").replace(",", "."));
  if (!Number.isFinite(end) || end === 0) return;
  const grouped = /[\s  ]/.test(raw) || Math.abs(end) >= 10000;
  const fmt = new Intl.NumberFormat("ru-RU", {
    minimumFractionDigits: decimals, maximumFractionDigits: decimals, useGrouping: grouped,
  });
  const before = text.slice(0, found.index), after = text.slice(found.index + raw.length);
  const paint = (v) => { node.textContent = before + fmt.format(v) + after; };
  // Ширина цифры не прыгает: место под конечное значение занято сразу.
  node.style.minWidth = `${node.getBoundingClientRect().width}px`;
  const start = performance.now() + delay;
  paint(0);
  const tick = (now) => {
    const p = Math.min(1, Math.max(0, (now - start) / duration));
    const eased = 1 - Math.pow(1 - p, 3);
    if (p >= 1) { node.textContent = text; node.style.minWidth = ""; return; }
    paint(end * eased);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/** Кольцо заполняется от нуля до своей доли. */
function fillRing(svg, delay) {
  const arc = svg.querySelectorAll("circle")[1];
  const dash = arc?.getAttribute("stroke-dasharray");
  if (!dash) return;
  const [part, whole] = dash.split(/\s+/).map(Number);
  arc.style.strokeDasharray = `0 ${whole}`;
  arc.getBoundingClientRect();
  arc.style.transition = `stroke-dasharray 1s cubic-bezier(.2,.8,.2,1) ${delay}ms`;
  requestAnimationFrame(() => { arc.style.strokeDasharray = `${part} ${whole}`; });
}

/** Линии графиков прорисовываются, столбики вырастают, точки проявляются. */
function drawChart(svg, delay) {
  svg.querySelectorAll("path").forEach((path) => {
    if (path.getAttribute("fill") !== "none") {
      path.classList.add("m-fade");
      path.style.animationDelay = `${delay + 300}ms`;
      return;
    }
    path.setAttribute("pathLength", "1");
    path.classList.add("m-draw");
    path.style.animationDelay = `${delay}ms`;
  });
  let bar = 0;
  svg.querySelectorAll("rect.mark").forEach((rect) => {
    if (rect.getAttribute("fill") === "transparent") return;
    rect.classList.add("m-grow");
    rect.style.animationDelay = `${delay + Math.min(bar++, 40) * 12}ms`;
  });
  svg.querySelectorAll("circle:not(.mark)").forEach((dot, i) => {
    dot.classList.add("m-pop");
    dot.style.animationDelay = `${delay + 500 + i * 25}ms`;
  });
}

// Графики и кольца ниже экрана оживают, когда до них докрутили: иначе
// анимация проходит впустую, пока человек смотрит на верх страницы.
const waiting = new Map();
const watcher = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    watcher.unobserve(e.target);
    e.target.classList.remove("m-wait");
    waiting.get(e.target)?.();
    waiting.delete(e.target);
  }
}, { rootMargin: "0px 0px -8% 0px" });
function whenVisible(node, run) {
  if (!watcher) return run();
  node.classList.add("m-wait");
  waiting.set(node, run);
  watcher.observe(node);
}

function animate(list) {
  let order = 0, rows = 0;
  for (const node of list) {
    if (seen.has(node) || !node.isConnected) continue;
    seen.add(node);
    if (node.matches("tr.row") && ++rows > ROWS) continue;
    const delay = Math.min(order++, MAX_STAGGER) * STAGGER;
    node.style.setProperty("--m-delay", `${delay}ms`);
    node.classList.add("m-in");
    node.addEventListener("animationend", () => node.classList.remove("m-in"), { once: true });

    node.querySelectorAll(".tile b, .step b").forEach((b) => countUp(b, { delay: delay + 80 }));
    if (node.matches(".tile b, .step b")) countUp(node, { delay });
    node.querySelectorAll("svg.ring").forEach((svg) => whenVisible(svg, () => fillRing(svg, delay + 120)));
    node.querySelectorAll("figure.chart svg, svg.spark").forEach((svg) => whenVisible(svg, () => drawChart(svg, 100)));
  }
}

function collect(root) {
  if (!(root instanceof Element)) return;
  if (root.matches(ITEMS)) queue.push(root);
  root.querySelectorAll(ITEMS).forEach((n) => queue.push(n));
  // Новые цифры, графики и кольца внутри уже показанной карточки.
  if (!root.matches(ITEMS)) {
    if (root.matches(".tile b, .step b")) countUp(root);
    root.querySelectorAll?.("svg.ring").forEach((svg) => whenVisible(svg, () => fillRing(svg, 0)));
    if (root.matches("svg.ring")) whenVisible(root, () => fillRing(root, 0));
    root.querySelectorAll?.("figure.chart svg, svg.spark").forEach((svg) => whenVisible(svg, () => drawChart(svg, 0)));
  }
}

function flush() {
  scheduled = false;
  // Внешние узлы раньше вложенных: карточка появляется, а её цифра считается.
  const list = queue.filter((n, i) => queue.indexOf(n) === i && !queue.some((m) => m !== n && m.contains(n) && !seen.has(m)));
  queue = [];
  animate(list);
}

/** Включить движение на странице. Вызывается из каркаса один раз. */
export function startMotion(root = document.querySelector(".main") || document.body) {
  if (!root || reduce() || root.dataset.motion) return;
  root.dataset.motion = "on";
  // То, что уже нарисовано, проявляется вместе со страницей и не дёргается.
  root.querySelectorAll(ITEMS).forEach((n) => seen.add(n));
  new MutationObserver((records) => {
    for (const r of records) r.addedNodes.forEach(collect);
    if (queue.length && !scheduled) { scheduled = true; requestAnimationFrame(flush); }
  }).observe(root, { childList: true, subtree: true });
}
