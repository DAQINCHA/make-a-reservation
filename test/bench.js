'use strict';
/** 独立性能基准：只用临时 SQLite 库，不读写项目 data/ 目录。 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { performance } = require('node:perf_hooks');

const storage = require('../lib/storage.js');
const validation = require('../lib/validation.js');
const server = require('../server.js');

const COLORS = ['slate', 'violet', 'blue', 'green', 'orange', 'rose'];

const dayIso = (offset) => new Date(Date.UTC(2026, 0, 1 + offset) - 8 * 3600000).toISOString();

function makeWorkspace(roomCount, peopleCount, bookingCount) {
  const rooms = Array.from({ length: roomCount }, (_, i) => ({
    id: 'r' + (i + 1),
    name: '摄影间' + (i + 1),
    extra: {},
    code: 'R' + String(i + 1).padStart(3, '0'),
    kind: '影棚',
    area: '100',
    location: 'A 区',
    equipment: '灯架',
    note: '',
    color: COLORS[i % COLORS.length],
  }));
  const people = Array.from({ length: peopleCount }, (_, i) => ({
    id: 'p' + (i + 1),
    name: '成员' + (i + 1),
    extra: {},
    role: '摄影师',
    team: 'A 组',
    email: '',
    phone: '',
    note: '',
    color: COLORS[(i + 2) % COLORS.length],
  }));
  const bookings = Array.from({ length: bookingCount }, (_, i) => {
    const room = rooms[i % roomCount];
    const person = people[i % peopleCount];
    const slot = Math.floor(i / roomCount);
    const day = slot * 2;
    return {
      id: 'b' + (i + 1),
      name: '拍摄任务 ' + (i + 1),
      extra: {},
      roomId: room.id,
      personId: person.id,
      start: dayIso(day),
      end: dayIso(day + 1),
      note: '',
    };
  });
  return {
    rooms,
    people,
    bookings,
    fields: { rooms: [], people: [], bookings: [] },
    hidden: { rooms: [], people: [], bookings: [] },
    columnOrder: { rooms: [], people: [], bookings: [] },
    bookingOrder: 'auto',
  };
}

function makeSink() {
  return {
    headersSent: false,
    statusCode: 0,
    headers: {},
    bytes: 0,
    writeHead(status, headers) {
      this.statusCode = status;
      this.headers = headers;
    },
    end(chunk) {
      if (chunk) this.bytes += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(String(chunk));
    },
  };
}

async function main() {
  const domain = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'domain.js')).href);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reservation-bench-'));
  const dbPath = path.join(tmpDir, 'studio.sqlite');
  try {
    storage.initialize(dbPath);
    const smallWs = makeWorkspace(9, 16, 26);
    const largeWs = makeWorkspace(50, 200, 2000);
    const token = crypto.randomBytes(32).toString('hex');
    const conn = storage.connect(dbPath);
    try {
      conn
        .prepare("UPDATE users SET password_hash=?, must_change_password=0 WHERE role='admin'")
        .run(storage.passwordHash('BenchPass123!'));
      conn.prepare("UPDATE workspace SET revision=1, payload=? WHERE id='studio'").run(JSON.stringify(smallWs));
      const admin = conn.prepare("SELECT id FROM users WHERE role='admin' LIMIT 1").get();
      conn.prepare('INSERT INTO sessions VALUES (?,?,?)').run(storage.tokenHash(token), admin.id, Date.now() + 3600000);
      for (let i = 0; i < 3; i += 1) {
        const bytes = crypto.randomBytes(8192);
        conn
          .prepare('INSERT OR REPLACE INTO avatars(person_id,seq,chunk,mime,width,height,bytes,updated_at) VALUES (?,?,?,?,?,?,?,?)')
          .run('p' + (i + 1), 0, bytes.toString('base64'), 'image/png', 64, 64, bytes.length, Date.now() + i);
      }
    } finally {
      conn.close();
    }

    const makeCtx = (pathname, options = {}) => {
      const method = options.method || 'GET';
      const headers = options.headers || {};
      const body = options.body || Buffer.alloc(0);
      return {
        method,
        pathname,
        query: new URLSearchParams(options.query || ''),
        headers,
        host: '127.0.0.1:3288',
        port: 3288,
        dbPath,
        token: options.token || '',
        body,
        bodyLength: body.length,
        invalidBody: false,
        read() {
          return body;
        },
      };
    };

    const runSend = (out, method, reqHeaders) => {
      const res = makeSink();
      server.send(res, out, method, reqHeaders);
      return res;
    };

    const measure = (label, fn, budgetMs = 250) => {
      for (let i = 0; i < 2; i += 1) fn();
      let iterations = 0;
      const start = performance.now();
      do {
        fn();
        iterations += 1;
      } while (performance.now() - start < budgetMs && iterations < 200000);
      const elapsed = Math.max(performance.now() - start, 1e-9);
      const msPerOp = elapsed / iterations;
      const opsPerSec = 1000 / msPerOp;
      console.log(
        `${label.padEnd(48)} ${msPerOp.toFixed(3).padStart(9)} ms/op  ${opsPerSec.toFixed(1).padStart(10)} ops/s  (${iterations} ops)`,
      );
    };

    console.log('镜间性能基准（临时库）');
    console.log(`  db: ${dbPath}`);
    console.log(`  小数据: 9 房 / 16 人 / 26 预约 / 3 头像；大数据: 50 房 / 200 人 / 2000 预约`);
    console.log('');

    const gzipHeaders = { 'accept-encoding': 'gzip' };

    measure('static GET /app.js + gzip', () => {
      const out = server.route(makeCtx('/app.js', { headers: gzipHeaders }));
      runSend(out, 'GET', gzipHeaders);
    });

    measure('GET /api/identities + gzip', () => {
      const out = server.route(makeCtx('/api/identities', { headers: gzipHeaders }));
      runSend(out, 'GET', gzipHeaders);
    });

    measure('GET /api/session?bootstrap=1 + gzip', () => {
      const out = server.route(makeCtx('/api/session', { query: 'bootstrap=1', headers: gzipHeaders, token }));
      runSend(out, 'GET', gzipHeaders);
    });

    measure('GET /api/workspace + gzip', () => {
      const out = server.route(makeCtx('/api/workspace', { headers: gzipHeaders, token }));
      runSend(out, 'GET', gzipHeaders);
    });

    measure('GET /api/avatars', () => {
      const out = server.route(makeCtx('/api/avatars', { query: 'personId=p1', token }));
      runSend(out, 'GET', {});
    });

    let currentRevision = 1;
    const dataJson = JSON.stringify(smallWs);
    measure('PUT /api/workspace (26 bookings)', () => {
      const body = Buffer.from(`{"data":${dataJson},"revision":${currentRevision}}`);
      const headers = { 'content-type': 'application/json', 'content-length': String(body.length) };
      const out = server.route(makeCtx('/api/workspace', { method: 'PUT', headers, token, body }));
      if (out && out.body && out.body.revision) currentRevision = out.body.revision;
    });

    measure('schema+validate (2000 bookings)', () => {
      const data = validation.schema(largeWs);
      validation.validate(data, data);
    });

    const now = Date.now();
    measure('domain roomStatus x50 rooms (2000 bookings)', () => {
      let total = 0;
      for (const room of largeWs.rooms) total += domain.roomStatus(room, largeWs, now).length;
      return total;
    });

    const spanStart = '2026-01-01';
    const spanEnd = domain.addDays(spanStart, 29);
    measure('domain rangeConflicts 30-day span (2000 bookings)', () => {
      domain.rangeConflicts(largeWs.bookings, largeWs.rooms[0].id, spanStart, spanEnd);
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

if (!process.env.NODE_TEST_CONTEXT) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
