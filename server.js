#!/usr/bin/env node
'use strict';
const http = require('node:http'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto'), zlib = require('node:zlib');
const { execFileSync, execFile } = require('node:child_process'), { DatabaseSync: BackupDatabase } = require('node:sqlite');
const storage = require('./lib/storage'), validation = require('./lib/validation');
const { ROOT, DEFAULT_DB, initialize, passwordHash, verifyPassword, tokenHash, initialPasswordPath } = storage, { schema, validate, authorize, Invalid, imageInfo, MAX_AVATAR } = validation;
const AGE = 365 * 24 * 60 * 60, CONFLICT = '工作区已在其他页面更新。请重新加载最新数据后再保存。';
const BODY_CAP = 16 * 1024 * 1024, WORKSPACE_LIMIT = 12 * 1000 * 1000;
const PUBLIC_DIR = path.join(ROOT, 'public'), EMPTY_BUFFER = Buffer.alloc(0), AVATAR_CACHE_LIMIT = 32 * 1024 * 1024;
const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain', '.woff2': 'font/woff2', };
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
const staticCache = new Map(), runtimes = new Map(), COMPRESSIBLE = /^text\/|application\/json|image\/svg\+xml|application\/manifest\+json/i;
class HTTPError extends Error { constructor(status, message) { super(message); this.status = status; } }
const fail = (status, message) => { throw new HTTPError(status, message); };
const now = () => Date.now(), codePoints = (value) => [...value].length;
class Db {
  constructor(file) { this.shared = storage.openShared(file); this.raw = this.shared.db; this.tx = false; this.after = []; }
  begin() { if (!this.tx) { this.raw.exec('BEGIN IMMEDIATE'); this.tx = true; } }
  commit() { if (this.tx) { this.raw.exec('COMMIT'); this.tx = false; } if (this.after.length) { const callbacks = this.after; this.after = []; for (const callback of callbacks) callback(); } }
  rollback() { if (this.tx) { try { this.raw.exec('ROLLBACK'); } catch (ignored) {} this.tx = false; } this.after = []; }
  afterCommit(callback) { this.after.push(callback); }
  get(sql, ...args) { return this.shared.stmt(sql).get(...args); }
  all(sql, ...args) { return this.shared.stmt(sql).all(...args); }
  run(sql, ...args) { return this.shared.stmt(sql).run(...args); }
  close() {}
}
const cookieHeader = (token = '') => `studio_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${token ? AGE : 0}`;
function readToken(headers) {
  for (const piece of String(headers.cookie || '').split(';')) {
    const index = piece.indexOf('=');
    if (index === -1 || piece.slice(0, index).trim() !== 'studio_session') continue;
    let value = piece.slice(index + 1).trim(); if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    return /^[a-f0-9]{64}$/.test(value) ? value : '';
  }
  return '';
}
function send(res, out, method, reqHeaders = {}) {
  if (res.headersSent) return res.end();
  const status = out.status || 200, mime = out.mime || 'application/json; charset=utf-8', compressible = COMPRESSIBLE.test(mime);
  const payload = Buffer.isBuffer(out.raw) ? out.raw : Buffer.isBuffer(out.body) ? out.body : Buffer.from(typeof out.body === 'string' ? out.body : JSON.stringify(out.body), 'utf8');
  const headers = { 'Content-Type': mime, 'Content-Length': String(payload.length), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', ...(out.headers || {}) };
  if (compressible) headers.Vary = 'Accept-Encoding';
  const useGzip = compressible && method !== 'HEAD' && status !== 304 && payload.length >= 1024 && /\bgzip\b/i.test(String(reqHeaders['accept-encoding'] || ''));
  let body = payload;
  if (useGzip) { body = Buffer.isBuffer(out.gzip) ? out.gzip : zlib.gzipSync(payload, { level: 6 }); headers['Content-Encoding'] = 'gzip'; headers['Content-Length'] = String(body.length); }
  res.writeHead(status, headers);
  if (method === 'HEAD' || status === 304) res.end(); else res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let total = 0, settled = false;
    const chunks = [], finish = () => { if (settled) return; settled = true; resolve(Buffer.concat(chunks)); };
    req.on('data', (chunk) => { total += chunk.length; if (total <= BODY_CAP) chunks.push(chunk); });
    req.on('end', finish); req.on('aborted', finish);
    req.on('error', (error) => { if (settled) return; settled = true; reject(error); });
  });
}
async function buildContext(req, port, dbPath) {
  const url = (() => { try { return new URL(req.url, 'http://localhost'); } catch (error) { fail(400, '请求格式错误'); } })();
  const headers = req.headers;
  let invalidBody = !!headers['transfer-encoding'], length = 0;
  const declared = headers['content-length'];
  if (declared !== undefined) {
    const text = String(declared).trim();
    if (!/^[+-]?\d+$/.test(text)) invalidBody = true; else length = Number(text);
    if (length < 0) invalidBody = true;
  }
  const body = await readBody(req);
  const context = { method: req.method, pathname: url.pathname, query: url.searchParams, headers, host: headers.host || '', port, dbPath, token: readToken(headers), body, bodyLength: invalidBody ? Number.MAX_SAFE_INTEGER : length, invalidBody };
  context.read = (limit = 4096) => {
    if (context.invalidBody) fail(400, '请求格式错误');
    if (context.bodyLength > limit) fail(413, url.pathname.startsWith('/api/avatars') ? '图片不能超过 3MB' : '输入内容过长');
    return context.body;
  };
  return context;
}
function jsonBody(ctx, limit = 4096) {
  if (!String(ctx.headers['content-type'] || '').includes('application/json')) fail(415, '请求格式错误');
  let body;
  try { body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(ctx.read(limit))); } catch (error) { if (error instanceof HTTPError) throw error; fail(400, '请求格式错误'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, '请求格式错误');
  return body;
}
function clearAvatar(rt, pid) { const old = rt.avatars.get(pid); if (old) { rt.avatarBytes -= old.buffer.length; rt.avatars.delete(pid); } }
function avatarGet(rt, pid) {
  const entry = rt.avatars.get(pid);
  if (!entry) return null;
  rt.avatars.delete(pid); rt.avatars.set(pid, entry); return entry;
}
function avatarSet(rt, pid, entry) {
  clearAvatar(rt, pid); rt.avatars.set(pid, entry); rt.avatarBytes += entry.buffer.length;
  while (rt.avatarBytes > AVATAR_CACHE_LIMIT && rt.avatars.size) { const [key, value] = rt.avatars.entries().next().value; rt.avatars.delete(key); rt.avatarBytes -= value.buffer.length; }
}
function buildIdentities(data) {
  const identities = data.people.filter((person) => !person.disabled).map((person) => ({ kind: 'person', id: person.id, name: person.name, role: person.role || '', team: person.team || '', color: person.color || 'slate', avatar: person.avatar || 0 }));
  return [...identities, { kind: 'admin', id: 'admin', name: '管理员', role: '影棚管理', team: '', color: 'violet', avatar: 0, requiresPassword: true }];
}
function updateWs(rt, revision, data) {
  const existing = rt.ws || {}, peopleById = new Map(data.people.map((person) => [person.id, person])), wsBody = { revision, data }, wsRaw = Buffer.from(JSON.stringify(wsBody), 'utf8');
  const identities = buildIdentities(data), idBody = { identities }, idRaw = Buffer.from(JSON.stringify(idBody), 'utf8');
  Object.assign(existing, { revision, data, peopleById, wsBody, wsRaw, wsGzip: wsRaw.length >= 1024 ? zlib.gzipSync(wsRaw, { level: 6 }) : null, identities, idBody, idRaw, idGzip: idRaw.length >= 1024 ? zlib.gzipSync(idRaw, { level: 6 }) : null });
  rt.ws = existing; rt.bootstrap.clear();
  for (const pid of Array.from(rt.avatars.keys())) if (!peopleById.has(pid)) clearAvatar(rt, pid);
  return existing;
}
function ensureWs(rt) {
  if (rt.ws) return rt.ws;
  const row = rt.shared.stmt("SELECT revision,payload FROM workspace WHERE id='studio'").get();
  return updateWs(rt, row.revision, JSON.parse(row.payload));
}
function bootstrapCached(rt, key, build) {
  let entry = rt.bootstrap.get(key);
  if (!entry) { const body = build(), raw = Buffer.from(JSON.stringify(body), 'utf8'); rt.bootstrap.set(key, entry = { body, raw, gzip: raw.length >= 1024 ? zlib.gzipSync(raw, { level: 6 }) : null }); }
  return { body: entry.body, raw: entry.raw, gzip: entry.gzip };
}
function clearBootstrapUser(rt, userId) {
  if (!rt.bootstrap.size) return;
  const prefix = `u:${userId}:`;
  for (const key of Array.from(rt.bootstrap.keys())) if (key.startsWith(prefix)) rt.bootstrap.delete(key);
}
function invalidateUserSessions(rt, userId) {
  for (const [hash, entry] of Array.from(rt.sessions.entries())) if (entry.account && entry.account.id === userId) rt.sessions.delete(hash);
  clearBootstrapUser(rt, userId);
}
function dropSession(rt, hash) {
  const entry = rt.sessions.get(hash);
  rt.sessions.delete(hash);
  if (entry && entry.account) clearBootstrapUser(rt, entry.account.id);
}
function runtimeOf(dbPath) {
  const key = path.resolve(dbPath);
  let rt = runtimes.get(key);
  if (!rt) runtimes.set(key, rt = { dbPath: key, shared: storage.openShared(key), ws: null, sessions: new Map(), bootstrap: new Map(), avatars: new Map(), avatarBytes: 0 });
  return rt;
}
function clearRuntimeCache(dbPath) { runtimes.delete(path.resolve(dbPath)); } storage.onInvalidate(clearRuntimeCache);
function publicUser(rt, account) {
  let name = '管理员', title = '影棚管理', team = '';
  if (account.role !== 'admin') {
    const person = ensureWs(rt).peopleById.get(account.person_id); if (!person || person.disabled) return null;
    name = person.name; title = person.role || ''; team = person.team || '';
  }
  return { id: account.id, username: account.username, role: account.role, personId: account.person_id, name, title, team, mustChangePassword: !!account.must_change_password };
}
function currentUser(ctx, db, rt) {
  if (!ctx.token) return null;
  const hash = tokenHash(ctx.token), time = now(), entry = rt.sessions.get(hash);
  if (entry) { if (entry.expiresAt > time) return publicUser(rt, entry.account); rt.sessions.delete(hash); }
  const row = db.get('SELECT u.*, s.expires_at AS __expires_at FROM sessions s JOIN users u ON u.id=s.user_id WHERE token_hash=? AND s.expires_at>?', hash, time);
  if (!row) return null;
  const expiresAt = row.__expires_at; delete row.__expires_at;
  rt.sessions.set(hash, { account: row, expiresAt });
  return publicUser(rt, row);
}
function requireUser(ctx, db, rt, options = {}) {
  const user = currentUser(ctx, db, rt); if (!user) fail(401, '请先登录');
  if (user.mustChangePassword && !options.allowPasswordChange) fail(403, '请先修改初始密码，再使用工作区');
  if (options.admin && user.role !== 'admin') fail(403, '只有管理员可以管理账号');
  return user;
}
function attemptFailed(db, id) {
  db.run('UPDATE users SET failed_attempts=failed_attempts+1, locked_until=CASE WHEN failed_attempts>=4 THEN ? ELSE 0 END WHERE id=?', now() + 60000, id); db.commit();
}
function saveAvatar(db, pid, payload, contentType) {
  if (!Buffer.isBuffer(payload)) fail(400, '请选择图片文件');
  if (payload.length > MAX_AVATAR) fail(413, '图片不能超过 3MB');
  const info = imageInfo(payload);
  if (!info) fail(400, '无法读取图片信息，请上传 PNG、JPEG、WebP 或 GIF 图片');
  if (info.width > 2048 || info.height > 2048) fail(400, `图片尺寸不能超过 2048×2048 像素（当前 ${info.width}×${info.height}）`);
  if (contentType && contentType !== info.mime) fail(415, '图片格式与文件类型不一致，请重新选择');
  const row = db.get('SELECT MAX(updated_at) AS latest FROM avatars WHERE person_id=?', pid), version = Math.max(now(), (row && row.latest ? row.latest : 0) + 1);
  db.run('DELETE FROM avatars WHERE person_id=?', pid);
  for (let offset = 0, seq = 0; offset < payload.length; offset += 128 * 1024, seq += 1) {
    const chunk = payload.subarray(offset, offset + 128 * 1024).toString('base64');
    db.run('INSERT INTO avatars VALUES (?,?,?,?,?,?,?,?)', pid, seq, chunk, info.mime, info.width, info.height, payload.length, version);
  }
  return { version, mime: info.mime, width: info.width, height: info.height };
}
function avatarPerson(rt, pid) {
  const ws = ensureWs(rt), person = ws.peopleById.get(pid); if (!person) fail(404, '人员不存在，请刷新后重试');
  return { ws, person };
}
function workspaceWithAvatar(ws, pid, version) {
  const index = ws.data.people.findIndex((person) => person.id === pid);
  return { ...ws.data, people: ws.data.people.map((person, i) => {
    if (i !== index) return person;
    const next = { ...person };
    if (version === undefined) delete next.avatar; else next.avatar = version;
    return next;
  }) };
}
function commitAvatarWorkspace(rt, db, ws, data, pid) {
  db.run("UPDATE workspace SET revision=revision+1,payload=? WHERE id='studio'", JSON.stringify(data));
  db.afterCommit(() => { updateWs(rt, ws.revision + 1, data); clearAvatar(rt, pid); });
  db.commit();
}
function parseMultipart(raw, contentType) {
  const matched = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType || ''), parts = new Map();
  if (!matched) return parts;
  const boundary = Buffer.from('--' + (matched[1] || matched[2]), 'latin1');
  for (let position = 0; position < raw.length;) {
    const start = raw.indexOf(boundary, position); if (start === -1) break;
    let cursor = start + boundary.length;
    if (raw[cursor] === 0x2d && raw[cursor + 1] === 0x2d) break;
    while (raw[cursor] === 0x0d || raw[cursor] === 0x0a) cursor += 1;
    const next = raw.indexOf(boundary, cursor), headerEnd = next === -1 ? -1 : raw.indexOf('\r\n\r\n', cursor);
    if (next === -1) break;
    if (headerEnd === -1 || headerEnd > next) { position = next; continue; }
    const head = raw.subarray(cursor, headerEnd).toString('utf8'), bodyEnd = next - (raw[next - 2] === 0x0d && raw[next - 1] === 0x0a ? 2 : 0);
    const name = /name="([^"]*)"/i.exec(head) || /name=([^;\s]+)/i.exec(head), filename = /filename="([^"]*)"/i.exec(head) || /filename=([^;\s]+)/i.exec(head), type = /content-type:\s*([^\r\n]+)/i.exec(head);
    if (name) parts.set(name[1], { data: raw.subarray(headerEnd + 4, bodyEnd), filename: filename ? filename[1] : null, contentType: type ? type[1].split(';')[0].trim().toLowerCase() : null });
    position = next;
  }
  return parts;
}
function serveStatic(pathname, ctx) {
  let decoded = pathname;
  try { decoded = decodeURIComponent(pathname); } catch (error) {}
  const file = pathname === '/' ? path.join(PUBLIC_DIR, 'index.html') : path.resolve(PUBLIC_DIR, decoded.replace(/^\/+/, ''));
  if (pathname !== '/' && !file.startsWith(PUBLIC_DIR + path.sep)) fail(404, '文件不存在');
  let stat; try { stat = fs.statSync(file); } catch (error) { fail(404, '文件不存在'); }
  if (!stat.isFile()) fail(404, '文件不存在');
  let entry = staticCache.get(file);
  if (!entry || entry.mtimeMs !== stat.mtimeMs || entry.size !== stat.size) {
    const baseMime = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', mime = baseMime.startsWith('text/') ? baseMime + '; charset=utf-8' : baseMime;
    const etag = '"' + stat.size + '-' + Math.trunc(stat.mtimeMs) + '"', raw = fs.readFileSync(file);
    const gzip = COMPRESSIBLE.test(mime) && raw.length >= 1024 ? zlib.gzipSync(raw, { level: 6 }) : null, base = { 'Content-Security-Policy': CSP, ETag: etag };
    staticCache.set(file, entry = { mtimeMs: stat.mtimeMs, size: stat.size, etag, mime, raw, gzip, headers: { noCache: { ...base, 'Cache-Control': 'no-cache' }, immutable: { ...base, 'Cache-Control': 'public, max-age=31536000, immutable' }, default: { ...base, 'Cache-Control': 'public, max-age=3600' } } });
  }
  const headers = pathname === '/' || pathname.endsWith('.html') ? entry.headers.noCache : ctx && ctx.query.get('v') ? entry.headers.immutable : entry.headers.default;
  if (ctx && ctx.headers['if-none-match'] === entry.etag) return { body: EMPTY_BUFFER, status: 304, headers, mime: entry.mime };
  return { body: entry.raw, raw: entry.raw, gzip: entry.gzip, headers, mime: entry.mime };
}
function identitiesRoute(ctx, db, rt) {
  if (ctx.method !== 'GET' && ctx.method !== 'HEAD') fail(405, '请求方法无效');
  const ws = ensureWs(rt); return { body: ws.idBody, raw: ws.idRaw, gzip: ws.idGzip };
}
function sessionRoute(ctx, db, rt) {
  if (ctx.method === 'GET') {
    const user = currentUser(ctx, db, rt); if (ctx.query.get('bootstrap') !== '1' || (user && user.mustChangePassword)) return { body: { user } };
    const ws = ensureWs(rt);
    return user ? bootstrapCached(rt, `u:${user.id}:${ws.revision}`, () => ({ user, workspace: ws.wsBody })) : bootstrapCached(rt, `a:${ws.revision}`, () => ({ user: null, identities: ws.identities }));
  }
  if (ctx.method === 'DELETE') {
    const hash = tokenHash(ctx.token); db.run('DELETE FROM sessions WHERE token_hash=?', hash); db.afterCommit(() => dropSession(rt, hash)); db.commit();
    return { body: { ok: true }, headers: { 'Set-Cookie': cookieHeader() } };
  }
  if (ctx.method !== 'POST') fail(405, '请求方法无效');
  const body = jsonBody(ctx), bootstrap = ctx.query.get('bootstrap') === '1';
  const signedIn = (user, token, account, expiresAt) => {
    db.afterCommit(() => { const hash = tokenHash(token); dropSession(rt, tokenHash(ctx.token)); rt.sessions.set(hash, { account, expiresAt }); });
    return { body: bootstrap && !user.mustChangePassword ? { user, workspace: ensureWs(rt).wsBody } : { user }, headers: { 'Set-Cookie': cookieHeader(token) } };
  };
  const issue = (user, account) => {
    const token = crypto.randomBytes(32).toString('hex'), expiresAt = now() + AGE * 1000;
    db.run('DELETE FROM sessions WHERE expires_at<=? OR token_hash=?', now(), tokenHash(ctx.token));
    db.run('INSERT INTO sessions VALUES (?,?,?)', tokenHash(token), account.id, expiresAt);
    return signedIn(user, token, account, expiresAt);
  };
  const pid = body.personId;
  if (typeof pid === 'string' && pid.length > 0) {
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(pid)) fail(400, '人员信息无效');
    const ws = ensureWs(rt), foundPerson = ws.peopleById.get(pid);
    if (!foundPerson || foundPerson.disabled) fail(404, '未找到该人员，请刷新页面重试');
    let account = db.get('SELECT * FROM users WHERE person_id=?', pid);
    if (!account) {
      const uid = crypto.randomBytes(16).toString('hex'), username = 'member_' + crypto.randomBytes(6).toString('hex');
      db.run("INSERT INTO users(id,person_id,username,password_hash,role,must_change_password) VALUES (?,?,?,'','user',0)", uid, pid, username); account = db.get('SELECT * FROM users WHERE id=?', uid);
    }
    const user = account && publicUser(rt, account); if (!user) fail(404, '未找到该人员，请刷新页面重试');
    return issue(user, account);
  }
  if (body.role !== 'admin' && body.kind !== 'admin') fail(400, '请选择一个身份进入');
  if (typeof body.password !== 'string' || body.password.length === 0 || codePoints(body.password) > 128) fail(400, '请输入管理员密码');
  const account = db.get("SELECT * FROM users WHERE role='admin' ORDER BY id LIMIT 1"), wrongPassword = '管理员密码不正确';
  if (!account) { passwordHash(body.password); fail(401, wrongPassword); }
  if (account.locked_until > now()) fail(429, '尝试次数过多，请一分钟后重试');
  if (!verifyPassword(body.password, account.password_hash)) { attemptFailed(db, account.id); fail(401, wrongPassword); }
  if (account.role !== 'admin') fail(401, wrongPassword);
  const user = publicUser(rt, account); if (!user) fail(401, wrongPassword);
  db.run('UPDATE users SET failed_attempts=0,locked_until=0 WHERE id=?', account.id);
  return issue(user, account);
}
function workspaceRoute(ctx, db, rt) {
  const user = requireUser(ctx, db, rt), current = ensureWs(rt);
  if (ctx.method === 'GET') return { body: current.wsBody, raw: current.wsRaw, gzip: current.wsGzip };
  if (ctx.method !== 'PUT') fail(405, '请求方法无效');
  const body = jsonBody(ctx, WORKSPACE_LIMIT);
  const raw = body.data === undefined ? 'null' : JSON.stringify(body.data); if (raw.length > 3000000) fail(413, '工作区数据过大');
  const data = schema(body.data), revision = body.revision;
  if (!Number.isInteger(revision) || !(revision >= 1 && revision <= 9007199254740991)) fail(400, '无效的数据版本');
  if (revision !== current.revision) fail(409, CONFLICT);
  const forbidden = authorize(data, current.data, user, { avatarChange: body.avatarChange }); if (forbidden) fail(403, forbidden);
  validate(data, current.data);
  let avatarPid = null;
  if ('avatarChange' in body) {
    const change = body.avatarChange, pid = change && change.personId;
    if (!change || typeof change !== 'object' || Array.isArray(change)) fail(400, '头像数据格式错误');
    if (typeof pid !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(pid)) fail(400, '人员信息无效');
    if (user.role !== 'admin' && user.personId !== pid) fail(403, '只能修改自己的头像');
    const person = data.people.find((one) => one.id === pid); if (!person) fail(400, '人员不存在，请刷新后重试');
    avatarPid = pid; if (change.remove === true) {
      if ('base64' in change) fail(400, '头像数据格式错误');
      db.run('DELETE FROM avatars WHERE person_id=?', pid); delete person.avatar;
    } else {
      const encoded = change.base64, maxEncoded = 4 * Math.floor((MAX_AVATAR + 2) / 3);
      if (typeof encoded !== 'string' || encoded.length > maxEncoded) fail(typeof encoded === 'string' ? 413 : 400, typeof encoded === 'string' ? '图片不能超过 3MB' : '头像数据格式错误');
      if (encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) fail(400, '头像数据格式错误');
      person.avatar = saveAvatar(db, pid, Buffer.from(encoded, 'base64'), change.mime).version;
    }
  }
  db.run("UPDATE workspace SET revision=revision+1,payload=? WHERE id='studio' AND revision=?", JSON.stringify(data), revision);
  const people = new Map(data.people.map((person) => [person.id, person])), affectedUserIds = [];
  for (const row of db.all("SELECT id,person_id FROM users WHERE role='user'")) {
    const person = people.get(row.person_id);
    if (!person || person.disabled) { db.run('DELETE FROM sessions WHERE user_id=?', row.id); affectedUserIds.push(row.id); if (!person) db.run('DELETE FROM users WHERE id=?', row.id); }
  }
  for (const row of db.all('SELECT DISTINCT person_id FROM avatars')) if (!people.has(row.person_id)) db.run('DELETE FROM avatars WHERE person_id=?', row.person_id);
  db.afterCommit(() => { updateWs(rt, revision + 1, data); for (const userId of affectedUserIds) invalidateUserSessions(rt, userId); if (avatarPid) clearAvatar(rt, avatarPid); });
  return { body: { data, revision: revision + 1 } };
}
function passwordRoute(ctx, db, rt) {
  const user = requireUser(ctx, db, rt, { allowPasswordChange: true });
  if (ctx.method !== 'POST') fail(405, '请求方法无效');
  const { currentPassword: current, newPassword: next } = jsonBody(ctx);
  if (typeof current !== 'string' || typeof next !== 'string' || !current || !next) fail(400, '请填写当前密码和新密码');
  if (!(codePoints(next) >= 4 && codePoints(next) <= 128)) fail(400, '新密码需为 4–128 个字符');
  if (user.mustChangePassword && codePoints(next) < 8) fail(400, '首次设置的新密码至少需要 8 个字符');
  const account = db.get('SELECT * FROM users WHERE id=?', user.id);
  if (account.locked_until > now()) fail(429, '尝试次数过多，请一分钟后重试');
  if (!verifyPassword(current, account.password_hash)) { attemptFailed(db, account.id); fail(401, '当前密码不正确'); }
  if (verifyPassword(next, account.password_hash)) fail(400, '新密码不能与当前密码相同');
  db.run('UPDATE users SET password_hash=?,failed_attempts=0,locked_until=0,must_change_password=0 WHERE id=?', passwordHash(next), account.id);
  db.run('DELETE FROM sessions WHERE user_id=? AND token_hash!=?', account.id, tokenHash(ctx.token));
  db.afterCommit(() => invalidateUserSessions(rt, account.id)); db.commit();
  if (user.role === 'admin' && user.mustChangePassword) { try { fs.unlinkSync(initialPasswordPath(ctx.dbPath)); } catch (error) {} }
  user.mustChangePassword = false;
  return { body: { ok: true, user } };
}
function avatarRoute(ctx, db, rt) {
  const isRead = ctx.method === 'GET' || ctx.method === 'HEAD', user = ctx.method === 'POST' || ctx.method === 'DELETE' ? requireUser(ctx, db, rt) : null;
  let pid = ctx.query.get('personId') || '';
  if (ctx.method === 'POST') {
    const raw = ctx.read(MAX_AVATAR + 256 * 1024), contentType = String(ctx.headers['content-type'] || '');
    if (!contentType.startsWith('multipart/form-data')) fail(400, '请选择图片文件');
    const parts = parseMultipart(raw, contentType), personPart = parts.get('personId'); if (!personPart) fail(400, '人员信息无效');
    try { pid = new TextDecoder('utf-8', { fatal: true }).decode(personPart.data); } catch (error) { fail(400, '人员信息无效'); }
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(pid)) fail(400, '人员信息无效');
    if (user.role !== 'admin' && user.personId !== pid) fail(403, '只能上传自己的头像');
    const file = parts.get('file');
    if (!file || file.filename === null) fail(400, '请选择图片文件');
    const { ws } = avatarPerson(rt, pid), info = saveAvatar(db, pid, file.data, file.contentType);
    commitAvatarWorkspace(rt, db, ws, workspaceWithAvatar(ws, pid, info.version), pid); return { body: info };
  }
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(pid)) fail(isRead ? 404 : 400, isRead ? '头像不存在' : '人员信息无效');
  if (isRead && ensureWs(rt).peopleById.get(pid)?.disabled && currentUser(ctx, db, rt)?.role !== 'admin') fail(404, '头像不存在');
  if (ctx.method === 'DELETE') {
    if (user.role !== 'admin' && user.personId !== pid) fail(403, '只能删除自己的头像');
    const { ws } = avatarPerson(rt, pid); db.run('DELETE FROM avatars WHERE person_id=?', pid);
    commitAvatarWorkspace(rt, db, ws, workspaceWithAvatar(ws, pid, undefined), pid);
    return { body: { ok: true } };
  }
  if (!isRead) fail(405, '请求方法无效');
  const cached = avatarGet(rt, pid), parts = cached ? null : db.all('SELECT * FROM avatars WHERE person_id=? ORDER BY seq', pid);
  if (!cached && !parts.length) fail(404, '头像不存在');
  const etag = cached ? cached.etag : `"${parts[0].updated_at}-${parts.length}"`, mime = cached ? cached.mime : parts[0].mime, payload = cached ? cached.buffer : Buffer.concat(parts.map((part) => Buffer.from(part.chunk, 'base64')));
  if (!cached) avatarSet(rt, pid, { updatedAt: parts[0].updated_at, etag, mime, buffer: payload });
  const headers = { 'Cache-Control': ctx.query.get('v') ? 'private, max-age=31536000, immutable' : 'private, max-age=300', ETag: etag };
  if (ctx.headers['if-none-match'] === etag) return { body: EMPTY_BUFFER, status: 304, headers, mime };
  return { body: payload, headers, mime };
}
const ROUTES = { '/api/session': sessionRoute, '/api/identities': identitiesRoute, '/api/workspace': workspaceRoute, '/api/password': passwordRoute, '/api/avatars': avatarRoute };
function route(ctx) {
  if (ctx.method !== 'GET' && ctx.method !== 'HEAD') {
    const origin = ctx.headers.origin;
    if (origin && !originAllowed(origin, ctx.headers)) fail(403, '请求来源无效');
    if (ctx.headers['sec-fetch-site'] === 'cross-site') fail(403, '请求来源无效');
  }
  if (!ctx.pathname.startsWith('/api/')) { if (ctx.method !== 'GET' && ctx.method !== 'HEAD') fail(405, '请求方法无效'); return serveStatic(ctx.pathname, ctx); }
  const mutating = ctx.method !== 'GET' && ctx.method !== 'HEAD', rt = runtimeOf(ctx.dbPath), db = new Db(ctx.dbPath);
  try {
    if (mutating) db.begin();
    const handler = ROUTES[ctx.pathname]; if (!handler) fail(404, '接口不存在');
    const out = handler(ctx, db, rt);
    db.commit();
    return out;
  } catch (error) { db.rollback(); throw error; } finally { db.close(); }
}
function loadEnvFile(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (error) { return; }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim(), index = line.indexOf('=');
    if (!line || line.startsWith('#') || index <= 0) continue;
    const key = line.slice(0, index).trim();
    let value = line.slice(index + 1).trim();
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    if (process.env[key] === undefined) process.env[key] = value;
  }
}
function parseHostPort(value) {
  const text = String(value || '').split(',')[0].trim().toLowerCase();
  if (!text) return null;
  const match = text.startsWith('[') ? /^\[([^\]]+)\](?::(\d+))?$/.exec(text) : /^([^:]+)(?::(\d+))?$/.exec(text);
  return match ? { hostname: match[1], port: match[2] || '' } : null;
}
function originAllowed(origin, headers) {
  if ((process.env.RESERVATION_ALLOWED_ORIGINS || '').split(',').map((item) => item.trim()).filter(Boolean).includes(origin)) return true;
  let url = null;
  try { url = new URL(origin); } catch (error) {}
  const originHost = url ? url.hostname.toLowerCase().replace(/^\[/, '').replace(/\]$/, '') : '';
  const originPort = url ? (url.port || (url.protocol === 'https:' ? '443' : url.protocol === 'http:' ? '80' : '')) : '';
  if (originHost && originPort) for (const candidate of [(headers || {}).host, (headers || {})['x-forwarded-host']].map(parseHostPort).filter(Boolean)) if (candidate.hostname === originHost && (candidate.port ? candidate.port === originPort : originPort === '80' || originPort === '443')) return true;
  console.warn(`  拒绝来源 ${origin}（Host: ${(headers && headers.host) || '-'}，X-Forwarded-Host: ${(headers && headers['x-forwarded-host']) || '-'}）`);
  return false;
}
function lanAddresses() {
  const found = [];
  const add = (value) => {
    const text = String(value || '').trim();
    if (!text || text === '127.0.0.1' || text === '0.0.0.0' || found.includes(text)) return;
    if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(text)) found.push(text);
  };
  if (process.platform === 'darwin') for (const name of ['en0', 'en1']) try { add(execFileSync('ipconfig', ['getifaddr', name], { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] })); } catch (error) {}
  for (const entries of Object.values(os.networkInterfaces())) for (const entry of entries || []) if (entry.family === 'IPv4' || entry.family === 4) add(entry.address);
  const score = (ip) => {
    if (ip.startsWith('192.168.') || ip.startsWith('10.')) return 0;
    if (ip.startsWith('172.')) { const second = Number(ip.split('.')[1]); if (second >= 16 && second <= 31) return 0; }
    if (ip.startsWith('169.254.') || ip.startsWith('198.1')) return 3;
    return /^(127\.|0\.)/.test(ip) ? 2 : 1;
  };
  return found.sort((a, b) => score(a) - score(b));
}
function parseArgs(argv) {
  const options = { db: DEFAULT_DB, port: 3288, host: '127.0.0.1', open: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const take = (name) => {
      if (arg.includes('=')) return arg.slice(arg.indexOf('=') + 1);
      if (++index >= argv.length) throw new Error(`${name} 缺少参数值`); return argv[index];
    };
    if (arg === '--db' || arg.startsWith('--db=')) options.db = path.resolve(take('--db'));
    else if (arg === '--port' || arg.startsWith('--port=')) options.port = Number(take('--port'));
    else if (arg === '--host' || arg.startsWith('--host=')) options.host = take('--host');
    else if (arg === '--open') options.open = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error(`无法识别的参数：${arg}`);
  }
  if (!Number.isInteger(options.port) || options.port < 0 || options.port > 65535) throw new Error('端口需为 0–65535 之间的整数');
  if (!options.host) throw new Error('监听地址不能为空');
  return options;
}
function openBrowser(url) {
  try { const [command, args] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]]; execFile(command, args, () => {}); } catch (error) {}
}
const BACKUP_KEEP = 10, BACKUP_INTERVAL_MS = Number(process.env.BACKUP_INTERVAL_MS) || 2 * 60 * 60 * 1000;
function databaseSignature(dbPath) {
  return [dbPath, dbPath + '-wal'].map((file) => { try { const st = fs.statSync(file); return `${st.size}:${st.mtimeMs}`; } catch (error) { return '-'; } }).join('|');
}
function backupDatabase(dbPath, kind) {
  if (!fs.existsSync(dbPath)) return null;
  const dir = path.join(path.dirname(dbPath), 'backups'), d = new Date(), pad = (n) => String(n).padStart(2, '0'); fs.mkdirSync(dir, { recursive: true });
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  const base = path.basename(dbPath).replace(/\.[^.]+$/, ''), target = path.join(dir, `${base}-${kind}-${stamp}.db`);
  const db = new BackupDatabase(dbPath); try { db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`); } finally { db.close(); }
  const mine = fs.readdirSync(dir).filter((n) => (n.startsWith(`${base}-startup-`) || n.startsWith(`${base}-auto-`)) && n.endsWith('.db'))
    .map((n) => ({ n, t: n.slice(n.length - 18, n.length - 3) })).sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
  for (const { n } of mine.slice(0, Math.max(0, mine.length - BACKUP_KEEP))) fs.rmSync(path.join(dir, n), { force: true });
  return target;
}
let lastBackupSignature = null;
function backupOnStartup(dbPath) {
  const target = backupDatabase(dbPath, 'startup'); lastBackupSignature = databaseSignature(dbPath);
  return target;
}
function scheduleBackups(dbPath) {
  const timer = setInterval(() => {
    try {
      const signature = databaseSignature(dbPath); if (signature === lastBackupSignature) return;
      const target = backupDatabase(dbPath, 'auto'); lastBackupSignature = databaseSignature(dbPath);
      if (target) console.log(`  ${new Date().toLocaleString('zh-CN', { hour12: false })}  已备份数据库 ${path.basename(target)}`);
    } catch (error) { console.warn(`  数据库定时备份失败：${error.message}`); }
  }, BACKUP_INTERVAL_MS);
  timer.unref();
}
function main() {
  loadEnvFile(path.join(__dirname, '.env'));
  const usage = '用法：node server.js [--db 数据库路径] [--port 端口] [--host 监听地址] [--open]';
  let options; try { options = parseArgs(process.argv.slice(2)); } catch (error) { console.error(error.message); console.error(usage); process.exit(1); }
  if (options.help) { console.log(usage); return; }
  const dbPath = path.resolve(options.db); try { initialize(dbPath); } catch (error) { console.error(`无法打开数据库：${error.message}`); process.exit(1); }
  let backupPath = null; try { backupPath = backupOnStartup(dbPath); } catch (error) { console.warn(`  数据库备份失败：${error.message}`); }
  scheduleBackups(dbPath); let boundPort = options.port;
  const server = http.createServer((request, response) => {
    const respond = (out) => { try { send(response, out, request.method, request.headers); } catch (error) {} };
    buildContext(request, boundPort, dbPath).then(route).then(respond).catch((error) => {
      if (error instanceof HTTPError) respond({ body: { error: error.message }, status: error.status });
      else if (error instanceof Invalid) respond({ body: { error: error.message }, status: 400 });
      else if (error && (error.code === 'EPIPE' || error.code === 'ECONNRESET' || error.code === 'ERR_STREAM_DESTROYED')) return;
      else { console.error(error); respond({ body: { error: '保存失败，填写的内容仍已保留，请重试。' }, status: 503 }); }
    });
  });
  server.on('error', (error) => { console.error(`无法启动服务：${error.message}。请关闭占用端口的旧服务后重试。`); process.exit(1); });
  server.listen(options.port, options.host, () => {
    const port = server.address().port, url = `http://127.0.0.1:${port}`, bar = '='.repeat(60); boundPort = port;
    const lines = [bar, '   镜间 · 光影之艺影棚管理系统  MAKE A RESERVATION', bar, '', `  Node:    ${process.execPath}`, '', `  本机    http://127.0.0.1:${port}`];
    if (!['127.0.0.1', 'localhost', '::1'].includes(options.host)) for (const lan of lanAddresses().slice(0, 2)) lines.push(`  局域网  http://${lan}:${port}`);
    const rel = (file) => { const value = path.relative(ROOT, file); return value.startsWith('..') ? file : value; };
    lines.push(`  数据    ${rel(dbPath)}`, ...(backupPath ? [`  备份    ${rel(backupPath)}（保留最近 10 份）`] : []));
    const secret = initialPasswordPath(dbPath); if (fs.existsSync(secret)) lines.push('', `  首次登录账号 admin，初始密码见 ${rel(secret)}。`, '  首次登录后必须设置新密码，才能使用工作区。');
    console.log([...lines, '', '  关闭这个窗口即停止服务。', ''].join('\n'));
    if (options.open) openBrowser(url);
  });
  const stop = () => { server.close(); try { storage.closeAll(); } catch (ignored) {} process.exit(0); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
}
if (require.main === module) main();
module.exports = { route, send, buildContext, lanAddresses, originAllowed, backupDatabase, databaseSignature, clearRuntimeCache };
