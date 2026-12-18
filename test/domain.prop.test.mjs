import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as domain from '../public/domain.js';

const require = createRequire(import.meta.url);
const P = require('./prop.js');
const validation = require('../lib/validation.js');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appSource = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');

function extractFunction(source, name) {
  const marker = `function ${name}(`;
  const start = source.indexOf(marker);
  assert.ok(start >= 0, `未找到函数 ${name}`);
  let depth = 0;
  let quote = '';
  for (let i = source.indexOf('{', start); i < source.length; i += 1) {
    const ch = source[i];
    if (quote) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`函数 ${name} 大括号不匹配`);
}

function loadExtracted(name, extra = '') {
  return new Function(`${extra}\n${extractFunction(appSource, name)}\nreturn ${name};`)();
}

const dayIso = (offset) => new Date(Date.UTC(2026, 0, 1 + offset) - 8 * 3600000).toISOString();
const dayText = (offset) => domain.addDays('2026-01-01', offset);

function emptyWorkspace() {
  return {
    rooms: [],
    people: [],
    bookings: [],
    fields: { rooms: [], people: [], bookings: [] },
    hidden: { rooms: [], people: [], bookings: [] },
    columnOrder: { rooms: [], people: [], bookings: [] },
    bookingOrder: 'auto',
  };
}

function makeRoom(id) {
  return {
    id,
    name: '摄影棚' + id,
    extra: {},
    code: '',
    kind: '',
    area: '',
    location: '',
    equipment: '',
    note: '',
    color: 'slate',
  };
}

function makePerson(id) {
  return {
    id,
    name: '成员' + id,
    extra: {},
    role: '',
    team: '',
    email: '',
    phone: '',
    note: '',
    color: 'blue',
  };
}

function makeBooking(id, roomId, personId, startOffset, endOffset) {
  return {
    id,
    name: '拍摄' + id,
    extra: {},
    roomId,
    personId,
    start: dayIso(startOffset),
    end: dayIso(endOffset),
    note: '',
  };
}

const honeycombLayout = loadExtracted('honeycombLayout');
const shortRoomName = loadExtracted('shortRoomName');

test('B1 预约冲突：rangeConflicts 为空当且仅当服务端冲突校验通过', () => {
  const caseGen = {
    gen(rng) {
      const roomCount = 1 + Math.floor(rng() * 4);
      const rooms = Array.from({ length: roomCount }, (_, i) => makeRoom('r' + i));
      const people = [makePerson('p0')];
      const bookings = [];
      let bid = 0;
      for (const room of rooms) {
        let cursor = Math.floor(rng() * 3);
        const count = Math.floor(rng() * 6);
        for (let i = 0; i < count; i += 1) {
          const start = cursor + Math.floor(rng() * 4);
          const end = start + 1 + Math.floor(rng() * 3);
          if (end > 25) break;
          bookings.push(makeBooking('b' + bid++, room.id, 'p0', start, end));
          cursor = end;
        }
      }
      const s = Math.floor(rng() * 20);
      const e = s + Math.floor(rng() * 5);
      const roomId = rooms[Math.floor(rng() * roomCount)].id;
      return { data: { ...emptyWorkspace(), rooms, people, bookings }, roomId, s, e };
    },
    boundaries: () => [],
    shrink: () => [],
  };
  P.forall('B1 rangeConflicts iff validate', [caseGen], ({ data, roomId, s, e }) => {
    const base = structuredClone(data);
    validation.validate(base, base);
    const conflicts = domain.rangeConflicts(base.bookings, roomId, dayText(s), dayText(e));
    const expectedConflict = conflicts.length > 0;
    const next = structuredClone(base);
    next.bookings.push(makeBooking('candidate', roomId, 'p0', s, e + 1));
    let rejected = false;
    try {
      validation.validate(next, base);
    } catch (error) {
      rejected = true;
      assert.ok(error instanceof validation.Invalid);
      assert.match(error.message, /已有预约/);
    }
    assert.equal(rejected, expectedConflict);
  });
});

