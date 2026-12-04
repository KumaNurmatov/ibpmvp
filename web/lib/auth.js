/**
 * Вход и права. Сессия лежит в браузере, права приходят с сервера; спрятанная
 * кнопка — удобство, а настоящая проверка стоит в базе.
 */
import { SUPABASE_KEY, SUPABASE_URL } from "./config.js";

const SESSION = "ibp.session";
const VERIFIER = "ibp.verifier";
const INVITE = "ibp.invite";

export const SECTIONS = [["orders", "Заказы"], ["shipments", "Отправки"], ["documents", "Документы"],
  ["models", "Модели"], ["supplies", "Фурнитура"], ["requests", "Запросы на закуп"]];

const EMPTY = { signed: false, member: false, id: "", email: "", name: "", admin: false, money: false, workshop: "", grants: {} };
let me = EMPTY;
export const whoami = () => me;
/** Для тестов и страницы входа: поставить человека руками. */
export function setMe(value) { me = { ...EMPTY, ...value }; }

const get = (k) => { try { return localStorage.getItem(k) || ""; } catch { return ""; } };
const put = (k, v) => { try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch { /* без памяти */ } };

/** Есть ли у человека доступ к разделу: need — "view" или "edit". */
export function can(section, need = "view") {
  if (!me.member) return false;
  if (me.admin) return true;
  const level = me.grants[section];
  return level === "edit" || (need === "view" && level === "view");
}

const VIEW_ALL = SECTIONS.map(([k]) => k);
/** Зеркало private.allowed: можно ли этому человеку править такую часть. */
export function mayEdit(kind, part) {
  if (me.admin) return me.member;
  if (part === "money" && !me.money) return false;
  const any = (...s) => s.some((x) => can(x, "edit"));
  if (kind === "order" && part === "docs") return any("orders", "documents");
  if (kind === "order" || kind === "meta" || (kind === "workshop" && part === "main")) return any("orders");
  if (kind === "shipment" || kind === "carriage") return any("shipments");
  if (kind === "model") return any("models");
  if (kind === "supplier") return any("models", "supplies");
  if (kind === "supply" || (kind === "workshop" && part === "contacts")) return any("supplies");
  return false;
}

// ── запросы ─────────────────────────────────────────────────────────────

let session = null;
function keep(raw) {
  session = raw?.access_token ? {
    access_token: raw.access_token, refresh_token: raw.refresh_token,
    expires_at: raw.expires_at || Math.floor(Date.now() / 1000) + (raw.expires_in || 3600),
  } : null;
  put(SESSION, session ? JSON.stringify(session) : "");
}
function restore() {
  try { session = JSON.parse(get(SESSION) || "null"); } catch { session = null; }
}

async function call(path, body, headers = {}) {
  const response = await fetch(`${SUPABASE_URL}/auth/v1/${path}`, {
    method: "POST", headers: { apikey: SUPABASE_KEY, "content-type": "application/json", ...headers },
    body: JSON.stringify(body || {}),
  });
  const json = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new Error(json.msg || json.error_description || json.message || `сервер входа ответил ${response.status}`);
    err.status = response.status;
    throw err;
  }
  return json;
}

/** Живой ключ доступа; почти истёкший меняется, одна вкладка на всех. */
async function accessToken() {
  restore();
  if (!session) return "";
  if (session.expires_at - Date.now() / 1000 > 60) return session.access_token;
  const renew = async () => {
    restore();                              // другая вкладка могла успеть
    if (session && session.expires_at - Date.now() / 1000 > 60) return;
    if (!session) return;
    try {
      keep(await call("token?grant_type=refresh_token", { refresh_token: session.refresh_token }));
    } catch (err) {
      if (err.status >= 400 && err.status < 500) keep(null);   // вход отозван
      else throw err;                                          // нет сети — вход не теряем
    }
  };
  if (globalThis.navigator?.locks) await navigator.locks.request("ibp-refresh", renew); else await renew();
  return session?.access_token || "";
}

/** Запрос к базе от имени вошедшего. */
export async function api(path, { method = "GET", body, headers = {}, raw = false } = {}) {
  const token = await accessToken();
  if (!token) throw new Error("вход закончился — войдите снова");
  const response = await fetch(`${SUPABASE_URL}${path}`, {
    method, cache: "no-store",
    headers: { apikey: SUPABASE_KEY, authorization: `Bearer ${token}`,
      ...(body !== undefined && !raw ? { "content-type": "application/json" } : {}), ...headers },
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
  });
  if (!response.ok) {
    const json = await response.json().catch(() => ({}));
    const err = new Error(json.message || json.error || `сервер ответил ${response.status}`);
    err.code = json.code;
    throw err;
  }
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}
export const rpc = (name, args = {}) => api(`/rest/v1/rpc/${name}`, { method: "POST", body: args });

