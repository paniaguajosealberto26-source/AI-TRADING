import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { bucketize, catalog, formatLine, localParts, previousDays, summarize, toMinute, verifySignal } from "../src/catalog.mjs";
import { dayUrl, parseCandles, unlzma } from "../src/data.mjs";

const TZ = "America/Santo_Domingo";
// 05:19 en RD = 09:19 UTC.
const at = (day, hh, mm) => Date.parse(`${day}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00Z`);
const k = (t, o, c) => ({ t, o, h: Math.max(o, c), l: Math.min(o, c), c });

test("hora local de RD", () => {
  assert.deepEqual(localParts(at("2026-11-20", 9, 19), TZ), { day: "2026-11-20", minute: 5 * 60 + 19 });
  assert.equal(localParts(at("2026-11-21", 2, 0), TZ).day, "2026-11-20");
  assert.equal(toMinute("05:19"), 319);
  assert.equal(toMinute("25:00"), null);
});

test("días hábiles anteriores (sin fines de semana)", () => {
  assert.deepEqual(previousDays("2026-11-23", 3), ["2026-11-20", "2026-11-19", "2026-11-18"]);
});

test("velas de 5 minutos: apertura de la primera y cierre de la última", () => {
  const day = "2026-11-20";
  const c = [k(at(day, 9, 15), 1.1, 1.2), k(at(day, 9, 16), 1.2, 1.3), k(at(day, 9, 17), 1.3, 1.25), k(at(day, 9, 18), 1.25, 1.26), k(at(day, 9, 19), 1.26, 1.4)];
  const b = bucketize(c, 5, TZ).get(day);
  assert.deepEqual(b.get(5 * 60 + 15), { o: 1.1, c: 1.4 });
  // Con pocos minutos (menos del 60 %) ese horario no cuenta.
  assert.equal(bucketize(c.slice(0, 2), 5, TZ).get(day)?.get(315), undefined);
});

test("catálogo: horarios que se repiten", () => {
  const days = ["2026-11-20", "2026-11-19", "2026-11-18", "2026-11-17", "2026-11-16"];
  const c = [];
  days.forEach((d, i) => {
    c.push(k(at(d, 9, 19), 1, 1.1)); // 05:19 siempre verde
    c.push(k(at(d, 9, 38), 1, i === 0 ? 1.1 : 0.9)); // 05:38 roja 4 de 5
    c.push(k(at(d, 9, 46), 1, i % 2 ? 1.1 : 0.9)); // 05:46 mitad y mitad
  });
  const b = bucketize(c, 1, TZ);
  const out = catalog(b, days, { expiry: 1, minPercent: 80 });
  assert.deepEqual(out.map((s) => [s.time, s.dir, s.pct]), [["05:19", "CALL", 100], ["05:38", "PUT", 80]]);
  assert.equal(formatLine("EURUSD", out[0], 1), "EURUSD,CALL,05:19,1");
  // Filtro de horario.
  assert.equal(catalog(b, days, { expiry: 1, minPercent: 80, fromMinute: 330 }).length, 1);
});

test("verificación: win, loss, empate y G1", () => {
  const day = "2026-11-24";
  const b = bucketize([k(at(day, 9, 19), 1, 1.1), k(at(day, 9, 20), 1, 0.9), k(at(day, 9, 21), 1, 1.1), k(at(day, 9, 22), 1, 1)], 1, TZ).get(day);
  assert.deepEqual(verifySignal(b, 319, "CALL", 1), { result: "win", g1: null });
  assert.deepEqual(verifySignal(b, 320, "CALL", 1), { result: "loss", g1: "win" });
  assert.deepEqual(verifySignal(b, 322, "PUT", 1), { result: "empate", g1: null });
  assert.equal(verifySignal(b, 400, "PUT", 1), null);
  const s = summarize([{ result: "win" }, { result: "loss", g1: "win" }, { result: "loss", g1: "loss" }, { result: "empate" }, { result: null }]);
  assert.equal(s.pct, 33);
  assert.equal(s.pctG1, 50);
  assert.equal(s.verificadas, 4);
});

test("formato de Dukascopy: URL (mes desde 0) y registros de 24 bytes", () => {
  assert.match(dayUrl("EURUSD", "2026-11-20"), /\/EURUSD\/2026\/10\/20\/BID_candles_min_1\.bi5$/);
  const raw = Buffer.alloc(48);
  // 09:19 → 33540 s; apertura 1.05000, cierre 1.05010, mín 1.04990, máx 1.05020, volumen 12.5
  [[33540, 105000, 105010, 104990, 105020, 12.5], [33600, 105010, 105010, 105010, 105010, 0]].forEach((r, i) => {
    raw.writeUInt32BE(r[0], i * 24);
    raw.writeUInt32BE(r[1], i * 24 + 4);
    raw.writeUInt32BE(r[2], i * 24 + 8);
    raw.writeUInt32BE(r[3], i * 24 + 12);
    raw.writeUInt32BE(r[4], i * 24 + 16);
    raw.writeFloatBE(r[5], i * 24 + 20);
  });
  const lz = spawnSync("xz", ["--compress", "--stdout", "--format=lzma"], { input: raw }).stdout;
  const c = parseCandles(unlzma(lz), "EURUSD", "2026-11-20");
  assert.equal(c.length, 1, "el minuto plano sin volumen se descarta");
  assert.deepEqual(c[0], { t: at("2026-11-20", 9, 19), o: 1.05, h: 1.0502, l: 1.0499, c: 1.0501 });
});
