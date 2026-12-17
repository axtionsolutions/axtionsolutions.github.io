/* DataLens browser engine.
 *
 * A JavaScript port of backend/parsers.py + backend/analysis.py + backend/storage.py.
 * It answers the same /api/* requests the frontend makes, inside the page, so DataLens
 * can run on static hosting (e.g. GitHub Pages) and files never leave the visitor's browser.
 * Keep behaviour in step with the Python backend when changing either one.
 */
(function () {
"use strict";

const DAY = 864e5;
const MAX_MB = 100;
const AGGS = new Set(["sum", "mean", "median", "min", "max", "count", "nunique"]);
const MAX_SERIES = 7;
const SUPPORTED = [".csv", ".tsv", ".txt", ".tab", ".dat", ".xlsx", ".xlsm", ".xls", ".ods", ".json", ".jsonl", ".ndjson", ".xml", ".html", ".htm"];
const BASE = (document.currentScript && document.currentScript.src) ? document.currentScript.src.replace(/[^/]*$/, "") : "";

class ApiError extends Error { constructor(status, detail) { super(typeof detail === "string" ? detail : "error"); this.status = status; this.detail = detail; } }
class ParseError extends Error {}

/* ===================================================================== values */
// Table: { names: [...], cols: { name: { type: "number"|"datetime"|"string"|"boolean", v: [] } }, n }
// Dates are stored as UTC milliseconds. Missing values are null.
const isNull = (v) => v === null || v === undefined || (typeof v === "number" && Number.isNaN(v));
const pad = (n, w = 2) => String(n).padStart(w, "0");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function fmtDate(ms) {
  const d = new Date(ms);
  const day = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  if (ms % DAY === 0) return day;
  return `${day}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}
function cell(col, v) {            // JSON-safe value
  if (isNull(v)) return null;
  if (col.type === "datetime") return fmtDate(v);
  return v;
}
function key(col, v) {             // pandas .astype("string") equivalent, used for grouping and matching
  if (isNull(v)) return null;
  if (col.type === "datetime") return fmtDate(v).replace("T", " ");
  if (col.type === "boolean") return v ? "True" : "False";
  return String(v);
}

/* ===================================================================== parsing */
async function parseFile(file) {
  const name = file.name || "upload";
  const m = name.toLowerCase().match(/\.[^.]+$/);
  const ext = m ? m[0] : "";
  const stem = name.replace(/\.[^.]+$/, "");
  if (ext === ".parquet" || ext === ".pq") throw new ParseError("Parquet files need the self-hosted DataLens (this browser demo reads CSV, Excel, JSON, XML and HTML).");
  if (!SUPPORTED.includes(ext)) throw new ParseError(`Unsupported file type '${ext || name}'. Supported: ${SUPPORTED.join(", ")}`);
  let tables;
  try {
    if ([".csv", ".tsv", ".txt", ".tab", ".dat"].includes(ext)) {
      tables = [[stem, readDelimited(decode(await file.arrayBuffer()), ext)]];
    } else if ([".xlsx", ".xlsm", ".xls", ".ods"].includes(ext)) {
      const XLSX = await loadSheetJS();
      const wb = XLSX.read(await file.arrayBuffer(), { type: "array", cellDates: true });
      tables = wb.SheetNames.map((sn) => {
        const aoa = XLSX.utils.sheet_to_json(wb.Sheets[sn], { header: 1, raw: true, defval: null, blankrows: false });
        return [wb.SheetNames.length === 1 ? stem : `${stem} – ${sn}`, fixHeader(aoa)];
      });
    } else if (ext === ".jsonl" || ext === ".ndjson") {
      const recs = decode(await file.arrayBuffer()).split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l));
      tables = [[stem, fromRecords(recs.map((r) => flatten(r)))]];
    } else if (ext === ".json") {
      tables = [[stem, readJSON(JSON.parse(decode(await file.arrayBuffer())))]];
    } else if (ext === ".xml") {
      tables = [[stem, readXML(decode(await file.arrayBuffer()))]];
    } else {
      const found = readHTML(decode(await file.arrayBuffer()));
      if (!found.length) throw new ParseError("No tables found");
      tables = found.map((t, i) => [found.length === 1 ? stem : `${stem} – table ${i + 1}`, t]);
    }
  } catch (e) {
    if (e instanceof ParseError && e.message.startsWith("Unsupported")) throw e;
    throw new ParseError(`Could not read '${name}': ${e.message}`);
  }
  const out = [];
  for (const [tname, raw] of tables) {
    const t = clean(raw);
    if (t.n && t.names.length) out.push([tname, t]);
  }
  if (!out.length) throw new ParseError(`'${name}' contained no tabular data.`);
  return out;
}

function loadSheetJS() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  return new Promise((res, rej) => {
    const s = document.createElement("script");
    s.src = window.DATALENS_SHEETJS_URL || BASE + "vendor/xlsx.full.min.js";
    s.crossOrigin = "anonymous";
    s.onload = () => res(window.XLSX);
    s.onerror = () => rej(new Error("the Excel reader failed to load"));
    document.head.appendChild(s);
  });
}

function decode(buf) {
  const bytes = new Uint8Array(buf);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\uFEFF/, ""); }
  catch (_) { return new TextDecoder("windows-1252").decode(bytes); }
}

function splitRows(text, sep) {    // RFC 4180 CSV
  const rows = []; let row = [], field = "", q = false, i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i += 2; continue; } q = false; i++; continue; }
      field += c; i++; continue;
    }
    if (c === '"' && field.trim() === "") { q = true; field = ""; i++; continue; }
    if (c === sep) { row.push(field); field = ""; i++; continue; }
    if (c === "\r") { i++; continue; }
    if (c === "\n") { row.push(field); rows.push(row); row = []; field = ""; i++; continue; }
    field += c; i++;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((f) => f.trim() !== ""));
}

function sniff(text) {
  const lines = text.slice(0, 20000).split(/\r?\n/).filter((l) => l.trim()).slice(0, 20);
  let best = ",", bestScore = 0;
  for (const d of [",", ";", "\t", "|"]) {
    const counts = lines.map((l) => l.split(d).length - 1);
    const min = Math.min(...counts);
    if (min > bestScore) { best = d; bestScore = min; }
  }
  return best;
}

function readDelimited(text, ext) {
  const sep = ext === ".tsv" || ext === ".tab" ? "\t" : sniff(text);
  const rows = splitRows(text, sep);
  if (!rows.length) throw new ParseError("No columns to parse from file");
  return { header: rows[0].map((h) => h.trim()), rows: rows.slice(1) };
}

function fixHeader(aoa) {
  // Spreadsheets often have title rows above the real header; find the header row.
  if (!aoa.length) return { header: [], rows: [] };
  const width = Math.max(...aoa.map((r) => r.length));
  const filled = (r) => r.filter((v) => !isNull(v) && String(v).trim() !== "").length;
  let h = 0;
  if (filled(aoa[0]) <= width / 2) {
    for (let i = 0; i < Math.min(10, aoa.length); i++) {
      if (filled(aoa[i]) >= Math.max(2, 0.6 * width)) { h = i; break; }
    }
  }
  return { header: Array.from({ length: width }, (_, j) => (isNull(aoa[h][j]) ? "" : String(aoa[h][j]))), rows: aoa.slice(h + 1) };
}

function flatten(obj, prefix = "", out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    const name = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) flatten(v, name, out);
    else out[name] = v;
  }
  return out;
}

function fromRecords(recs) {
  const header = [];
  const seen = new Set();
  for (const r of recs) for (const k of Object.keys(r)) if (!seen.has(k)) { seen.add(k); header.push(k); }
  return { header, rows: recs.map((r) => header.map((k) => (k in r ? r[k] : null))) };
}

function readJSON(data) {
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const lists = Object.values(data).filter((v) => Array.isArray(v) && v.length && v[0] && typeof v[0] === "object" && !Array.isArray(v[0]));
    if (lists.length) data = lists.reduce((a, b) => (b.length > a.length ? b : a));
    else if (Object.values(data).every((v) => Array.isArray(v))) {
      const header = Object.keys(data);
      const n = Math.max(...header.map((h) => data[h].length));
      return { header, rows: Array.from({ length: n }, (_, i) => header.map((h) => data[h][i] ?? null)) };
    } else data = [data];
  }
  if (!Array.isArray(data)) throw new ParseError("JSON does not hold a table");
  if (data.length && (typeof data[0] !== "object" || data[0] === null)) return { header: ["value"], rows: data.map((v) => [v]) };
  return fromRecords(data.map((r) => flatten(r || {})));
}

function readXML(text) {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.querySelector("parsererror")) throw new ParseError("invalid XML");
  const recs = [...doc.documentElement.children].map((el) => {
    const r = {};
    for (const a of el.attributes) r[a.name] = a.value;
    for (const c of el.children) r[c.tagName] = c.children.length ? null : c.textContent;
    if (!el.children.length && !el.attributes.length) r[el.tagName] = el.textContent;
    return r;
  });
  return fromRecords(recs);
}

function readHTML(text) {
  const doc = new DOMParser().parseFromString(text, "text/html");
  return [...doc.querySelectorAll("table")].map((tb) => {
    const trs = [...tb.querySelectorAll("tr")];
    const cells = (tr) => [...tr.children].filter((c) => /^(TD|TH)$/.test(c.tagName)).map((c) => c.textContent.trim());
    if (!trs.length) return { header: [], rows: [] };
    return { header: cells(trs[0]), rows: trs.slice(1).map(cells) };
  }).filter((t) => t.header.length);
}

/* ---------- cleaning (mirrors parsers.clean_frame) */
const NA = new Set(["", "NA", "N/A", "null", "None", "-", "nan"]);
const NUM_JUNK = /[,\s$€£¥%]/g;
function toNumber(s) {
  const t = s.replace(NUM_JUNK, "").replace(/^\((.*)\)$/, "-$1");
  if (t === "" || !/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(t)) return NaN;
  return Number(t);
}
function dateFromLocal(d) {
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds());
}
function parseDate(s) {
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/);
  if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (m) {
    let a = +m[1], b = +m[2], y = +m[3];
    if (y < 100) y += 2000;
    let mo = a, d = b;                       // month first, like pandas, unless that is impossible
    if (a > 12) { mo = b; d = a; }
    if (mo > 12 || d > 31) return NaN;
    return Date.UTC(y, mo - 1, d, +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
  }
  if (!/[a-z]{3}/i.test(s)) return NaN;
  const t = new Date(s);
  return Number.isNaN(t.getTime()) ? NaN : dateFromLocal(t);
}

function clean(raw) {
  const width = raw.header.length;
  let rows = raw.rows.map((r) => Array.from({ length: width }, (_, j) => (r[j] === undefined ? null : r[j])));
  const isEmpty = (v) => isNull(v) || (typeof v === "string" && v.trim() === "");
  rows = rows.filter((r) => r.some((v) => !isEmpty(v)));
  const keep = [];
  for (let j = 0; j < width; j++) if (rows.some((r) => !isEmpty(r[j]))) keep.push(j);
  const seen = new Map();
  const names = [];
  const cols = {};
  for (const j of keep) {
    let name = String(raw.header[j] ?? "").trim() || `column_${j + 1}`;
    if (seen.has(name)) { seen.set(name, seen.get(name) + 1); name = `${name}_${seen.get(name)}`; } else seen.set(name, 0);
    names.push(name);
    cols[name] = inferColumn(rows.map((r) => r[j]));
  }
  return { names, cols, n: rows.length };
}

function inferColumn(vals) {
  const nonnull = vals.filter((v) => !isNull(v));
  if (nonnull.length && nonnull.every((v) => typeof v === "number")) return { type: "number", v: vals.map((v) => (isNull(v) || !Number.isFinite(v) ? null : v)) };
  if (nonnull.length && nonnull.every((v) => v instanceof Date)) return { type: "datetime", v: vals.map((v) => (v instanceof Date && !Number.isNaN(v.getTime()) ? dateFromLocal(v) : null)) };
  if (nonnull.length && nonnull.every((v) => typeof v === "boolean")) return { type: "boolean", v: vals.map((v) => (isNull(v) ? null : v)) };
  const s = vals.map((v) => {
    if (isNull(v)) return null;
    if (v instanceof Date) return fmtDate(dateFromLocal(v));
    if (typeof v === "object") return JSON.stringify(v);
    const t = String(v).trim();
    return NA.has(t) ? null : t;
  });
  const nn = s.filter((v) => v !== null);
  if (!nn.length) return { type: "string", v: s };
  const low = nn.map((v) => v.toLowerCase());
  const BOOL = { true: true, yes: true, false: false, no: false };
  if (low.every((v) => v in BOOL) && new Set(nn).size <= 2) return { type: "boolean", v: s.map((v) => (v === null ? null : BOOL[v.toLowerCase()])) };
  const nums = nn.map(toNumber);
  if (nums.filter((x) => !Number.isNaN(x)).length / nn.length >= 0.95) {
    return { type: "number", v: s.map((v) => { if (v === null) return null; const x = toNumber(v); return Number.isNaN(x) ? null : x; }) };
  }
  const digits = nn.filter((v) => /\d/.test(v)).length / nn.length;
  const lens = nn.map((v) => v.length).sort((a, b) => a - b);
  if (digits > 0.9 && lens[Math.floor(lens.length / 2)] >= 6) {
    const ds = nn.map(parseDate);
    if (ds.filter((x) => !Number.isNaN(x)).length / nn.length >= 0.9) {
      return { type: "datetime", v: s.map((v) => { if (v === null) return null; const x = parseDate(v); return Number.isNaN(x) ? null : x; }) };
    }
  }
  return { type: "string", v: s };
}

/* ===================================================================== stats helpers */
const nonNull = (arr) => arr.filter((v) => !isNull(v));
const sum = (a) => a.reduce((s, x) => s + x, 0);
const mean = (a) => (a.length ? sum(a) / a.length : null);
function quantile(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}
const median = (a) => quantile([...a].sort((x, y) => x - y), 0.5);
function std(a) {
  if (a.length < 2) return null;
  const m = mean(a);
  return Math.sqrt(sum(a.map((x) => (x - m) ** 2)) / (a.length - 1));
}
const nunique = (a) => new Set(a).size;
function histogram(vals, bins) {
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (lo === hi) { lo -= 0.5; hi += 0.5; }
  const w = (hi - lo) / bins;
  const edges = Array.from({ length: bins + 1 }, (_, i) => lo + i * w);
  const counts = new Array(bins).fill(0);
  for (const v of vals) counts[Math.min(bins - 1, Math.floor((v - lo) / w))]++;
  return { counts, edges };
}
function short(v) {
  const a = Math.abs(v);
  if (a >= 1e9) return `${(v / 1e9).toFixed(1)}B`;
  if (a >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (a >= 1e4) return `${(v / 1e3).toFixed(0)}K`;
  if (a >= 100) return v.toFixed(0);
  if (a < 1) return v === 0 ? "0" : String(Number(v.toPrecision(2)));
  return v.toFixed(1);
}
const pct0 = (x) => `${Math.round(x * 100)}%`;
const fmtInt = (n) => new Intl.NumberFormat("en-US").format(n);
function pearson(a, b) {
  const xs = [], ys = [];
  for (let i = 0; i < a.length; i++) if (!isNull(a[i]) && !isNull(b[i])) { xs.push(Number(a[i])); ys.push(Number(b[i])); }
  if (xs.length < 2) return null;
  const mx = mean(xs), my = mean(ys);
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < xs.length; i++) { const dx = xs[i] - mx, dy = ys[i] - my; sxy += dx * dy; sxx += dx * dx; syy += dy * dy; }
  if (!sxx || !syy) return null;
  return sxy / Math.sqrt(sxx * syy);
}
const round = (x, d) => (x === null || x === undefined ? null : Math.round(x * 10 ** d) / 10 ** d);
function rng(seed) { return function () { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

function subset(t, idx) {
  const cols = {};
  for (const name of t.names) { const c = t.cols[name]; cols[name] = { type: c.type, v: idx.map((i) => c.v[i]) }; }
  return { names: t.names, cols, n: idx.length };
}
const range = (n) => Array.from({ length: n }, (_, i) => i);

/* ===================================================================== roles */
const ID_NAME = /(^|_|\s)(id|uuid|guid|key|code|zip|postal|phone)$|^id(_|\s)|number$/i;
const roleCache = new WeakMap();
function columnRole(c, name, n) {
  const nn = nonNull(c.v);
  if (c.type === "boolean") return "boolean";
  if (c.type === "datetime") return "datetime";
  const nun = nunique(nn);
  if (c.type === "number") {
    const isInt = nn.every((v) => Number.isInteger(v));
    if (ID_NAME.test(name.trim()) && isInt) return "id";
    if (isInt && n > 20 && nun === nn.length && isSequence(nn)) return "id";
    if (isInt && nun <= 60 && /year|yr/i.test(name)) return "category";
    return "number";
  }
  if (nun === 0) return "text";
  const avgLen = mean(nn.map((v) => v.length));
  if (ID_NAME.test(name.trim()) && nun > 0.9 * nn.length) return "id";
  if (nun <= Math.max(30, Math.min(200, 0.2 * n)) && avgLen < 60) return "category";
  if (nun > 0.9 * nn.length && avgLen < 40) return "id";
  return "text";
}
function isSequence(nn) {
  const v = [...nn].sort((a, b) => a - b);
  if (v.length < 2) return false;
  const d = v[1] - v[0];
  for (let i = 2; i < v.length; i++) if (v[i] - v[i - 1] !== d) return false;
  return true;
}
function roles(t) {
  if (roleCache.has(t)) return roleCache.get(t);
  const r = {};
  for (const name of t.names) r[name] = columnRole(t.cols[name], name, t.n);
  roleCache.set(t, r);
  return r;
}

/* ===================================================================== filters */
function filterDate(v) { const x = parseDate(String(v)); if (Number.isNaN(x)) throw new Error("bad date"); return x; }
function applyFilters(t, filters) {
  if (!filters || !filters.length) return t;
  let idx = range(t.n);
  for (const f of filters) {
    const c = t.cols[f.column];
    if (!c) continue;
    const op = f.op || "eq", val = f.value;
    let test;
    try {
      if (op === "in") {
        const set = new Set((Array.isArray(val) ? val : [val]).map(String));
        test = (v) => set.has(key(c, v));
      } else if (op === "between") {
        const [lo, hi] = Array.isArray(val) ? val : [null, null];
        if (c.type === "datetime") {
          const a = lo ? filterDate(lo) : null, b = hi ? filterDate(hi) + DAY - 1 : null;
          test = (v) => !isNull(v) && (a === null || v >= a) && (b === null || v <= b);
        } else {
          const a = lo === null || lo === "" || lo === undefined ? null : Number(lo);
          const b = hi === null || hi === "" || hi === undefined ? null : Number(hi);
          if (Number.isNaN(a) || Number.isNaN(b)) continue;
          test = (v) => !isNull(v) && (a === null || v >= a) && (b === null || v <= b);
        }
      } else if (op === "contains") {
        const s = String(val).toLowerCase();
        test = (v) => { const k = key(c, v); return k !== null && k.toLowerCase().includes(s); };
      } else if (op === "eq") test = (v) => key(c, v) === String(val);
      else if (op === "neq") test = (v) => { const k = key(c, v); return k !== null && k !== String(val); };
      else if (["gt", "gte", "lt", "lte"].includes(op)) {
        const x = c.type === "datetime" ? filterDate(val) : Number(val);
        if (Number.isNaN(x)) continue;
        const cmp = { gt: (v) => v > x, gte: (v) => v >= x, lt: (v) => v < x, lte: (v) => v <= x }[op];
        test = (v) => !isNull(v) && cmp(v);
      } else if (op === "notnull") test = (v) => !isNull(v);
      else if (op === "isnull") test = (v) => isNull(v);
      else continue;
    } catch (_) { continue; }
    idx = idx.filter((i) => test(c.v[i]));
  }
  return subset(t, idx);
}

/* ===================================================================== profile */
function dupCount(t) {
  const seen = new Set();
  let d = 0;
  for (let i = 0; i < t.n; i++) {
    const k = JSON.stringify(t.names.map((n) => t.cols[n].v[i]));
    if (seen.has(k)) d++; else seen.add(k);
  }
  return d;
}
function valueCounts(c, limit) {
  const m = new Map();
  for (const v of c.v) { const k = key(c, v); if (k !== null) m.set(k, (m.get(k) || 0) + 1); }
  return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([value, count]) => ({ value, count }));
}
function profile(t) {
  const r = roles(t);
  let missingCells = 0;
  const columns = t.names.map((name) => {
    const c = t.cols[name];
    const nn = nonNull(c.v);
    const missing = t.n - nn.length;
    missingCells += missing;
    const info = {
      name, role: r[name], dtype: c.type, missing,
      missing_pct: t.n ? round((missing / t.n) * 100, 2) : 0, unique: nunique(nn.map((v) => key(c, v))),
    };
    if (r[name] === "number" && nn.length) {
      const s = [...nn].sort((a, b) => a - b);
      Object.assign(info, { min: s[0], max: s[s.length - 1], mean: mean(s), median: quantile(s, 0.5), std: std(s), sum: sum(s), q1: quantile(s, 0.25), q3: quantile(s, 0.75) });
      info.histogram = histogram(s, Math.min(20, Math.max(5, Math.floor(Math.sqrt(s.length)))));
      const iqr = info.q3 - info.q1;
      info.outliers = s.filter((x) => x < info.q1 - 1.5 * iqr || x > info.q3 + 1.5 * iqr).length;
    } else if (r[name] === "datetime" && nn.length) {
      info.min = fmtDate(Math.min(...nn)); info.max = fmtDate(Math.max(...nn));
    }
    if (["category", "boolean", "text"].includes(r[name]) && nn.length) info.top = valueCounts(c, 8);
    info.sample = nn.slice(0, 3).map((v) => cell(c, v));
    return info;
  });
  return { rows: t.n, cols: t.names.length, duplicates: dupCount(t), missing_cells: missingCells, memory_bytes: 0, columns };
}

/* ===================================================================== time buckets */
function pickGrain(vals) {
  const nn = nonNull(vals);
  if (!nn.length) return "month";
  let lo = Infinity, hi = -Infinity;
  for (const v of nn) { if (v < lo) lo = v; if (v > hi) hi = v; }
  const span = Math.floor((hi - lo) / DAY);
  if (span <= 62) return "day";
  if (span <= 365) return "week";
  if (span <= 365 * 4) return "month";
  if (span <= 365 * 12) return "quarter";
  return "year";
}
function bucket(ms, grain) {
  const d = new Date(ms), y = d.getUTCFullYear(), m = d.getUTCMonth();
  const day = Math.floor(ms / DAY) * DAY;
  if (grain === "day") return day;
  if (grain === "week") return day - ((new Date(day).getUTCDay() + 6) % 7) * DAY;
  if (grain === "month") return Date.UTC(y, m, 1);
  if (grain === "quarter") return Date.UTC(y, Math.floor(m / 3) * 3, 1);
  return Date.UTC(y, 0, 1);
}
function isPartial(start, maxDate, grain) {
  if (!["week", "month", "quarter", "year"].includes(grain) || isNull(maxDate)) return false;
  const d = new Date(start), y = d.getUTCFullYear(), m = d.getUTCMonth();
  const end = grain === "week" ? start + 6 * DAY : grain === "month" ? Date.UTC(y, m + 1, 0) : grain === "quarter" ? Date.UTC(y, m + 3, 0) : Date.UTC(y, 11, 31);
  return Math.floor(maxDate / DAY) * DAY < end;
}
function startsPartial(start, minDate, grain) {
  if (!["week", "month", "quarter", "year"].includes(grain) || isNull(minDate)) return false;
  return Math.floor(minDate / DAY) * DAY > start;
}
const minOf = (vals) => { let m = null; for (const v of vals) if (!isNull(v) && (m === null || v < m)) m = v; return m; };
function fmtBucket(ms, grain) {
  const d = new Date(ms), y = d.getUTCFullYear(), mo = MONTHS[d.getUTCMonth()];
  if (grain === "month") return `${mo} ${y}`;
  if (grain === "quarter") return `Q${Math.floor(d.getUTCMonth() / 3) + 1} ${y}`;
  if (grain === "year") return String(y);
  const s = `${mo} ${d.getUTCDate()}, ${y}`;
  return grain === "week" ? `Wk ${s}` : s;
}
const maxOf = (vals) => { let m = null; for (const v of vals) if (!isNull(v) && (m === null || v > m)) m = v; return m; };

/* ===================================================================== aggregation */
const TITLE = { sum: "Sum", mean: "Mean", median: "Median", min: "Min", max: "Max", nunique: "Nunique", count: "Count" };
function agg(vals, how) {
  if (how === "count") return vals.length;
  const nn = nonNull(vals);
  if (how === "nunique") return nunique(nn);
  if (how === "sum") return sum(nn);
  if (!nn.length) return null;
  if (how === "mean") return mean(nn);
  if (how === "median") return median(nn);
  if (how === "min") return Math.min(...nn);
  return Math.max(...nn);
}

function aggregate(t, spec) {
  const type = spec.type || "bar";
  const x = spec.x, y = spec.y, group = spec.group || null;
  const how = spec.agg || (y ? "sum" : "count");
  if (!AGGS.has(how)) throw new ApiError(400, `Unknown aggregation '${how}'`);
  const limit = Number(spec.limit) || 12;
  for (const c of [x, y, group]) if (c && !t.cols[c]) throw new ApiError(400, `Unknown column '${c}'`);

  if (type === "histogram") {
    const col = x || y;
    if (t.cols[col].type !== "number") throw new ApiError(400, `'${col}' is not a numeric column`);
    const vals = nonNull(t.cols[col].v);
    if (!vals.length) return { type, labels: [], series: [] };
    const lo = Math.min(...vals), hi = Math.max(...vals);
    let counts, labels;
    if (!spec.bins && vals.every((v) => Number.isInteger(v)) && hi - lo <= 40) {
      counts = new Array(hi - lo + 1).fill(0);
      for (const v of vals) counts[v - lo]++;
      labels = counts.map((_, i) => String(lo + i));
    } else {
      const bins = Number(spec.bins) || Math.min(30, Math.max(5, Math.floor(Math.sqrt(vals.length))));
      const h = histogram(vals, bins);
      counts = h.counts;
      labels = counts.map((_, i) => `${short(h.edges[i])}–${short(h.edges[i + 1])}`);
    }
    return { type, labels, series: [{ name: "Rows", data: counts }], x_label: col, y_label: "Rows" };
  }

  if (type === "scatter") {
    const cx = t.cols[x], cy = t.cols[y], cg = group ? t.cols[group] : null;
    if (!cx || !cy) throw new ApiError(400, "Pick two numeric columns");
    if (cx.type !== "number" || cy.type !== "number") throw new ApiError(400, "Scatter charts need two numeric columns");
    let idx = range(t.n).filter((i) => !isNull(cx.v[i]) && !isNull(cy.v[i]) && (!cg || !isNull(cg.v[i])));
    if (idx.length > 2000) {
      const r = rng(7);
      for (let i = idx.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [idx[i], idx[j]] = [idx[j], idx[i]]; }
      idx = idx.slice(0, 2000).sort((a, b) => a - b);
    }
    const series = [];
    if (cg) {
      const vc = new Map();
      for (const i of idx) { const k = key(cg, cg.v[i]); vc.set(k, (vc.get(k) || 0) + 1); }
      const top = new Set([...vc.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map((e) => e[0]));
      const groups = new Map();
      for (const i of idx) {
        const k = key(cg, cg.v[i]);
        const g = top.has(k) ? k : "Other";
        if (!groups.has(g)) groups.set(g, []);
        groups.get(g).push({ x: cx.v[i], y: cy.v[i] });
      }
      for (const [name, data] of groups) series.push({ name, data });
    } else series.push({ name: `${y} vs ${x}`, data: idx.map((i) => ({ x: cx.v[i], y: cy.v[i] })) });
    return { type, series, x_label: x, y_label: y, sampled: t.n > 2000, r: round(pearson(cx.v, cy.v), 3) };
  }

  if (!x) throw new ApiError(400, "Pick a column for the X axis / categories");
  const cx = t.cols[x];
  const isTime = cx.type === "datetime";
  let grain = null, keys, binned = false, binEdges = null;
  if (isTime) {
    grain = spec.grain && spec.grain !== "auto" ? spec.grain : pickGrain(cx.v);
    keys = cx.v.map((v) => (isNull(v) ? null : bucket(v, grain)));
  } else if (cx.type === "number" && nunique(nonNull(cx.v)) > 40) {
    const nn = nonNull(cx.v);
    let lo = Math.min(...nn); const hi = Math.max(...nn);
    lo -= (hi - lo) * 0.001;                                 // like pandas.cut
    const w = (hi - lo) / 12;
    binEdges = Array.from({ length: 13 }, (_, i) => lo + i * w);
    binned = true;
    keys = cx.v.map((v) => (isNull(v) ? null : Math.min(11, Math.max(0, Math.ceil((v - lo) / w) - 1))));
  } else {
    keys = cx.v.map((v) => key(cx, v) ?? "(blank)");
  }

  const vcol = how === "count" ? null : t.cols[y || x];
  if (vcol && ["sum", "mean", "median"].includes(how) && vcol.type !== "number") throw new ApiError(400, `Can't take the ${how} of '${y || x}': it isn't numeric`);
  if (vcol && ["min", "max"].includes(how) && !["number", "datetime"].includes(vcol.type)) throw new ApiError(400, `Can't take the ${how} of '${y || x}'`);
  const valueOf = (i) => (vcol ? (vcol.type === "boolean" ? (isNull(vcol.v[i]) ? null : +vcol.v[i]) : vcol.v[i]) : 1);
  const valueLabel = y && how !== "count" ? `${TITLE[how]} of ${y}` : (how === "count" ? "Rows" : `${TITLE[how]} of ${x}`);

  // groups: xkey -> gkey -> [values]
  let gkeys = null, order = null;
  if (group) {
    const cg = t.cols[group];
    gkeys = cg.v.map((v) => key(cg, v) ?? "(blank)");
    const tot = new Map();
    const useSum = ["sum", "mean", "median", "min", "max"].includes(how) && vcol;
    for (let i = 0; i < t.n; i++) {
      if (keys[i] === null) continue;
      const g = gkeys[i];
      if (useSum) { const v = valueOf(i); tot.set(g, (tot.get(g) || 0) + (isNull(v) ? 0 : v)); }
      else tot.set(g, (tot.get(g) || 0) + 1);
    }
    const top = [...tot.entries()].sort((a, b) => b[1] - a[1]).slice(0, MAX_SERIES).map((e) => e[0]);
    const topSet = new Set(top);
    gkeys = gkeys.map((g) => (topSet.has(g) ? g : "Other"));
    order = top;
  }
  const cellsMap = new Map();
  for (let i = 0; i < t.n; i++) {
    const k = keys[i];
    if (k === null) continue;
    if (!cellsMap.has(k)) cellsMap.set(k, new Map());
    const row = cellsMap.get(k);
    const g = gkeys ? gkeys[i] : "value";
    if (!row.has(g)) row.set(g, []);
    row.get(g).push(valueOf(i));
  }
  let series_names = ["value"];
  if (group) {
    const present = new Set();
    for (const row of cellsMap.values()) for (const g of row.keys()) present.add(g);
    series_names = order.filter((g) => present.has(g)).concat(present.has("Other") ? ["Other"] : []);
  }
  let table = [...cellsMap.entries()].map(([k, row]) => ({ k, vals: series_names.map((g) => (row.has(g) ? agg(row.get(g), how) : null)) }));

  let partial = false, labels;
  const rowSum = (r) => r.vals.reduce((s, v) => s + (isNull(v) ? 0 : v), 0);
  if (isTime) {
    table.sort((a, b) => a.k - b.k);
    if (table.length > 2 && isPartial(table[table.length - 1].k, maxOf(cx.v), grain)) { table = table.slice(0, -1); partial = true; }
    if (table.length > 2 && startsPartial(table[0].k, minOf(cx.v), grain)) { table = table.slice(1); partial = true; }
    labels = table.map((r) => fmtBucket(r.k, grain));
  } else {
    const sort = spec.sort || ((cx.type === "number" || cx.type === "boolean" || type === "line" || type === "area") ? "label" : "value");
    if (sort === "value") table.sort((a, b) => rowSum(b) - rowSum(a));
    else table.sort((a, b) => (binned ? a.k - b.k : (a.k < b.k ? -1 : a.k > b.k ? 1 : 0)));
    if (table.length > limit && type !== "line" && type !== "area") {
      if (type === "pie" || type === "doughnut" || sort === "value") {
        if (how === "sum" || how === "count") {
          const head = table.slice(0, limit - 1), tail = table.slice(limit - 1);
          const other = { k: "Other", vals: series_names.map((_, j) => tail.reduce((s, r) => s + (isNull(r.vals[j]) ? 0 : r.vals[j]), 0)) };
          table = head.concat([other]);
        } else table = table.slice(0, limit);
      } else table = table.slice(0, limit);
    }
    labels = table.map((r) => (binned && typeof r.k === "number" ? `${short(binEdges[r.k])}–${short(binEdges[r.k + 1])}` : String(r.k)));
  }
  const fix = (v) => (isNull(v) ? null : vcol && vcol.type === "datetime" && (how === "min" || how === "max") ? fmtDate(v) : v);
  const series = series_names.map((name, j) => ({ name: group ? name : valueLabel, data: table.map((r) => fix(r.vals[j])) }));
  return { type, labels, series, x_label: x, y_label: valueLabel, grain, partial_dropped: partial, total_categories: table.length };
}

function correlation(t) {
  const r = roles(t);
  const nums = t.names.filter((c) => r[c] === "number").slice(0, 12);
  if (nums.length < 2) return { columns: nums, matrix: [] };
  const matrix = nums.map((a) => nums.map((b) => (a === b ? (nonNull(t.cols[a].v).length > 1 ? 1 : null) : round(pearson(t.cols[a].v, t.cols[b].v), 3))));
  return { columns: nums, matrix };
}

/* ===================================================================== dashboard */
const MONEY = /revenue|sales|amount|profit|income|gmv|turnover|earnings|spend|spent|budget|paid|balance/i;
const ADDITIVE = /revenue|sales|amount|total|profit|income|cost|spend|spent|budget|paid|balance|qty|quantity|units|count|visits|views|clicks|sessions|orders|volume|hours|gmv|value/i;
const NON_ADDITIVE = /price|rate|ratio|score|rating|margin|pct|percent|avg|average|mean|age|salary|satisfaction|temp|lat|lon|index/i;
const isAdditive = (c) => ADDITIVE.test(c) && !NON_ADDITIVE.test(c);
const measureAgg = (c) => (isAdditive(c) ? "sum" : "mean");
function sortByScore(list, score) {
  const cmp = (a, b) => { for (let i = 0; i < a.length; i++) { const x = +a[i], y = +b[i]; if (x !== y) return y - x; } return 0; };
  return list.map((c, i) => ({ c, s: score(c), i })).sort((a, b) => cmp(a.s, b.s) || a.i - b.i).map((e) => e.c);
}
const notnaMean = (c) => (c.v.length ? nonNull(c.v).length / c.v.length : 0);
const nuniqueCol = (c) => nunique(nonNull(c.v).map((v) => key(c, v)));
function rankMeasures(t, r) {
  const nums = t.names.filter((c) => r[c] === "number");
  return sortByScore(nums, (c) => [MONEY.test(c) && isAdditive(c), isAdditive(c), notnaMean(t.cols[c]), nuniqueCol(t.cols[c]) > 10]);
}
function rankCategories(t, r) {
  const cats = t.names.filter((c) => r[c] === "category" || r[c] === "boolean");
  return sortByScore(cats, (c) => { const n = nuniqueCol(t.cols[c]); return [n >= 3 && n <= 12, n >= 2 && n <= 30, notnaMean(t.cols[c]), -n]; })
    .filter((c) => nuniqueCol(t.cols[c]) >= 2);
}

function seriesBy(t, dcol, m, useSum) {
  const d = t.cols[dcol], mv = t.cols[m];
  const idx = range(t.n).filter((i) => !isNull(d.v[i]) && !isNull(mv.v[i]));
  if (!idx.length) return null;
  const grain = pickGrain(idx.map((i) => d.v[i]));
  const g = new Map();
  for (const i of idx) { const b = bucket(d.v[i], grain); if (!g.has(b)) g.set(b, []); g.get(b).push(mv.v[i]); }
  let entries = [...g.entries()].sort((a, b) => a[0] - b[0]).map(([k, v]) => [k, useSum ? sum(v) : mean(v)]);
  const maxD = maxOf(idx.map((i) => d.v[i]));
  const minD = minOf(idx.map((i) => d.v[i]));
  return { grain, entries, maxD, minD, n: idx.length };
}

function periodDelta(t, dcol, m, how) {
  const s = seriesBy(t, dcol, m, how === "sum");
  if (!s || s.entries.length < 3) return null;
  let e = s.entries;
  if (isPartial(e[e.length - 1][0], s.maxD, s.grain)) e = e.slice(0, -1);
  const last = e[e.length - 1][1], prev = e[e.length - 2][1];
  if (!prev) return null;
  return { delta: round(((last - prev) / Math.abs(prev)) * 100, 1), delta_label: `vs previous ${s.grain}` };
}

function dashboard(full, filters) {
  const t = applyFilters(full, filters);
  const r = roles(full);
  const measures = rankMeasures(full, r);
  const cats = rankCategories(full, r);
  const dates = full.names.filter((c) => r[c] === "datetime" && nuniqueCol(full.cols[c]) > 1);

  const kpis = [{ label: "Rows", value: t.n, format: "int", sub: t.n !== full.n ? `of ${fmtInt(full.n)} total` : `${full.names.length} columns` }];
  for (const m of measures.slice(0, 3)) {
    const s = nonNull(t.cols[m].v);
    const useSum = isAdditive(m);
    const kpi = { label: useSum ? `Total ${m}` : `Average ${m}`, value: useSum ? sum(s) : mean(s), format: "num", column: m };
    if (dates.length) { const d = periodDelta(t, dates[0], m, useSum ? "sum" : "mean"); if (d) Object.assign(kpi, d); }
    kpis.push(kpi);
  }
  if (kpis.length < 4 && cats.length) kpis.push({ label: `Distinct ${cats[0]}`, value: nuniqueCol(t.cols[cats[0]]), format: "int" });
  if (kpis.length < 4) {
    const miss = mean(full.names.map((c) => 1 - notnaMean(full.cols[c]))) * 100;
    kpis.push({ label: "Completeness", value: round(100 - miss, 1), format: "pct", sub: "non-empty cells" });
  }

  const charts = [];
  const m0 = measures[0] || null;
  const a0 = m0 ? measureAgg(m0) : "count";
  const word = { sum: "Sum", mean: "Average", count: "Count" }[a0];
  const mlabel = m0 ? (a0 === "sum" ? m0 : `average ${m0}`) : "rows";
  const fullN = (c) => nuniqueCol(full.cols[c]);
  const add = (title, spec, subtitle = "", wide = false) => {
    let data;
    try { data = aggregate(t, spec); } catch (_) { return; }
    if (spec.type !== "scatter" && !(data.labels && data.labels.length)) return;
    charts.push({ title, subtitle, spec, data, wide });
  };

  if (dates.length) {
    const d = dates[0];
    const grain = t.n ? pickGrain(t.cols[d].v) : "month";
    if (m0 && a0 === "sum") {
      add(`${m0} over time`, { type: "area", x: d, y: m0, agg: "sum" }, `Sum per ${grain}`, true);
      if (cats.length && fullN(cats[0]) >= 2 && fullN(cats[0]) <= 8) add(`${m0} over time by ${cats[0]}`, { type: "line", x: d, y: m0, agg: "sum", group: cats[0] }, `Sum per ${grain}`, true);
    } else {
      add("Rows over time", { type: "area", x: d, agg: "count" }, `Count per ${grain} of ${d}`, true);
      if (m0) add(`Average ${m0} over time`, { type: "line", x: d, y: m0, agg: "mean" }, `Mean per ${grain}`, true);
    }
  }
  cats.slice(0, 3).forEach((c, i) => {
    if (m0) add(`${mlabel[0].toUpperCase() + mlabel.slice(1)} by ${c}`, { type: "bar", x: c, y: m0, agg: a0, limit: 10 }, `${word}, top 10`);
    else add(`Rows by ${c}`, { type: "bar", x: c, agg: "count", limit: 10 }, "Count, top 10");
    if (i === 0 && fullN(c) >= 2 && fullN(c) <= 6) {
      const shareY = a0 === "sum" ? m0 : null;
      add(`Share of ${shareY || "rows"} by ${c}`, { type: "doughnut", x: c, y: shareY, agg: shareY ? "sum" : "count" }, "Part of whole");
    }
  });
  if (cats.length >= 2) {
    if (m0 && a0 === "sum") add(`${m0} by ${cats[0]} and ${cats[1]}`, { type: "bar", x: cats[0], y: m0, agg: "sum", group: cats[1], stacked: true, limit: 10 }, "Stacked sum", true);
    else add(`Rows by ${cats[0]} and ${cats[1]}`, { type: "bar", x: cats[0], agg: "count", group: cats[1], stacked: true, limit: 10 }, "Stacked count", true);
  }
  for (const m of measures.slice(0, 2)) add(`Distribution of ${m}`, { type: "histogram", x: m }, "How values are spread");

  const corr = correlation(t);
  let best = null;
  const cc = corr.columns;
  for (let i = 0; i < cc.length; i++) for (let j = i + 1; j < cc.length; j++) {
    const v = corr.matrix[i][j];
    if (v !== null && (best === null || Math.abs(v) > Math.abs(best[2]))) best = [cc[i], cc[j], v];
  }
  if (best && Math.abs(best[2]) >= 0.3) add(`${best[1]} vs ${best[0]}`, { type: "scatter", x: best[0], y: best[1] }, `Correlation r = ${best[2].toFixed(2)}`, true);
  if (!charts.length) for (const c of full.names.filter((c) => r[c] !== "number").slice(0, 2)) add(`Most common ${c}`, { type: "bar", x: c, agg: "count", limit: 10 }, "Count");

  return { kpis, charts, insights: insights(t, full, r, measures, cats, dates, corr), correlation: cc.length >= 3 ? corr : null, roles: r };
}

function insights(t, full, r, measures, cats, dates, corr) {
  const out = [];
  const m0 = measures[0] || null;
  if (t.n === 0) return [{ kind: "warning", text: "No rows match the current filters." }];
  if (m0 && cats.length) {
    const c = cats[0], cc = t.cols[c], mv = t.cols[m0];
    const sums = new Map(), lists = new Map();
    for (let i = 0; i < t.n; i++) {
      const k = key(cc, cc.v[i]);
      if (k === null) continue;
      const v = mv.v[i];
      sums.set(k, (sums.get(k) || 0) + (isNull(v) ? 0 : v));
      if (!lists.has(k)) lists.set(k, []);
      if (!isNull(v)) lists.get(k).push(v);
    }
    const g = [...sums.entries()].sort((a, b) => b[1] - a[1]);
    const total = sum(g.map((e) => e[1]));
    if (!isAdditive(m0)) {
      const avg = [...lists.entries()].map(([k, v]) => [k, mean(v)]).filter((e) => e[1] !== null).sort((a, b) => b[1] - a[1]);
      if (avg.length >= 2) out.push({ kind: "info", text: `**${avg[0][0]}** has the highest average ${m0} (${short(avg[0][1])}), **${avg[avg.length - 1][0]}** the lowest (${short(avg[avg.length - 1][1])}).` });
    } else if (g.length && total) {
      out.push({ kind: "info", text: `**${g[0][0]}** leads ${c} with ${pct0(g[0][1] / total)} of total ${m0}.` });
      if (g.length >= 5) out.push({ kind: "info", text: `The top 3 ${c} values make up ${pct0(sum(g.slice(0, 3).map((e) => e[1])) / total)} of ${m0}.` });
    }
  }
  if (m0 && dates.length) {
    const s = seriesBy(t, dates[0], m0, isAdditive(m0));
    if (s && s.n > 2) {
      let e = s.entries;
      const mname = isAdditive(m0) ? m0 : `Average ${m0}`;
      if (isPartial(e[e.length - 1][0], s.maxD, s.grain)) e = e.slice(0, -1);
      if (e.length > 2 && startsPartial(e[0][0], s.minD, s.grain)) e = e.slice(1);
      if (e.length >= 2) {
        const first = e[0][1], last = e[e.length - 1][1];
        if (first) {
          const ch = (last - first) / Math.abs(first);
          out.push({ kind: ch > 0 ? "good" : "warning", text: `${mname} ${ch > 0 ? "grew" : "fell"} ${pct0(Math.abs(ch))} from ${fmtBucket(e[0][0], s.grain)} to ${fmtBucket(e[e.length - 1][0], s.grain)}.` });
        }
        const peak = e.reduce((a, b) => (b[1] > a[1] ? b : a));
        out.push({ kind: "info", text: `Peak ${s.grain} for ${mname}: **${fmtBucket(peak[0], s.grain)}** (${short(peak[1])}).` });
      }
    }
  }
  const cc = corr.columns;
  for (let i = 0; i < cc.length; i++) for (let j = i + 1; j < cc.length; j++) {
    const v = corr.matrix[i][j];
    if (v !== null && Math.abs(v) >= 0.7 && out.length < 8) out.push({ kind: "info", text: `**${cc[i]}** and **${cc[j]}** are strongly ${v > 0 ? "positively" : "negatively"} correlated (r = ${v.toFixed(2)}).` });
  }
  for (const c of full.names) {
    const p = 1 - notnaMean(full.cols[c]);
    if (p >= 0.1) out.push({ kind: "warning", text: `Column **${c}** is ${pct0(p)} empty.` });
  }
  const dups = dupCount(full);
  if (dups) out.push({ kind: "warning", text: `${fmtInt(dups)} duplicate rows found in the file.` });
  for (const m of measures.slice(0, 3)) {
    const x = nonNull(t.cols[m].v).sort((a, b) => a - b);
    if (x.length > 20) {
      const q1 = quantile(x, 0.25), q3 = quantile(x, 0.75), iqr = q3 - q1;
      const n = x.filter((v) => v < q1 - 3 * iqr || v > q3 + 3 * iqr).length;
      if (n && iqr > 0 && n < 0.05 * x.length) out.push({ kind: "warning", text: `${n} extreme outlier${n > 1 ? "s" : ""} in **${m}**.` });
    }
  }
  return out.slice(0, 10);
}

/* ===================================================================== rows & export */
function rows(t, page, size, sort, desc, q) {
  let idx = range(t.n);
  if (q) {
    const s = q.toLowerCase();
    idx = idx.filter((i) => t.names.some((n) => { const k = key(t.cols[n], t.cols[n].v[i]); return k !== null && k.toLowerCase().includes(s); }));
  }
  if (sort && t.cols[sort]) {
    const c = t.cols[sort];
    idx.sort((a, b) => {
      const va = c.v[a], vb = c.v[b];
      if (isNull(va)) return isNull(vb) ? 0 : 1;
      if (isNull(vb)) return -1;
      const r = va < vb ? -1 : va > vb ? 1 : 0;
      return desc ? -r : r;
    });
  }
  size = Math.max(1, Math.min(size, 500));
  page = Math.max(0, page);
  const chunk = idx.slice(page * size, (page + 1) * size);
  return { columns: t.names, rows: chunk.map((i) => t.names.map((n) => cell(t.cols[n], t.cols[n].v[i]))), total: idx.length, page, size };
}

function toCSV(t) {
  const q = (v) => { if (v === null) return ""; const s = String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const lines = [t.names.map(q).join(",")];
  for (let i = 0; i < t.n; i++) lines.push(t.names.map((n) => { const c = t.cols[n]; return q(c.type === "datetime" ? key(c, c.v[i]) : c.type === "boolean" ? key(c, c.v[i]) : c.v[i]); }).join(","));
  return lines.join("\n") + "\n";
}
async function toXLSX(t) {
  const XLSX = await loadSheetJS();
  const aoa = [t.names];
  for (let i = 0; i < t.n; i++) aoa.push(t.names.map((n) => {
    const c = t.cols[n], v = c.v[i];
    if (isNull(v)) return null;
    if (c.type === "datetime") { const d = new Date(v); return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()); }
    return v;
  }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa, { cellDates: true }), "Sheet1");
  return new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }));
}

