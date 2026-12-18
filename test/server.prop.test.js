'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { Readable } = require('node:stream');
const { DatabaseSync } = require('node:sqlite');
const storage = require('../lib/storage.js');
const validation = require('../lib/validation.js');
const server = require('../server.js');
const P = require('./prop.js');

let tmpRoot;
before(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'reservation-prop-'));
});
after(() => {
  if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
});

const dayIso = (offset) => new Date(Date.UTC(2026, 0, 1 + offset) - 8 * 3600000).toISOString();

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

function makeRoom(id, overrides = {}) {
  return {
    id,
    name: '摄影间' + id,
    extra: {},
    code: 'R-' + id,
    kind: '影棚',
    area: '100',
    location: 'A 区',
    equipment: '',
    note: '',
    color: 'slate',
    ...overrides,
  };
}

function makePerson(id, overrides = {}) {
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
    ...overrides,
  };
}

function makeBooking(id, roomId, personId, startOffset, endOffset, overrides = {}) {
  return {
    id,
    name: '拍摄' + id,
    extra: {},
    roomId,
    personId,
    start: dayIso(startOffset),
    end: dayIso(endOffset),
    note: '',
    ...overrides,
  };
}

function sampleWorkspace() {
  return {
    ...emptyWorkspace(),
    rooms: [makeRoom('r1'), makeRoom('r2')],
    people: [makePerson('p1'), makePerson('p2')],
    bookings: [makeBooking('b1', 'r1', 'p1', 0, 1), makeBooking('b2', 'r1', 'p2', 2, 3)],
  };
}

function createDb(options = {}) {
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'db-'));
  const dbPath = path.join(dir, 'studio.sqlite');
  storage.initialize(dbPath);
  const adminPassword = options.adminPassword || 'AdminPass123!';
  const conn = storage.connect(dbPath);
  try {
    conn
      .prepare("UPDATE users SET password_hash=?, must_change_password=? WHERE role='admin'")
      .run(storage.passwordHash(adminPassword), options.mustChange ? 1 : 0);
    const workspace = options.workspace === undefined ? sampleWorkspace() : options.workspace;
    conn.prepare("UPDATE workspace SET revision=?, payload=? WHERE id='studio'").run(options.revision || 1, JSON.stringify(workspace));
  } finally {
    conn.close();
  }
  return { dir, dbPath, adminPassword };
}

function insertAvatar(dbPath, personId) {
  const conn = storage.connect(dbPath);
  try {
    const bytes = Buffer.from('fake-image-bytes');
    conn
      .prepare('INSERT OR REPLACE INTO avatars(person_id,seq,chunk,mime,width,height,bytes,updated_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(personId, 0, bytes.toString('base64'), 'image/png', 1, 1, bytes.length, Date.now());
  } finally {
    conn.close();
  }
}

function request(dbPath, method, target, options = {}) {
  const headers = {};
  for (const [key, value] of Object.entries(options.headers || {})) headers[key.toLowerCase()] = value;
  let body = options.body;
  if (body !== undefined && !Buffer.isBuffer(body)) {
    if (typeof body !== 'string') body = JSON.stringify(body);
    if (!headers['content-type']) headers['content-type'] = 'application/json';
  }
  const buf = body === undefined ? Buffer.alloc(0) : Buffer.from(body);
  if (buf.length && headers['content-length'] === undefined) headers['content-length'] = String(buf.length);
  if (options.token && headers.cookie === undefined) headers.cookie = `studio_session=${options.token}`;
  if (headers.host === undefined) headers.host = '127.0.0.1:3288';
  const url = new URL(target, 'http://localhost');
  let token = '';
  const rawCookie = headers.cookie || '';
  for (const piece of rawCookie.split(';')) {
    const index = piece.indexOf('=');
    if (index === -1) continue;
    if (piece.slice(0, index).trim() !== 'studio_session') continue;
    let value = piece.slice(index + 1).trim();
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) value = value.slice(1, -1);
    if (/^[a-f0-9]{64}$/.test(value)) token = value;
    break;
  }
  const ctx = {
    method,
    pathname: url.pathname,
    query: url.searchParams,
    headers,
    host: headers.host || '',
    port: 3288,
    dbPath,
    token,
    body: buf,
    bodyLength: buf.length,
    invalidBody: false,
    read(limit = 4096) {
      if (buf.length > limit) {
        const error = new Error('输入内容过长');
        error.status = 413;
        throw error;
      }
      return buf;
    },
  };
  try {
    const out = server.route(ctx);
    return { status: out.status || 200, body: out.body, headers: out.headers || {}, mime: out.mime, out };
  } catch (error) {
    const status = error && error.status ? error.status : error instanceof validation.Invalid ? 400 : 503;
    return { status, body: { error: error && error.message }, headers: {}, out: null, error };
  }
}

async function viaBuildContext(dbPath, method, target, options = {}) {
  const headers = {};
  for (const [key, value] of Object.entries(options.headers || {})) headers[key.toLowerCase()] = value;
  if (options.token) headers.cookie = `studio_session=${options.token}`;
  if (!headers.host) headers.host = '127.0.0.1:3288';
  const req = Readable.from([]);
  req.method = method;
  req.url = target;
  req.headers = headers;
  try {
    const ctx = await server.buildContext(req, 3288, dbPath);
    const out = server.route(ctx);
    return { status: out.status || 200, body: out.body };
  } catch (error) {
    return { status: error.status || 400, body: { error: error.message } };
  }
}

function tokenOf(res) {
  const raw = res.headers['Set-Cookie'] || res.headers['set-cookie'] || '';
  const matched = /studio_session=([a-f0-9]{64})/.exec(raw);
  assert.ok(matched, `未拿到 Set-Cookie：${JSON.stringify(res.headers)}`);
  return matched[1];
}

function loginAdmin(db, password = db.adminPassword) {
  const res = request(db.dbPath, 'POST', '/api/session', { body: { role: 'admin', password } });
  assert.equal(res.status, 200, `管理员登录失败：${res.status} ${JSON.stringify(res.body)}`);
  return { token: tokenOf(res), user: res.body.user };
}

