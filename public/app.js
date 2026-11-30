const $ = (s) => document.querySelector(s);
const api = async (path, opts = {}) => {
  const r = await fetch(path, { headers: { "content-type": "application/json" }, ...opts }).catch(() => null);
  if (!r) throw new Error("Sin conexión");
  const d = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== "/api/login") {
    show("login");
    throw new Error(d.error || "Inicia sesión");
  }
  if (!r.ok) throw new Error(d.error || `Error ${r.status}`);
  return d;
};
const fmtDay = (d) => new Intl.DateTimeFormat("es-DO", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${d}T12:00:00Z`));
const pctCls = (p) => (p == null ? "" : p >= 56 ? "good" : "bad");

let expiry = 1;
let current = null;

let tab = "catalogo";
function show(which) {
  const inApp = which === "app";
  $("#login").hidden = inApp;
  $("#tabs").hidden = !inApp;
  $("#logout").hidden = !inApp;
  $("#app").hidden = !inApp || tab !== "catalogo";
  $("#importar").hidden = !inApp || tab !== "importar";
}
for (const b of document.querySelectorAll("#tabs button")) {
  b.onclick = () => {
    tab = b.dataset.tab;
    for (const x of document.querySelectorAll("#tabs button")) x.setAttribute("aria-selected", String(x === b));
    show("app");
    if (tab === "importar") void loadImports();
  };
}

function stat(value, label, cls = "") {
  return `<div class="stat"><b class="${cls}">${value ?? "—"}</b><span>${label}</span></div>`;
}

function statsHtml(s) {
  return (
    stat(s.total, "señales") +
    stat(`${s.verificadas}`, "verificadas") +
    stat(s.pct == null ? "—" : `${s.pct}%`, "acierto sin gale", pctCls(s.pct)) +
    stat(s.pctG1 == null ? "—" : `${s.pctG1}%`, "acierto con G1", pctCls(s.pctG1))
  );
}

function resultBadge(s) {
  if (!s.result) return `<span class="res pend">pendiente</span>`;
  if (s.result === "win") return `<span class="res win">WIN</span>`;
  if (s.g1 === "win") return `<span class="res g1">WIN G1</span>`;
  if (s.result === "empate") return `<span class="res empate">empate</span>`;
  return `<span class="res loss">LOSS</span>`;
}

function renderList(l) {
  current = l;
  $("#result").hidden = false;
  $("#resultTitle").textContent = `${l.pair} · ${l.expiry} min · ${fmtDay(l.targetDay)}`;
  $("#resultStats").innerHTML = statsHtml(l.stats);
  $("#signals").innerHTML = l.signals.length
    ? l.signals
        .map(
          (s) => `<div class="sig" data-testid="senal">
            <span class="dir ${s.dir}">${s.dir === "CALL" ? "▲ CALL" : "▼ PUT"}</span>
            <div><div class="time">${s.time}</div><div class="pct">${s.wins}/${s.total} días · ${s.pct}%</div></div>
            ${resultBadge(s)}
          </div>`
        )
        .join("")
    : `<div class="empty">Ningún horario cumplió el acierto mínimo. Baja el porcentaje o usa más días.</div>`;
  $("#copy").disabled = !l.signals.length;
}

async function loadHistory() {
  const d = await api("/api/lists");
  $("#overall").innerHTML = statsHtml(d.overall);
  $("#lists").innerHTML = d.lists.length
    ? d.lists
        .map(
          (l) => `<button class="item" data-id="${l.id}">
            <span><b>${l.pair} · ${l.expiry} min · ${fmtDay(l.targetDay)}</b>
            <small>${l.stats.total} señales · ${l.days} días · mín. ${l.minPercent}% · ${l.stats.verificadas} verificadas</small></span>
            <span class="badge ${pctCls(l.stats.pct)}">${l.stats.pct == null ? "—" : `${l.stats.pct}%`}</span>
          </button>`
        )
        .join("")
    : `<div class="empty">Todavía no hay listas.</div>`;
  for (const b of document.querySelectorAll(".item")) {
    b.onclick = async () => {
      renderList(await api(`/api/lists/${b.dataset.id}`));
      $("#result").scrollIntoView({ behavior: "smooth", block: "start" });
    };
  }
}

async function start() {
  const cfg = await api("/api/config");
  show("app");
  $("#pair").innerHTML = cfg.pairs.map((p) => `<option>${p}</option>`).join("");
  $("#targetDay").value = cfg.today;
  $("#impDay").value = cfg.today;
  $("#expiry").innerHTML = cfg.expiries.map((e) => `<button type="button" data-e="${e}" aria-pressed="${e === expiry}">${e} min</button>`).join("");
  for (const b of $("#expiry").querySelectorAll("button")) {
    b.onclick = () => {
      expiry = Number(b.dataset.e);
      for (const x of $("#expiry").querySelectorAll("button")) x.setAttribute("aria-pressed", String(x === b));
    };
  }
  await loadHistory();
}

$("#loginForm").onsubmit = async (e) => {
  e.preventDefault();
  $("#loginError").hidden = true;
  try {
    await api("/api/login", { method: "POST", body: JSON.stringify({ password: $("#password").value }) });
    $("#password").value = "";
    await start();
  } catch (err) {
    $("#loginError").textContent = err.message;
    $("#loginError").hidden = false;
  }
};

$("#genForm").onsubmit = async (e) => {
  e.preventDefault();
  const btn = $("#genBtn");
  btn.disabled = true;
  btn.textContent = "Analizando velas…";
  $("#genError").hidden = true;
  try {
    const l = await api("/api/lists", {
      method: "POST",
      body: JSON.stringify({
        pair: $("#pair").value,
        expiry,
        targetDay: $("#targetDay").value,
        days: Number($("#days").value),
        minPercent: Number($("#minPercent").value),
        from: $("#from").value,
        to: $("#to").value,
      }),
    });
    renderList(l);
    await loadHistory();
    $("#result").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    $("#genError").textContent = err.message;
    $("#genError").hidden = false;
  } finally {
    btn.disabled = false;
    btn.textContent = "Generar señales";
  }
};

$("#copy").onclick = async () => {
  if (!current) return;
  try {
    await navigator.clipboard.writeText(current.text);
  } catch {
    const t = document.createElement("textarea");
    t.value = current.text;
    document.body.append(t);
    t.select();
    document.execCommand("copy");
    t.remove();
  }
  $("#copy").textContent = "¡Copiada!";
  setTimeout(() => ($("#copy").textContent = "Copiar lista"), 1500);
};

$("#delete").onclick = async () => {
  if (!current || !confirm("¿Eliminar esta lista?")) return;
  await api(`/api/lists/${current.id}`, { method: "DELETE" });
  current = null;
  $("#result").hidden = true;
  await loadHistory();
};

$("#refresh").onclick = () => void loadHistory();
$("#logout").onclick = async () => {
  await api("/api/logout", { method: "POST" }).catch(() => {});
  show("login");
};

// ---------------------------------------------------------------------------
// Importar lista (iqsinais u otro catalogador)
// ---------------------------------------------------------------------------
let imp = null;
let impFilter = "mejores";
const isBest = (s) => s.decision === "confirmada" || s.decision === "otc_confirmada";

function decisionTag(s) {
  switch (s.decision) {
    case "confirmada":
      return `<span class="tag ok">✓ ${s.pct}% confirmada</span>`;
    case "descartada":
      return `<span class="tag no">${s.pct}% descartada</span>`;
    case "sin_datos":
      return `<span class="tag na">sin datos</span>`;
    case "otc_confirmada":
      return `<span class="tag ok">OTC ✓ ${s.histPct}%</span>`;
    case "otc_baja":
      return `<span class="tag no">OTC ${s.histPct}%</span>`;
    default:
      return `<span class="tag otc">OTC · sin historial</span>`;
  }
}

function whyText(s) {
  if (!s.otc) {
    if (s.decision === "sin_datos") return "No hay suficientes velas de los días anteriores para ese horario.";
    return `En los últimos días acertó ${s.wins}/${s.total} (${s.pct}%) sin gale · ${s.g1Pct}% con G1.`;
  }
  if (!s.histTotal || s.histTotal < 5) return `Marca cómo salió: con 5 resultados de ${s.pair} OTC entre las ${s.time.slice(0, 2)}:00 y las ${s.time.slice(0, 2)}:59 la app empieza a filtrar.`;
  return `Tus resultados de ${s.pair} OTC a esa hora: ${s.histPct}% en ${s.histTotal} señales.`;
}

function renderImport(l) {
  imp = l;
  $("#impResult").hidden = false;
  $("#impTitle").textContent = `Lista del ${fmtDay(l.targetDay)} · mínimo ${l.threshold}%`;
  const c = l.counts;
  $("#impCounts").innerHTML =
    stat(c.total, "señales") +
    stat(c.confirmadas, "confirmadas (real)", c.confirmadas ? "good" : "") +
    stat(c.descartadas, "descartadas (real)", c.descartadas ? "bad" : "") +
    stat(c.otc, `OTC (${c.otcConfirmadas} con historial ≥ ${l.threshold}%)`) +
    stat(l.stats.elegidas.pct == null ? "—" : `${l.stats.elegidas.pct}%`, "acierto real de las mejores", pctCls(l.stats.elegidas.pct));
  const shown = impFilter === "mejores" ? l.signals.filter((s) => isBest(s) || (s.otc && s.decision === "otc_sin_historial")) : l.signals;
  $("#impSignals").innerHTML = shown.length
    ? shown
        .map(
          (s) => `<div class="imp ${!isBest(s) && s.decision !== "otc_sin_historial" ? "dim" : ""}" data-testid="imp-senal" data-id="${s.id}">
            <div class="top">
              <span class="dir ${s.dir}">${s.dir === "CALL" ? "▲ CALL" : "▼ PUT"}</span>
              <div><div class="time">${s.time} <small style="font:600 12px system-ui;color:var(--muted)">${s.pair}${s.otc ? "-OTC" : ""} · ${s.expiry}m</small></div></div>
              ${s.otc ? "" : resultBadge(s)}
            </div>
            <div>${decisionTag(s)}</div>
            <div class="why">${whyText(s)}</div>
            ${
              s.otc
                ? `<div class="marks">${[
                    ["win", "WIN"],
                    ["g1", "WIN G1"],
                    ["loss", "LOSS"],
                    ["empate", "Empate"],
                  ]
                    .map(([k, t]) => {
                      const on = k === "win" ? s.result === "win" : k === "g1" ? s.result === "loss" && s.g1 === "win" : k === "loss" ? s.result === "loss" && s.g1 !== "win" : s.result === "empate";
                      return `<button class="${k}" data-mark="${k}" aria-pressed="${on}">${t}</button>`;
                    })
                    .join("")}</div>`
                : ""
            }
          </div>`
        )
        .join("")
    : `<div class="empty">Ninguna señal pasó el ${l.threshold}%. Mira «Todas» para ver por qué.</div>`;
  for (const card of document.querySelectorAll("#impSignals .imp")) {
    for (const b of card.querySelectorAll("[data-mark]")) {
      b.onclick = async () => {
        const value = b.getAttribute("aria-pressed") === "true" ? "none" : b.dataset.mark;
        renderImport(await api(`/api/imports/${imp.id}/mark`, { method: "POST", body: JSON.stringify({ signalId: Number(card.dataset.id), result: value }) }));
      };
    }
  }
  $("#impCopy").disabled = !l.bestText;
}

for (const b of document.querySelectorAll("#impFilter button")) {
  b.onclick = () => {
    impFilter = b.dataset.f;
    for (const x of document.querySelectorAll("#impFilter button")) x.setAttribute("aria-pressed", String(x === b));
    if (imp) renderImport(imp);
  };
}

async function loadImports() {
  const d = await api("/api/imports");
  const o = d.overall;
  const p = (s) => (s.pct == null ? "—" : `${s.pct}%`);
  $("#impOverall").innerHTML =
    stat(p(o.realElegidas), `real · elegidas (${o.realElegidas.verificadas})`, pctCls(o.realElegidas.pct)) +
    stat(p(o.realDescartadas), `real · descartadas (${o.realDescartadas.verificadas})`, pctCls(o.realDescartadas.pct)) +
    stat(p(o.otcElegidas), `OTC · elegidas (${o.otcElegidas.verificadas})`, pctCls(o.otcElegidas.pct)) +
    stat(p(o.otcTodas), `OTC · todas (${o.otcTodas.verificadas})`, pctCls(o.otcTodas.pct));
  $("#impLists").innerHTML = d.imports.length
    ? d.imports
        .map(
          (l) => `<button class="item" data-imp="${l.id}">
            <span><b>Lista del ${fmtDay(l.targetDay)}</b>
            <small>${l.counts.total} señales · ${l.counts.confirmadas} confirmadas · ${l.counts.otc} OTC · mínimo ${l.threshold}%</small></span>
            <span class="badge ${pctCls(l.stats.elegidas.pct)}">${p(l.stats.elegidas)}</span>
          </button>`
        )
        .join("")
    : `<div class="empty">Todavía no has importado listas.</div>`;
  for (const b of document.querySelectorAll("[data-imp]")) {
    b.onclick = async () => {
      renderImport(await api(`/api/imports/${b.dataset.imp}`));
      $("#impResult").scrollIntoView({ behavior: "smooth", block: "start" });
    };
  }
}

$("#impFormEl").onsubmit = async (e) => {
  e.preventDefault();
  const btn = $("#impBtn");
  btn.disabled = true;
  btn.textContent = "Analizando…";
  $("#impError").hidden = true;
  try {
    const l = await api("/api/imports", {
      method: "POST",
      body: JSON.stringify({ text: $("#impText").value, targetDay: $("#impDay").value, threshold: Number($("#impThreshold").value), days: Number($("#impDays").value) }),
    });
    impFilter = "mejores";
    for (const x of document.querySelectorAll("#impFilter button")) x.setAttribute("aria-pressed", String(x.dataset.f === "mejores"));
    renderImport(l);
    if (l.errors?.length) {
      $("#impError").textContent = `No entendí ${l.errors.length} línea(s): ${l.errors.slice(0, 3).map((x) => `«${x.text}»`).join(", ")}`;
      $("#impError").hidden = false;
    }
    await loadImports();
    $("#impResult").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    $("#impError").textContent = err.message;
    $("#impError").hidden = false;
  } finally {
    btn.disabled = false;
    btn.textContent = "Analizar señales";
  }
};

$("#impCopy").onclick = async () => {
  if (!imp?.bestText) return;
  try {
    await navigator.clipboard.writeText(imp.bestText);
  } catch {
    const t = document.createElement("textarea");
    t.value = imp.bestText;
    document.body.append(t);
    t.select();
    document.execCommand("copy");
    t.remove();
  }
  $("#impCopy").textContent = "¡Copiadas!";
  setTimeout(() => ($("#impCopy").textContent = "Copiar las mejores"), 1500);
};

$("#impDelete").onclick = async () => {
  if (!imp || !confirm("¿Eliminar esta lista importada?")) return;
  await api(`/api/imports/${imp.id}`, { method: "DELETE" });
  imp = null;
  $("#impResult").hidden = true;
  await loadImports();
};
$("#impRefresh").onclick = () => void loadImports();

start().catch(() => show("login"));
