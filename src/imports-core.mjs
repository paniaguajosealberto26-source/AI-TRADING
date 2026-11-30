/**
 * Importar listas de otros catalogadores (p. ej. iqsinais) — funciones PURAS.
 *
 * Formato de cada línea: PAR,CALL|PUT,HH:MM,EXPIRACIÓN  (p. ej.
 * «EURUSD,CALL,05:19,1» o «EURUSD-OTC,PUT,10:05,5»). Los pares con «OTC» en
 * el nombre son del broker: no hay velas públicas para comprobarlos.
 */
import { direction, hhmm, toMinute } from "./catalog.mjs";

/** «EURUSD-OTC», «eurusd_otc», «EUR/USD (OTC)» → { pair: "EURUSD", otc: true } */
export function parsePair(raw) {
  const s = String(raw).toUpperCase();
  const otc = /OTC/.test(s);
  const pair = s.replace(/OTC/g, "").replace(/[^A-Z]/g, "");
  return /^[A-Z]{6}$/.test(pair) ? { pair, otc } : null;
}

export function parseList(text) {
  const signals = [];
  const errors = [];
  const seen = new Set();
  String(text)
    .split(/\r?\n/)
    .forEach((line, i) => {
      const t = line.trim();
      if (!t) return;
      const parts = t.split(/[,;\t]/).map((x) => x.trim()).filter(Boolean);
      const p = parsePair(parts[0] ?? "");
      const dir = (parts[1] ?? "").toUpperCase();
      const minute = toMinute(parts[2] ?? "");
      const expiry = Number(parts[3] ?? 1);
      if (!p || !["CALL", "PUT"].includes(dir) || minute == null || !Number.isInteger(expiry) || expiry < 1 || expiry > 60) {
        errors.push({ line: i + 1, text: t.slice(0, 80) });
        return;
      }
      const key = `${p.pair}|${p.otc}|${minute}|${dir}|${expiry}`;
      if (seen.has(key)) return;
      seen.add(key);
      signals.push({ pair: p.pair, otc: p.otc, dir, minute, time: hhmm(minute), expiry });
    });
  return { signals: signals.sort((a, b) => a.minute - b.minute), errors };
}

/** Línea para copiar, como venía (con -OTC si es OTC). */
export const importLine = (s) => `${s.pair}${s.otc ? "-OTC" : ""},${s.dir},${s.time},${s.expiry}`;

/**
 * Dirección de la ventana [minuto, minuto + expiración) con velas M1 de un
 * día (Map minuto → {o, c}): apertura del primero, cierre del último. Exige
 * el 60 % de los minutos. null = sin datos.
 */
export function windowDir(day, minute, expiry) {
  if (!day) return null;
  let first = null;
  let last = null;
  let n = 0;
  for (let m = minute; m < minute + expiry; m++) {
    const k = day.get(m);
    if (!k) continue;
    if (!first) first = k;
    last = k;
    n++;
  }
  if (n < Math.max(1, Math.ceil(expiry * 0.6))) return null;
  return direction({ o: first.o, c: last.c });
}

/** Cómo le fue a esa señal en los días pasados (sin gale y con G1). */
export function scoreSignal(m1ByDay, days, minute, expiry, dir) {
  const want = dir === "CALL" ? 1 : -1;
  let wins = 0;
  let g1 = 0;
  let total = 0;
  for (const d of days) {
    const day = m1ByDay.get(d);
    const r = windowDir(day, minute, expiry);
    if (r == null) continue;
    total++;
    if (r === want) {
      wins++;
      g1++;
    } else if (windowDir(day, minute + expiry, expiry) === want) {
      g1++;
    }
  }
  return { wins, total, pct: total ? Math.round((wins / total) * 100) : null, g1Pct: total ? Math.round((g1 / total) * 100) : null };
}

/** Resultado real de la señal el día de la lista. */
export function verifyWindow(day, minute, dir, expiry) {
  const r = windowDir(day, minute, expiry);
  if (r == null) return null;
  const want = dir === "CALL" ? 1 : -1;
  const result = r === 0 ? "empate" : r === want ? "win" : "loss";
  let g1 = null;
  if (result !== "win") {
    const n = windowDir(day, minute + expiry, expiry);
    if (n != null) g1 = n === want ? "win" : "loss";
  }
  return { result, g1 };
}

/**
 * Decisión para el mercado real: confirmada si en nuestros datos acertó al
 * menos `threshold` %, descartada si no; sin datos si hay menos de 3 días.
 */
export function decideReal(score, threshold) {
  if (!score || score.total < 3 || score.pct == null) return "sin_datos";
  return score.pct >= threshold ? "confirmada" : "descartada";
}

/**
 * OTC: no hay velas públicas. Se usa lo que el usuario fue marcando antes
 * para ese par y esa hora (mínimo 5 resultados).
 */
export function decideOtc(history, threshold) {
  if (!history || history.total < 5) return "otc_sin_historial";
  return history.pct >= threshold ? "otc_confirmada" : "otc_baja";
}