/** Логины цехов заводит серверная функция: нужен ключ, которого на сайте нет. */
export const workshopAccount = (body) => api("/functions/v1/workshop-account", { method: "POST", body });

// ── вход ────────────────────────────────────────────────────────────────

const b64 = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function challenge() {
  const verifier = b64(crypto.getRandomValues(new Uint8Array(48)));
  put(VERIFIER, verifier);
  return b64(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
}
const home = () => new URL("./login.html", location.href).href.split(/[?#]/)[0];

export async function providers() {
  const r = await fetch(`${SUPABASE_URL}/auth/v1/settings`, { headers: { apikey: SUPABASE_KEY } });
  return r.ok ? (await r.json()).external || {} : {};
}

export async function signInGoogle() {
  const q = new URLSearchParams({ provider: "google", redirect_to: home(), code_challenge: await challenge(), code_challenge_method: "s256" });
  location.href = `${SUPABASE_URL}/auth/v1/authorize?${q}`;
}
/** Логин цеха — без почты: у него служебный адрес, писем туда не бывает. */
export const loginEmail = (login) => {
  const s = String(login).trim().toLowerCase();
  return s.includes("@") ? s : `${s}@ceh.invalid`;
};
export async function signInEmail(email, password) {
  keep(await call("token?grant_type=password", { email: loginEmail(email), password }));
}
/** true — уже вошёл; false — ждём подтверждения из письма. */
export async function signUpEmail(email, password) {
  const r = await call(`signup?redirect_to=${encodeURIComponent(home())}`,
    { email, password, code_challenge: await challenge(), code_challenge_method: "s256" });
  if (r.access_token) keep(r);
  return Boolean(r.access_token);
}
/** Вернулись со страницы Google или из письма: меняем код на вход. */
export async function finishSignIn() {
  const q = new URLSearchParams(location.search);
  const failed = q.get("error_description") || new URLSearchParams(location.hash.slice(1)).get("error_description");
  const code = q.get("code");
  if (code || failed) history.replaceState(null, "", home());
  if (failed) throw new Error(failed);
  if (!code) return;
  const verifier = get(VERIFIER);
  if (!verifier) throw new Error("откройте ссылку в том же браузере, где начинали вход");
  put(VERIFIER, "");
  keep(await call("token?grant_type=pkce", { auth_code: code, code_verifier: verifier }));
}
export async function signOut(to = "./login.html") {
  try {
    const token = await accessToken();
    if (token) await call("logout?scope=local", {}, { authorization: `Bearer ${token}` });
  } catch { /* выйдем и без сервера */ }
  keep(null);
  location.href = typeof to === "string" ? to : "./login.html";
}

/** Приглашение из ссылки: запоминается до входа. В адресе не остаётся. */
export function takeInvite() {
  const token = new URLSearchParams(location.hash.slice(1)).get("invite");
  if (!token) return Boolean(get(INVITE));
  put(INVITE, token);
  history.replaceState(null, "", location.pathname + location.search);
  return true;
}
/** Приглашение, вставленное руками: подойдёт и ссылка целиком, и её хвост. */
export function inviteFrom(text) {
  const found = String(text).match(/(?:invite=|^\s*)([0-9a-f]{64})\s*$/i);
  if (found) put(INVITE, found[1]);
  return Boolean(found);
}
/** null — приглашения нет, true/false — сработало или нет. */
export async function redeem() {
  const token = get(INVITE);
  if (!token) return null;
  const ok = await rpc("redeem_invite", { token });
  put(INVITE, "");
  return ok;
}

/** Кто вошёл и что ему можно. */
export async function loadMe() {
  me = EMPTY;
  const token = await accessToken();
  if (!token) return me;
  const claims = JSON.parse(new TextDecoder().decode(Uint8Array.from(
    atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0))));
  const [[p], grants] = await Promise.all([
    api(`/rest/v1/profiles?user_id=eq.${claims.sub}`),
    api(`/rest/v1/grants?user_id=eq.${claims.sub}&select=section,level`),
  ]);
  me = { ...EMPTY, signed: true, id: claims.sub, email: claims.email || "",
    member: Boolean(p?.active), name: p?.name || "", admin: Boolean(p?.is_admin), money: Boolean(p?.is_admin || p?.can_money), workshop: p?.workshop || "",
    grants: Object.fromEntries(grants.map((g) => [g.section, g.level])) };
  return me;
}

/** Есть ли у вошедшего хоть один открытый раздел. */
export const anyAccess = () => VIEW_ALL.some((s) => can(s));
