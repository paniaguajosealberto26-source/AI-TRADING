// Prueba de punta a punta: Twelve Data de mentira + la app real + navegador.
// Uso: node scripts/e2e.mjs  (con Playwright instalado aparte)
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
// Playwright viene instalado aparte (no es dependencia de la app).
const { chromium } = createRequire(import.meta.url)("playwright");

let fails = 0;
const ok = (n, c, extra = "") => { if (!c) fails++; console.log(`${c ? "✓" : "✗"} ${n}${c ? "" : " " + extra}`); };

// --- Twelve Data de mentira: 05:19 RD (09:19 UTC) siempre verde, 05:38 (09:38) siempre roja.
let requests = 0;
let badAuth = 0;
const mock = createServer((req, res) => {
  requests++;
  const u = new URL(req.url, "http://x");
  // Como Twelve Data: la llave en el parámetro «apikey».
  if (u.searchParams.get("apikey") !== "llave-de-prueba") {
    badAuth++;
    res.writeHead(401, { "content-type": "application/json" });
    return res.end(JSON.stringify({ status: "error", code: 401, message: "Invalid API key" }));
  }
  if (u.pathname !== "/time_series" || u.searchParams.get("symbol") !== "EUR/USD") { res.writeHead(404); return res.end(); }
  const from = Date.parse(`${u.searchParams.get("start_date").replace(" ", "T")}Z`);
  const to = Date.parse(`${u.searchParams.get("end_date").replace(" ", "T")}Z`);
  const values = [];
  let price = 1.05;
  for (let t = from; t < to && t < Date.now(); t += 60000) {
    const d = new Date(t);
    if (d.getUTCDay() === 6) continue; // sábado sin mercado
    const i = d.getUTCHours() * 60 + d.getUTCMinutes();
    const seed = (d.getUTCDate() * 131 + i * 7919) % 97;
    let move = seed < 48 ? 0.00003 : seed < 96 ? -0.00003 : 0;
    if (i === 9 * 60 + 19) move = 0.00005;
    if (i === 9 * 60 + 38) move = -0.00005;
    const o = price, c = price + move;
    values.push({ datetime: d.toISOString().slice(0, 19).replace("T", " "), open: o.toFixed(5), high: (Math.max(o, c) + 0.00001).toFixed(5), low: (Math.min(o, c) - 0.00001).toFixed(5), close: c.toFixed(5) });
    price = c;
  }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(values.length ? { meta: { symbol: "EUR/USD" }, values, status: "ok" } : { status: "error", code: 400, message: "No data is available on the specified dates." }));
}).listen(0);
await new Promise((r) => mock.once("listening", r));
const MOCK_URL = `http://127.0.0.1:${mock.address().port}`;

// --- La app.
const PORT = 3199;
const app = spawn("node", ["src/server.mjs"], {
  env: { ...process.env, PORT: String(PORT), SENALES_PASSWORD: "clave-prueba-123", SESSION_SECRET: "secreto-de-prueba-1234567890", TWELVEDATA_BASE: MOCK_URL, TWELVEDATA_API_KEY: "llave-de-prueba", TWELVEDATA_GAP_MS: "50", COOKIE_SECURE: "0", DB_PATH: join(mkdtempSync(join(tmpdir(), "senales-")), "t.db") },
  stdio: ["ignore", "pipe", "pipe"],
});
let log = "";
app.stdout.on("data", (d) => (log += d));
app.stderr.on("data", (d) => (log += d));
const B = `http://127.0.0.1:${PORT}`;
for (let i = 0; i < 50; i++) {
  if (await fetch(`${B}/health`).then((r) => r.ok).catch(() => false)) break;
  await new Promise((r) => setTimeout(r, 200));
}