/* ===================================================================== storage (IndexedDB, falls back to memory) */
const mem = new Map();   // id -> {meta, table}
let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((res) => {
    if (!window.indexedDB) return res(null);
    const req = indexedDB.open("datalens", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("datasets", { keyPath: "meta.id" });
    req.onsuccess = () => res(req.result);
    req.onerror = () => res(null);
  });
  return dbp;
}
function idb(mode, fn) {
  return db().then((d) => d && new Promise((res, rej) => {
    const tx = d.transaction("datasets", mode);
    const r = fn(tx.objectStore("datasets"));
    tx.oncomplete = () => res(r && r.result);
    tx.onerror = () => rej(tx.error);
  })).catch(() => null);
}
let loaded = null;
function loadAll() {
  if (!loaded) loaded = idb("readonly", (s) => s.getAll()).then((all) => { for (const rec of all || []) mem.set(rec.meta.id, rec); });
  return loaded;
}
const hex = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, "0")).join("").slice(0, n * 2);
let seq = 0;
async function save(name, filename, table, size) {
  const meta = {
    id: hex(6), name, filename, file_type: (filename.match(/\.([^.]+)$/) || [, "file"])[1].toLowerCase(),
    rows: table.n, cols: table.names.length, size_bytes: size, created_at: new Date().toISOString().slice(0, 19) + "+00:00", seq: Date.now() * 1000 + seq++,
  };
  const rec = { meta, table };
  mem.set(meta.id, rec);
  await idb("readwrite", (s) => s.put(rec));
  return publicMeta(meta);
}
const publicMeta = ({ seq: _s, ...m }) => m;
async function getRec(id) {
  await loadAll();
  const rec = mem.get(id);
  if (!rec) throw new ApiError(404, "Dataset not found");
  return rec;
}

