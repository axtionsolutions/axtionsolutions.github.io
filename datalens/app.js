/* DataLens frontend — vanilla JS + Chart.js, talks to the FastAPI backend. */
"use strict";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const bold = (t) => esc(t).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");

const state = {
  datasets: [],
  current: null,          // {id, name, roles, ...}
  filters: [],            // [{column, op, value}]
  tab: "dashboard",
  charts: new Map(),      // canvas id -> Chart
  colorMaps: new Map(),   // "dsId|column" -> Map(value -> slot)
  table: { page: 0, size: 50, sort: null, desc: false, q: "" },
  builder: { type: "bar", x: null, y: null, agg: "sum", group: "", grain: "auto", limit: 12, stacked: false },
  lastDash: null,
};

/* ------------------------------------------------------------------ API */
async function api(path, opts = {}) {
  const init = { ...opts };
  if (opts.json !== undefined) {
    init.method = init.method || "POST";
    init.headers = { "Content-Type": "application/json" };
    init.body = JSON.stringify(opts.json);
  }
  const res = await fetch(path, init);
  if (!res.ok) {
    let msg = res.statusText;
    try {
      const j = await res.json();
      msg = typeof j.detail === "string" ? j.detail : (j.detail?.errors || []).map((e) => `${e.file}: ${e.error}`).join("\n") || msg;
    } catch (_) { /* not JSON */ }
    throw new Error(msg);
  }
  return res;
}
const getJSON = async (p, o) => (await api(p, o)).json();
const body = () => ({ filters: state.filters });

function toast(msg, kind = "") {
  const t = document.createElement("div");
  t.className = `toast ${kind}`;
  t.textContent = msg;
  $("#toasts").appendChild(t);
  setTimeout(() => t.remove(), kind === "error" ? 7000 : 3500);
}

/* ------------------------------------------------------------------ formatting */
const nf = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const nfc = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
function fmt(v) {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v !== "number") return String(v);
  return Math.abs(v) >= 100000 ? nfc.format(v) : nf.format(v);
}
const fmtAxis = (v) => (Math.abs(v) >= 10000 ? nfc.format(v) : nf.format(v));
function fmtKpi(k) {
  if (k.value === null || k.value === undefined) return "—";
  if (k.format === "pct") return `${nf.format(k.value)}%`;
  if (Math.abs(k.value) >= 1000 && Math.abs(k.value) < 100000) return new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(k.value);
  if (k.format === "int") return Math.abs(k.value) >= 100000 ? nfc.format(k.value) : new Intl.NumberFormat().format(k.value);
  return fmt(k.value);
}
const fmtBytes = (b) => (b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);

