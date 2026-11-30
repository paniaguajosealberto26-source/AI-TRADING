import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { mkdirSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { makeCandleStore, makeFetcher } from "./data.mjs";
import { EXPIRIES, PAIRS, makeService } from "./service.mjs";
import { makeImports } from "./imports.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.PORT ?? 3100);
const TZ = process.env.SENALES_TZ ?? "America/Santo_Domingo";
const PASSWORD = process.env.SENALES_PASSWORD ?? "";
const SECRET = process.env.SESSION_SECRET ?? "";
const DB_PATH = process.env.DB_PATH ?? join(ROOT, "data", "senales.db");

if (!process.env.TWELVEDATA_API_KEY) console.warn("Aviso: falta TWELVEDATA_API_KEY: no se podrán descargar velas.");
if (PASSWORD.length < 8 || SECRET.length < 16) {
  console.error("Falta SENALES_PASSWORD (8+ caracteres) o SESSION_SECRET (16+) en el .env");
  process.exit(1);
}

mkdirSync(dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec("PRAGMA journal_mode = WAL");
const store = makeCandleStore(db, makeFetcher(process.env.TWELVEDATA_API_KEY ?? ""));
const svc = makeService(db, store, { tz: TZ });
const imp = makeImports(db, store, { tz: TZ });

// --- Sesión: cookie firmada (un solo usuario, la contraseña del .env) ---------
const DAY = 86400_000;
const sign = (v) => createHmac("sha256", SECRET).update(v).digest("base64url");
const makeCookie = () => {
  const exp = Date.now() + 30 * DAY;
  return `s=${exp}.${sign(String(exp))}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 86400}${process.env.COOKIE_SECURE === "0" ? "" : "; Secure"}`;
};
function authed(req) {
  const m = /(?:^|;\s*)s=(\d+)\.([\w-]+)/.exec(req.headers.cookie ?? "");
  if (!m || Number(m[1]) < Date.now()) return false;
  const a = Buffer.from(m[2]);
  const b = Buffer.from(sign(m[1]));
  return a.length === b.length && timingSafeEqual(a, b);
}
const same = (a, b) => {
  const x = createHmac("sha256", SECRET).update(a).digest();
  const y = createHmac("sha256", SECRET).update(b).digest();
  return timingSafeEqual(x, y);
};
const attempts = new Map();
function tooMany(ip) {
  const now = Date.now();
  const list = (attempts.get(ip) ?? []).filter((t) => now - t < 15 * 60_000);
  attempts.set(ip, list);
  return list.length >= 10;
}

// --- HTTP ---------------------------------------------------------------------
const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers });
  res.end(JSON.stringify(body));
};
async function body(req) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 60_000) throw new Error("demasiado grande");
  }
  return raw ? JSON.parse(raw) : {};
}
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml" };

async function handle(req, res) {
  const url = new URL(req.url, "http://x");
  const p = url.pathname;
  const ip = req.headers["x-forwarded-for"]?.split(",")[0]?.trim() || req.socket.remoteAddress || "";

  if (p === "/health") return json(res, 200, { ok: true });

  if (p === "/api/login" && req.method === "POST") {
    if (tooMany(ip)) return json(res, 429, { error: "Demasiados intentos. Espera 15 minutos." });
    const { password } = await body(req).catch(() => ({}));
    if (typeof password !== "string" || !same(password, PASSWORD)) {
      attempts.get(ip).push(Date.now());
      return json(res, 401, { error: "Contraseña incorrecta" });
    }
    return json(res, 200, { ok: true }, { "set-cookie": makeCookie() });
  }
  if (p === "/api/logout" && req.method === "POST") return json(res, 200, { ok: true }, { "set-cookie": "s=; Path=/; Max-Age=0" });

  if (p.startsWith("/api/")) {
    if (!authed(req)) return json(res, 401, { error: "Inicia sesión" });
    // Solo peticiones de esta misma página (sin CSRF desde otros sitios).
    if (req.method !== "GET" && req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin") return json(res, 403, { error: "Origen no permitido" });
    try {
      if (p === "/api/config" && req.method === "GET") return json(res, 200, { pairs: PAIRS, expiries: EXPIRIES, tz: TZ, today: svc.today() });
      if (p === "/api/lists" && req.method === "GET") return json(res, 200, { lists: svc.listAll(), overall: svc.overall() });
      if (p === "/api/lists" && req.method === "POST") return json(res, 201, await svc.generate(await body(req)));
      const m = /^\/api\/lists\/([a-f0-9]{16})$/.exec(p);
      if (m && req.method === "GET") {
        await svc.verifyList(m[1]).catch(() => {});
        const l = svc.getList(m[1]);
        return l ? json(res, 200, l) : json(res, 404, { error: "No existe" });
      }
      if (m && req.method === "DELETE") return svc.remove(m[1]) ? json(res, 200, { ok: true }) : json(res, 404, { error: "No existe" });

      // Listas importadas (iqsinais u otro catalogador).
      if (p === "/api/imports" && req.method === "GET") return json(res, 200, { imports: imp.list(), overall: imp.overall() });
      if (p === "/api/imports" && req.method === "POST") return json(res, 201, await imp.create(await body(req)));
      const mi = /^\/api\/imports\/([a-f0-9]{16})(\/mark)?$/.exec(p);
      if (mi && !mi[2] && req.method === "GET") {
        await imp.verify(mi[1]).catch(() => {});
        const l = imp.get(mi[1]);
        return l ? json(res, 200, l) : json(res, 404, { error: "No existe" });
      }
      if (mi && !mi[2] && req.method === "DELETE") return imp.remove(mi[1]) ? json(res, 200, { ok: true }) : json(res, 404, { error: "No existe" });
      if (mi && mi[2] && req.method === "POST") {
        const b = await body(req);
        return imp.mark(mi[1], b.signalId, b.result) ? json(res, 200, imp.get(mi[1])) : json(res, 404, { error: "No existe" });
      }
      return json(res, 404, { error: "No existe" });
    } catch (e) {
      console.error("[api]", p, e);
      return json(res, 502, { error: e instanceof Error ? e.message : "Error" });
    }
  }

  // Archivos de la página.
  const file = p === "/" ? "index.html" : p.slice(1);
  if (!/^[\w.-]+$/.test(file)) return json(res, 404, { error: "No existe" });
  try {
    const data = await readFile(join(ROOT, "public", file));
    res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": "no-cache" });
    res.end(data);
  } catch {
    json(res, 404, { error: "No existe" });
  }
}

createServer((req, res) => {
  handle(req, res).catch((e) => {
    console.error(e);
    if (!res.headersSent) json(res, 500, { error: "Error interno" });
  });
}).listen(PORT, () => console.log(`Señales escuchando en :${PORT} (${TZ})`));

// Verificación automática cada 30 minutos.
const verifyAll = async () => {
  await svc.verifyPending().catch((e) => console.error("[verificar]", e.message));
  await imp.verifyPending().catch((e) => console.error("[verificar importadas]", e.message));
};
setInterval(() => void verifyAll(), 30 * 60_000);
setTimeout(() => void verifyAll(), 10_000);