try {
  let r = await fetch(`${B}/api/lists`);
  ok("sin sesión la API no responde datos (401)", r.status === 401);

  const b = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
  const ctx = await b.newContext({ viewport: { width: 1280, height: 900 }, permissions: ["clipboard-read", "clipboard-write"] });
  const p = await ctx.newPage();
  await p.goto(B);
  await p.waitForSelector("#loginForm");
  await p.fill("#password", "incorrecta");
  await p.click("#loginForm button");
  await p.waitForSelector("#loginError:not([hidden])");
  ok("contraseña incorrecta: lo dice", (await p.textContent("#loginError")).includes("incorrecta"));
  await p.fill("#password", "clave-prueba-123");
  await p.click("#loginForm button");
  await p.waitForSelector("#app:not([hidden])");
  ok("entra con la contraseña", true);

  // Lista para AYER (ya pasó: se puede verificar).
  const ayer = new Date(Date.now() - 86400000);
  if (ayer.getUTCDay() === 0) ayer.setUTCDate(ayer.getUTCDate() - 2);
  if (ayer.getUTCDay() === 6) ayer.setUTCDate(ayer.getUTCDate() - 1);
  const day = ayer.toISOString().slice(0, 10);
  await p.fill("#targetDay", day);
  await p.selectOption("#minPercent", "100");
  await p.fill("#from", "05:00");
  await p.fill("#to", "06:00");
  await p.click("#genBtn");
  await p.waitForSelector("#result:not([hidden])", { timeout: 30000 });
  const sigs = await p.locator("[data-testid=senal]").allInnerTexts();
  ok("catálogo: 05:19 CALL y 05:38 PUT al 100 %", sigs.some((s) => s.includes("CALL") && s.includes("05:19") && s.includes("100%")) && sigs.some((s) => s.includes("PUT") && s.includes("05:38")), sigs.join(" | "));
  ok("respeta el horario 05:00–06:00", sigs.every((s) => /05:\d\d/.test(s)), sigs.join(" | "));
  ok("verificada contra la vela real del día", sigs.some((s) => s.includes("05:19") && s.includes("WIN")), sigs.join(" | "));
  await p.click("#copy");
  const clip = await p.evaluate(() => navigator.clipboard.readText());
  ok("copia la lista en el formato del bot", clip.split("\n").includes("EURUSD,CALL,05:19,1") && clip.split("\n").includes("EURUSD,PUT,05:38,1"), clip);
  await p.screenshot({ path: process.env.SHOT ?? "/tmp/senales.png", fullPage: true });

  // 5 minutos.
  await p.click("#expiry button[data-e='5']");
  await p.selectOption("#minPercent", "70");
  await p.fill("#from", "00:00");
  await p.fill("#to", "23:59");
  await p.click("#genBtn");
  await p.waitForFunction(() => document.querySelector("#resultTitle")?.textContent.includes("5 min"), null, { timeout: 30000 });
  const lines = (await p.evaluate(() => fetch("/api/lists").then((r) => r.json()))).lists;
  ok("lista de 5 minutos generada (horarios múltiplos de 5)", lines[0].expiry === 5);
  const five = await p.locator("[data-testid=senal] .time").allInnerTexts();
  ok("…todas a minutos múltiplos de 5", five.length > 0 && five.every((t) => Number(t.slice(3)) % 5 === 0), five.slice(0, 6).join(","));

  // Historial y estadística global.
  await p.click("#refresh");
  await p.waitForTimeout(500);
  ok("historial con 2 listas", (await p.locator(".item").count()) === 2);
  const overall = await p.textContent("#overall");
  ok("estadística global con acierto real", /verificadas/.test(overall) && /%/.test(overall), overall);

  // Abrir del historial y eliminar.
  await p.locator(".item").nth(1).click();
  await p.waitForFunction(() => document.querySelector("#resultTitle")?.textContent.includes("1 min"));
  p.once("dialog", (d) => d.accept());
  await p.click("#delete");
  await p.waitForTimeout(500);
  ok("eliminar lista", (await p.locator(".item").count()) === 1);

  // Caché: generar otra vez no vuelve a descargar los días ya guardados.
  const before = requests;
  await p.click("#genBtn");
  await p.waitForTimeout(1500);
  ok("los días ya descargados salen de la caché", requests - before <= 1, `${requests - before} descargas nuevas`);
  ok("la llave siempre va en la consulta", badAuth === 0, badAuth);

  // Celular.
  const m = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const mp = await m.newPage();
  await mp.goto(B);
  await mp.fill("#password", "clave-prueba-123");
  await mp.click("#loginForm button");
  await mp.waitForSelector("#app:not([hidden])");
  const overflow = await mp.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  ok("en el celular no hay scroll horizontal", !overflow);
  await mp.locator(".item").first().click();
  await mp.waitForSelector("#result:not([hidden])");
  await mp.screenshot({ path: (process.env.SHOT ?? "/tmp/senales.png").replace(".png", "-movil.png"), fullPage: true });

  // Cerrar sesión.
  await p.click("#logout");
  await p.waitForSelector("#login:not([hidden])");
  r = await p.evaluate(() => fetch("/api/lists").then((x) => x.status));
  ok("salir cierra la sesión", r === 401, r);
  await b.close();
} finally {
  app.kill();
  mock.close();
}
if (fails) console.log(log);
console.log(fails ? `\n${fails} FALLAS` : "\nTODO VERDE");
process.exit(fails ? 1 : 0);