/* ------------------------------------------------------------------ colors */
function css(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }
function palette() { return [1, 2, 3, 4, 5, 6, 7, 8].map((i) => css(`--series-${i}`)); }
const OTHER = "Other";
// Color follows the entity: each value of a column keeps its slot across filters and charts.
function colorFor(column, value) {
  if (value === OTHER || value === "(blank)") return css("--axis");
  const key = `${state.current?.id}|${column}`;
  if (!state.colorMaps.has(key)) state.colorMaps.set(key, new Map());
  const m = state.colorMaps.get(key);
  if (!m.has(value)) m.set(value, m.size % 8);
  return palette()[m.get(value)];
}
function alpha(hex, a) {
  const h = hex.replace("#", "");
  const n = parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

/* ------------------------------------------------------------------ charts */
const bgPlugin = {
  id: "bg",
  beforeDraw(chart) {
    const { ctx, width, height } = chart;
    ctx.save();
    ctx.fillStyle = css("--surface");
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  },
};

function destroyChart(id) {
  const c = state.charts.get(id);
  if (c) { c.destroy(); state.charts.delete(id); }
}

function renderChart(canvas, data, spec, { onPick } = {}) {
  destroyChart(canvas.id);
  const type = spec.type;
  const ink2 = css("--ink-2"), grid = css("--grid"), axis = css("--axis"), surface = css("--surface");
  Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
  Chart.defaults.color = ink2;
  const multi = (data.series || []).length > 1;
  const groupCol = spec.group;
  let cfgType = type, datasets, labels = data.labels;

  if (type === "doughnut" || type === "pie") {
    const s = data.series[0];
    datasets = [{
      data: s.data, borderColor: surface, borderWidth: 2, hoverOffset: 4,
      backgroundColor: labels.map((l) => colorFor(spec.x, l)),
    }];
    cfgType = "doughnut";
  } else if (type === "scatter") {
    datasets = data.series.map((s, i) => {
      const c = multi ? colorFor(groupCol, s.name) : palette()[0];
      return { label: s.name, data: s.data, backgroundColor: alpha(c, 0.7), borderColor: surface, borderWidth: 1, pointRadius: 4, pointHoverRadius: 6 };
    });
  } else if (type === "line" || type === "area") {
    cfgType = "line";
    datasets = data.series.map((s, i) => {
      const c = multi ? colorFor(groupCol, s.name) : palette()[0];
      return {
        label: s.name, data: s.data, borderColor: c, backgroundColor: alpha(c, multi ? 0.08 : 0.14),
        borderWidth: 2, pointRadius: labels.length > 40 ? 0 : 2.5, pointHoverRadius: 5, pointBackgroundColor: c,
        pointBorderColor: surface, cubicInterpolationMode: "monotone", fill: type === "area" && !multi ? "origin" : false, spanGaps: true,
      };
    });
  } else {
    // bar, hbar, histogram
    cfgType = "bar";
    const hist = type === "histogram";
    datasets = data.series.map((s, i) => {
      const c = multi ? colorFor(groupCol, s.name) : palette()[0];
      return {
        label: s.name, data: s.data, backgroundColor: c, hoverBackgroundColor: alpha(c, 0.8),
        borderRadius: spec.stacked && multi ? 0 : 4, borderSkipped: "start",
        borderColor: surface, borderWidth: hist ? 0 : (spec.stacked ? { top: 2 } : 0),
        maxBarThickness: 56, categoryPercentage: hist ? 1 : 0.8, barPercentage: hist ? 0.96 : 0.9,
      };
    });
  }

  const horizontal = type === "hbar";
  const stacked = !!spec.stacked && multi && cfgType === "bar";
  const scaleBase = {
    grid: { color: grid, drawTicks: false }, border: { color: axis },
    ticks: { color: ink2, padding: 6, maxRotation: 0, autoSkipPadding: 12 },
  };
  const valueScale = { ...scaleBase, beginAtZero: cfgType === "bar", stacked, ticks: { ...scaleBase.ticks, callback: (v) => fmtAxis(v) },
    title: { display: !!data.y_label, text: data.y_label, color: ink2 } };
  const catScale = { ...scaleBase, grid: { display: false }, border: { color: axis }, stacked,
    ticks: { ...scaleBase.ticks, callback(v) { const l = this.getLabelForValue(v); return typeof l === "string" && l.length > 18 ? l.slice(0, 17) + "…" : l; } },
    title: { display: !!data.x_label && type !== "doughnut", text: data.x_label, color: ink2 } };

  let scales = {};
  if (cfgType === "doughnut") scales = {};
  else if (type === "scatter") {
    scales = {
      x: { ...scaleBase, type: "linear", ticks: { ...scaleBase.ticks, callback: (v) => fmtAxis(v) }, title: { display: true, text: data.x_label, color: ink2 } },
      y: { ...scaleBase, ticks: { ...scaleBase.ticks, callback: (v) => fmtAxis(v) }, title: { display: true, text: data.y_label, color: ink2 } },
    };
  } else if (horizontal) scales = { x: valueScale, y: catScale };
  else scales = { x: catScale, y: valueScale };

  const chart = new Chart(canvas, {
    type: cfgType,
    data: { labels: type === "scatter" ? undefined : labels, datasets },
    plugins: [bgPlugin],
    options: {
      responsive: true, maintainAspectRatio: false, animation: { duration: 350 },
      indexAxis: horizontal ? "y" : "x",
      cutout: cfgType === "doughnut" ? "62%" : undefined,
      interaction: cfgType === "line" ? { mode: "index", intersect: false } : { mode: "nearest", intersect: cfgType !== "bar" },
      layout: { padding: { top: 4, right: 8 } },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: css("--surface"), titleColor: css("--ink"), bodyColor: css("--ink"), borderColor: css("--axis"), borderWidth: 1,
          padding: 10, boxPadding: 4, usePointStyle: true,
          callbacks: {
            label(ctx) {
              if (type === "scatter") return `${ctx.dataset.label}: (${fmt(ctx.raw.x)}, ${fmt(ctx.raw.y)})`;
              const v = ctx.raw;
              if (cfgType === "doughnut") {
                const tot = ctx.dataset.data.reduce((a, b) => a + (b || 0), 0);
                return ` ${ctx.label}: ${fmt(v)} (${tot ? ((v / tot) * 100).toFixed(1) : 0}%)`;
              }
              return ` ${ctx.dataset.label}: ${fmt(v)}`;
            },
          },
        },
      },
      scales,
      onHover(evt, els) { evt.native.target.style.cursor = onPick && els.length ? "pointer" : "default"; },
      onClick(evt, els) {
        if (!onPick || !els.length) return;
        const label = labels?.[els[0].index];
        if (label !== undefined) onPick(label);
      },
    },
  });
  state.charts.set(canvas.id, chart);
  return chart;
}

function legendHTML(data, spec) {
  if (spec.type === "doughnut") {
    return `<div class="legend">${data.labels.map((l) => `<span><i style="background:${colorFor(spec.x, l)}"></i>${esc(l)}</span>`).join("")}</div>`;
  }
  if ((data.series || []).length < 2) return "";
  return `<div class="legend">${data.series.map((s) => `<span><i style="background:${colorFor(spec.group, s.name)}"></i>${esc(s.name)}</span>`).join("")}</div>`;
}

function tableHTML(data) {
  if (data.type === "scatter") {
    const rows = data.series.flatMap((s) => s.data.slice(0, 300).map((p) => [s.name, p.x, p.y]));
    return `<table><thead><tr><th>Series</th><th>${esc(data.x_label)}</th><th>${esc(data.y_label)}</th></tr></thead><tbody>${rows
      .map((r) => `<tr><td>${esc(r[0])}</td><td class="num">${fmt(r[1])}</td><td class="num">${fmt(r[2])}</td></tr>`).join("")}</tbody></table>`;
  }
  return `<table><thead><tr><th>${esc(data.x_label || "")}</th>${data.series.map((s) => `<th class="num">${esc(s.name)}</th>`).join("")}</tr></thead><tbody>${data.labels
    .map((l, i) => `<tr><td>${esc(l)}</td>${data.series.map((s) => `<td class="num">${fmt(s.data[i])}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
}

function downloadPNG(canvasId, name) {
  const c = state.charts.get(canvasId);
  if (!c) return;
  const a = document.createElement("a");
  a.href = c.toBase64Image("image/png", 1);
  a.download = `${(name || "chart").replace(/[^\w\- ]+/g, "_")}.png`;
  a.click();
}

let uid = 0;
/** Build a chart card. item = {title, subtitle, spec, data, wide}; extra = {pinIndex} */
function chartCard(item, extra = {}) {
  item = { ...item, title: item.title.charAt(0).toUpperCase() + item.title.slice(1) };
  const id = `c${++uid}`;
  const card = document.createElement("div");
  card.className = `card${item.wide ? " wide" : ""}`;
  const pickable = ["bar", "hbar", "doughnut"].includes(item.spec.type) && !item.data.grain && state.current.roles[item.spec.x] !== "number";
  card.innerHTML = `
    <div class="card-h">
      <div><h3>${esc(item.title)}</h3><div class="muted small">${esc(item.subtitle || "")}${item.data.partial_dropped ? ` · incomplete last ${item.data.grain} hidden` : ""}${pickable ? " · click a bar to filter" : ""}${item.data.sampled ? " · 2,000-point sample" : ""}</div></div>
      <div class="card-actions">
        <button class="icon-btn" data-act="table" title="Show as table">Table</button>
        <button class="icon-btn" data-act="edit" title="Open in chart builder">Edit</button>
        <button class="icon-btn" data-act="png" title="Download PNG">PNG</button>
        ${extra.pinIndex !== undefined ? '<button class="icon-btn" data-act="unpin" title="Remove from dashboard">✕</button>' : ""}
      </div>
    </div>
    ${legendHTML(item.data, item.spec)}
    <div class="chart-box"><canvas id="${id}" role="img" aria-label="${esc(item.title)}"></canvas></div>
    <div class="table-view hidden"></div>`;
  const hasData = item.spec.type === "scatter" ? item.data.series?.some((s) => s.data.length) : item.data.labels?.length;
  requestAnimationFrame(() => {
    if (!hasData) { $(".chart-box", card).innerHTML = '<div class="empty-chart">No data for the current filters</div>'; return; }
    renderChart($(`#${id}`, card), item.data, item.spec, {
      onPick: pickable ? (label) => label !== OTHER && addFilter({ column: item.spec.x, op: "in", value: [label] }) : null,
    });
  });
  card.addEventListener("click", (e) => {
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (!act) return;
    if (act === "png") downloadPNG(id, item.title);
    if (act === "edit") openInBuilder(item.spec, item.title);
    if (act === "unpin") { const pins = getPins(); pins.splice(extra.pinIndex, 1); setPins(pins); loadDashboard(); }
    if (act === "table") {
      const tv = $(".table-view", card), box = $(".chart-box", card);
      const showing = !tv.classList.contains("hidden");
      if (!showing) tv.innerHTML = tableHTML(item.data);
      tv.classList.toggle("hidden", showing);
      box.classList.toggle("hidden", !showing);
      e.target.classList.toggle("on", !showing);
    }
  });
  return card;
}

