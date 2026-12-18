'use strict';
const crypto = require('node:crypto'), fs = require('node:fs'), path = require('node:path');
let DatabaseSync;
try { ({ DatabaseSync } = require('node:sqlite')); } catch (error) {
  console.error(`需要 Node.js 22.13 或更高版本（内置 node:sqlite）。当前版本：${process.version}。`);
  process.exit(1);
}
const ROOT = path.resolve(__dirname, '..'), DEFAULT_DB = path.join(ROOT, 'data', 'studio.sqlite');
const EMPTY = { rooms: [], people: [], bookings: [], fields: { rooms: [], people: [], bookings: [] }, hidden: { rooms: [], people: [], bookings: [] }, columnOrder: { rooms: [], people: [], bookings: [] }, bookingOrder: 'auto' };
const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS workspace (id TEXT PRIMARY KEY, revision INTEGER NOT NULL DEFAULT 1, payload TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, person_id TEXT UNIQUE, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, role TEXT NOT NULL, failed_attempts INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0, must_change_password INTEGER NOT NULL DEFAULT 0)',
  'CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS sessions_user_id_idx ON sessions(user_id)',
  'CREATE TABLE IF NOT EXISTS avatars (person_id TEXT NOT NULL, seq INTEGER NOT NULL, chunk TEXT NOT NULL, mime TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, bytes INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(person_id,seq))',
];
const sharedPool = new Map(), invalidateListeners = new Set();
const resolveKey = (file) => path.resolve(file);
function configure(db) { for (const pragma of ['busy_timeout=15000', 'foreign_keys=ON', 'journal_mode=WAL', 'synchronous=NORMAL', 'temp_store=MEMORY']) db.exec(`PRAGMA ${pragma}`); }
function notifyInvalidate(key) { for (const listener of Array.from(invalidateListeners)) try { listener(key); } catch (ignored) {} }
const bind = (target, value) => (typeof value === 'function' ? value.bind(target) : value);
const boundMethod = (target, prop) => bind(target, Reflect.get(target, prop, target));
function touch(key, action) {
  const result = action();
  notifyInvalidate(key);
  return result;
}
function wrapStatement(statement, key) {
  return new Proxy(statement, {
    get: (target, prop) => (prop !== 'run' ? boundMethod(target, prop) : (...args) => touch(key, () => target.run(...args))),
  });
}
function wrapConnection(db, key) {
  let closed = false;
  return new Proxy(db, {
    get: (target, prop) =>
      prop === 'close' ? () => { try { return target.close(); } finally { if (!closed) { closed = true; notifyInvalidate(key); } } }
        : prop === 'prepare' ? (sql, ...rest) => wrapStatement(target.prepare(sql, ...rest), key)
          : prop === 'exec' ? (sql) => touch(key, () => target.exec(sql))
            : boundMethod(target, prop),
  });
}
function connect(file = DEFAULT_DB) {
  const key = resolveKey(file), db = new DatabaseSync(file);
  configure(db);
  notifyInvalidate(key);
  return wrapConnection(db, key);
}
function openShared(file = DEFAULT_DB) {
  const key = resolveKey(file);
  let entry = sharedPool.get(key);
  if (entry) return entry;
  const db = new DatabaseSync(key), statements = new Map();
  configure(db);
  entry = {
    key, db,
    stmt(sql) { return statements.get(sql) ?? statements.set(sql, db.prepare(sql)).get(sql); },
    get(sql, ...args) { return entry.stmt(sql).get(...args); },
    all(sql, ...args) { return entry.stmt(sql).all(...args); },
    run(sql, ...args) { return entry.stmt(sql).run(...args); },
  };
  sharedPool.set(key, entry);
  return entry;
}
function closeShared(file = DEFAULT_DB) {
  const key = resolveKey(file), entry = sharedPool.get(key);
  if (!entry || !sharedPool.delete(key)) return;
  try { entry.db.close(); } catch (ignored) {}
  notifyInvalidate(key);
}
function closeAll() {
  const keys = Array.from(sharedPool.keys());
  for (const entry of sharedPool.values()) try { entry.db.close(); } catch (ignored) {}
  sharedPool.clear();
  for (const key of keys) notifyInvalidate(key);
}
function onInvalidate(fn) {
  if (typeof fn !== 'function') return () => {};
  invalidateListeners.add(fn);
  return () => invalidateListeners.delete(fn);
}
function passwordHash(password, salt) {
  if (!salt) salt = crypto.randomBytes(16).toString('hex');
  return `pbkdf2$${salt}$${crypto.pbkdf2Sync(Buffer.from(password, 'utf8'), Buffer.from(salt, 'utf8'), 100000, 32, 'sha256').toString('hex')}`;
}
function verifyPassword(password, stored) {
  const parts = String(stored == null ? '' : stored).split('$');
  if (parts.length !== 3 || parts[0] !== 'pbkdf2') return false;
  const actual = Buffer.from(passwordHash(password, parts[1]), 'utf8'), expected = Buffer.from(String(stored), 'utf8');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}
const tokenHash = (token) => crypto.createHash('sha256').update(String(token), 'utf8').digest('hex');
const initialPasswordPath = (file) => path.join(path.dirname(file), path.basename(file).replace(/^(.+)\.[^.]*$/, '$1') + '.initial-password.txt');
function initialize(file = DEFAULT_DB) {
  closeShared(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = connect(file);
  try {
    for (const statement of SCHEMA) db.exec(statement);
    const columns = db.prepare('PRAGMA table_info(users)').all().map((row) => row.name);
    if (!columns.includes('must_change_password')) db.exec('ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0');
    db.exec('BEGIN IMMEDIATE');
    db.prepare('INSERT OR IGNORE INTO workspace VALUES (?, ?, ?)').run('studio', 1, JSON.stringify(EMPTY));
    const data = JSON.parse(db.prepare("SELECT payload FROM workspace WHERE id='studio'").get().payload);
    const current = data.bookings.filter((booking) => !booking.cancelled).map((booking) => {
      const next = {};
      for (const [key, value] of Object.entries(booking)) if (key !== 'cancelled') next[key] = value;
      return next;
    });
    if (JSON.stringify(current) !== JSON.stringify(data.bookings)) db.prepare("UPDATE workspace SET revision=revision+1,payload=? WHERE id='studio'").run(JSON.stringify({ ...data, bookings: current }));
    if (!db.prepare('SELECT 1 FROM users').get()) {
      let initial, secretPath = initialPasswordPath(file);
      try {
        const fd = fs.openSync(secretPath, 'wx', 0o600);
        try {
          initial = crypto.randomBytes(24).toString('base64url');
          fs.writeSync(fd, initial + '\n');
          fs.fchmodSync(fd, 0o600);
        } finally { fs.closeSync(fd); }
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        initial = fs.readFileSync(secretPath, 'utf8').trim();
        const length = [...initial].length;
        if (!(length >= 24 && length <= 128)) throw new Error('初始密码文件无效，请检查：' + secretPath);
      }
      db.prepare('INSERT INTO users (id,username,password_hash,role,must_change_password) VALUES (?,?,?,?,1)').run('administrator', 'admin', passwordHash(initial), 'admin');
    }
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch (ignored) {}
    throw error;
  } finally { db.close(); }
  fs.chmodSync(file, 0o600);
}
module.exports = { ROOT, DEFAULT_DB, EMPTY, connect, initialize, openShared, closeShared, closeAll, onInvalidate, passwordHash, verifyPassword, tokenHash, initialPasswordPath };