function loginPerson(db, personId) {
  const res = request(db.dbPath, 'POST', '/api/session', { body: { personId } });
  assert.equal(res.status, 200, `成员登录失败：${res.status} ${JSON.stringify(res.body)}`);
  return { token: tokenOf(res), user: res.body.user };
}

function mockRes() {
  return {
    headersSent: false,
    statusCode: 0,
    headers: {},
    body: Buffer.alloc(0),
    writeHead(status, headers) {
      this.statusCode = status;
      this.headers = headers;
    },
    end(chunk) {
      if (chunk) this.body = Buffer.concat([this.body, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
    },
  };
}

test('B2 停用/启用账户：列表、会话、头像与预约校验', () => {
  const db = createDb();
  insertAvatar(db.dbPath, 'p1');
  const admin = loginAdmin(db);
  const p1 = loginPerson(db, 'p1');
  const p2 = loginPerson(db, 'p2');

  let identities = request(db.dbPath, 'GET', '/api/identities');
  assert.ok(identities.body.identities.some((item) => item.kind === 'person' && item.id === 'p1'));

  const ws = request(db.dbPath, 'GET', '/api/workspace', { token: admin.token });
  assert.equal(ws.status, 200);
  const disabledData = structuredClone(ws.body.data);
  disabledData.people.find((person) => person.id === 'p1').disabled = true;
  const putDisabled = request(db.dbPath, 'PUT', '/api/workspace', {
    token: admin.token,
    body: { data: disabledData, revision: ws.body.revision },
  });
  assert.equal(putDisabled.status, 200, JSON.stringify(putDisabled.body));

  identities = request(db.dbPath, 'GET', '/api/identities');
  assert.ok(!identities.body.identities.some((item) => item.id === 'p1'));
  assert.equal(request(db.dbPath, 'GET', '/api/workspace', { token: p1.token }).status, 401);
  assert.equal(request(db.dbPath, 'POST', '/api/session', { body: { personId: 'p1' } }).status, 404);
  assert.equal(request(db.dbPath, 'GET', '/api/avatars?personId=p1', { token: p2.token }).status, 404);
  assert.equal(request(db.dbPath, 'GET', '/api/avatars?personId=p1').status, 404);
  assert.equal(request(db.dbPath, 'GET', '/api/avatars?personId=p1', { token: admin.token }).status, 200);

  const current = request(db.dbPath, 'GET', '/api/workspace', { token: admin.token });
  const withNewBooking = structuredClone(current.body.data);
  withNewBooking.bookings.push(makeBooking('bnew', 'r2', 'p1', 5, 6));
  const rejected = request(db.dbPath, 'PUT', '/api/workspace', {
    token: admin.token,
    body: { data: withNewBooking, revision: current.body.revision },
  });
  assert.equal(rejected.status, 400);

  const historical = request(db.dbPath, 'GET', '/api/workspace', { token: admin.token });
  assert.ok(historical.body.data.bookings.some((booking) => booking.id === 'b1'));
  assert.equal(historical.body.revision, current.body.revision);

  const enabledData = structuredClone(historical.body.data);
  enabledData.people.find((person) => person.id === 'p1').disabled = false;
  const putEnabled = request(db.dbPath, 'PUT', '/api/workspace', {
    token: admin.token,
    body: { data: enabledData, revision: historical.body.revision },
  });
  assert.equal(putEnabled.status, 200, JSON.stringify(putEnabled.body));
  identities = request(db.dbPath, 'GET', '/api/identities');
  assert.ok(identities.body.identities.some((item) => item.id === 'p1'));
  const reentered = request(db.dbPath, 'POST', '/api/session', { body: { personId: 'p1' } });
  assert.equal(reentered.status, 200);
  assert.equal(request(db.dbPath, 'GET', '/api/workspace', { token: tokenOf(reentered) }).status, 200);
});

test('B4 Origin 来源校验：同源/转发头/白名单放行，跨站与外站拒绝', () => {
  const db = createDb();
  const previous = process.env.RESERVATION_ALLOWED_ORIGINS;
  const labelGen = () => P.str(4, 12, 'abcdefghijklmnopqrstuvwxyz0123456789');
  try {
    process.env.RESERVATION_ALLOWED_ORIGINS = '';
    P.forall('B4 同源放行', [labelGen()], (label) => {
      const host = `studio-${label}.local:3288`;
      const res = request(db.dbPath, 'POST', '/api/session', { headers: { host, origin: `http://${host}` }, body: {} });
      assert.equal(res.status, 400);
    });
    P.forall('B4 X-Forwarded-Host 放行', [labelGen()], (label) => {
      const host = `edge-${label}.example.test:8443`;
      const res = request(db.dbPath, 'POST', '/api/session', {
        headers: { host: '127.0.0.1:3288', 'x-forwarded-host': host, origin: `https://${host}` },
        body: {},
      });
      assert.equal(res.status, 400);
    });
    P.forall('B4 白名单放行', [labelGen(), labelGen()], (a, b) => {
      const allowed = `https://allow-${a}.example`;
      const other = `https://deny-${b}.example`;
      process.env.RESERVATION_ALLOWED_ORIGINS = `${other}, ${allowed}`;
      const res = request(db.dbPath, 'POST', '/api/session', {
        headers: { host: '127.0.0.1:3288', origin: allowed },
        body: {},
      });
      assert.equal(res.status, 400);
    });

    const originalWarn = console.warn;
    console.warn = () => {};
    try {
      P.forall('B4 拒绝跨站与外站', [labelGen()], (label) => {
        process.env.RESERVATION_ALLOWED_ORIGINS = 'https://only-allowed.example';
        const host = '127.0.0.1:3288';
        const foreign = `https://evil-${label}.example`;
        assert.equal(request(db.dbPath, 'POST', '/api/session', { headers: { host, origin: foreign }, body: {} }).status, 403);
        assert.equal(request(db.dbPath, 'POST', '/api/session', { headers: { host, 'sec-fetch-site': 'cross-site' }, body: {} }).status, 403);
        assert.equal(
          request(db.dbPath, 'POST', '/api/session', {
            headers: { host, origin: `http://${host}`, 'sec-fetch-site': 'cross-site' },
            body: {},
          }).status,
          403,
        );
      });
    } finally {
      console.warn = originalWarn;
    }
  } finally {
    if (previous === undefined) delete process.env.RESERVATION_ALLOWED_ORIGINS;
    else process.env.RESERVATION_ALLOWED_ORIGINS = previous;
  }
});

test('B5 路径穿越模糊测试：含 .. / 编码 / 反斜杠 / 空字节的 GET 一律 404', () => {
  const db = createDb();
  const leads = ['..', '%2e%2e', '.%2e', '%2e.', '..%2f', '..%5c', '....//'];
  const seps = ['/', '\\', '%2f', '%5c', '/./', '//'];
  const targets = ['server.js', 'data/studio.sqlite', 'package.json', 'etc/passwd', 'studio.sqlite'];
  const pathGen = {
    gen(rng) {
      const lead = leads[Math.floor(rng() * leads.length)];
      const sep = seps[Math.floor(rng() * seps.length)];
      const target = targets[Math.floor(rng() * targets.length)];
      const count = 1 + Math.floor(rng() * 3);
      let out = '/';
      for (let i = 0; i < count; i += 1) out += lead + sep;
      out += target;
      if (rng() < 0.35) out += rng() < 0.5 ? '%00' : '\0';
      return out;
    },
    boundaries: () => [
      '/../server.js',
      '/../data/studio.sqlite',
      '/%2e%2e/server.js',
      '/%2e%2e/%2e%2e/data/studio.sqlite',
      '/..\\server.js',
      '/..%5cserver.js',
      '/../server.js%00',
      '/../data/studio.sqlite\0',
      '/./.././server.js',
      '/....//server.js',
    ],
    shrink: () => [],
  };
  P.forall('B5 路径穿越', [pathGen], (target) => {
    const res = request(db.dbPath, 'GET', target);
    assert.equal(res.status, 404, `${target} 返回了 ${res.status}`);
  });
});

test('B7 gzip：>=1KB 文本经 send 压缩后解压逐字节一致', () => {
  P.forall(
    'B7 send gzip',
    [P.str(1024, 4096, 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 \n\t.,!?')],
    (text) => {
      const payload = Buffer.from(text, 'utf8');
      assert.ok(payload.length >= 1024);
      const res = mockRes();
      server.send(res, { body: text, mime: 'text/plain; charset=utf-8' }, 'GET', { 'accept-encoding': 'gzip, deflate' });
      assert.equal(res.headers['Content-Encoding'], 'gzip');
      assert.equal(res.headers.Vary, 'Accept-Encoding');
      assert.equal(Number(res.headers['Content-Length']), res.body.length);
      assert.deepEqual(zlib.gunzipSync(res.body), payload);
    },
    { runs: 25 },
  );
});

test('B7 ETag 304、静态缓存头与 ?v= immutable', () => {
  const db = createDb();
  const first = request(db.dbPath, 'GET', '/app.css');
  assert.equal(first.status, 200);
  const etag = first.headers.ETag;
  assert.ok(etag);

  const second = request(db.dbPath, 'GET', '/app.css', { headers: { 'if-none-match': etag } });
  assert.equal(second.status, 304);
  assert.ok(Buffer.isBuffer(second.body) && second.body.length === 0);
  const sent304 = mockRes();
  server.send(sent304, second.out, 'GET', { 'accept-encoding': 'gzip' });
  assert.equal(sent304.statusCode, 304);
  assert.equal(sent304.body.length, 0);

  const versioned = request(db.dbPath, 'GET', '/app.css?v=abc123');
  assert.equal(versioned.status, 200);
  assert.equal(versioned.headers['Cache-Control'], 'public, max-age=31536000, immutable');
  const plain = request(db.dbPath, 'GET', '/app.css');
  assert.equal(plain.headers['Cache-Control'], 'public, max-age=3600');
});

test('B7 /api/session?bootstrap=1 与单独调用等价', async () => {
  const db = createDb();
  const admin = loginAdmin(db);
  const plain = request(db.dbPath, 'GET', '/api/session', { token: admin.token });
  const boot = request(db.dbPath, 'GET', '/api/session?bootstrap=1', { token: admin.token });
  const workspace = request(db.dbPath, 'GET', '/api/workspace', { token: admin.token });
  assert.equal(plain.status, 200);
  assert.equal(boot.status, 200);
  assert.equal(workspace.status, 200);
  assert.deepEqual(boot.body.user, plain.body.user);
  assert.deepEqual(boot.body.workspace, workspace.body);

  const anonBoot = request(db.dbPath, 'GET', '/api/session?bootstrap=1');
  const anonPlain = request(db.dbPath, 'GET', '/api/session');
  const identities = request(db.dbPath, 'GET', '/api/identities');
  assert.equal(anonBoot.body.user, null);
  assert.equal(anonPlain.body.user, null);
  assert.deepEqual(anonBoot.body.identities, identities.body.identities);

  const db2 = createDb({ mustChange: true });
  const admin2 = loginAdmin(db2);
  const boot2 = request(db2.dbPath, 'GET', '/api/session?bootstrap=1', { token: admin2.token });
  const plain2 = request(db2.dbPath, 'GET', '/api/session', { token: admin2.token });
  assert.deepEqual(boot2.body.user, plain2.body.user);
  assert.equal('workspace' in boot2.body, false);

  const built = await viaBuildContext(db.dbPath, 'GET', '/api/session?bootstrap=1', { token: admin.token });
  assert.equal(built.status, 200);
  assert.deepEqual(built.body, boot.body);
});

test('B12 密码哈希往返、连续错密锁定、首次改密长度与 session 清理', () => {
  P.forall(
    'B12 PBKDF2 往返',
    [P.str(1, 60, 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!@#$%^&*()-_=+ 中文密码')],
    (password) => {
      const stored = storage.passwordHash(password);
      assert.equal(storage.verifyPassword(password, stored), true);
    },
    { runs: 16 },
  );
  const forged = storage.passwordHash('correct-horse');
  assert.equal(storage.verifyPassword('wrong-horse', forged), false);
  assert.equal(storage.verifyPassword('correct-horse', 'not-a-hash'), false);

  const lockDb = createDb();
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const res = request(lockDb.dbPath, 'POST', '/api/session', { body: { role: 'admin', password: `wrong-${attempt}` } });
    assert.equal(res.status, 401, `第 ${attempt} 次错密应为 401`);
  }
  const locked = request(lockDb.dbPath, 'POST', '/api/session', { body: { role: 'admin', password: lockDb.adminPassword } });
  assert.equal(locked.status, 429);

  const db = createDb({ mustChange: true, adminPassword: 'InitPass123!' });
  const loginA = loginAdmin(db, 'InitPass123!');
  assert.equal(loginA.user.mustChangePassword, true);
  for (const length of [4, 5, 6, 7]) {
    const short = request(db.dbPath, 'POST', '/api/password', {
      token: loginA.token,
      body: { currentPassword: 'InitPass123!', newPassword: 'a'.repeat(length) },
    });
    assert.equal(short.status, 400);
  }
  const loginB = loginAdmin(db, 'InitPass123!');
  assert.ok(request(db.dbPath, 'GET', '/api/session', { token: loginB.token }).body.user);
  const changed = request(db.dbPath, 'POST', '/api/password', {
    token: loginA.token,
    body: { currentPassword: 'InitPass123!', newPassword: 'NewAdminPass123!' },
  });
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  assert.equal(changed.body.ok, true);
  assert.equal(changed.body.user.mustChangePassword, false);
  assert.equal(request(db.dbPath, 'GET', '/api/session', { token: loginB.token }).body.user, null);
  assert.equal(request(db.dbPath, 'GET', '/api/workspace', { token: loginB.token }).status, 401);
  assert.equal(request(db.dbPath, 'GET', '/api/workspace', { token: loginA.token }).status, 200);
  assert.equal(request(db.dbPath, 'POST', '/api/session', { body: { role: 'admin', password: 'InitPass123!' } }).status, 401);
  assert.equal(request(db.dbPath, 'POST', '/api/session', { body: { role: 'admin', password: 'NewAdminPass123!' } }).status, 200);
});

test('I1 随机预约集合校验：无重叠通过，重叠被拒', () => {
  const caseGen = {
    gen(rng) {
      const roomCount = 1 + Math.floor(rng() * 3);
      const rooms = Array.from({ length: roomCount }, (_, i) => makeRoom('r' + i));
      const people = [makePerson('p0'), makePerson('p1')];
      const bookings = [];
      const count = Math.floor(rng() * 6);
      for (let i = 0; i < count; i += 1) {
        const roomId = rooms[Math.floor(rng() * rooms.length)].id;
        const personId = people[Math.floor(rng() * people.length)].id;
        const start = Math.floor(rng() * 9);
        const end = start + 1 + Math.floor(rng() * 3);
        bookings.push(makeBooking('b' + i, roomId, personId, start, end));
      }
      return { rooms, people, bookings };
    },
    boundaries: () => [],
    shrink: () => [],
  };
  P.forall('I1 随机合法/重叠预约', [caseGen], ({ rooms, people, bookings }) => {
    const data = { ...emptyWorkspace(), rooms, people, bookings };
    let overlap = false;
    for (let i = 0; i < bookings.length; i += 1) {
      for (let j = i + 1; j < bookings.length; j += 1) {
        const a = bookings[i];
        const b = bookings[j];
        if (a.roomId === b.roomId && Date.parse(a.start) < Date.parse(b.end) && Date.parse(b.start) < Date.parse(a.end)) {
          overlap = true;
        }
      }
    }
    let rejected = false;
    try {
      validation.validate(data, data);
    } catch (error) {
      rejected = true;
      assert.ok(error instanceof validation.Invalid);
      assert.match(error.message, /已有预约/);
    }
    assert.equal(rejected, overlap);
  });
});

test('I2 屏蔽房间：仅允许改备注/换房，不允许改时段或新增预约', () => {
  const base = {
    ...emptyWorkspace(),
    rooms: [makeRoom('r1', { blocked: true }), makeRoom('r2')],
    people: [makePerson('p1'), makePerson('p2')],
    bookings: [makeBooking('b1', 'r1', 'p1', 0, 1)],
  };
  validation.validate(base, base);

  const noteChanged = structuredClone(base);
  noteChanged.bookings[0].note = '只改备注';
  assert.doesNotThrow(() => validation.validate(noteChanged, base));

  const timeChanged = structuredClone(base);
  timeChanged.bookings[0].start = dayIso(2);
  timeChanged.bookings[0].end = dayIso(3);
  assert.throws(() => validation.validate(timeChanged, base), /已屏蔽/);

  const movedRoom = structuredClone(base);
  movedRoom.bookings[0].roomId = 'r2';
  assert.doesNotThrow(() => validation.validate(movedRoom, base));

  const blockedNew = structuredClone(base);
  blockedNew.bookings.push(makeBooking('b2', 'r1', 'p2', 5, 6));
  assert.throws(() => validation.validate(blockedNew, base), /已屏蔽/);
});

test('I3 乐观锁：成功 PUT revision 严格 +1，旧 revision 返回 409', () => {
  const db = createDb();
  const admin = loginAdmin(db);
  const initial = request(db.dbPath, 'GET', '/api/workspace', { token: admin.token });
  assert.equal(initial.status, 200);
  let state = { data: initial.body.data, revision: initial.body.revision };
  const seen = [];
  for (let i = 0; i < 4; i += 1) {
    seen.push(state.revision);
    const next = structuredClone(state.data);
    next.people[0].note = '第 ' + i + ' 次更新';
    const put = request(db.dbPath, 'PUT', '/api/workspace', {
      token: admin.token,
      body: { data: next, revision: state.revision },
    });
    assert.equal(put.status, 200, JSON.stringify(put.body));
    assert.equal(put.body.revision, state.revision + 1);
    const fetched = request(db.dbPath, 'GET', '/api/workspace', { token: admin.token });
    assert.equal(fetched.body.revision, put.body.revision);
    state = { data: put.body.data, revision: put.body.revision };
  }
  for (const oldRevision of seen) {
    const staleData = structuredClone(state.data);
    staleData.people[0].note = '过期保存';
    const stale = request(db.dbPath, 'PUT', '/api/workspace', {
      token: admin.token,
      body: { data: staleData, revision: oldRevision },
    });
    assert.equal(stale.status, 409);
  }
});

test('I4 删除人员：有预约被拒，删除后级联清理 users/sessions/avatars', () => {
  const db = createDb();
  insertAvatar(db.dbPath, 'p1');
  const admin = loginAdmin(db);
  const p1 = loginPerson(db, 'p1');
  const ws = request(db.dbPath, 'GET', '/api/workspace', { token: admin.token });
  assert.equal(ws.status, 200);

  let conn = storage.connect(db.dbPath);
  const user = conn.prepare('SELECT * FROM users WHERE person_id=?').get('p1');
  assert.ok(user, '应已为成员创建账号');
  assert.ok(conn.prepare('SELECT * FROM sessions WHERE user_id=?').all(user.id).length >= 1);
  assert.ok(conn.prepare('SELECT * FROM avatars WHERE person_id=?').all('p1').length >= 1);
  conn.close();

  const stillBooked = structuredClone(ws.body.data);
  stillBooked.people = stillBooked.people.filter((person) => person.id !== 'p1');
  const rejected = request(db.dbPath, 'PUT', '/api/workspace', {
    token: admin.token,
    body: { data: stillBooked, revision: ws.body.revision },
  });
  assert.equal(rejected.status, 400);
  assert.match(rejected.body.error, /请先移除关联预约，再删除人员/);

  const removed = structuredClone(ws.body.data);
  removed.people = removed.people.filter((person) => person.id !== 'p1');
  removed.bookings = removed.bookings.filter((booking) => booking.personId !== 'p1');
  const accepted = request(db.dbPath, 'PUT', '/api/workspace', {
    token: admin.token,
    body: { data: removed, revision: ws.body.revision },
  });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));

  conn = storage.connect(db.dbPath);
  assert.equal(conn.prepare('SELECT count(*) AS c FROM users WHERE person_id=?').get('p1').c, 0);
  assert.equal(conn.prepare('SELECT count(*) AS c FROM sessions WHERE user_id=?').get(user.id).c, 0);
  assert.equal(conn.prepare('SELECT count(*) AS c FROM avatars WHERE person_id=?').get('p1').c, 0);
  conn.close();
  assert.equal(request(db.dbPath, 'GET', '/api/workspace', { token: p1.token }).status, 401);
});

test('I4 普通用户越权：改房间/他人/字段/别人预约/顺序全部 403', () => {
  const db = createDb();
  const p1 = loginPerson(db, 'p1');
  const ws = request(db.dbPath, 'GET', '/api/workspace', { token: p1.token });
  assert.equal(ws.status, 200);
  const state = { data: ws.body.data, revision: ws.body.revision };

  const attempt = (mutate) => {
    const data = structuredClone(state.data);
    mutate(data);
    return request(db.dbPath, 'PUT', '/api/workspace', {
      token: p1.token,
      body: { data, revision: state.revision },
    });
  };
  const cases = [
    ['改房间', (data) => { data.rooms[0].note = '越权修改'; }],
    ['改他人', (data) => { data.people.find((person) => person.id === 'p2').role = '越权修改'; }],
    ['改字段', (data) => { data.fields.bookings = [{ id: 'custom1', name: '演员', type: 'text' }]; }],
    ['改别人预约', (data) => { data.bookings.find((booking) => booking.personId === 'p2').note = '越权修改'; }],
    ['删别人预约', (data) => { data.bookings = data.bookings.filter((booking) => booking.personId !== 'p2'); }],
    ['改预约顺序', (data) => { data.bookings.reverse(); }],
    ['改房间顺序', (data) => { data.rooms.reverse(); }],
  ];
  for (const [name, mutate] of cases) {
    const res = attempt(mutate);
    assert.equal(res.status, 403, `${name} 应返回 403，实际 ${res.status} ${JSON.stringify(res.body)}`);
  }
  assert.equal(request(db.dbPath, 'GET', '/api/workspace', { token: p1.token }).body.revision, state.revision);
});

test('C3 头像只能通过头像接口修改', () => {
  const db = createDb();
  const p1 = loginPerson(db, 'p1');
  const initial = request(db.dbPath, 'GET', '/api/workspace', { token: p1.token });
  assert.equal(initial.status, 200);
  const revision = initial.body.revision;
  const data = initial.body.data;

  P.forall(
    'C3 篡改自身头像被拒',
    [P.int(1, 1000000)],
    (avatar) => {
      const tampered = structuredClone(data);
      tampered.people.find((person) => person.id === 'p1').avatar = avatar;
      const res = request(db.dbPath, 'PUT', '/api/workspace', {
        token: p1.token,
        body: { data: tampered, revision },
      });
      assert.equal(res.status, 403, JSON.stringify(res.body));
      assert.match(res.body.error, /只能通过头像接口修改头像/);
    },
    { runs: 12 },
  );

  const png = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0);
  png.write('IHDR', 12, 'latin1');
  png.writeUInt32BE(1, 16);
  png.writeUInt32BE(1, 20);
  png[24] = 8;
  png[25] = 6;
  const uploaded = request(db.dbPath, 'PUT', '/api/workspace', {
    token: p1.token,
    body: {
      data,
      revision,
      avatarChange: { personId: 'p1', base64: png.toString('base64'), mime: 'image/png' },
    },
  });
  assert.equal(uploaded.status, 200, JSON.stringify(uploaded.body));
  const avatar = uploaded.body.data.people.find((person) => person.id === 'p1').avatar;
  assert.ok(Number.isInteger(avatar) && avatar > 0);

  const removed = request(db.dbPath, 'PUT', '/api/workspace', {
    token: p1.token,
    body: {
      data: uploaded.body.data,
      revision: uploaded.body.revision,
      avatarChange: { personId: 'p1', remove: true },
    },
  });
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.equal('avatar' in removed.body.data.people.find((person) => person.id === 'p1'), false);
});

test('C4 非法日历日期、空白字段名、空白面积均被拒 400', () => {
  const db = createDb();
  const admin = loginAdmin(db);
  const base = sampleWorkspace();
  const put = (data) =>
    request(db.dbPath, 'PUT', '/api/workspace', {
      token: admin.token,
      body: { data, revision: 1 },
    });

  const dateGen = {
    gen(rng) {
      const year = String(2000 + Math.floor(rng() * 50)).padStart(4, '0');
      const pick = Math.floor(rng() * 3);
      if (pick === 0) {
        const month = String(13 + Math.floor(rng() * 87)).padStart(2, '0');
        return `${year}-${month}-${String(1 + Math.floor(rng() * 28)).padStart(2, '0')}`;
      }
      if (pick === 1) {
        const month = String(1 + Math.floor(rng() * 12)).padStart(2, '0');
        return `${year}-${month}-00`;
      }
      const monthNum = 1 + Math.floor(rng() * 12);
      const maxDay = new Date(Date.UTC(Number(year), monthNum, 0)).getUTCDate();
      const day = maxDay + 1 + Math.floor(rng() * 5);
      return `${year}-${String(monthNum).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    },
    boundaries: () => [
      '2026-02-30',
      '2026-02-31',
      '2026-04-31',
      '2026-13-01',
      '9999-99-99',
      '2026-00-10',
      '2026-01-00',
      '2024-02-30',
      '2026-06-31',
    ],
    shrink: () => [],
  };
  P.forall('C4 非法日历日期', [dateGen], (date) => {
    const data = structuredClone(base);
    data.fields.rooms = [{ id: 'd1', name: '拍摄日', type: 'date' }];
    data.rooms[0].extra = { d1: date };
    const res = put(data);
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.match(res.body.error, /日期/);
  });

  const blankNameGen = {
    gen(rng) {
      const length = Math.floor(rng() * 8);
      let out = '';
      for (let i = 0; i < length; i += 1) out += [' ', '\t'][Math.floor(rng() * 2)];
      return out;
    },
    boundaries: () => ['', ' ', '   ', '\t', '\n', ' \t '],
    shrink: () => [],
  };
  P.forall('C4 空白字段名', [blankNameGen], (name) => {
    const data = structuredClone(base);
    data.fields.rooms = [{ id: 'f1', name, type: 'text' }];
    const res = put(data);
    assert.equal(res.status, 400, JSON.stringify(res.body));
  });

  const blankAreaGen = {
    gen(rng) {
      const length = 1 + Math.floor(rng() * 8);
      let out = '';
      for (let i = 0; i < length; i += 1) out += [' ', '\t'][Math.floor(rng() * 2)];
      return out;
    },
    boundaries: () => [' ', '   ', '\t', ' \t '],
    shrink: () => [],
  };
  P.forall('C4 空白面积', [blankAreaGen], (area) => {
    const data = structuredClone(base);
    data.rooms[0].area = area;
    const res = put(data);
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.match(res.body.error, /面积/);
  });
});

test('C5 Origin 同主机不同端口拒绝，同端口与默认端口放行', () => {
  const db = createDb();
  const previous = process.env.RESERVATION_ALLOWED_ORIGINS;
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    process.env.RESERVATION_ALLOWED_ORIGINS = '';
    const labelGen = P.str(2, 12, 'abcdefghijklmnopqrstuvwxyz0123456789');
    P.forall(
      'C5 端口校验',
      [labelGen, P.int(1024, 30000), P.int(1, 500)],
      (name, port, offset) => {
        const host = `studio-${name}.local`;
        const otherPort = port + offset;
        const post = (headers) =>
          request(db.dbPath, 'POST', '/api/session', { headers: { ...headers, origin: headers.origin }, body: {} });
        assert.equal(
          post({ host: `${host}:${port}`, origin: `http://${host}:${otherPort}` }).status,
          403,
        );
        assert.equal(
          post({ host: `${host}:${port}`, origin: `http://${host}:${port}` }).status,
          400,
        );
        assert.equal(post({ host, origin: `http://${host}` }).status, 400);
        assert.equal(post({ host, origin: `https://${host}` }).status, 400);
        assert.equal(
          post({ host: '127.0.0.1:3288', 'x-forwarded-host': host, origin: `https://${host}` }).status,
          400,
        );
      },
      { runs: 12 },
    );
    assert.equal(server.originAllowed('https://studio.local', { host: 'studio.local:8443' }), false);
    assert.equal(server.originAllowed('http://studio.local', { host: 'studio.local:80' }), true);
    assert.equal(server.originAllowed('https://studio.local', { host: 'studio.local:443' }), true);
    assert.equal(server.originAllowed('http://studio.local:8080', { host: 'studio.local' }), false);
    assert.equal(server.originAllowed('http://[::1]:3288', { host: '[::1]:3288' }), true);
    assert.equal(server.originAllowed('http://[::1]:4000', { host: '[::1]:3288' }), false);
    assert.equal(server.originAllowed('http://[::1]', { host: '[::1]' }), true);
  } finally {
    console.warn = originalWarn;
    if (previous === undefined) delete process.env.RESERVATION_ALLOWED_ORIGINS;
    else process.env.RESERVATION_ALLOWED_ORIGINS = previous;
  }
});

