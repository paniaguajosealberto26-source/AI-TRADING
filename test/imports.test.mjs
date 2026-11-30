import { test } from "node:test";
import assert from "node:assert/strict";
import { decideOtc, decideReal, importLine, parseList, parsePair, scoreSignal, verifyWindow, windowDir } from "../src/imports-core.mjs";

test("lee la lista de iqsinais (con espacios, OTC y líneas malas)", () => {
  const { signals, errors } = parseList("EURUSD,CALL,05:09,1\nEURUSD,CALL,05:19,1 \n\nEURUSD-OTC,put,10:05,5\nhola\nEURUSD,CALL,05:19,1\nGBPJPY;PUT;7:30;15");
  assert.deepEqual(signals.map(importLine), ["EURUSD,CALL,05:09,1", "EURUSD,CALL,05:19,1", "GBPJPY,PUT,07:30,15", "EURUSD-OTC,PUT,10:05,5"]);
  assert.equal(errors.length, 1);
  assert.deepEqual(parsePair("eur/usd (otc)"), { pair: "EURUSD", otc: true });
  assert.equal(parsePair("ORO"), null);
});

const day = (pairs) => new Map(pairs.map(([m, o, c]) => [m, { o, c }]));

test("ventana de la señal aunque no caiga en múltiplo de la expiración", () => {
  const d = day([[309, 1, 1.1], [310, 1.1, 1.2], [311, 1.2, 1.15], [312, 1.15, 1.16], [313, 1.16, 1.3]]);
  assert.equal(windowDir(d, 309, 5), 1);
  assert.equal(windowDir(d, 311, 1), -1);
  assert.equal(windowDir(d, 400, 1), null);
  assert.equal(windowDir(day([[309, 1, 1.1]]), 309, 5), null, "faltan minutos");
});

test("puntaje con los días anteriores, G1 y decisión", () => {
  const byDay = new Map([
    ["d1", day([[319, 1, 1.1], [320, 1, 1.1]])],
    ["d2", day([[319, 1, 1.1], [320, 1, 1.1]])],
    ["d3", day([[319, 1, 0.9], [320, 1, 1.1]])],
    ["d4", day([[319, 1, 1.1]])],
  ]);
  const s = scoreSignal(byDay, ["d1", "d2", "d3", "d4", "d5"], 319, 1, "CALL");
  assert.deepEqual(s, { wins: 3, total: 4, pct: 75, g1Pct: 100 });
  assert.equal(decideReal(s, 85), "descartada");
  assert.equal(decideReal(s, 75), "confirmada");
  assert.equal(decideReal({ wins: 2, total: 2, pct: 100 }, 85), "sin_datos");
  assert.deepEqual(verifyWindow(byDay.get("d3"), 319, "CALL", 1), { result: "loss", g1: "win" });
  assert.equal(decideOtc({ total: 4, pct: 100 }, 85), "otc_sin_historial");
  assert.equal(decideOtc({ total: 6, pct: 83 }, 85), "otc_baja");
  assert.equal(decideOtc({ total: 6, pct: 100 }, 85), "otc_confirmada");
});