test('B3 蜂窝煤排版：sum===n 且每行 1<=c<=cap', () => {
  P.forall('B3 honeycombLayout', [P.int(0, 500), P.int(1, 10)], (n, cap) => {
    const counts = honeycombLayout(n, cap);
    assert.ok(Array.isArray(counts));
    assert.equal(counts.reduce((sum, value) => sum + value, 0), n);
    for (const count of counts) {
      assert.ok(Number.isInteger(count) && count >= 1 && count <= cap, `行人数 ${count} 越过 [1, ${cap}]`);
    }
    if (n === 0) assert.equal(counts.length, 0);
  });
});

test('B8 本地启动快照：损坏/截断/缺字段 JSON 永不抛错，只接受合法结构', () => {
  const constMatch = /const BOOT_CACHE_KEY = [^;]+;/.exec(appSource);
  assert.ok(constMatch, '未找到 BOOT_CACHE_KEY');
  const makeReader = new Function(
    'localStorage',
    `${constMatch[0]}\n${extractFunction(appSource, 'readBootCache')}\nreturn readBootCache;`,
  );
  const readCache = (raw) =>
    makeReader({
      getItem(key) {
        return key === 'jingjian-boot-cache-v1' ? raw : null;
      },
    })();

  const expected = (saved) => {
    if (!saved || typeof saved !== 'object') return null;
    if (saved.kind === 'workspace') {
      const data = saved.data;
      if (!saved.user) return null;
      if (!data || !Array.isArray(data.rooms) || !Array.isArray(data.people) || !Array.isArray(data.bookings)) return null;
      return saved;
    }
    if (saved.kind === 'identities') {
      if (!Array.isArray(saved.identities)) return null;
      return saved;
    }
    return null;
  };
  const checkRaw = (raw) => {
    let parsed;
    let parseOk = true;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      parseOk = false;
    }
    let result;
    assert.doesNotThrow(() => {
      result = readCache(raw);
    });
    if (parseOk && parsed && typeof parsed === 'object') assert.deepEqual(result, expected(parsed));
    else assert.equal(result, null);
  };

  const rawGen = {
    gen(rng) {
      const alphabet = '{}[]",:0123456789abcdefnulrtf\\/ \n\t';
      const length = Math.floor(rng() * 100);
      let out = '';
      for (let i = 0; i < length; i += 1) out += alphabet[Math.floor(rng() * alphabet.length)];
      return out;
    },
    boundaries: () => ['', '{', '{bad', 'null', '[]', '{"kind":"workspace"}', '{"kind":"identities","identities":[]}'],
    shrink: () => [],
  };
  const structuredGen = {
    gen(rng) {
      const kind = ['workspace', 'identities', 'other'][Math.floor(rng() * 3)];
      let obj = { kind, ts: Math.floor(rng() * 1e6) };
      if (kind === 'workspace') {
        if (rng() < 0.85) obj.user = rng() < 0.7 ? { id: 'u1', name: '管理员' } : null;
        if (rng() < 0.85) {
          obj.data = {
            rooms: rng() < 0.75 ? [] : (rng() < 0.5 ? {} : null),
            people: rng() < 0.75 ? [{ id: 'p1' }] : null,
            bookings: rng() < 0.75 ? [] : 'nope',
          };
        }
      } else if (kind === 'identities') {
        if (rng() < 0.85) obj.identities = rng() < 0.75 ? [{ kind: 'admin', id: 'admin' }] : {};
      }
      if (rng() < 0.15) delete obj.kind;
      const json = JSON.stringify(obj);
      const mode = Math.floor(rng() * 3);
      if (mode === 0) return json.slice(0, Math.floor(rng() * json.length));
      if (mode === 1 && json.length) {
        const at = Math.floor(rng() * json.length);
        return json.slice(0, at) + ['{', '}', '"', ',', 'x'][Math.floor(rng() * 5)] + json.slice(at + 1);
      }
      return json;
    },
    boundaries: () => [
      JSON.stringify({ kind: 'workspace', user: { id: 'u1' }, data: { rooms: [], people: [], bookings: [] }, ts: 1 }),
      JSON.stringify({ kind: 'workspace', data: { rooms: [], people: [], bookings: [] } }),
      JSON.stringify({ kind: 'identities', identities: [] }),
      JSON.stringify({ kind: 'identities', identities: null }),
      JSON.stringify({ kind: 'other' }),
      JSON.stringify(null),
    ],
    shrink: () => [],
  };
  P.forall('B8 损坏与截断 JSON', [rawGen], checkRaw, { runs: 100 });
  P.forall('B8 合法与缺字段结构', [structuredGen], checkRaw, { runs: 100 });

  const validWorkspace = { kind: 'workspace', user: { id: 'u1' }, data: { rooms: [], people: [], bookings: [] }, ts: 7 };
  const validIdentities = { kind: 'identities', identities: [{ kind: 'admin', id: 'admin' }], ts: 8 };
  assert.deepEqual(readCache(JSON.stringify(validWorkspace)), validWorkspace);
  assert.deepEqual(readCache(JSON.stringify(validIdentities)), validIdentities);
});