/* ------------------------------------------------------------------ datasets & navigation */
async function loadDatasets() {
  state.datasets = await getJSON("/api/datasets");
  renderDatasetList();
  $("#dsCount").textContent = state.datasets.length ? `(${state.datasets.length})` : "";
}

function renderDatasetList() {
  const q = $("#dsSearch").value.toLowerCase();
  $("#dsList").innerHTML = state.datasets
    .filter((d) => !q || d.name.toLowerCase().includes(q) || d.filename.toLowerCase().includes(q))
    .map((d) => `<li data-id="${d.id}" class="${state.current?.id === d.id ? "active" : ""}" title="${esc(d.filename)}">
      <span class="ftype">${esc(d.file_type.slice(0, 4))}</span>
      <div class="info"><div class="nm">${esc(d.name)}</div><div class="sub">${new Intl.NumberFormat().format(d.rows)} rows · ${d.cols} cols</div></div></li>`)
    .join("") || '<li class="muted small" style="cursor:default">No datasets yet</li>';
}

async function openDataset(id, tab) {
  try {
    state.current = await getJSON(`/api/datasets/${id}`);
  } catch (e) {
    toast(e.message, "error");
    location.hash = "";
    return showWelcome();
  }
  state.filters = loadFilters(id);
  state.table = { page: 0, size: state.table.size, sort: null, desc: false, q: "" };
  $("#rowSearch").value = "";
  state.builder = defaultBuilder();
  $("#welcome").classList.add("hidden");
  $("#view").classList.remove("hidden");
  $("#dsName").textContent = state.current.name;
  const created = new Date(state.current.created_at);
  $("#dsMeta").textContent = `${state.current.filename} · ${new Intl.NumberFormat().format(state.current.rows)} rows × ${state.current.cols} columns · ${fmtBytes(state.current.size_bytes)} · uploaded ${created.toLocaleString()}`;
  renderDatasetList();
  renderChips();
  setupBuilderControls();
  switchTab(tab || "dashboard", true);
}

function showWelcome() {
  state.current = null;
  $("#view").classList.add("hidden");
  $("#welcome").classList.remove("hidden");
  renderDatasetList();
}

