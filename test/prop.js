'use strict';
/** 零依赖属性测试迷你引擎：可复现随机、边界值、自动缩例。 */
const crypto = require('node:crypto');
const hashSeed = (s) => { let h = 2166136261 >>> 0; for (let i = 0; i < s.length; i += 1) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h >>> 0; };
function seedFromEnv() { const raw = process.env.PROP_SEED; if (raw !== undefined && raw !== '') { const t = String(raw).trim(); return /^\d+$/.test(t) ? Number(t) >>> 0 : hashSeed(t); } return crypto.randomBytes(4).readUInt32BE(0); }
function mulberry32(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const unique = (xs) => { const out = []; for (const x of xs) if (x !== undefined && x !== null && !out.includes(x)) out.push(x); return out; };
const randBytes = (rng, n) => { const b = Buffer.alloc(n); for (let i = 0; i < n; i += 1) b[i] = Math.floor(rng() * 256); return b; };
const generator = (gen, shrink, boundaries) => ({ gen, shrink: shrink || (() => []), boundaries: boundaries || (() => []) });
const clampInt = (v, min, max) => Math.max(min, Math.min(max, Math.trunc(v)));
function intCandidates(value, min = -Infinity, max = Infinity) {
  const out = [], add = (x) => { x = Math.trunc(x); if (Number.isFinite(x) && x >= min && x <= max && x !== value && !out.includes(x)) out.push(x); };
  if (value > 0) { add(0); add(Math.floor(value / 2)); add(value - 1); }
  else if (value < 0) { add(0); add(-Math.floor(-value / 2)); add(value + 1); }
  return out;
}
function int(min, max) {
  min = Math.trunc(min); max = Math.trunc(max); if (min > max) [min, max] = [max, min];
  return generator((rng) => min + Math.floor(rng() * (max - min + 1)), (v) => intCandidates(Math.trunc(v), min, max),
    () => unique([min, max, clampInt(0, min, max), clampInt(1, min, max), clampInt(-1, min, max), clampInt(min + 1, min, max), clampInt(max - 1, min, max)]));
}
const bool = () => generator((rng) => rng() < 0.5, () => [], () => [false, true]);
function oneOf(values) { const items = Array.from(values); if (!items.length) throw Error('oneOf 需要至少一个候选值'); return generator((rng) => items[Math.floor(rng() * items.length)], () => [], () => items.slice()); }
function str(min = 0, max = 64, alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_- ') {
  min = Math.max(0, Math.trunc(min)); max = Math.max(min, Math.trunc(max));
  const chars = Array.from(String(alphabet)); if (!chars.length) throw Error('str 字母表不能为空');
  const rep = (ch, n) => Array(n).fill(ch).join('');
  return generator((rng) => { const n = min + Math.floor(rng() * (max - min + 1)); let s = ''; for (let i = 0; i < n; i += 1) s += chars[Math.floor(rng() * chars.length)]; return s; },
    (v) => { if (typeof v !== 'string' || v.length <= min) return []; const out = [], add = (c) => { if (c.length >= min && c.length < v.length && c !== v && !out.includes(c)) out.push(c); };
      const len = Array.from(v).length; add(v.slice(0, min)); add(v.slice(0, Math.floor((len + min) / 2))); add(v.slice(0, len - 1)); add(v.slice(1)); return out; },
    () => unique([rep(chars[0], min), rep(chars[0], max), rep(chars[chars.length - 1], max)]));
}
const pad = (n, w) => String(n).padStart(w, '0');
const formatDate = (ms) => { const d = new Date(ms); return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1, 2)}-${pad(d.getUTCDate(), 2)}`; };
function dateIso(minYear = 2000, maxYear = 2030) {
  minYear = Math.trunc(minYear); maxYear = Math.trunc(maxYear); if (minYear > maxYear) [minYear, maxYear] = [maxYear, minYear];
  const start = Date.UTC(minYear, 0, 1), end = Date.UTC(maxYear, 11, 31), days = Math.floor((end - start) / 86400000) + 1, minDate = formatDate(start);
  return generator((rng) => formatDate(start + Math.floor(rng() * days) * 86400000), (v) => (v === minDate ? [] : [minDate]),
    () => unique([minDate, formatDate(end), formatDate(Date.UTC(minYear, 1, 28)), formatDate(Date.UTC(maxYear, 0, 1))]));
}
const resolveDim = (spec, rng) => (typeof spec === 'number' && Number.isFinite(spec) ? Math.max(1, Math.trunc(spec)) : spec && typeof spec.gen === 'function' ? Math.max(1, Math.trunc(Number(spec.gen(rng)) || 1)) : 1 + Math.floor(rng() * 512));
function dimsFor(w, h) {
  const ws = typeof w === 'number' && Number.isFinite(w) ? [Math.max(1, Math.trunc(w))] : [1, 3], hs = typeof h === 'number' && Number.isFinite(h) ? [Math.max(1, Math.trunc(h))] : [1, 2];
  const pairs = []; for (const a of ws) for (const b of hs) pairs.push([a, b]); return pairs.slice(0, 4);
}
function imageGen(build, w, h, boundary) {
  return generator((rng) => build(rng, resolveDim(w, rng), resolveDim(h, rng)), () => [],
    () => { const rng = mulberry32(0x9e3779b9); return boundary ? boundary(rng) : dimsFor(w, h).map(([a, b]) => build(rng, a, b)); });
}
function validPng(w, h) {
  return imageGen((rng, a, b) => { const ww = clampInt(a, 1, 0xffffffff), hh = clampInt(b, 1, 0xffffffff), buf = randBytes(rng, 33 + Math.floor(rng() * 16));
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0); buf.writeUInt32BE(13, 8); buf.write('IHDR', 12, 'latin1'); buf.writeUInt32BE(ww, 16); buf.writeUInt32BE(hh, 20); buf[24] = 8; buf[25] = 6; return buf; }, w, h);
}
function validGif(w, h) {
  return imageGen((rng, a, b) => { const ww = clampInt(a, 1, 0xffff), hh = clampInt(b, 1, 0xffff), buf = randBytes(rng, 14 + Math.floor(rng() * 16));
    buf.write(rng() < 0.5 ? 'GIF89a' : 'GIF87a', 0, 'latin1'); buf.writeUInt16LE(ww, 6); buf.writeUInt16LE(hh, 8); return buf; }, w, h);
}
function validWebp(w, h, kind) {
  const build = (rng, a, b, forced) => {
    const chosen = forced === undefined ? ['VP8', 'VP8L', 'VP8X'][Math.floor(rng() * 3)] : String(forced).replace(/\s+/g, '').toUpperCase();
    const code = chosen === 'VP8L' ? 'VP8L' : chosen === 'VP8X' ? 'VP8X' : 'VP8', ww = Math.max(1, Math.trunc(a)), hh = Math.max(1, Math.trunc(b));
    const buf = randBytes(rng, 32 + Math.floor(rng() * 16));
    buf.write('RIFF', 0, 'latin1'); buf.writeUInt32LE(buf.length - 8, 4); buf.write('WEBP', 8, 'latin1'); buf.write(code === 'VP8' ? 'VP8 ' : code, 12, 'latin1');
    if (code === 'VP8') { buf.writeUInt16LE(Math.min(ww, 0x3fff) & 0x3fff, 26); buf.writeUInt16LE(Math.min(hh, 0x3fff) & 0x3fff, 28); }
    else if (code === 'VP8L') { const x = Math.min(ww, 16384), y = Math.min(hh, 16384); buf.writeUInt32LE((((y - 1) << 14) | (x - 1)) >>> 0, 21); }
    else { const x = Math.min(ww, 0x1000000) - 1, y = Math.min(hh, 0x1000000) - 1; [x, y].forEach((v, i) => { const o = 24 + i * 3; buf[o] = v & 255; buf[o + 1] = (v >>> 8) & 255; buf[o + 2] = (v >>> 16) & 255; }); }
    return buf;
  };
  return imageGen((rng, a, b) => build(rng, a, b, kind), w, h, (rng) => {
    const [a, b] = dimsFor(w, h)[0], kinds = kind === undefined ? ['VP8', 'VP8L', 'VP8X'] : [kind];
    return kinds.map((k) => build(rng, a, b, k));
  });
}
function validJpeg(w, h) {
  const markers = [0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf];
  return imageGen((rng, a, b) => {
    const ww = clampInt(a, 1, 0xffff), hh = clampInt(b, 1, 0xffff), app = randBytes(rng, 18), sof = randBytes(rng, 19);
    app[0] = 0xff; app[1] = 0xe0; app.writeUInt16BE(16, 2);
    sof[0] = 0xff; sof[1] = markers[Math.floor(rng() * markers.length)]; sof.writeUInt16BE(17, 2); sof[4] = 8; sof.writeUInt16BE(hh, 5); sof.writeUInt16BE(ww, 7);
    return Buffer.concat([Buffer.from([0xff, 0xd8]), app, sof, randBytes(rng, 4 + Math.floor(rng() * 12))]);
  }, w, h);
}
function randomBytes(min = 0, max = 64) {
  min = Math.max(0, Math.trunc(min)); max = Math.max(min, Math.trunc(max));
  return generator((rng) => randBytes(rng, min + Math.floor(rng() * (max - min + 1))),
    (v) => { const buf = Buffer.isBuffer(v) ? v : Buffer.from(v), out = []; if (buf.length <= min) return out;
      const add = (n) => { if (n >= min && n < buf.length) { const c = Buffer.from(buf.subarray(0, n)); if (!out.some((x) => x.equals(c))) out.push(c); } };
      add(min); add(Math.floor((buf.length + min) / 2)); add(buf.length - 1); return out; },
    () => [Buffer.alloc(min), Buffer.alloc(max)]);
}
const normalizeGen = (item) => (typeof item === 'function' ? { gen: item, shrink: null, boundaries: () => [] } : item && typeof item.gen === 'function' ? item : (() => { throw Error('无效的生成器'); })());
function defaultShrink(value) {
  if (typeof value === 'number' && Number.isInteger(value)) return intCandidates(value);
  if (typeof value === 'string' && value.length > 0) return unique(['', value.slice(0, Math.floor(value.length / 2)), value.slice(0, value.length - 1), value.slice(1)]);
  if (Array.isArray(value) && value.length > 0) { const out = []; if (value.length > 1) out.push(value.slice(0, Math.floor(value.length / 2))); for (let i = 0; i < value.length; i += 1) out.push(value.slice(0, i).concat(value.slice(i + 1))); return out; }
  if (Buffer.isBuffer(value) && value.length > 0) { const out = []; if (value.length > 1) out.push(Buffer.from(value.subarray(0, Math.floor(value.length / 2)))); out.push(Buffer.from(value.subarray(0, value.length - 1))); return out; }
  return [];
}
function candidatesFor(genObj, value) {
  const raw = genObj && typeof genObj.shrink === 'function' ? genObj.shrink(value) : defaultShrink(value), out = [];
  for (const c of raw || []) { if (c === value || (typeof c === 'number' && Number.isNaN(c))) continue; if (Buffer.isBuffer(value) && Buffer.isBuffer(c) && value.equals(c)) continue; if (JSON.stringify(c) === JSON.stringify(value)) continue; out.push(c); }
  return out;
}
const checkPredicate = (predicate, args) => { try { return { failed: predicate(...args) === false, error: null }; } catch (error) { return { failed: true, error }; } };
function shrinkArgs(gens, args, predicate) {
  let current = args.slice();
  for (let round = 0; round < 10000; round += 1) {
    let improved = false;
    for (let i = 0; i < current.length && !improved; i += 1) {
      for (const c of candidatesFor(gens[i], current[i])) { const trial = current.slice(); trial[i] = c; if (checkPredicate(predicate, trial).failed) { current = trial; improved = true; break; } }
    }
    if (!improved) break;
  }
  return current;
}
function show(value) {
  if (Buffer.isBuffer(value)) return `Buffer(${value.length})${value.length <= 24 ? ' 0x' + value.toString('hex') : ' 0x' + value.subarray(0, 16).toString('hex') + '…'}`;
  if (typeof value === 'string') return JSON.stringify(value.length > 140 ? value.slice(0, 140) + '…' : value);
  try { const text = JSON.stringify(value, (k, v) => (Buffer.isBuffer(v) ? `Buffer(${v.length})` : v)); return text && text.length > 220 ? text.slice(0, 220) + '…' : String(text); } catch (error) { return String(value); }
}
function forall(name, generators, predicate, opts = {}) {
  const gens = (Array.isArray(generators) ? generators : [generators]).map(normalizeGen), runs = Math.max(1, Math.trunc(opts.runs === undefined ? 150 : opts.runs));
  const seed = opts.seed === undefined ? seedFromEnv() : opts.seed >>> 0, rng = mulberry32(seed);
  const boundarySets = gens.map((g) => { try { return typeof g.boundaries === 'function' ? g.boundaries() : []; } catch (error) { return []; } });
  const boundaryRuns = Math.min(Math.max(0, ...boundarySets.map((b) => b.length)), runs);
  for (let run = 0; run < runs; run += 1) {
    const args = gens.map((g, i) => (run < boundaryRuns && boundarySets[i].length ? boundarySets[i][run % boundarySets[i].length] : g.gen(rng)));
    const outcome = checkPredicate(predicate, args);
    if (!outcome.failed) continue;
    const minimal = shrinkArgs(gens, args, predicate), finalOutcome = checkPredicate(predicate, minimal), reason = finalOutcome.error || outcome.error;
    const message = `${name} 属性失败（seed=${seed}，PROP_SEED=${seed}）\n  最小反例: [${minimal.map(show).join(', ')}]${reason && reason.message ? '：' + reason.message : ''}`;
    console.error(`\n✗ ${message}`);
    const failure = new Error(message); if (reason) failure.cause = reason; throw failure;
  }
}
module.exports = { mulberry32, forall, int, bool, oneOf, str, dateIso, validPng, validGif, validWebp, validJpeg, randomBytes };