test('B11 时间轴日期工具：互逆、闰年跨月、shortRoomName 非空', () => {
  P.forall('B11 addDays/diffDays 互逆', [P.dateIso(1900, 2100), P.int(-20000, 20000)], (date, days) => {
    assert.equal(domain.diffDays(date, domain.addDays(date, days)), days);
  });

  const isLeap = (year) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  P.forall('B11 闰年跨月', [P.int(1600, 2400)], (year) => {
    const feb28 = `${String(year).padStart(4, '0')}-02-28`;
    const mar1 = `${String(year).padStart(4, '0')}-03-01`;
    if (isLeap(year)) {
      const feb29 = `${String(year).padStart(4, '0')}-02-29`;
      assert.equal(domain.addDays(feb28, 1), feb29);
      assert.equal(domain.addDays(feb29, 1), mar1);
      assert.equal(domain.diffDays(feb28, mar1), 2);
    } else {
      assert.equal(domain.addDays(feb28, 1), mar1);
      assert.equal(domain.diffDays(feb28, mar1), 1);
    }
  });
  assert.equal(domain.addDays('2000-02-28', 1), '2000-02-29');
  assert.equal(domain.addDays('1900-02-28', 1), '1900-03-01');
  assert.equal(domain.addDays('2024-02-29', 1), '2024-03-01');
  assert.equal(domain.addDays('2023-02-28', 1), '2023-03-01');

  const roomNameGen = {
    gen(rng) {
      const alphabet = Array.from('摄影棚间房实景豪华空间 ・·—-_aZ09');
      const length = 1 + Math.floor(rng() * 40);
      let out = '';
      for (let i = 0; i < length; i += 1) out += alphabet[Math.floor(rng() * alphabet.length)];
      if (!out.trim()) {
        const at = Math.floor(rng() * out.length);
        out = out.slice(0, at) + '棚' + out.slice(at + 1);
      }
      return out;
    },
    boundaries: () => ['a', '摄影棚', '豪华摄影棚', ' 棚 ', '···', '房', '间', '实景空间'],
    shrink: () => [],
  };
  P.forall('B11 shortRoomName 非空', [roomNameGen], (name) => {
    const short = shortRoomName(name);
    assert.equal(typeof short, 'string');
    assert.ok(short.length > 0, `shortRoomName(${JSON.stringify(name)}) 返回空串`);
  });
});