function route() {
  const m = location.hash.match(/^#\/ds\/(\w+)(?:\/(\w+))?/);
  if (m) {
    if (state.current?.id === m[1]) switchTab(m[2] || "dashboard", true);
    else openDataset(m[1], m[2]);
  } else if (state.datasets.length) location.hash = `#/ds/${state.datasets[0].id}`;
  else showWelcome();
}

function switchTab(tab, fromRoute) {
  state.tab = tab;
  $$(".tabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
  $$(".tab").forEach((t) => t.classList.toggle("hidden", t.id !== `tab-${tab}`));
  if (!fromRoute) history.replaceState(null, "", `#/ds/${state.current.id}/${tab}`);
  refresh();
}

function refresh() {
  if (!state.current) return;
  ({ dashboard: loadDashboard, builder: runBuilder, data: loadRows, columns: loadProfile })[state.tab]();
}

/* ------------------------------------------------------------------ upload */
async function uploadFiles(fileList) {
  const files = [...fileList];
  if (!files.length) return;
  const fd = new FormData();
  files.forEach((f) => fd.append("files", f));
  toast(`Adding ${files.length} file${files.length > 1 ? "s" : ""}…`);
  try {
    const res = await getJSON("/api/upload", { method: "POST", body: fd });
    res.errors.forEach((e) => toast(`${e.file}: ${e.error}`, "error"));
    await loadDatasets();
    if (res.created.length) {
      toast(`Added ${res.created.length} dataset${res.created.length > 1 ? "s" : ""}`);
      location.hash = `#/ds/${res.created[0].id}`;
    }
  } catch (e) {
    toast(e.message, "error");
  }
}

/* ------------------------------------------------------------------ filters */
const filterKey = (id) => `dl-filters-${id}`;
function loadFilters(id) { try { return JSON.parse(sessionStorage.getItem(filterKey(id))) || []; } catch (_) { return []; } }
function saveFilters() { sessionStorage.setItem(filterKey(state.current.id), JSON.stringify(state.filters)); }

function addFilter(f) {
  state.filters = state.filters.filter((x) => x.column !== f.column);
  state.filters.push(f);
  saveFilters();
  renderChips();
  state.table.page = 0;
  refresh();
}
function removeFilter(col) {
  state.filters = state.filters.filter((x) => x.column !== col);
  saveFilters();
  renderChips();
  state.table.page = 0;
  refresh();
}

function describeFilter(f) {
  const v = f.value;
  if (f.op === "in") return v.length > 2 ? `${v.slice(0, 2).join(", ")} +${v.length - 2}` : v.join(", ");
  if (f.op === "between") {
    const [a, b] = v;
    if (a && b) return `${fmt(a)} – ${fmt(b)}`;
    return a ? `≥ ${fmt(a)}` : `≤ ${fmt(b)}`;
  }
  if (f.op === "contains") return `contains “${v}”`;
  return `${f.op} ${v ?? ""}`;
}

function renderChips() {
  $("#chips").innerHTML = state.filters
    .map((f) => `<span class="chip"><span class="k">${esc(f.column)}:</span> ${esc(describeFilter(f))}<button data-col="${esc(f.column)}" aria-label="Remove filter">×</button></span>`)
    .join("") + (state.filters.length > 1 ? '<button class="chip add" id="clearFilters">Clear all</button>' : "");
}

function closePops() { $$(".menu").forEach((m) => m.classList.add("hidden")); }

function openColumnPicker() {
  const pop = $("#filterPop");
  const cols = Object.entries(state.current.roles);
  pop.innerHTML = `<input type="search" placeholder="Filter by column…" id="colFind">
    <div id="colOpts">${cols.map(([c, r]) => `<button class="col-opt" data-col="${esc(c)}"><span>${esc(c)}</span><span class="role">${r}</span></button>`).join("")}</div>`;
  pop.classList.remove("hidden");
  $("#colFind").focus();
  $("#colFind").oninput = (e) => $$("#colOpts .col-opt").forEach((b) => b.classList.toggle("hidden", !b.dataset.col.toLowerCase().includes(e.target.value.toLowerCase())));
}

async function openFilterEditor(column) {
  const pop = $("#filterPop");
  pop.innerHTML = '<div class="muted small">Loading…</div>';
  pop.classList.remove("hidden");
  const info = await getJSON(`/api/datasets/${state.current.id}/values/${encodeURIComponent(column)}`);
  const existing = state.filters.find((f) => f.column === column);
  const head = `<div class="row between"><b>${esc(column)}</b><span class="role">${info.role}</span></div>`;
  const actions = '<div class="row gap" style="justify-content:flex-end"><button class="btn" data-x="cancel">Cancel</button><button class="btn primary" data-x="apply">Apply</button></div>';

  if (info.role === "number") {
    const [lo, hi] = existing?.op === "between" ? existing.value : ["", ""];
    pop.innerHTML = `${head}<div class="muted small">Range ${fmt(info.min)} to ${fmt(info.max)}</div>
      <div class="row gap"><input type="number" id="fLo" placeholder="Min" value="${esc(lo)}"><input type="number" id="fHi" placeholder="Max" value="${esc(hi)}"></div>${actions}`;
    pop.onclick = (e) => {
      const x = e.target.dataset.x;
      if (x === "cancel") closePops();
      if (x === "apply") {
        const a = $("#fLo").value, b = $("#fHi").value;
        closePops();
        if (a === "" && b === "") return removeFilter(column);
        addFilter({ column, op: "between", value: [a === "" ? null : Number(a), b === "" ? null : Number(b)] });
      }
    };
  } else if (info.role === "datetime") {
    const min = (info.min || "").slice(0, 10), max = (info.max || "").slice(0, 10);
    const [lo, hi] = existing?.op === "between" ? existing.value : [min, max];
    const end = new Date(max);
    const ago = (days) => new Date(end.getTime() - days * 864e5).toISOString().slice(0, 10);
    const presets = [["Last 30 days", ago(30)], ["Last 90 days", ago(90)], ["Last 12 months", ago(365)], [`Year ${end.getFullYear()}`, `${end.getFullYear()}-01-01`], ["All time", min]];
    pop.innerHTML = `${head}<div class="muted small">Data spans ${min} → ${max} (presets count back from the latest date)</div>
      <div class="row gap" style="flex-wrap:wrap">${presets.map(([l, d]) => `<button class="icon-btn" data-from="${d}">${l}</button>`).join("")}</div>
      <label class="small muted">From<input type="date" id="fLo" value="${esc(lo || "")}" min="${min}" max="${max}"></label>
      <label class="small muted">To<input type="date" id="fHi" value="${esc(hi || "")}" min="${min}" max="${max}"></label>${actions}`;
    pop.onclick = (e) => {
      if (e.target.dataset.from) { $("#fLo").value = e.target.dataset.from; $("#fHi").value = max; return; }
      const x = e.target.dataset.x;
      if (x === "cancel") closePops();
      if (x === "apply") {
        const a = $("#fLo").value, b = $("#fHi").value;
        closePops();
        if ((!a || a === min) && (!b || b === max)) return removeFilter(column);
        addFilter({ column, op: "between", value: [a || null, b || null] });
      }
    };
  } else {
    const selected = new Set(existing?.op === "in" ? existing.value : []);
    const vals = info.values || [];
    pop.innerHTML = `${head}<input type="search" id="fFind" placeholder="Search values…">
      <div id="fVals" style="max-height:240px;overflow:auto">${vals.map((v) => `<label class="opt"><input type="checkbox" value="${esc(v.value)}" ${selected.has(v.value) ? "checked" : ""}><span>${esc(v.value)}</span><span class="cnt">${fmt(v.count)}</span></label>`).join("")}</div>
      ${vals.length >= 200 ? '<div class="muted small">Showing the 200 most common values</div>' : ""}
      <div class="muted small">…or match text<input type="search" id="fContains" placeholder="contains…" value="${existing?.op === "contains" ? esc(existing.value) : ""}"></div>${actions}`;
    $("#fFind").oninput = (e) => $$("#fVals .opt").forEach((o) => o.classList.toggle("hidden", !o.textContent.toLowerCase().includes(e.target.value.toLowerCase())));
    pop.onclick = (e) => {
      const x = e.target.dataset.x;
      if (x === "cancel") closePops();
      if (x === "apply") {
        const picked = $$("#fVals input:checked").map((i) => i.value);
        const txt = $("#fContains").value.trim();
        closePops();
        if (txt) addFilter({ column, op: "contains", value: txt });
        else if (picked.length) addFilter({ column, op: "in", value: picked });
        else removeFilter(column);
      }
    };
  }
}

/* ------------------------------------------------------------------ dashboard */
const pinKey = () => `dl-pins-${state.current.id}`;
function getPins() { try { return JSON.parse(localStorage.getItem(pinKey())) || []; } catch (_) { return []; } }
function setPins(p) { localStorage.setItem(pinKey(), JSON.stringify(p)); }

let dashSeq = 0;
async function loadDashboard() {
  const seq = ++dashSeq;
  const dsId = state.current.id;
  $("#charts").innerHTML = '<div class="loading wide" style="grid-column:span 2">Analyzing…</div>';
  let d;
  try {
    d = await getJSON(`/api/datasets/${dsId}/dashboard`, { json: body() });
  } catch (e) { return toast(e.message, "error"); }
  if (seq !== dashSeq || state.current?.id !== dsId) return;
  state.lastDash = d;
  [...state.charts.keys()].forEach(destroyChart);

  $("#kpis").innerHTML = d.kpis.map((k) => {
    let delta = "";
    if (typeof k.delta === "number") {
      const up = k.delta >= 0;
      delta = `<div class="delta ${up ? "up" : "down"}">${up ? "▲" : "▼"} ${Math.abs(k.delta)}% <span class="muted">${esc(k.delta_label)}</span></div>`;
    } else if (k.sub) delta = `<div class="delta muted">${esc(k.sub)}</div>`;
    return `<div class="kpi"><div class="lbl" title="${esc(k.label)}">${esc(k.label)}</div><div class="val">${fmtKpi(k)}</div>${delta}</div>`;
  }).join("");

  const icon = { info: "i", good: "↑", warning: "!" };
  $("#insights").classList.toggle("hidden", !d.insights.length);
  $("#insights").innerHTML = `<h3>Key insights</h3><ul>${d.insights.map((i) => `<li><span class="ic ${i.kind}" aria-label="${i.kind}">${icon[i.kind] || "i"}</span><span>${bold(i.text)}</span></li>`).join("")}</ul>`;

  const grid = $("#charts");
  grid.innerHTML = "";
  if (!d.charts.length) grid.innerHTML = '<div class="card wide muted">Not enough structure in this file for automatic charts — try the Chart builder or the Data tab.</div>';
  d.charts.forEach((c) => grid.appendChild(chartCard(c)));

  // pinned charts
  const pins = getPins();
  $("#pinnedWrap").classList.toggle("hidden", !pins.length);
  const pg = $("#pinned");
  pg.innerHTML = "";
  for (const [i, p] of pins.entries()) {
    try {
      const data = await getJSON(`/api/datasets/${dsId}/query`, { json: { spec: p.spec, filters: state.filters } });
      if (seq !== dashSeq) return;
      pg.appendChild(chartCard({ ...p, data }, { pinIndex: i }));
    } catch (e) { /* column may have vanished */ }
  }

  renderCorrelation(d.correlation);
}

function corrColor(v) {
  // diverging: red (−1) → neutral gray (0) → blue (+1)
  if (v === null) return css("--div-mid");
  const mix = (a, b, t) => {
    const pa = a.match(/\w\w/g).map((h) => parseInt(h, 16)), pb = b.match(/\w\w/g).map((h) => parseInt(h, 16));
    return `rgb(${pa.map((x, i) => Math.round(x + (pb[i] - x) * t)).join(",")})`;
  };
  const mid = css("--div-mid").replace("#", ""), pos = css("--div-pos").replace("#", ""), neg = css("--div-neg").replace("#", "");
  return v >= 0 ? mix(mid, pos, Math.min(1, v)) : mix(mid, neg, Math.min(1, -v));
}

function renderCorrelation(c) {
  const wrap = $("#corrWrap");
  if (!c || c.columns.length < 3) { wrap.classList.add("hidden"); return; }
  wrap.classList.remove("hidden");
  const dark = (v) => v !== null && Math.abs(v) > 0.55;
  $("#corr").innerHTML = `<table><thead><tr><th></th>${c.columns.map((n) => `<th title="${esc(n)}">${esc(n)}</th>`).join("")}</tr></thead><tbody>${c.columns
    .map((r, i) => `<tr><th>${esc(r)}</th>${c.matrix[i].map((v, j) => `<td style="background:${corrColor(v)};color:${dark(v) ? "#fff" : "inherit"}" title="${esc(r)} × ${esc(c.columns[j])}: ${v ?? "n/a"}">${v === null ? "–" : v.toFixed(2)}</td>`).join("")}</tr>`)
    .join("")}</tbody></table>`;
}

/* ------------------------------------------------------------------ builder */
const cols = (...roles) => Object.entries(state.current.roles).filter(([, r]) => !roles.length || roles.includes(r)).map(([c]) => c);

function defaultBuilder() {
  const r = state.current.roles;
  const cat = cols("category", "boolean")[0] || cols("datetime")[0] || Object.keys(r)[0];
  const num = (state.current.measures || [])[0] || cols("number")[0] || "";
  return { type: "bar", x: cat, y: num, agg: num ? "sum" : "count", group: "", grain: "auto", limit: 12, stacked: false, title: "" };
}

function options(list, sel, blank) {
  return (blank ? `<option value="">${blank}</option>` : "") + list.map((c) => `<option value="${esc(c)}" ${c === sel ? "selected" : ""}>${esc(c)} (${state.current.roles[c]})</option>`).join("");
}

function setupBuilderControls() {
  const b = state.builder;
  const t = b.type;
  $$("#typeSeg button").forEach((x) => x.classList.toggle("active", x.dataset.type === t));
  const numeric = cols("number");
  const xList = t === "scatter" || t === "histogram" ? numeric : Object.keys(state.current.roles).filter((c) => state.current.roles[c] !== "text");
  if (!xList.includes(b.x)) b.x = xList[0] || null;
  $("#bX").innerHTML = options(xList, b.x);
  $("#xLabel").textContent = t === "histogram" ? "Numeric column" : t === "scatter" ? "X axis (numeric)" : t === "doughnut" ? "Slices" : "X axis / categories";
  if (t === "scatter" && (!b.y || !numeric.includes(b.y))) b.y = numeric.find((c) => c !== b.x) || numeric[0];
  $("#bY").innerHTML = t === "scatter" ? options(numeric, b.y) : options(numeric, b.y, "— count rows —");
  $("#bAgg").value = b.agg;
  const groupable = cols("category", "boolean");
  $("#bGroup").innerHTML = options(groupable.filter((c) => c !== b.x), b.group, "— none —");
  $("#bGrain").value = b.grain;
  $("#bLimit").value = String(b.limit);
  $("#bStack").checked = b.stacked;
  $("#bTitle").value = b.title || "";

  const isTime = state.current.roles[b.x] === "datetime";
  $("#yWrap").classList.toggle("hidden", t === "histogram");
  $("#aggWrap").classList.toggle("hidden", ["scatter", "histogram"].includes(t) || !b.y);
  $("#groupWrap").classList.toggle("hidden", ["histogram", "doughnut"].includes(t));
  $("#grainWrap").classList.toggle("hidden", !isTime || ["scatter", "histogram"].includes(t));
  $("#limitWrap").classList.toggle("hidden", isTime || ["scatter", "histogram", "line", "area"].includes(t));
  $("#stackWrap").classList.toggle("hidden", !["bar", "hbar"].includes(t) || !b.group);
}

function builderSpec() {
  const b = state.builder;
  const spec = { type: b.type, x: b.x };
  if (b.type === "histogram") return spec;
  if (b.y) spec.y = b.y;
  spec.agg = b.type === "scatter" ? undefined : (b.y ? b.agg : "count");
  if (b.group && b.type !== "doughnut") spec.group = b.group;
  if (state.current.roles[b.x] === "datetime") spec.grain = b.grain;
  spec.limit = b.limit;
  if (b.stacked && spec.group) spec.stacked = true;
  return spec;
}

function autoTitle(spec) {
  if (spec.type === "histogram") return `Distribution of ${spec.x}`;
  if (spec.type === "scatter") return `${spec.y} vs ${spec.x}`;
  const aggName = { sum: "Total", mean: "Average", median: "Median", min: "Min", max: "Max", nunique: "Distinct", count: "Rows" }[spec.agg || "count"];
  const what = spec.y && spec.agg !== "count" ? `${aggName} ${spec.y}` : "Rows";
  return `${what} by ${spec.x}${spec.group ? ` and ${spec.group}` : ""}`;
}

let builderSeq = 0;
async function runBuilder() {
  setupBuilderControls();
  const spec = builderSpec();
  const seq = ++builderSeq;
  if (!spec.x) { $("#bPreviewSub").textContent = "This dataset has no columns suited to this chart type."; destroyChart("bCanvas"); return; }
  $("#bPreviewTitle").textContent = state.builder.title || autoTitle(spec);
  try {
    const data = await getJSON(`/api/datasets/${state.current.id}/query`, { json: { spec, filters: state.filters } });
    if (seq !== builderSeq) return;
    state.builder.lastData = data;
    $("#bPreviewSub").innerHTML = (data.grain ? `Grouped by ${data.grain}${data.partial_dropped ? ` · incomplete last ${data.grain} hidden` : ""}` : data.total_categories ? `${data.total_categories} categories shown` : data.r != null ? `Correlation r = ${data.r}` : "") +
      legendHTML(data, spec);
    renderChart($("#bCanvas"), data, spec);
    if (!$("#bTable").classList.contains("hidden")) $("#bTable").innerHTML = tableHTML(data);
  } catch (e) {
    $("#bPreviewSub").textContent = e.message;
    destroyChart("bCanvas");
  }
}

function openInBuilder(spec, title) {
  state.builder = { ...defaultBuilder(), ...spec, group: spec.group || "", agg: spec.agg || "count", y: spec.y || "", title: title || "", stacked: !!spec.stacked, grain: spec.grain || "auto", limit: spec.limit || 12 };
  switchTab("builder");
}

/* ------------------------------------------------------------------ data table */
let rowsSeq = 0;
async function loadRows() {
  const t = state.table;
  const seq = ++rowsSeq;
  const qs = new URLSearchParams({ page: t.page, size: t.size, desc: t.desc });
  if (t.sort) qs.set("sort", t.sort);
  if (t.q) qs.set("q", t.q);
  let d;
  try { d = await getJSON(`/api/datasets/${state.current.id}/rows?${qs}`, { json: body() }); } catch (e) { return toast(e.message, "error"); }
  if (seq !== rowsSeq) return;
  const roles = state.current.roles;
  const numeric = d.columns.map((c) => roles[c] === "number" || roles[c] === "id");
  $("#dataTable").innerHTML = `<thead><tr>${d.columns.map((c) => `<th data-col="${esc(c)}" title="${esc(roles[c])} · click to sort">${esc(c)}${t.sort === c ? (t.desc ? " ▼" : " ▲") : ""}</th>`).join("")}</tr></thead>
    <tbody>${d.rows.map((r) => `<tr>${r.map((v, i) => v === null ? '<td class="null">empty</td>' : `<td class="${numeric[i] ? "num" : ""}" title="${esc(v)}">${esc(numeric[i] && roles[d.columns[i]] === "number" ? nf.format(v) : v)}</td>`).join("")}</tr>`).join("")}</tbody>`;
  const pages = Math.max(1, Math.ceil(d.total / t.size));
  $("#pageInfo").textContent = `Page ${t.page + 1} of ${pages}`;
  $("#rowInfo").textContent = `${new Intl.NumberFormat().format(d.total)} matching rows`;
  $("#prevPage").disabled = t.page === 0;
  $("#nextPage").disabled = t.page + 1 >= pages;
}

/* ------------------------------------------------------------------ columns / profile */
async function loadProfile() {
  $("#colGrid").innerHTML = '<div class="loading">Profiling…</div>';
  let p;
  try { p = await getJSON(`/api/datasets/${state.current.id}/profile`, { json: body() }); } catch (e) { return toast(e.message, "error"); }
  $("#profileSummary").innerHTML = [
    ["Rows", new Intl.NumberFormat().format(p.rows)], ["Columns", p.cols],
    ["Empty cells", `${new Intl.NumberFormat().format(p.missing_cells)}`], ["Duplicate rows", new Intl.NumberFormat().format(p.duplicates)],
  ].map(([l, v]) => `<div class="kpi"><div class="lbl">${l}</div><div class="val">${v}</div></div>`).join("");

  $("#colGrid").innerHTML = p.columns.map((c) => {
    let stats = "", viz = "";
    if (c.role === "number" && c.mean !== undefined) {
      stats = [["Min", c.min], ["Max", c.max], ["Mean", c.mean], ["Median", c.median], ["Std dev", c.std], ["Sum", c.sum], ["Q1", c.q1], ["Q3", c.q3]]
        .map(([k, v]) => `<div><span class="muted">${k}</span><b title="${esc(v)}">${fmtAxis(v)}</b></div>`).join("");
      const mx = Math.max(...c.histogram.counts, 1);
      viz = `<div class="spark" title="Distribution">${c.histogram.counts.map((n, i) => `<div style="height:${(n / mx) * 100}%" title="${fmt(c.histogram.edges[i])} – ${fmt(c.histogram.edges[i + 1])}: ${n}"></div>`).join("")}</div>
        <div class="row between small muted"><span>${fmt(c.histogram.edges[0])}</span><span>${c.outliers ? `${c.outliers} outliers` : ""}</span><span>${fmt(c.histogram.edges.at(-1))}</span></div>`;
    } else if (c.role === "datetime") {
      stats = `<div><span class="muted">Earliest</span><b>${esc(c.min)}</b></div><div><span class="muted">Latest</span><b>${esc(c.max)}</b></div>`;
    }
    if (c.top) {
      const mx = Math.max(...c.top.map((t) => t.count), 1);
      viz += `<div class="bars">${c.top.map((t) => `<div class="b"><span title="${esc(t.value)}">${esc(t.value)}</span><div class="track"><div class="fill" style="width:${(t.count / mx) * 100}%"></div></div><span class="n">${fmt(t.count)}</span></div>`).join("")}</div>`;
    }
    return `<div class="card col-card">
      <div class="row between"><h3 title="${esc(c.name)}">${esc(c.name)}</h3><span class="role">${c.role}</span></div>
      ${c.role === "id" ? `<div class="small muted" style="margin-top:6px">Identifier column, e.g. ${c.sample.map(esc).join(", ")}</div>` : ""}<div class="small muted" style="margin-top:4px">${fmt(c.unique)} unique · ${c.missing ? `${fmt(c.missing)} empty (${c.missing_pct}%)` : "no empty values"}</div>
      <div class="missing-bar" title="Empty share"><div style="width:${c.missing_pct}%"></div></div>
      ${stats ? `<div class="stats">${stats}</div>` : ""}${viz}
    </div>`;
  }).join("");
}

/* ------------------------------------------------------------------ export */
async function exportData(fmtName) {
  if (fmtName === "print") { switchTab("dashboard"); setTimeout(() => window.print(), 800); return; }
  try {
    const res = await api(`/api/datasets/${state.current.id}/export?fmt=${fmtName}`, { json: body() });
    const blob = await res.blob();
    const name = (res.headers.get("Content-Disposition") || "").match(/filename="(.+)"/)?.[1] || `data.${fmtName}`;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  } catch (e) { toast(e.message, "error"); }
}

async function loadSamples() {
  try {
    const r = await getJSON("/api/samples", { method: "POST" });
    await loadDatasets();
    if (r.created.length) location.hash = `#/ds/${r.created[0].id}`;
  } catch (e) { toast(e.message, "error"); }
}

/* ------------------------------------------------------------------ wiring */
function wire() {
  $("#fileInput").onchange = (e) => { uploadFiles(e.target.files); e.target.value = ""; };
  $("#fileInput2").onchange = (e) => { uploadFiles(e.target.files); e.target.value = ""; };
  $("#sampleBtn").onclick = loadSamples;
  $("#dsSearch").oninput = renderDatasetList;
  $("#dsList").onclick = (e) => { const li = e.target.closest("li[data-id]"); if (li) location.hash = `#/ds/${li.dataset.id}`; };
  $(".tabs").onclick = (e) => { const t = e.target.closest("[data-tab]"); if (t) switchTab(t.dataset.tab); };
  $("#themeBtn").onclick = () => {
    const dark = getComputedStyle(document.documentElement).colorScheme.includes("dark");
    document.documentElement.dataset.theme = dark ? "light" : "dark";
    localStorage.setItem("dl-theme", document.documentElement.dataset.theme);
    refresh();
  };

  // rename / delete / export
  const nameEl = $("#dsName");
  nameEl.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); nameEl.blur(); } if (e.key === "Escape") { nameEl.textContent = state.current.name; nameEl.blur(); } };
  nameEl.onblur = async () => {
    const name = nameEl.textContent.trim();
    if (!name || name === state.current.name) { nameEl.textContent = state.current.name; return; }
    try {
      const m = await getJSON(`/api/datasets/${state.current.id}`, { method: "PATCH", json: { name } });
      state.current.name = m.name;
      await loadDatasets();
    } catch (e) { toast(e.message, "error"); }
  };
  $("#deleteBtn").onclick = async () => {
    if (!confirm(`Delete “${state.current.name}”? This removes the stored data permanently.`)) return;
    await api(`/api/datasets/${state.current.id}`, { method: "DELETE" });
    localStorage.removeItem(pinKey());
    state.current = null;
    await loadDatasets();
    location.hash = state.datasets.length ? `#/ds/${state.datasets[0].id}` : "";
    if (!state.datasets.length) showWelcome();
  };
  $("#exportBtn").onclick = (e) => { e.stopPropagation(); const m = $("#exportMenu"); const open = m.classList.contains("hidden"); closePops(); m.classList.toggle("hidden", !open); };
  $("#exportMenu").onclick = (e) => { const f = e.target.dataset.fmt; if (f) { closePops(); exportData(f); } };

  // filters
  $("#addFilterBtn").onclick = (e) => { e.stopPropagation(); const open = $("#filterPop").classList.contains("hidden"); closePops(); if (open) openColumnPicker(); };
  $("#filterPop").addEventListener("click", (e) => {
    e.stopPropagation();
    const b = e.target.closest(".col-opt");
    if (b) openFilterEditor(b.dataset.col);
  });
  $("#chips").onclick = (e) => {
    if (e.target.id === "clearFilters") { state.filters = []; saveFilters(); renderChips(); refresh(); return; }
    const col = e.target.dataset.col;
    if (col) return removeFilter(col);
    const chip = e.target.closest(".chip");
    if (chip && !chip.classList.contains("add")) {
      const c = chip.querySelector("button")?.dataset.col;
      if (c) { e.stopPropagation(); closePops(); openFilterEditor(c); }
    }
  };
  document.addEventListener("click", (e) => { if (!e.target.closest(".menu-wrap")) closePops(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closePops(); });

  // builder
  $("#typeSeg").onclick = (e) => {
    const t = e.target.dataset.type;
    if (!t) return;
    state.builder.type = t;
    if (t === "scatter") state.builder.y = cols("number").find((c) => c !== state.builder.x) || "";
    runBuilder();
  };
  const bind = (sel, key, conv = (v) => v) => { $(sel).onchange = (e) => { state.builder[key] = conv(e.target.type === "checkbox" ? e.target.checked : e.target.value); runBuilder(); }; };
  bind("#bX", "x"); bind("#bY", "y"); bind("#bAgg", "agg"); bind("#bGroup", "group"); bind("#bGrain", "grain");
  bind("#bLimit", "limit", Number); bind("#bStack", "stacked");
  $("#bTitle").oninput = (e) => { state.builder.title = e.target.value; $("#bPreviewTitle").textContent = e.target.value || autoTitle(builderSpec()); };
  $("#bY").addEventListener("change", (e) => { if (e.target.value && state.builder.agg === "count") { state.builder.agg = "sum"; runBuilder(); } });
  $("#pinBtn").onclick = () => {
    const spec = builderSpec();
    const pins = getPins();
    const title = state.builder.title || autoTitle(spec);
    pins.push({ title, subtitle: "Custom chart", spec, wide: ["line", "area"].includes(spec.type) });
    setPins(pins);
    toast(`Pinned “${title}” to the dashboard`);
  };
  $("#bPngBtn").onclick = () => downloadPNG("bCanvas", $("#bPreviewTitle").textContent);
  $("#bTableBtn").onclick = (e) => {
    const tv = $("#bTable"), showing = !tv.classList.contains("hidden");
    if (!showing && state.builder.lastData) tv.innerHTML = tableHTML(state.builder.lastData);
    tv.classList.toggle("hidden", showing);
    e.target.classList.toggle("on", !showing);
  };

  // data table
  let searchTimer;
  $("#rowSearch").oninput = (e) => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { state.table.q = e.target.value; state.table.page = 0; loadRows(); }, 250); };
  $("#dataTable").onclick = (e) => {
    const th = e.target.closest("th");
    if (!th) return;
    const c = th.dataset.col;
    state.table.desc = state.table.sort === c ? !state.table.desc : false;
    state.table.sort = c;
    loadRows();
  };
  $("#prevPage").onclick = () => { state.table.page--; loadRows(); };
  $("#nextPage").onclick = () => { state.table.page++; loadRows(); };
  $("#pageSize").onchange = (e) => { state.table.size = Number(e.target.value); state.table.page = 0; loadRows(); };

  // drag & drop anywhere
  let depth = 0;
  window.addEventListener("dragenter", (e) => { if (e.dataTransfer?.types.includes("Files")) { depth++; $("#dragOverlay").classList.remove("hidden"); } });
  window.addEventListener("dragleave", () => { depth = Math.max(0, depth - 1); if (!depth) $("#dragOverlay").classList.add("hidden"); });
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", (e) => { e.preventDefault(); depth = 0; $("#dragOverlay").classList.add("hidden"); if (e.dataTransfer.files.length) uploadFiles(e.dataTransfer.files); });

  // re-render charts when the OS theme flips
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", refresh);
  window.addEventListener("hashchange", route);
}

(async function init() {
  wire();
  try {
    const f = await getJSON("/api/formats");
    $("#formats").textContent = `Accepted: ${f.extensions.join(" ")} · up to ${f.max_mb} MB per file`;
    $("#fileInput").accept = $("#fileInput2").accept = f.extensions.join(",");
  } catch (_) { /* server down */ }
  await loadDatasets();
  // Hosted demo (browser edition): open with the sample businesses on a visitor's first visit.
  if (!state.datasets.length && window.DATALENS_AUTOLOAD_SAMPLES && !localStorage.getItem("dl-autoloaded")) {
    localStorage.setItem("dl-autoloaded", "1");
    if (!location.hash) return loadSamples();
  }
  route();
})();