test('C6 extra 原型键/超长键被拒 400、亚毫秒时间戳截断整毫秒对齐', () => {
  const db = createDb();
  const admin = loginAdmin(db);
  const base = sampleWorkspace();
  const keyGen = {
    gen(rng) {
      const pick = Math.floor(rng() * 3);
      if (pick === 0) return ['__proto__', 'constructor', 'prototype'][Math.floor(rng() * 3)];
      if (pick === 1) return '';
      const length = 201 + Math.floor(rng() * 200);
      let out = 'k';
      const alphabet = 'abcdefghij';
      for (let i = 1; i < length; i += 1) out += alphabet[Math.floor(rng() * alphabet.length)];
      return out;
    },
    boundaries: () => ['__proto__', 'constructor', 'prototype', '', 'k'.repeat(201), 'x'.repeat(400)],
    shrink: () => [],
  };
  P.forall('C6 非法自定义字段键', [keyGen], (key) => {
    const data = structuredClone(base);
    data.rooms[0].extra = JSON.parse(`{${JSON.stringify(key)}:"v"}`);
    const res = request(db.dbPath, 'PUT', '/api/workspace', {
      token: admin.token,
      body: { data, revision: 1 },
    });
    assert.equal(res.status, 400, `key=${JSON.stringify(key)} 返回 ${res.status}`);
  });

  const stamp = (second, frac) => `2026-03-04T05:06:${String(second).padStart(2, '0')}.${frac}Z`;
  const digits = (rng, min, max) => {
    const length = min + Math.floor(rng() * (max - min + 1));
    let out = '';
    for (let i = 0; i < length; i += 1) out += String(Math.floor(rng() * 10));
    return out;
  };
  const tsGen = {
    gen(rng) {
      const startSecond = 2 + Math.floor(rng() * 20);
      const endSecond = Math.max(0, startSecond + Math.floor(rng() * 5) - 2);
      return { start: stamp(startSecond, digits(rng, 1, 9)), end: stamp(endSecond, digits(rng, 1, 9)) };
    },
    boundaries: () => [
      { start: stamp(2, '1238'), end: stamp(2, '1239') },
      { start: stamp(2, '1239'), end: stamp(2, '1240') },
      { start: stamp(2, '1239'), end: stamp(2, '1234') },
      { start: stamp(2, '123'), end: stamp(2, '123') },
      { start: stamp(2, '0009'), end: stamp(2, '0001') },
      { start: stamp(2, '9999'), end: stamp(3, '000') },
    ],
    shrink: () => [],
  };
  P.forall('C6 亚毫秒截断对齐', [tsGen], ({ start, end }) => {
    const data = {
      ...emptyWorkspace(),
      rooms: [makeRoom('r1')],
      people: [makePerson('p1')],
      bookings: [makeBooking('b1', 'r1', 'p1', 0, 1, { start, end })],
    };
    const expectedRejected = Date.parse(end) <= Date.parse(start);
    let rejected = false;
    try {
      validation.validate(data, data);
    } catch (error) {
      rejected = true;
      assert.ok(error instanceof validation.Invalid);
      assert.match(error.message, /结束日期不能早于开始日期/);
    }
    assert.equal(rejected, expectedRejected, `${start} -> ${end}`);
  });
});

