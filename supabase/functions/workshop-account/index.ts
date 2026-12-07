/**
 * Логины цехов и сотрудников. Завести логин и сменить пароль можно только с серверным
 * ключом, а на сайте его нет и быть не может, поэтому это отдельная функция.
 * Вызывает её администратор; кто звонит, проверяется здесь же.
 */
const URL_ = Deno.env.get("SUPABASE_URL")!;
const KEY = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}").default || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const DOMAIN = "ceh.invalid";   // почты у логина нет, писем туда не бывает
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, apikey, content-type",
  "access-control-allow-methods": "POST, OPTIONS" };

const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "content-type": "application/json" } });
class Refuse extends Error { constructor(message: string, public status = 400) { super(message); } }

async function server(path: string, init: RequestInit = {}) {
  // Новые ключи sb_secret_ передаются только в apikey, старый — ещё и в Authorization.
  const auth: Record<string, string> = KEY.startsWith("sb_") ? {} : { authorization: `Bearer ${KEY}` };
  const r = await fetch(`${URL_}${path}`, { ...init, headers: { apikey: KEY, ...auth, "content-type": "application/json",
    prefer: "return=representation", ...(init.headers || {}) } });
  const json = await r.json().catch(() => null);
  if (!r.ok) throw new Refuse(json?.msg || json?.message || `сервер ответил ${r.status}`, r.status === 422 ? 422 : 400);
  return json;
}

async function admin(req: Request) {
  const r = await fetch(`${URL_}/auth/v1/user`, { headers: { apikey: KEY, authorization: req.headers.get("authorization") || "" } });
  if (!r.ok) throw new Refuse("войдите снова", 401);
  const { id } = await r.json();
  const [p] = await server(`/rest/v1/profiles?user_id=eq.${id}&select=is_admin,active`);
  if (!p?.is_admin || !p.active) throw new Refuse("нет прав", 403);
}

const loginOf = (v: unknown) => {
  const login = String(v || "").trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{2,29}$/.test(login)) throw new Refuse("логин: от 3 до 30 латинских букв и цифр");
  return login;
};

/** Завести вход по логину: служебный адрес без почты, сразу подтверждённый. */
async function newLogin(login: string, pass: string, profile: Record<string, unknown>) {
  let user;
  try {
    user = await server("/auth/v1/admin/users", { method: "POST",
      body: JSON.stringify({ email: `${login}@${DOMAIN}`, password: password(pass), email_confirm: true }) });
  } catch (err) {
    if (err instanceof Refuse && err.status === 422) throw new Refuse(/registered|exists/i.test(err.message) ? "такой логин уже есть" : err.message);
    throw err;
  }
  try {
    await server("/rest/v1/profiles", { method: "POST",
      body: JSON.stringify({ user_id: user.id, email: `${login}@${DOMAIN}`, ...profile }) });
  } catch (err) {
    await server(`/auth/v1/admin/users/${user.id}`, { method: "DELETE" }).catch(() => {});
    throw err;
  }
}

const password = (v: unknown) => {
  if (typeof v !== "string" || v.length < 8 || v.length > 72) throw new Refuse("пароль — от 8 до 72 знаков");
  return v;
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  try {
    if (req.method !== "POST") throw new Refuse("только POST", 405);
    await admin(req);
    const body = await req.json().catch(() => ({}));
    if (body.action === "create") {
      const login = loginOf(body.login);
      const shop = String(body.workshop || "");
      const [w] = await server(`/rest/v1/records?kind=eq.workshop&part=eq.main&id=eq.${encodeURIComponent(shop)}&select=id`);
      if (!w) throw new Refuse("такого цеха нет");
      await newLogin(login, body.password, { name: login, workshop: shop });
      return reply({ ok: true });
    }
    if (body.action === "create_staff") {
      // Сотрудник без почты: входит логином и паролем на обычной странице входа,
      // разделы ему открывают в «Людях», как всем.
      const login = loginOf(body.login);
      const name = String(body.name || "").trim().slice(0, 80) || login;
      await newLogin(login, body.password, { name });
      return reply({ ok: true });
    }
    if (body.action === "password") {
      const id = String(body.person || "");
      if (!/^[0-9a-f-]{36}$/.test(id)) throw new Refuse("неизвестный логин");
      // Пароль меняется только у входа по логину (цеха и сотрудники без почты):
      // у вошедших через Google пароля здесь нет. Администратору — только сам.
      const [p] = await server(`/rest/v1/profiles?user_id=eq.${id}&email=like.*${encodeURIComponent("@" + DOMAIN)}&is_admin=is.false&select=user_id`);
      if (!p) throw new Refuse("такого логина нет");
      await server(`/auth/v1/admin/users/${id}`, { method: "PUT", body: JSON.stringify({ password: password(body.password) }) });
      return reply({ ok: true });
    }
    throw new Refuse("неизвестное действие");
  } catch (err) {
    if (err instanceof Refuse) return reply({ message: err.message }, err.status);
    console.error(err);
    return reply({ message: "сервер не справился, попробуйте ещё раз" }, 500);
  }
});