/* ===================================================================== API routing */
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
function body(init) { try { return init && init.body ? JSON.parse(init.body) : {}; } catch (_) { return {}; } }

async function handle(url, init) {
  const method = ((init && init.method) || "GET").toUpperCase();
  const p = url.pathname.replace(/^.*?\/api\//, "/api/");
  const qs = url.searchParams;
  let m;
  if (p === "/api/health") return json({ ok: true });
  if (p === "/api/formats") return json({ extensions: SUPPORTED.slice().sort(), max_mb: MAX_MB, browser: true });
  if (p === "/api/datasets" && method === "GET") {
    await loadAll();
    return json([...mem.values()].map((r) => r.meta).sort((a, b) => b.seq - a.seq).map(publicMeta));
  }
  if (p === "/api/upload" && method === "POST") {
    const files = init.body.getAll("files");
    const created = [], errors = [];
    for (const f of files) {
      if (f.size > MAX_MB * 1024 * 1024) { errors.push({ file: f.name, error: `File is larger than ${MAX_MB} MB` }); continue; }
      try { for (const [name, t] of await parseFile(f)) created.push(await save(name, f.name, t, f.size)); }
      catch (e) { errors.push({ file: f.name, error: e.message }); }
    }
    if (!created.length && errors.length) return json({ detail: { errors } }, 400);
    return json({ created, errors });
  }
  if (p === "/api/samples" && method === "POST") {
    const created = [];
    const samples = window.DATALENS_SAMPLES ? window.DATALENS_SAMPLES() : [];
    for (const s of samples.reverse()) {     // newest first in the list -> first sample on top
      const file = new File([s.text], s.filename, { type: "text/csv" });
      for (const [, t] of await parseFile(file)) created.unshift(await save(s.name, s.filename, t, file.size));
    }
    return json({ created, errors: [] });
  }
  if ((m = p.match(/^\/api\/datasets\/(\w+)$/))) {
    const rec = await getRec(m[1]);
    if (method === "GET") return json({ ...publicMeta(rec.meta), roles: roles(rec.table), measures: rankMeasures(rec.table, roles(rec.table)) });
    if (method === "PATCH") {
      rec.meta.name = String(body(init).name || "").trim().slice(0, 120) || "Untitled";
      await idb("readwrite", (s) => s.put(rec));
      return json(publicMeta(rec.meta));
    }
    if (method === "DELETE") {
      mem.delete(m[1]);
      await idb("readwrite", (s) => s.delete(m[1]));
      return json({ deleted: m[1] });
    }
  }
  if ((m = p.match(/^\/api\/datasets\/(\w+)\/values\/(.+)$/))) {
    const rec = await getRec(m[1]);
    const col = decodeURIComponent(m[2]);
    const c = rec.table.cols[col];
    if (!c) throw new ApiError(404, "Column not found");
    const role = columnRole(c, col, rec.table.n);
    const out = { column: col, role };
    if (role === "number" || role === "datetime") {
      const nn = nonNull(c.v);
      let lo = null, hi = null;
      for (const v of nn) { if (lo === null || v < lo) lo = v; if (hi === null || v > hi) hi = v; }
      out.min = cell(c, lo); out.max = cell(c, hi);
    } else out.values = valueCounts(c, 200);
    return json(out);
  }
  if ((m = p.match(/^\/api\/datasets\/(\w+)\/(dashboard|profile|query|rows|export)$/)) && method === "POST") {
    const rec = await getRec(m[1]);
    const b = body(init);
    const filtered = () => applyFilters(rec.table, b.filters || []);
    switch (m[2]) {
      case "dashboard": return json(dashboard(rec.table, b.filters || []));
      case "profile": return json(profile(filtered()));
      case "query": return json(aggregate(filtered(), b.spec || {}));
      case "rows": return json(rows(filtered(), +qs.get("page") || 0, +qs.get("size") || 50, qs.get("sort"), qs.get("desc") === "true", qs.get("q")));
      case "export": {
        const t = filtered();
        const safe = rec.meta.name.replace(/[^\w\- ]+/g, "_").trim() || "data";
        if (qs.get("fmt") === "xlsx") {
          return new Response(new Blob([await toXLSX(t)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), { headers: { "Content-Disposition": `attachment; filename="${safe}.xlsx"` } });
        }
        return new Response(new Blob([toCSV(t)], { type: "text/csv" }), { headers: { "Content-Disposition": `attachment; filename="${safe}.csv"` } });
      }
    }
  }
  throw new ApiError(404, "Not found");
}

const realFetch = window.fetch.bind(window);
window.fetch = async function (input, init) {
  const url = new URL(typeof input === "string" ? input : input.url, location.href);
  if (!/\/api\//.test(url.pathname) || url.origin !== location.origin) return realFetch(input, init);
  try {
    await new Promise((r) => setTimeout(r, 0));   // let the UI paint "loading" states first
    return await handle(url, init || {});
  } catch (e) {
    if (e instanceof ApiError) return json({ detail: e.detail }, e.status);
    console.error(e);
    return json({ detail: e.message || String(e) }, 500);
  }
};

// Exposed for tests
window.DataLensEngine = { parseFile, clean, aggregate, dashboard, profile, applyFilters, roles, parseDate };
})();
