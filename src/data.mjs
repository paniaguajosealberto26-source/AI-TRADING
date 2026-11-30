/**
 * Velas de 1 minuto de Twelve Data (API oficial; plan gratis: 8 consultas por
 * minuto y 800 al día). La llave va en el .env (TWELVEDATA_API_KEY) y viaja
 * por HTTPS como parámetro «apikey» (como lo pide Twelve Data) y en la
 * cabecera; la app nunca escribe la URL en sus registros.
 *
 * Una consulta trae hasta 5000 velas: se piden tramos de 3 días UTC y cada
 * día se guarda en SQLite; los días que ya terminaron no se vuelven a pedir.
 */

const BASE = process.env.TWELVEDATA_BASE ?? "https://api.twelvedata.com";
/** EURUSD → EUR/USD (como lo nombra Twelve Data). */
const symbolOf = (pair) => (/^[A-Z]{6}$/.test(pair) ? `${pair.slice(0, 3)}/${pair.slice(3)}` : pair);
const CHUNK_DAYS = 3;
/** Plan gratis: 8 consultas por minuto → una cada 8 s como mínimo. */
const MIN_GAP_MS = Number(process.env.TWELVEDATA_GAP_MS ?? 8000);

export class DataError extends Error {}

export function shiftDay(day, n) {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** PURA: URL de la consulta (la llave se agrega al pedir). */
export function rangeUrl(pair, fromDay, toDay) {
  const q = new URLSearchParams({
    symbol: symbolOf(pair),
    interval: "1min",
    start_date: `${fromDay} 00:00:00`,
    end_date: `${shiftDay(toDay, 1)} 00:00:00`,
    timezone: "UTC",
    order: "ASC",
    outputsize: "5000",
  });
  return `${BASE}/time_series?${q}`;
}

/** PURA: respuesta de Twelve Data → velas { t, o, h, l, c } (t en ms UTC). */
export function parseSeries(json) {
  if (json?.status === "error") {
    // 400 «No data is available» = fin de semana o feriado: no es un error.
    if (/no data/i.test(json.message ?? "")) return [];
    throw new DataError(json.code === 429 ? "Twelve Data: se alcanzó el límite de consultas; espera un minuto." : `Twelve Data: ${json.message ?? "error"}`);
  }
  return (json?.values ?? [])
    .map((v) => ({ t: Date.parse(`${v.datetime.replace(" ", "T")}Z`), o: Number(v.open), h: Number(v.high), l: Number(v.low), c: Number(v.close) }))
    .filter((k) => Number.isFinite(k.t) && Number.isFinite(k.o) && Number.isFinite(k.c));
}

/** Descarga un tramo de días UTC (con espera entre consultas y un reintento si pide esperar). */
export function makeFetcher(apiKey, fetchImpl = fetch) {
  let last = 0;
  return async function fetchRange(pair, fromDay, toDay) {
    if (!apiKey) throw new DataError("Falta la llave de Twelve Data (TWELVEDATA_API_KEY en el .env).");
    for (let attempt = 0; ; attempt++) {
      const wait = last + MIN_GAP_MS - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      last = Date.now();
      const url = `${rangeUrl(pair, fromDay, toDay)}&apikey=${encodeURIComponent(apiKey)}`;
      const res = await fetchImpl(url, {
        headers: { authorization: `apikey ${apiKey}` },
        signal: AbortSignal.timeout(30000),
      }).catch((e) => {
        throw new DataError(`No se pudo contactar a Twelve Data (${e.message})`);
      });
      const json = await res.json().catch(() => null);
      const limited = res.status === 429 || json?.code === 429;
      if (limited && attempt === 0) {
        await new Promise((r) => setTimeout(r, 61_000));
        continue;
      }
      if (!json) throw new DataError(`Twelve Data respondió ${res.status}`);
      return parseSeries(json);
    }
  };
}

/** Caché de días en SQLite: lo que ya terminó no se vuelve a descargar. */
export function makeCandleStore(db, fetchRange) {
  db.exec(`CREATE TABLE IF NOT EXISTS candles_day (
    pair TEXT NOT NULL, day TEXT NOT NULL, data TEXT NOT NULL, final INTEGER NOT NULL, fetched_at INTEGER NOT NULL,
    PRIMARY KEY (pair, day))`);
  const get = db.prepare("SELECT data, final, fetched_at FROM candles_day WHERE pair = ? AND day = ?");
  const put = db.prepare("INSERT OR REPLACE INTO candles_day (pair, day, data, final, fetched_at) VALUES (?, ?, ?, ?, ?)");

  const fresh = (hit) => hit && (hit.final || Date.now() - hit.fetched_at < 15 * 60_000);

  /** Velas de varios días locales (cada día local toca dos días UTC). */
  async function range(pair, localDays) {
    const today = new Date().toISOString().slice(0, 10);
    const utc = new Set();
    for (const d of localDays) for (const x of [shiftDay(d, -1), d, shiftDay(d, 1)]) if (x <= today) utc.add(x);
    const days = [...utc].sort();

    // Los que faltan, en tramos de días seguidos.
    const missing = days.filter((d) => !fresh(get.get(pair, d)));
    const chunks = [];
    for (const d of missing) {
      const c = chunks.at(-1);
      if (c && c.length < CHUNK_DAYS && shiftDay(c.at(-1), 1) === d) c.push(d);
      else chunks.push([d]);
    }
    for (const c of chunks) {
      const candles = await fetchRange(pair, c[0], c.at(-1));
      for (const d of c) {
        const mine = candles.filter((k) => new Date(k.t).toISOString().slice(0, 10) === d);
        // Un día ya pasado es final si trajo velas o si ya pasaron 2 días (fin de semana).
        const final = d < today && (mine.length > 0 || d < shiftDay(today, -2));
        put.run(pair, d, JSON.stringify(mine), final ? 1 : 0, Date.now());
      }
    }
    const all = [];
    for (const d of days) all.push(...JSON.parse(get.get(pair, d)?.data ?? "[]"));
    return all;
  }

  return { range };
}
