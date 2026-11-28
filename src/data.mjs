import { spawnSync } from "node:child_process";

/**
 * Velas de 1 minuto de Dukascopy (gratis, sin llave): un archivo por día UTC,
 * comprimido con LZMA, con registros de 24 bytes:
 *   segundos desde las 00:00 UTC, apertura, cierre, mínimo, máximo (enteros
 *   big-endian = precio × escala) y volumen (float32).
 * El mes de la URL empieza en 0 (noviembre = 10).
 */

const BASE = process.env.DUKASCOPY_BASE ?? "https://datafeed.dukascopy.com/datafeed";
const SCALE = { EURUSD: 1e5, GBPUSD: 1e5, USDJPY: 1e3, EURJPY: 1e3 };

/** PURA: URL del archivo de velas M1 de un día UTC. */
export function dayUrl(pair, dayUtc) {
  const [y, m, d] = dayUtc.split("-").map(Number);
  return `${BASE}/${pair}/${y}/${String(m - 1).padStart(2, "0")}/${String(d).padStart(2, "0")}/BID_candles_min_1.bi5`;
}

/** PURA: registros binarios → velas { t, o, h, l, c }. */
export function parseCandles(buf, pair, dayUtc) {
  const scale = SCALE[pair] ?? 1e5;
  const start = Date.parse(`${dayUtc}T00:00:00Z`);
  const out = [];
  for (let i = 0; i + 24 <= buf.length; i += 24) {
    const sec = buf.readUInt32BE(i);
    const o = buf.readUInt32BE(i + 4) / scale;
    const c = buf.readUInt32BE(i + 8) / scale;
    const l = buf.readUInt32BE(i + 12) / scale;
    const h = buf.readUInt32BE(i + 16) / scale;
    const v = buf.readFloatBE(i + 20);
    // Minutos sin operaciones (mercado cerrado) vienen planos y sin volumen.
    if (v <= 0 && o === c && h === l) continue;
    out.push({ t: start + sec * 1000, o, h, l, c });
  }
  return out;
}

/** LZMA → binario, con el `xz` del sistema (sin dependencias de npm). */
export function unlzma(buf) {
  if (!buf.length) return Buffer.alloc(0);
  const r = spawnSync("xz", ["--decompress", "--stdout", "--format=lzma"], { input: buf, maxBuffer: 16 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`No se pudo descomprimir: ${r.stderr?.toString().trim() || r.status}`);
  return r.stdout;
}

/**
 * Descarga las velas de un día UTC. Devuelve { candles, final }: `final` dice
 * si el día ya terminó y no va a cambiar (se puede guardar para siempre).
 */
export async function fetchDay(pair, dayUtc, fetchImpl = fetch) {
  const today = new Date().toISOString().slice(0, 10);
  if (dayUtc >= today) return { candles: [], final: false };
  const res = await fetchImpl(dayUrl(pair, dayUtc), { signal: AbortSignal.timeout(20000) });
  const yesterday = shiftDay(today, -1);
  if (res.status === 404) return { candles: [], final: dayUtc < shiftDay(today, -2) };
  if (!res.ok) throw new Error(`Dukascopy respondió ${res.status}`);
  const raw = Buffer.from(await res.arrayBuffer());
  const candles = parseCandles(unlzma(raw), pair, dayUtc);
  // Ayer puede publicarse tarde: es final con datos y pasadas las 06:00 UTC.
  return { candles, final: dayUtc < yesterday || (candles.length > 0 && new Date().getUTCHours() >= 6) };
}

export function shiftDay(day, n) {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Caché de días en SQLite: lo final no se vuelve a descargar. */
export function makeCandleStore(db, fetcher = fetchDay) {
  db.exec(`CREATE TABLE IF NOT EXISTS candles_day (
    pair TEXT NOT NULL, day TEXT NOT NULL, data TEXT NOT NULL, final INTEGER NOT NULL, fetched_at INTEGER NOT NULL,
    PRIMARY KEY (pair, day))`);
  const get = db.prepare("SELECT data, final, fetched_at FROM candles_day WHERE pair = ? AND day = ?");
  const put = db.prepare("INSERT OR REPLACE INTO candles_day (pair, day, data, final, fetched_at) VALUES (?, ?, ?, ?, ?)");

  async function day(pair, dayUtc) {
    const hit = get.get(pair, dayUtc);
    // No final: se reintenta cada 20 min como mucho.
    if (hit && (hit.final || Date.now() - hit.fetched_at < 20 * 60_000)) return JSON.parse(hit.data);
    const { candles, final } = await fetcher(pair, dayUtc);
    put.run(pair, dayUtc, JSON.stringify(candles), final ? 1 : 0, Date.now());
    return candles;
  }

  /** Velas de varios días locales (cada día local toca dos días UTC). */
  async function range(pair, localDays) {
    const utc = new Set();
    for (const d of localDays) {
      utc.add(shiftDay(d, -1));
      utc.add(d);
      utc.add(shiftDay(d, 1));
    }
    const all = [];
    for (const d of [...utc].sort()) all.push(...(await day(pair, d)));
    return all;
  }

  return { day, range };
}
