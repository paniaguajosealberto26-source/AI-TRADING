/**
 * Catalogador de señales — funciones PURAS (sin red ni base de datos).
 *
 * Idea: para cada horario del día (05:00, 05:01… o cada 5/15 min) se mira de
 * qué color cerró esa vela en los últimos N días hábiles. Si casi siempre fue
 * verde → CALL; si casi siempre roja → PUT. Luego, al día siguiente, se
 * verifica qué pasó de verdad (sin gale y con G1).
 */

/** Vela de 1 minuto: { t: epoch ms (UTC) de apertura, o, h, l, c }. */

const fmtCache = new Map();
function partsFormatter(tz) {
  if (!fmtCache.has(tz)) {
    fmtCache.set(
      tz,
      new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    );
  }
  return fmtCache.get(tz);
}

/** Fecha local (YYYY-MM-DD) y minuto del día (0–1439) de un instante en la zona dada. */
export function localParts(ms, tz) {
  const p = Object.fromEntries(partsFormatter(tz).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, minute: Number(p.hour) * 60 + Number(p.minute) };
}

/** "05:19" ↔ 319 */
export const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
export function toMinute(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s).trim());
  if (!m) return null;
  const v = Number(m[1]) * 60 + Number(m[2]);
  return v >= 0 && v < 1440 ? v : null;
}

/**
 * Agrupa velas M1 en velas de `expiry` minutos por día local:
 * Map<día, Map<minuto de inicio, { o, c }>>. Una vela de 5/15 min necesita al
 * menos el 60 % de sus minutos (si no, ese horario no cuenta ese día).
 */
export function bucketize(candles, expiry, tz) {
  const days = new Map();
  const acc = new Map();
  for (const k of [...candles].sort((a, b) => a.t - b.t)) {
    const { day, minute } = localParts(k.t, tz);
    const slot = minute - (minute % expiry);
    const key = `${day}|${slot}`;
    const cur = acc.get(key);
    if (cur) {
      cur.c = k.c;
      cur.n++;
    } else {
      acc.set(key, { day, slot, o: k.o, c: k.c, n: 1 });
    }
  }
  const need = Math.max(1, Math.ceil(expiry * 0.6));
  for (const v of acc.values()) {
    if (v.n < need) continue;
    if (!days.has(v.day)) days.set(v.day, new Map());
    days.get(v.day).set(v.slot, { o: v.o, c: v.c });
  }
  return days;
}

/** Color de una vela: 1 verde (CALL), -1 roja (PUT), 0 empate. */
export const direction = (k) => (k.c > k.o ? 1 : k.c < k.o ? -1 : 0);

/**
 * Catálogo: los horarios cuyo color se repitió en al menos `minPercent` % de
 * los días con datos. `days`: los días a usar (más recientes primero).
 */
export function catalog(buckets, days, { expiry, minPercent = 80, minSamples, fromMinute = 0, toMinute: to = 1439 }) {
  const need = minSamples ?? Math.max(3, Math.ceil(days.length * 0.8));
  const out = [];
  for (let slot = 0; slot < 1440; slot += expiry) {
    if (slot < fromMinute || slot > to) continue;
    let up = 0;
    let down = 0;
    let total = 0;
    for (const d of days) {
      const k = buckets.get(d)?.get(slot);
      if (!k) continue;
      total++;
      const dir = direction(k);
      if (dir > 0) up++;
      else if (dir < 0) down++;
    }
    if (total < need) continue;
    const best = up >= down ? { dir: "CALL", wins: up } : { dir: "PUT", wins: down };
    const pct = Math.round((best.wins / total) * 100);
    if (pct >= minPercent) out.push({ minute: slot, time: hhmm(slot), dir: best.dir, wins: best.wins, total, pct });
  }
  return out;
}

/** "EURUSD,CALL,05:19,1" */
export const formatLine = (pair, s, expiry) => `${pair},${s.dir},${s.time},${expiry}`;

/**
 * Resultado de una señal con las velas del día: win, loss o empate, y si se
 * ganó en el G1 (la vela siguiente, misma dirección) cuando la primera perdió.
 * null = todavía no hay datos de ese horario.
 */
export function verifySignal(dayBuckets, minute, dir, expiry) {
  const k = dayBuckets?.get(minute);
  if (!k) return null;
  const want = dir === "CALL" ? 1 : -1;
  const d = direction(k);
  const result = d === 0 ? "empate" : d === want ? "win" : "loss";
  let g1 = null;
  if (result !== "win") {
    const n = dayBuckets.get(minute + expiry);
    if (n) g1 = direction(n) === want ? "win" : "loss";
  }
  return { result, g1 };
}

/** Porcentajes de una lista ya verificada. */
export function summarize(rows) {
  const done = rows.filter((r) => r.result);
  const wins = done.filter((r) => r.result === "win").length;
  const empates = done.filter((r) => r.result === "empate").length;
  const g1 = done.filter((r) => r.result === "win" || r.g1 === "win").length;
  const decided = done.length - empates;
  return {
    total: rows.length,
    verificadas: done.length,
    wins,
    losses: done.filter((r) => r.result === "loss").length,
    empates,
    pct: decided ? Math.round((wins / decided) * 100) : null,
    pctG1: done.length ? Math.round((g1 / done.length) * 100) : null,
  };
}

/** Días hábiles de forex antes de `target` (sin sábados; domingo casi sin velas). */
export function previousDays(target, n) {
  const out = [];
  const d = new Date(`${target}T12:00:00Z`);
  while (out.length < n && out.length < 400) {
    d.setUTCDate(d.getUTCDate() - 1);
    const wd = d.getUTCDay();
    if (wd === 6 || wd === 0) continue;
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}