test('B6 备份：保留最近10份、无写入签名不变、备份库独立可读且一致', () => {
  const countGen = {
    gen(rng) {
      return 1 + Math.floor(rng() * 16);
    },
    boundaries: () => [1, 10, 11, 12, 25],
    shrink: () => [],
  };
  P.forall(
    'B6 备份轮转',
    [countGen],
    (count) => {
      const db = createDb();
      const targets = [];
      const RealDate = Date;
      let tick = 0;
      const start = RealDate.UTC(2026, 0, 1, 0, 0, 0);
      class FakeDate extends RealDate {
        constructor(...args) {
          if (args.length) super(...args);
          else super(start + tick * 1000);
        }
        static now() {
          return start + tick * 1000;
        }
      }
      global.Date = FakeDate;
      try {
        for (let i = 0; i < count; i += 1) {
          const target = server.backupDatabase(db.dbPath, i % 2 === 0 ? 'startup' : 'auto');
          assert.ok(target, '备份应生成文件');
          targets.push(target);
          tick += 1;
        }
      } finally {
        global.Date = RealDate;
      }
      const dir = path.join(path.dirname(db.dbPath), 'backups');
      const files = fs.readdirSync(dir).filter((name) => name.endsWith('.db'));
      assert.ok(files.length <= 10, `备份数 ${files.length} 超过 10`);
      assert.equal(files.length, Math.min(count, 10));
      const expected = targets.slice(-10).map((target) => path.basename(target)).sort();
      assert.deepEqual(files.slice().sort(), expected);
      for (const target of targets.slice(0, Math.max(0, count - 10))) {
        assert.equal(fs.existsSync(target), false, `旧备份仍存在：${path.basename(target)}`);
      }

      const signatureA = server.databaseSignature(db.dbPath);
      const signatureB = server.databaseSignature(db.dbPath);
      assert.equal(signatureA, signatureB);

      const latest = targets[targets.length - 1];
      const backupDb = new DatabaseSync(latest);
      let backupRow;
      try {
        backupRow = backupDb.prepare("SELECT revision,payload FROM workspace WHERE id='studio'").get();
      } finally {
        backupDb.close();
      }
      const main = storage.connect(db.dbPath);
      let mainRow;
      try {
        mainRow = main.prepare("SELECT revision,payload FROM workspace WHERE id='studio'").get();
      } finally {
        main.close();
      }
      assert.ok(backupRow);
      assert.equal(backupRow.revision, mainRow.revision);
      assert.equal(backupRow.payload, mainRow.payload);
      assert.deepEqual(JSON.parse(backupRow.payload), JSON.parse(mainRow.payload));
    },
    { runs: 8 },
  );
});