test('B13 三方合并基础属性：不相交可交换、同字段不同值抛错、相同值收敛', () => {
  const fields = ['name', 'roomId', 'personId', 'start', 'end', 'status', 'note'];
  const plainFields = fields.filter((field) => field !== 'start' && field !== 'end');
  const freshRange = (rng) => {
    const startMs = Date.UTC(2026, 0, 1) + Math.floor(rng() * 1000) * 3600000;
    const endMs = startMs + (1 + Math.floor(rng() * 48)) * 3600000;
    return [new Date(startMs).toISOString(), new Date(endMs).toISOString()];
  };
  const text = (rng, prefix) => {
    const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
    let out = prefix;
    const length = 1 + Math.floor(rng() * 6);
    for (let i = 0; i < length; i += 1) out += alphabet[Math.floor(rng() * alphabet.length)];
    return out;
  };
  const baseRecord = (rng) => {
    const record = { id: 'rec1', extra: { k1: text(rng, 'b1-'), k2: text(rng, 'b2-') } };
    for (const field of plainFields) record[field] = `${field}-base-${Math.floor(rng() * 1e6)}`;
    const [start, end] = freshRange(rng);
    record.start = start;
    record.end = end;
    return record;
  };

  const disjointGen = {
    gen(rng) {
      const base = baseRecord(rng);
      const draft = structuredClone(base);
      const latest = structuredClone(base);
      const editA = [];
      const editB = [];
      if (rng() < 0.4) {
        const [start, end] = freshRange(rng);
        const target = rng() < 0.5 ? { record: draft, edits: editA } : { record: latest, edits: editB };
        target.record.start = start;
        target.record.end = end;
        target.edits.push(['field', 'start', start], ['field', 'end', end]);
      }
      const shuffled = plainFields.slice().sort(() => rng() - 0.5);
      for (const field of shuffled) {
        const pick = rng();
        if (pick < 0.35) {
          draft[field] = text(rng, 'a-');
          editA.push(['field', field, draft[field]]);
        } else if (pick < 0.7) {
          latest[field] = text(rng, 'b-');
          editB.push(['field', field, latest[field]]);
        }
      }
      for (const key of ['k1', 'k2']) {
        const pick = rng();
        if (pick < 0.35) {
          draft.extra[key] = text(rng, 'a-');
          editA.push(['extra', key, draft.extra[key]]);
        } else if (pick < 0.7) {
          latest.extra[key] = text(rng, 'b-');
          editB.push(['extra', key, latest.extra[key]]);
        }
      }
      const used = new Set(editA.concat(editB).map(([kind, key]) => `${kind}:${key}`));
      if (!editA.length) {
        const free = plainFields.find((key) => !used.has(`field:${key}`)) || ['k1', 'k2'].find((key) => !used.has(`extra:${key}`));
        if (free) {
          if (free === 'k1' || free === 'k2') {
            draft.extra[free] = text(rng, 'a-');
            editA.push(['extra', free, draft.extra[free]]);
            used.add(`extra:${free}`);
          } else {
            draft[free] = text(rng, 'a-');
            editA.push(['field', free, draft[free]]);
            used.add(`field:${free}`);
          }
        }
      }
      if (!editB.length) {
        const free = plainFields.find((key) => !used.has(`field:${key}`)) || ['k1', 'k2'].find((key) => !used.has(`extra:${key}`));
        if (free) {
          if (free === 'k1' || free === 'k2') {
            latest.extra[free] = text(rng, 'b-');
            editB.push(['extra', free, latest.extra[free]]);
          } else {
            latest[free] = text(rng, 'b-');
            editB.push(['field', free, latest[free]]);
          }
        }
      }
      return { base, draft, latest, editA, editB };
    },
    boundaries: () => [],
    shrink: () => [],
  };
  P.forall('B13 不相交字段可交换合并', [disjointGen], ({ base, draft, latest, editA, editB }) => {
    const expected = structuredClone(base);
    for (const [kind, key, value] of editA.concat(editB)) {
      if (kind === 'extra') expected.extra[key] = value;
      else expected[key] = value;
    }
    const merged1 = domain.mergeRecord(base, draft, latest);
    const merged2 = domain.mergeRecord(base, latest, draft);
    assert.deepEqual(merged1, merged2);
    assert.deepEqual(merged1, expected);
  });

  const conflictGen = {
    gen(rng) {
      const base = baseRecord(rng);
      const draft = structuredClone(base);
      const latest = structuredClone(base);
      const useExtra = rng() < 0.4;
      const field = useExtra ? (rng() < 0.5 ? 'k1' : 'k2') : fields[Math.floor(rng() * fields.length)];
      const baseValue = text(rng, 'old-');
      const mine = text(rng, 'mine-');
      const theirs = text(rng, 'theirs-');
      if (useExtra) {
        base.extra[field] = baseValue;
        draft.extra[field] = mine;
        latest.extra[field] = theirs;
      } else {
        base[field] = baseValue;
        draft[field] = mine;
        latest[field] = theirs;
      }
      return { base, draft, latest, useExtra, field, baseValue, mine, theirs };
    },
    boundaries: () => [],
    shrink: () => [],
  };
  P.forall('B13 同字段不同值必抛错', [conflictGen], ({ base, draft, latest }) => {
    assert.throws(() => domain.mergeRecord(base, draft, latest), /也被其他人修改/);
  });

  const convergeGen = {
    gen(rng) {
      const base = baseRecord(rng);
      const draft = structuredClone(base);
      const latest = structuredClone(base);
      const useExtra = rng() < 0.4;
      const field = useExtra ? (rng() < 0.5 ? 'k1' : 'k2') : fields[Math.floor(rng() * fields.length)];
      let same;
      if (useExtra) {
        same = text(rng, 'same-');
        draft.extra[field] = same;
        latest.extra[field] = same;
      } else if (field === 'start') {
        const endMs = Date.parse(base.end);
        same = new Date(endMs - (1 + Math.floor(rng() * 72)) * 3600000).toISOString();
        draft.start = same;
        latest.start = same;
      } else if (field === 'end') {
        const startMs = Date.parse(base.start);
        same = new Date(startMs + (1 + Math.floor(rng() * 72)) * 3600000).toISOString();
        draft.end = same;
        latest.end = same;
      } else {
        same = text(rng, 'same-');
        draft[field] = same;
        latest[field] = same;
      }
      return { base, draft, latest, useExtra, field, same };
    },
    boundaries: () => [],
    shrink: () => [],
  };
  P.forall('B13 同字段相同值收敛', [convergeGen], ({ base, draft, latest, useExtra, field, same }) => {
    const merged = domain.mergeRecord(base, draft, latest);
    const swapped = domain.mergeRecord(base, latest, draft);
    assert.deepEqual(merged, swapped);
    if (useExtra) assert.equal(merged.extra[field], same);
    else assert.equal(merged[field], same);
  });
});

