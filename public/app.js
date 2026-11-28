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

function show(which) {
  $("#login").hidden = which !== "login";
  $("#app").hidden = which !== "app";
  $("#logout").hidden = which !== "app";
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

start().catch(() => show("login"));