test('缓存一致性：写后立即读、换头像立即生效、停用立即踢下线', () => {
  const pngBytes = (salt) => {
    const tail = Buffer.from(String(salt), 'utf8');
    const buf = Buffer.alloc(33 + tail.length);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
    buf.write('IHDR', 12, 'latin1');
    buf.writeUInt32BE(1, 16);
    buf.writeUInt32BE(1, 20);
    buf[24] = 8;
    buf[25] = 6;
    tail.copy(buf, 33);
    return buf;
  };

  P.forall(
    '缓存一致性属性',
    [P.str(1, 12, 'abcdefghijklmnopqrstuvwxyz'), P.int(1, 1000000)],
    (label, salt) => {
      const db = createDb();
      const admin = loginAdmin(db);
      const p1 = loginPerson(db, 'p1');

      // 预热工作区、身份、bootstrap 与会话缓存。
      const before = request(db.dbPath, 'GET', '/api/workspace', { token: admin.token });
      assert.equal(before.status, 200);
      assert.equal(request(db.dbPath, 'GET', '/api/identities').status, 200);
      const bootBefore = request(db.dbPath, 'GET', '/api/session?bootstrap=1', { token: admin.token });
      assert.equal(bootBefore.status, 200);
      assert.equal(bootBefore.body.workspace.revision, before.body.revision);
      assert.equal(request(db.dbPath, 'GET', '/api/workspace', { token: p1.token }).status, 200);
      assert.equal(request(db.dbPath, 'GET', '/api/session?bootstrap=1', { token: p1.token }).status, 200);

      // 写工作区后立即读，不能命中旧的 revision / payload 缓存。
      const next = structuredClone(before.body.data);
      next.people.find((person) => person.id === 'p1').note = label;
      const put = request(db.dbPath, 'PUT', '/api/workspace', {
        token: admin.token,
        body: { data: next, revision: before.body.revision },
      });
      assert.equal(put.status, 200, JSON.stringify(put.body));
      const after = request(db.dbPath, 'GET', '/api/workspace', { token: admin.token });
      assert.equal(after.body.revision, before.body.revision + 1);
      assert.equal(after.body.data.people.find((person) => person.id === 'p1').note, label);
      const bootAfter = request(db.dbPath, 'GET', '/api/session?bootstrap=1', { token: admin.token });
      assert.equal(bootAfter.body.workspace.revision, after.body.revision);
      assert.equal(bootAfter.body.workspace.data.people.find((person) => person.id === 'p1').note, label);
      const identities = request(db.dbPath, 'GET', '/api/identities');
      assert.ok(identities.body.identities.some((item) => item.kind === 'person' && item.id === 'p1'));

      // 换头像后立即读，内容与 ETag 都必须刷新。
      const firstAvatar = pngBytes(`one-${salt}`);
      const uploadFirst = request(db.dbPath, 'PUT', '/api/workspace', {
        token: admin.token,
        body: {
          data: structuredClone(after.body.data),
          revision: after.body.revision,
          avatarChange: { personId: 'p1', base64: firstAvatar.toString('base64'), mime: 'image/png' },
        },
      });
      assert.equal(uploadFirst.status, 200, JSON.stringify(uploadFirst.body));
      const avatarOne = request(db.dbPath, 'GET', '/api/avatars?personId=p1', { token: admin.token });
      assert.equal(avatarOne.status, 200);
      assert.ok(Buffer.isBuffer(avatarOne.body) && avatarOne.body.equals(firstAvatar));
      const etagOne = avatarOne.headers.ETag;
      assert.ok(etagOne);
      const avatarOneAgain = request(db.dbPath, 'GET', '/api/avatars?personId=p1', { token: p1.token });
      assert.equal(avatarOneAgain.status, 200);
      assert.ok(avatarOneAgain.body.equals(firstAvatar));

      const secondAvatar = pngBytes(`two-${label}-${salt}`);
      const uploadSecond = request(db.dbPath, 'PUT', '/api/workspace', {
        token: admin.token,
        body: {
          data: structuredClone(uploadFirst.body.data),
          revision: uploadFirst.body.revision,
          avatarChange: { personId: 'p1', base64: secondAvatar.toString('base64'), mime: 'image/png' },
        },
      });
      assert.equal(uploadSecond.status, 200, JSON.stringify(uploadSecond.body));
      const avatarTwo = request(db.dbPath, 'GET', '/api/avatars?personId=p1', { token: p1.token });
      assert.equal(avatarTwo.status, 200);
      assert.ok(avatarTwo.body.equals(secondAvatar));
      assert.notEqual(avatarTwo.headers.ETag, etagOne);

      // 停用人员后立即踢下线，不能继续读取缓存的会话、工作区、身份或头像。
      const workspacesBeforeDisable = request(db.dbPath, 'GET', '/api/workspace', { token: p1.token });
      assert.equal(workspacesBeforeDisable.status, 200);
      const disableData = structuredClone(uploadSecond.body.data);
      disableData.people.find((person) => person.id === 'p1').disabled = true;
      const disabled = request(db.dbPath, 'PUT', '/api/workspace', {
        token: admin.token,
        body: { data: disableData, revision: uploadSecond.body.revision },
      });
      assert.equal(disabled.status, 200, JSON.stringify(disabled.body));

      assert.equal(request(db.dbPath, 'GET', '/api/workspace', { token: p1.token }).status, 401);
      assert.equal(request(db.dbPath, 'GET', '/api/session', { token: p1.token }).body.user, null);
      assert.equal(request(db.dbPath, 'GET', '/api/session?bootstrap=1', { token: p1.token }).body.user, null);
      assert.equal(
        request(db.dbPath, 'GET', '/api/identities').body.identities.some((item) => item.id === 'p1'),
        false,
      );
      assert.equal(request(db.dbPath, 'GET', '/api/avatars?personId=p1', { token: p1.token }).status, 404);
      assert.equal(request(db.dbPath, 'GET', '/api/avatars?personId=p1').status, 404);
      const adminAvatar = request(db.dbPath, 'GET', '/api/avatars?personId=p1', { token: admin.token });
      assert.equal(adminAvatar.status, 200);
      assert.ok(adminAvatar.body.equals(secondAvatar));
    },
    { runs: 6 },
  );
});