test('B14 图片头解析：domain.imageInfo 与 validation.imageInfo 完全一致且不崩溃', () => {
  const check = (bytes, expectedMime) => {
    let a;
    let b;
    assert.doesNotThrow(() => {
      a = domain.imageInfo(bytes);
      b = validation.imageInfo(bytes);
    });
    assert.deepEqual(a, b);
    if (expectedMime) {
      assert.ok(a, '合法图片应能解析出头信息');
      assert.equal(a.mime, expectedMime);
      assert.ok(a.width > 0 && a.height > 0);
    }
    return a;
  };
  const randomDims = () => [P.int(1, 2048), P.int(1, 2048)];

  const pngDims = randomDims();
  P.forall('B14 PNG', [P.validPng(pngDims[0], pngDims[1])], (bytes) => check(bytes, 'image/png'));
  const gifDims = randomDims();
  P.forall('B14 GIF', [P.validGif(gifDims[0], gifDims[1])], (bytes) => check(bytes, 'image/gif'));
  for (const kind of ['VP8', 'VP8L', 'VP8X']) {
    const dims = randomDims();
    P.forall(`B14 WebP ${kind}`, [P.validWebp(dims[0], dims[1], kind)], (bytes) => check(bytes, 'image/webp'));
  }
  const jpegDims = randomDims();
  P.forall('B14 JPEG', [P.validJpeg(jpegDims[0], jpegDims[1])], (bytes) => check(bytes, 'image/jpeg'));
  P.forall('B14 随机噪声字节流', [P.randomBytes(0, 256)], (bytes) => {
    check(bytes, null);
  });
});

