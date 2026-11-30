import { randomBytes } from "node:crypto";
import { bucketize, localParts, previousDays, summarize } from "./catalog.mjs";
import { decideOtc, decideReal, importLine, parseList, scoreSignal, verifyWindow } from "./imports-core.mjs";

/**
 * Listas importadas de otro catalogador: se analizan señal por señal y se
 * dice cuáles tienen más probabilidad (≥ umbral), y luego se mide el acierto
 * real para saber si el filtro sirve.
 *  - Mercado real: se recalcula cada señal con las velas de los últimos días
 *    y se verifica sola con la vela real.
 *  - OTC: no hay velas públicas; cuenta lo que el usuario marcó antes para
 *    ese par y esa hora, y el resultado se marca a mano.
 */
export function makeImports(db, store, { tz }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS imports (
      id TEXT PRIMARY KEY, target_day TEXT NOT NULL, threshold INTEGER NOT NULL, days INTEGER NOT NULL,
      created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS import_signals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      import_id TEXT NOT NULL REFERENCES imports(id) ON DELETE CASCADE,
      pair TEXT NOT NULL, otc INTEGER NOT NULL, dir TEXT NOT NULL, minute INTEGER NOT NULL, expiry INTEGER NOT NULL,
      wins INTEGER, total INTEGER, pct INTEGER, g1_pct INTEGER, hist_total INTEGER, hist_pct INTEGER,
      decision TEXT NOT NULL, result TEXT, g1 TEXT, manual INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS import_signals_otc ON import_signals (otc, pair, minute);
  `);

  const today = () => localParts(Date.now(), tz).day;

  /** Acierto que el usuario marcó antes en OTC para ese par y esa hora. */
  function otcHistory(pair, minute, excludeImport) {
    const h = Math.floor(minute / 60) * 60;
    const rows = db
      .prepare("SELECT result FROM import_signals WHERE otc = 1 AND pair = ? AND minute >= ? AND minute < ? AND result IS NOT NULL AND import_id <> ?")
      .all(pair, h, h + 60, excludeImport ?? "");
    const decided = rows.filter((r) => r.result !== "empate");
    const wins = decided.filter((r) => r.result === "win").length;
    return { total: decided.length, pct: decided.length ? Math.round((wins / decided.length) * 100) : null };
  }

  async function create(input) {
    const { signals, errors } = parseList(input.text ?? "");
    if (signals.length === 0) throw new Error(errors.length ? `No entendí ninguna línea (ejemplo válido: EURUSD,CALL,05:19,1).` : "Pega la lista primero.");
    if (signals.length > 500) throw new Error("Máximo 500 señales por lista.");
    const threshold = Math.min(100, Math.max(50, Number(input.threshold) || 85));
    const days = Math.min(30, Math.max(3, Number(input.days) || 10));
    const target = /^\d{4}-\d{2}-\d{2}$/.test(input.targetDay ?? "") ? input.targetDay : today();
    const history = previousDays(target, days);

    // Velas M1 por par (solo mercado real).
    const m1 = new Map();
    for (const pair of new Set(signals.filter((s) => !s.otc).map((s) => s.pair))) {
      const candles = await store.range(pair, [...history, target]);
      m1.set(pair, bucketize(candles, 1, tz));
    }

    const id = randomBytes(8).toString("hex");
    db.prepare("INSERT INTO imports VALUES (?, ?, ?, ?, ?)").run(id, target, threshold, days, Date.now());
    const ins = db.prepare(
      "INSERT INTO import_signals (import_id, pair, otc, dir, minute, expiry, wins, total, pct, g1_pct, hist_total, hist_pct, decision) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    );
    for (const s of signals) {
      if (s.otc) {
        const h = otcHistory(s.pair, s.minute, id);
        ins.run(id, s.pair, 1, s.dir, s.minute, s.expiry, null, null, null, null, h.total, h.pct, decideOtc(h, threshold));
      } else {
        const byDay = m1.get(s.pair);
        const withData = history.filter((d) => (byDay?.get(d)?.size ?? 0) > 0);
        const sc = scoreSignal(byDay ?? new Map(), withData, s.minute, s.expiry, s.dir);
        ins.run(id, s.pair, 0, s.dir, s.minute, s.expiry, sc.wins, sc.total, sc.pct, sc.g1Pct, null, null, decideReal(sc, threshold));
      }
    }
    await verify(id).catch(() => {});
    return { ...get(id), errors };
  }

  function rowsOf(id) {
    return db.prepare("SELECT * FROM import_signals WHERE import_id = ? ORDER BY minute, pair").all(id);
  }

  function get(id) {
    const l = db.prepare("SELECT * FROM imports WHERE id = ?").get(id);
    if (!l) return null;
    const signals = rowsOf(id).map((r) => {
      const s = { id: r.id, pair: r.pair, otc: !!r.otc, dir: r.dir, minute: r.minute, expiry: r.expiry };
      return {
        ...s,
        time: `${String(Math.floor(r.minute / 60)).padStart(2, "0")}:${String(r.minute % 60).padStart(2, "0")}`,
        line: importLine({ ...s, time: `${String(Math.floor(r.minute / 60)).padStart(2, "0")}:${String(r.minute % 60).padStart(2, "0")}` }),
        wins: r.wins,
        total: r.total,
        pct: r.pct,
        g1Pct: r.g1_pct,
        histTotal: r.hist_total,
        histPct: r.hist_pct,
        decision: r.decision,
        result: r.result,
        g1: r.g1,
        manual: !!r.manual,
      };
    });
    const best = signals.filter((s) => s.decision === "confirmada" || s.decision === "otc_confirmada");
    return {
      id: l.id,
      targetDay: l.target_day,
      threshold: l.threshold,
      days: l.days,
      createdAt: l.created_at,
      signals,
      bestText: best.map((s) => s.line).join("\n"),
      counts: {
        total: signals.length,
        confirmadas: signals.filter((s) => s.decision === "confirmada").length,
        descartadas: signals.filter((s) => s.decision === "descartada").length,
        otc: signals.filter((s) => s.otc).length,
        otcConfirmadas: signals.filter((s) => s.decision === "otc_confirmada").length,
      },
      stats: {
        elegidas: summarize(best),
        descartadas: summarize(signals.filter((s) => s.decision === "descartada" || s.decision === "otc_baja")),
        todas: summarize(signals),
      },
    };
  }

  function list() {
    return db
      .prepare("SELECT id FROM imports ORDER BY created_at DESC LIMIT 60")
      .all()
      .map((r) => {
        const l = get(r.id);
        return { id: l.id, targetDay: l.targetDay, threshold: l.threshold, createdAt: l.createdAt, counts: l.counts, stats: l.stats };
      });
  }

  function remove(id) {
    return db.prepare("DELETE FROM imports WHERE id = ?").run(id).changes > 0;
  }

  /** Mercado real: compara con la vela real cuando ya hay datos. */
  async function verify(id) {
    const l = db.prepare("SELECT * FROM imports WHERE id = ?").get(id);
    if (!l || l.target_day > today()) return;
    const pending = db.prepare("SELECT id, pair, dir, minute, expiry FROM import_signals WHERE import_id = ? AND otc = 0 AND result IS NULL").all(id);
    if (pending.length === 0) return;
    const upd = db.prepare("UPDATE import_signals SET result = ?, g1 = ? WHERE id = ?");
    for (const pair of new Set(pending.map((p) => p.pair))) {
      const day = bucketize(await store.range(pair, [l.target_day]), 1, tz).get(l.target_day);
      for (const p of pending.filter((x) => x.pair === pair)) {
        const v = verifyWindow(day, p.minute, p.dir, p.expiry);
        if (v) upd.run(v.result, v.g1, p.id);
      }
    }
  }

  async function verifyPending() {
    const ids = db
      .prepare("SELECT DISTINCT i.id FROM imports i JOIN import_signals s ON s.import_id = i.id WHERE s.otc = 0 AND s.result IS NULL AND i.target_day <= ?")
      .all(today())
      .map((r) => r.id);
    for (const id of ids) await verify(id).catch((e) => console.error("[verificar importada]", id, e.message));
  }

  /** OTC: el usuario marca cómo salió (win, loss, g1 = ganó en el gale, empate, o borrar). */
  function mark(importId, signalId, value) {
    const map = { win: ["win", null], loss: ["loss", "loss"], g1: ["loss", "win"], empate: ["empate", null], none: [null, null] };
    const v = map[value];
    if (!v) throw new Error("Resultado inválido");
    const r = db
      .prepare("UPDATE import_signals SET result = ?, g1 = ?, manual = ? WHERE id = ? AND import_id = ? AND otc = 1")
      .run(v[0], v[1], v[0] ? 1 : 0, Number(signalId), importId);
    return r.changes > 0;
  }

  /** ¿Sirve el filtro? Acierto real de las elegidas contra las descartadas, en todas las listas. */
  function overall() {
    const rows = db.prepare("SELECT otc, decision, result, g1 FROM import_signals WHERE result IS NOT NULL").all();
    const pick = (f) => summarize(rows.filter(f));
    return {
      realElegidas: pick((r) => !r.otc && r.decision === "confirmada"),
      realDescartadas: pick((r) => !r.otc && r.decision === "descartada"),
      otcElegidas: pick((r) => r.otc && r.decision === "otc_confirmada"),
      otcTodas: pick((r) => r.otc),
    };
  }

  return { create, get, list, remove, verify, verifyPending, mark, overall };
}
