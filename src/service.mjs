import { randomBytes } from "node:crypto";
import { bucketize, catalog, formatLine, localParts, previousDays, summarize, toMinute, verifySignal } from "./catalog.mjs";

export const PAIRS = ["EURUSD"];
export const EXPIRIES = [1, 5, 15];

/** Listas generadas y sus señales, con el resultado real cuando ya hay datos. */
export function makeService(db, store, { tz }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS lists (
      id TEXT PRIMARY KEY, pair TEXT NOT NULL, expiry INTEGER NOT NULL, target_day TEXT NOT NULL,
      days INTEGER NOT NULL, min_percent INTEGER NOT NULL, from_min INTEGER NOT NULL, to_min INTEGER NOT NULL,
      created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS signals (
      list_id TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE, minute INTEGER NOT NULL, dir TEXT NOT NULL,
      wins INTEGER NOT NULL, total INTEGER NOT NULL, pct INTEGER NOT NULL, result TEXT, g1 TEXT,
      PRIMARY KEY (list_id, minute));
  `);
  db.exec("PRAGMA foreign_keys = ON");

  const today = () => localParts(Date.now(), tz).day;

  async function generate(input) {
    const pair = PAIRS.includes(input.pair) ? input.pair : "EURUSD";
    const expiry = EXPIRIES.includes(Number(input.expiry)) ? Number(input.expiry) : 1;
    const days = Math.min(30, Math.max(3, Number(input.days) || 10));
    const minPercent = Math.min(100, Math.max(50, Number(input.minPercent) || 80));
    const fromMin = toMinute(input.from ?? "00:00") ?? 0;
    const toMin = toMinute(input.to ?? "23:59") ?? 1439;
    const target = /^\d{4}-\d{2}-\d{2}$/.test(input.targetDay ?? "") ? input.targetDay : today();

    const history = previousDays(target, days);
    const candles = await store.range(pair, history);
    const buckets = bucketize(candles, expiry, tz);
    const withData = history.filter((d) => (buckets.get(d)?.size ?? 0) > 0);
    if (withData.length < 3) throw new Error("No hay suficientes días con velas para catalogar (revisa la conexión con Dukascopy).");
    const signals = catalog(buckets, withData, { expiry, minPercent, fromMinute: fromMin, toMinute: toMin });

    const id = randomBytes(8).toString("hex");
    db.prepare("INSERT INTO lists VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(id, pair, expiry, target, withData.length, minPercent, fromMin, toMin, Date.now());
    const ins = db.prepare("INSERT INTO signals (list_id, minute, dir, wins, total, pct) VALUES (?, ?, ?, ?, ?, ?)");
    for (const s of signals) ins.run(id, s.minute, s.dir, s.wins, s.total, s.pct);
    // Si la fecha ya pasó (o es hoy), se verifica lo que ya ocurrió.
    await verifyList(id).catch(() => {});
    return getList(id);
  }

  function getList(id) {
    const l = db.prepare("SELECT * FROM lists WHERE id = ?").get(id);
    if (!l) return null;
    const rows = db.prepare("SELECT * FROM signals WHERE list_id = ? ORDER BY minute").all(id);
    const signals = rows.map((r) => ({
      minute: r.minute,
      time: `${String(Math.floor(r.minute / 60)).padStart(2, "0")}:${String(r.minute % 60).padStart(2, "0")}`,
      dir: r.dir,
      wins: r.wins,
      total: r.total,
      pct: r.pct,
      result: r.result,
      g1: r.g1,
    }));
    return {
      id: l.id,
      pair: l.pair,
      expiry: l.expiry,
      targetDay: l.target_day,
      days: l.days,
      minPercent: l.min_percent,
      from: l.from_min,
      to: l.to_min,
      createdAt: l.created_at,
      signals,
      text: signals.map((s) => formatLine(l.pair, s, l.expiry)).join("\n"),
      stats: summarize(signals),
    };
  }

  function listAll() {
    return db
      .prepare("SELECT id FROM lists ORDER BY created_at DESC LIMIT 60")
      .all()
      .map((r) => {
        const l = getList(r.id);
        return { id: l.id, pair: l.pair, expiry: l.expiry, targetDay: l.targetDay, days: l.days, minPercent: l.minPercent, createdAt: l.createdAt, stats: l.stats };
      });
  }

  function remove(id) {
    return db.prepare("DELETE FROM lists WHERE id = ?").run(id).changes > 0;
  }

  /** Revisa contra las velas reales las señales cuyo horario ya pasó. */
  async function verifyList(id) {
    const l = db.prepare("SELECT * FROM lists WHERE id = ?").get(id);
    if (!l) return;
    const pending = db.prepare("SELECT minute, dir FROM signals WHERE list_id = ? AND result IS NULL").all(id);
    if (pending.length === 0 || l.target_day > today()) return;
    const candles = await store.range(l.pair, [l.target_day]);
    const day = bucketize(candles, l.expiry, tz).get(l.target_day);
    const upd = db.prepare("UPDATE signals SET result = ?, g1 = ? WHERE list_id = ? AND minute = ?");
    for (const p of pending) {
      const v = verifySignal(day, p.minute, p.dir, l.expiry);
      if (v) upd.run(v.result, v.g1, id, p.minute);
    }
  }

  async function verifyPending() {
    const ids = db
      .prepare("SELECT DISTINCT l.id FROM lists l JOIN signals s ON s.list_id = l.id WHERE s.result IS NULL AND l.target_day <= ?")
      .all(today())
      .map((r) => r.id);
    for (const id of ids) await verifyList(id).catch((e) => console.error("[verificar]", id, e.message));
  }

  /** Acierto acumulado de todas las listas (lo que importa antes de arriesgar dinero). */
  function overall() {
    const rows = db.prepare("SELECT result, g1 FROM signals").all();
    const byExpiry = db
      .prepare("SELECT l.expiry, s.result, s.g1 FROM signals s JOIN lists l ON l.id = s.list_id WHERE s.result IS NOT NULL")
      .all();
    const per = {};
    for (const e of EXPIRIES) per[e] = summarize(byExpiry.filter((r) => r.expiry === e));
    return { ...summarize(rows), porExpiracion: per };
  }

  return { generate, getList, listAll, remove, verifyList, verifyPending, overall, today };
}