test('C1 交叉修改 start/end 不会拼出非法预约', () => {
  const iso = (day) => new Date(Date.UTC(2026, 0, 1 + day) - 8 * 3600000).toISOString();
  const makeBase = () => ({
    id: 'b1',
    name: '拍摄',
    roomId: 'r1',
    personId: 'p1',
    note: '',
    extra: {},
    start: iso(0),
    end: iso(2),
  });
  const gen = {
    gen(rng) {
      const mode = Math.floor(rng() * 3);
      const base = makeBase();
      const draft = structuredClone(base);
      const latest = structuredClone(base);
      if (mode === 0) {
        draft.start = iso(1 + Math.floor(rng() * 10));
        latest.end = iso(3 + Math.floor(rng() * 8));
      } else if (mode === 1) {
        latest.start = iso(1 + Math.floor(rng() * 10));
        draft.end = iso(3 + Math.floor(rng() * 8));
      } else {
        const endDay = Math.floor(rng() * 6);
        const startDay = endDay + Math.floor(rng() * 3);
        draft.start = iso(startDay);
        draft.end = iso(endDay);
      }
      return { base, draft, latest };
    },
    boundaries: () => {
      const base = makeBase();
      const cases = [];
      const add = (mutate) => {
        const draft = structuredClone(base);
        const latest = structuredClone(base);
        mutate(draft, latest);
        cases.push({ base, draft, latest });
      };
      add((draft, latest) => {
        draft.start = iso(5);
        latest.end = iso(6);
      });
      add((draft, latest) => {
        draft.end = iso(6);
        latest.start = iso(5);
      });
      add((draft) => {
        draft.start = iso(3);
        draft.end = iso(3);
      });
      return cases;
    },
    shrink: () => [],
  };
  P.forall('C1 start/end 冲突', [gen], ({ base, draft, latest }) => {
    let thrown = null;
    try {
      domain.mergeRecord(base, draft, latest);
    } catch (error) {
      thrown = error;
    }
    assert.ok(thrown, '应抛出冲突错误而不是拼出非法预约');
    assert.match(thrown.message, /也被其他人修改/);
    assert.match(thrown.message, /开始日期/);
    assert.match(thrown.message, /结束日期/);
    const startMs = Date.parse(draft.start);
    const endMs = Date.parse(draft.end);
    assert.ok(Number.isFinite(startMs) && Number.isFinite(endMs));
  });
});

test('C2 删除可选键不复活旧值', () => {
  const keys = ['avatar', 'disabled', 'blocked', 'note', 'status'];
  const valueFor = (key) => (key === 'avatar' ? 7 : key === 'disabled' || key === 'blocked' ? true : `${key}-old`);
  const gen = {
    gen(rng) {
      const key = keys[Math.floor(rng() * keys.length)];
      const base = { id: 'rec1', name: '记录', extra: { k1: 'base-extra' } };
      base[key] = valueFor(key);
      const draft = structuredClone(base);
      delete draft[key];
      const latest = structuredClone(base);
      latest.extra.k1 = 'latest-extra';
      return { base, draft, latest, key };
    },
    boundaries: () =>
      keys.map((key) => {
        const base = { id: 'rec1', name: '记录', extra: {} };
        base[key] = valueFor(key);
        const draft = structuredClone(base);
        delete draft[key];
        return { base, draft, latest: structuredClone(base), key };
      }),
    shrink: () => [],
  };
  P.forall('C2 删除可选键', [gen], ({ base, draft, latest, key }) => {
    const merged = domain.mergeRecord(base, draft, latest);
    assert.equal(Object.prototype.hasOwnProperty.call(merged, key), false, `${key} 被复活为 ${JSON.stringify(merged[key])}`);
    assert.equal(merged.name, base.name);
  });
});
