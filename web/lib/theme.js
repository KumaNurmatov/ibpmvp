/*
 * Тема страницы. Обычный скрипт, а не модуль: он стоит в <head> и ставит
 * тему до первой отрисовки, иначе тёмная страница каждый раз мигала бы белым.
 * Выбор хранится в браузере; пока его не сделали — как в системе.
 */
(function () {
  var KEY = "ibp.theme";
  var root = document.documentElement;
  var system = window.matchMedia("(prefers-color-scheme: dark)");
  function saved() {
    try { return localStorage.getItem(KEY); } catch (e) { return null; }
  }
  function apply() {
    var t = saved();
    root.dataset.theme = t === "dark" || t === "light" ? t : (system.matches ? "dark" : "light");
  }
  apply();
  system.addEventListener("change", apply);
  window.ibpTheme = {
    toggle: function () {
      var next = root.dataset.theme === "dark" ? "light" : "dark";
      try { localStorage.setItem(KEY, next); } catch (e) { /* без памяти, но переключится */ }
      root.dataset.theme = next;
      return next;
    },
  };
})();
