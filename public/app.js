import { icons } from './icons.js?v=p25';
import { titles, singular, columns, orderedColumns, colors, groups, palette, dayKey, timeText, dateText, endDay, allDay, range, bookingStatus, roomInfo, roomStatus, compareEnd, reorder, avatarSrc, imageInfo, avatarError, mergeRecord, addDays, diffDays, weekdayOf, shortDay, bookingOnDay, rangeConflicts, honeycombLayout, shortRoomName, parseBootCache, getIndex } from './domain.js?v=p25';
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const app = $('#app'), dialogs = $('#dialogs'), dragPill = $('#drag-pill');
const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];
const uuid = () => {
  try { if (typeof globalThis.crypto?.randomUUID === 'function') return crypto.randomUUID(); } catch (error) {}
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => ((c === 'x' ? Math.random() * 16 : ((Math.random() * 16) & 3) | 8) | 0).toString(16));
};
/* ==================== 本地存储：上次身份 / 启动快照 / 登录版本 ==================== */
const store = {
  get(key) { try { return localStorage.getItem(key); } catch (error) { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch (error) {} },
  remove(key) { try { localStorage.removeItem(key); } catch (error) {} },
};
const LAST_IDENTITY_KEY = 'jingjian-last-identity', BOOT_CACHE_KEY = 'jingjian-boot-cache-v1', AUTH_EPOCH_KEY = 'jingjian-auth-epoch', AUTH_EPOCH = '20261213-who';
const readLastIdentity = () => {
  let saved = null;
  try { saved = JSON.parse(store.get(LAST_IDENTITY_KEY)); } catch (error) {}
  return saved?.kind === 'person' && typeof saved.personId === 'string' && saved.personId ? saved : null;
};
const writeLastIdentity = (personId) => { if (personId) store.set(LAST_IDENTITY_KEY, JSON.stringify({ kind: 'person', personId })); };
const clearLastIdentity = () => store.remove(LAST_IDENTITY_KEY);
/* 本地启动快照：只存展示所需数据，不存 revision，用于刷新时 0ms 先画界面再静默同步。 */
const readBootCache = () => parseBootCache(store.get(BOOT_CACHE_KEY));
const writeWorkspaceCache = (user, data) => { if (user && data) store.set(BOOT_CACHE_KEY, JSON.stringify({ kind: 'workspace', user, data, ts: Date.now() })); };
const writeIdentitiesCache = (list) => { if (Array.isArray(list)) store.set(BOOT_CACHE_KEY, JSON.stringify({ kind: 'identities', identities: list, ts: Date.now() })); };
const clearBootCache = () => store.remove(BOOT_CACHE_KEY);
/* 一次性登录版本标记：升级后每个浏览器忘记上次身份，重新走一次「你是谁？」。 */
function applyAuthEpochOnce() {
  if (store.get(AUTH_EPOCH_KEY) === AUTH_EPOCH) return;
  [clearLastIdentity, clearBootCache].forEach((fn) => fn());
  store.set(AUTH_EPOCH_KEY, AUTH_EPOCH);
}
/* ==================== 通用渲染小工具 ==================== */
const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ESCAPES[c]);
const iconCache = new Map();
function icon(name, size = 24) {
  const key = name + ':' + size;
  return iconCache.get(key) || iconCache.set(key, `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${(icons[name] || []).map(([tag, attrs]) => `<${tag} ${Object.entries(attrs).filter(([k]) => k !== 'key').map(([k, v]) => `${k}="${esc(v)}"`).join(' ')}></${tag}>`).join('')}</svg>`).get(key);
}
const iconSizeFor = (cls) => (cls.includes('primary-button') ? 18 : cls.includes('compact') ? 15 : cls === 'room-block-button' ? 14 : cls.includes('icon-button') ? 15 : 16);
const button = (action, label, cls = 'secondary-button', ico = '', extra = '') => `<button type="button" class="${cls}" data-action="${esc(action)}" ${extra}>${ico ? icon(ico, iconSizeFor(cls)) : ''}${label}</button>`;
const ib = (action, name, label, title = label) => button(action, icon(name, action === 'logout' ? 16 : action === 'password' ? 15 : state.views[state.entity] === 'cards' && state.entity === 'people' ? 16 : state.views[state.entity] === 'cards' ? 15 : 14), 'icon-button', '', `aria-label="${esc(label)}" title="${esc(title)}"`);
const viewTitle = (entity, view) => (entity === 'bookings' ? (view === 'cards' ? '预约统计' : '预约明细') : (view === 'cards' ? '卡片视图' : '表格视图'));
function swapHtml(selector, html) {
  const box = Object.assign(document.createElement('div'), { innerHTML: html });
  if (box.firstElementChild) $$(selector).forEach((el) => el.replaceWith(box.firstElementChild.cloneNode(true)));
}
const state = {
  user: null, revision: 0, entity: 'bookings', home: true, filter: 'all', filterPerson: '', search: '', tlScrollLeft: null,
  selected: [], sort: null, sorting: false, loading: false, bootSnapshot: false, saving: false, error: '', connectionError: '', lastSync: 0,
  modal: null, undoSnapshot: null, identities: [], identitiesLoaded: false, identitiesLoading: false, identitiesError: '',
  selectedIdentityKey: '', enteringIdentityKey: '',
  data: { rooms: [], people: [], bookings: [], fields: { rooms: [], people: [], bookings: [] }, hidden: { rooms: [], people: [], bookings: [] }, columnOrder: { rooms: [], people: [], bookings: [] } },
  views: { bookings: 'cards', rooms: 'cards', people: 'cards' },
};
const admin = () => state.user?.role === 'admin';
const visiblePeople = () => (admin() ? state.data.people : state.data.people.filter((p) => !p.disabled));
const isMobile = () => matchMedia('(max-width: 767px)').matches;
const ownBooking = (r) => !!r && r.personId === state.user.personId;
const canCreate = (e = state.entity) => admin() || e === 'bookings';
const canEdit = (r, e = state.entity) => admin() || (e === 'bookings' && ownBooking(r)) || (e === 'people' && r.id === state.user.personId);
const canDelete = (r, e = state.entity) => admin() || (e === 'bookings' && ownBooking(r));
const self = (r) => state.entity === 'people' && r.id === state.user.personId;
const person = (id) => getIndex(state.data).peopleById.get(id);
const room = (id) => getIndex(state.data).roomsById.get(id);
const rowOf = (entity, id) => state.data[entity]?.find((x) => x.id === id);
const patch = (values) => { Object.assign(state, values); render(); };
let toastTimer;
function toast(message, error = false, allowUndo = false) {
  clearTimeout(toastTimer);
  $('#notifications').innerHTML = `<div class="toast ${error ? 'error' : ''}"><span>${esc(message)}</span>${allowUndo && state.undoSnapshot ? '<button type="button" class="toast-undo" data-action="undo">撤销</button>' : ''}</div>`;
  toastTimer = setTimeout(() => { $('#notifications').replaceChildren(); state.undoSnapshot = null; }, allowUndo ? 5000 : 3000);
}
/* ==================== 与后端通信 ==================== */
function resetSession() {
  clearLastIdentity();
  clearBootCache();
  Object.assign(state, { user: null, bootSnapshot: false, identitiesLoaded: false, selectedIdentityKey: '' });
  closeModal(true);
  render();
}
async function api(path, method = 'GET', body) {
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), path === '/api/workspace' && method === 'PUT' ? 120000 : 15000);
  const options = { method, cache: 'no-store', signal: controller.signal };
  if (body instanceof FormData) options.body = body;
  else if (body !== undefined) { options.headers = { 'Content-Type': 'application/json' }; options.body = JSON.stringify(body); }
  try {
    const response = await fetch(path, options), result = await response.json();
    if (!response.ok) {
      if (response.status === 401 && path !== '/api/password' && path !== '/api/session') resetSession();
      throw Object.assign(Error(result.error || '保存失败，请重试'), { status: response.status });
    }
    return result;
  } catch (error) {
    if (!error.status || error.status >= 500) {
      state.connectionError = '连接中断，当前显示的可能是旧数据。' + (state.lastSync ? '上次同步：' + new Date(state.lastSync).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) + '（北京时间）。' : '请检查网络或联系管理员。');
      if (!error.status) error.message = error.name === 'AbortError' ? '连接超时，请重试。' : '无法连接工作区，请检查网络后重试。';
    }
    throw error;
  } finally { clearTimeout(timer); }
}
async function load(quiet = false) {
  if (state.user?.mustChangePassword) { state.loading = false; return false; }
  try {
    const result = await api('/api/workspace');
    if (!state.saving && result.revision >= state.revision) applyServerData(result.data, result.revision);
    return true;
  } catch (e) {
    if (!quiet) state.error = e.message;
    return false;
  } finally {
    state.loading = false;
    if (!quiet || !state.modal) render();
    else updateSaveStatus();
  }
}
/* 首屏合并接口直接带回工作区时复用同一套落地逻辑，省掉一次 /api/workspace 往返。 */
function applyServerData(data, revision, extra = {}) {
  Object.assign(state, { data, revision, error: '', connectionError: '', lastSync: Date.now(), ...extra });
  if (state.user && !state.user.mustChangePassword) writeWorkspaceCache(state.user, state.data);
}
function applyWorkspace(ws) {
  applyServerData(ws.data, ws.revision, { loading: false, bootSnapshot: false });
}
async function persist(data, avatarChange, options = {}) {
  if (state.saving) throw Error('正在保存，请稍候');
  const prevSnapshot = options.undo ? structuredClone(state.data) : null;
  state.saving = true;
  updateSaveStatus();
  try {
    const result = await api('/api/workspace', 'PUT', { data, revision: state.revision, ...(avatarChange ? { avatarChange } : {}) });
    applyServerData(result.data, result.revision, { undoSnapshot: prevSnapshot });
    toast(options.message || '已保存到工作区', false, !!prevSnapshot);
  } finally {
    state.saving = false;
    updateSaveStatus();
  }
  render();
}
function updateSaveStatus() {
  const el = $('.save-status');
  if (!el) return;
  const offline = !!state.connectionError;
  el.innerHTML = icon(offline || state.error ? 'circle-alert' : state.saving || state.loading ? 'refresh-cw' : 'check', 14) + ' ' + (offline ? '连接中断' : state.error ? '操作未完成' : state.saving ? '正在保存' : state.loading ? '正在连接' : '已保存');
}
/* ==================== 外观与皮肤（日/夜/自动 × 普通/毛玻璃） ==================== */
function theme() { return document.documentElement.classList.contains('dark'); }
const themeMode = () => store.get('jingjian-theme') || 'system';
const skinMode = () => (store.get('jingjian-skin') === 'solid' ? 'solid' : 'glass');
function applyTheme() {
  const mode = themeMode(), dark = mode === 'dark' || (mode === 'system' && matchMedia('(prefers-color-scheme: dark)').matches), glass = skinMode() === 'glass';
  document.documentElement.classList.toggle('dark', dark);
  document.documentElement.classList.toggle('glass', glass);
  const themeMeta = $('meta[name="theme-color"]');
  if (!themeMeta) return;
  const nextColor = glass ? (dark ? '#0c0e18' : '#edf0fa') : (dark ? '#131419' : '#ffffff');
  if (themeMeta.content === nextColor) return;
  // iOS WebKit 对已存在的 theme-color 节点有时不重新采样，换成新节点促使其生效。
  const fresh = Object.assign(document.createElement('meta'), { name: 'theme-color', content: nextColor });
  themeMeta.replaceWith(fresh);
}
let appearanceOpen = false, userMenuOpen = false;
const APPEARANCE_THEMES = [['light', '日间', 'sun'], ['dark', '夜间', 'moon'], ['system', '自动', 'monitor']];
const APPEARANCE_SKINS = [['solid', '普通'], ['glass', '毛玻璃']];
const appearanceChoice = (action, label, active, ico = '') => `<button type="button" class="appearance-choice" data-action="${action}" data-active="${active}" role="menuitemradio" aria-checked="${active}">${ico ? icon(ico, 14) : ''}${label}</button>`;
function appearanceControl() {
  const mode = themeMode(), skin = skinMode();
  return `<div class="appearance-control" data-open="${appearanceOpen}"><button type="button" class="appearance-trigger" data-action="appearance" aria-haspopup="true" aria-expanded="${appearanceOpen}" aria-label="外观设置" title="外观设置">${icon(theme() ? 'moon' : 'sun', 15)}<span class="appearance-label">${theme() ? '夜间' : '日间'} · ${skin === 'glass' ? '毛玻璃' : '普通'}</span>${icon('chevron-down', 13)}</button><div class="appearance-popover" role="menu" aria-label="外观设置"><div class="appearance-group"><span class="appearance-caption">明暗</span><div class="appearance-choices">${APPEARANCE_THEMES.map(([k, l, i]) => appearanceChoice('theme:' + k, l, mode === k, i)).join('')}</div></div><div class="appearance-group"><span class="appearance-caption">外观</span><div class="appearance-choices">${APPEARANCE_SKINS.map(([k, l]) => appearanceChoice('skin:' + k, l, skin === k)).join('')}</div></div></div></div>`;
}
function refreshMenus() {
  swapHtml('.appearance-control', appearanceControl());
  swapHtml('.mobile-user-control', mobileUserControl(person(state.user?.personId)));
}
function toggleMenu(which) {
  [appearanceOpen, userMenuOpen] = [which === 'appearance' ? !appearanceOpen : false, which === 'user' ? !userMenuOpen : false];
  refreshMenus();
}
function userSubtitle(me) { return admin() ? '影棚管理' : (me?.role || state.user?.title || me?.team || state.user?.team || '影棚成员'); }
const currentUserAvatar = (me, small = false) => (admin() ? `<span class="avatar ${small ? 'small ' : ''}is-admin">${icon('shield-check', small ? 16 : 19)}</span>` : `<span class="avatar ${small ? 'small ' : ''}${esc(me?.color || 'violet')}">${me?.avatar ? `<img src="${avatarSrc(me.id, me.avatar)}" alt="">` : esc(state.user.name.slice(0, 1))}</span>`);
const mobileUserControl = (me) => (state.user ? `<div class="mobile-user-control" data-open="${userMenuOpen}"><button type="button" class="mobile-user-trigger" data-action="user-menu" aria-haspopup="true" aria-expanded="${userMenuOpen}" aria-label="账号菜单">${currentUserAvatar(me, true)}</button><div class="mobile-user-popover" role="menu" aria-label="账号菜单"><div class="mobile-user-info"><strong>${esc(state.user.name)}</strong><small>${esc(userSubtitle(me))}</small></div>${admin() ? `<button type="button" class="mobile-user-item" data-action="password" role="menuitem">${icon('key-round', 15)}修改密码</button>` : ''}<button type="button" class="mobile-user-item danger-text" data-action="logout" role="menuitem">${icon('log-out', 15)}退出登录</button></div></div>` : '');
const avatar = (p, large = false) => `<span class="avatar ${large ? 'large' : 'small'} ${esc(!admin() && p?.disabled ? 'slate' : p?.color || 'slate')}">${p?.avatar && (admin() || !p?.disabled) ? `<img src="${avatarSrc(p.id, p.avatar)}" alt="">` : esc(p?.name?.slice(0, 1) || '—')}</span>`;
const personName = (p) => `<span class="person-cell">${avatar(p)}${esc(p?.name || '暂无')}</span>`;
const status = (value) => `<span class="status ${{ 使用中: 'busy', 待开始: 'upcoming', 可预约: 'available', 不可预约: 'blocked' }[value] || ''}">${value}</span>`;
const rowStatus = (r) => (state.entity === 'bookings' ? bookingStatus(r) : state.entity === 'rooms' ? roomStatus(r, state.data) : '');
function bookingTime(b) {
  const whole = allDay(b), end = whole ? endDay(b) : dayKey(b.end);
  return `<div class="booking-time">${dateText(b.start)}${dayKey(b.start) !== end ? ' – ' + dateText(whole ? end : b.end) : ''}${!whole ? `<small>${timeText(b.start)} – ${timeText(b.end)}</small>` : ''}</div>`;
}
/* ==================== 记录筛选与排序 ==================== */
function matchesSearch(e, r, q) {
  if (!q) return true;
  if (e !== 'bookings') return [r.name, r.note, ...(e === 'rooms' ? [r.code, r.kind, r.location, r.equipment] : [r.role, r.team, r.email, r.phone])].filter(Boolean).join(' ').toLowerCase().includes(q);
  const rm = room(r.roomId), p = person(r.personId);
  return [r.name, r.note, rm?.name, rm?.code, rm?.equipment, p?.name, p?.team].filter(Boolean).join(' ').toLowerCase().includes(q);
}
function records() {
  const e = state.entity;
  let all = state.data[e].slice();
  if (e === 'people' && !admin()) {
    all = all.filter((r) => !r.disabled);
    const at = all.findIndex((r) => r.id === state.user.personId);
    if (at > 0) all.unshift(...all.splice(at, 1));
  }
  const q = state.search.trim().toLowerCase();
  const rows = all.filter((r) => {
    if (e === 'bookings' && state.filterPerson && r.personId !== state.filterPerson) return false;
    const matchFilter = state.filter === 'all' || (state.filter === 'mine' ? ownBooking(r) : e === 'people' ? (state.filter === '已停用' ? !!r.disabled : r.team === state.filter) : rowStatus(r) === state.filter);
    return matchFilter && matchesSearch(e, r, q);
  });
  if (e !== 'bookings') return { all, rows };
  if (!state.sort && state.data.bookingOrder !== 'manual') rows.sort(compareEnd);
  if (!state.sort) return { all, rows };
  const { key, direction } = state.sort;
  const value = (b) => (key === 'time' ? Date.parse(b.end) : key === 'roomId' ? room(b.roomId)?.name || '' : person(b.personId)?.name || '');
  rows.sort((a, b) => (typeof value(a) === 'number' ? value(a) - value(b) : String(value(a)).localeCompare(String(value(b)), 'zh-Hans-CN')) * (direction === 'asc' ? 1 : -1));
  return { all, rows };
}
function navigate(e, mine = false, filter = null, view = null) {
  const home = e === 'home', target = home ? 'bookings' : e;
  Object.assign(state, { home, entity: target, filterPerson: '', search: '', selected: [], sorting: false, error: '' });
  if (view) state.views[target] = view;
  state.filter = target === 'bookings' && state.views[target] === 'cards' ? 'all' : filter || (mine || (!admin() && target === 'bookings') ? 'mine' : 'all');
  history.replaceState(null, '', home ? '#home' : mine ? '#my-bookings' : '#' + e);
  render();
}
/* ==================== 你是谁？蜂窝煤选人界面 ==================== */
const identityKey = (item) => (item.kind === 'admin' ? 'admin' : 'person:' + item.id);
const selectedIdentity = () => state.identities.find((item) => identityKey(item) === state.selectedIdentityKey) || null;
function identityCell(item) {
  const key = identityKey(item), isAdmin = item.kind === 'admin', selected = state.selectedIdentityKey === key;
  return `<button type="button" class="hc-cell" role="listitem" data-action="pick-identity:${esc(key)}" data-identity-key="${esc(key)}" data-selected="${selected}" data-entering="${state.enteringIdentityKey === key}" aria-label="${esc(item.name)}${isAdmin ? '，需要密码' : ''}" aria-pressed="${selected}"><span class="hc-ring ${esc(item.color || 'slate')}${isAdmin ? ' is-admin' : ''}">${isAdmin ? icon('shield-check', 30) : item.avatar ? `<img src="${avatarSrc(item.id, item.avatar)}" alt="">` : `<span class="hc-initial">${esc((item.name || '?').slice(0, 1))}</span>`}</span><span class="hc-tip" aria-hidden="true">${esc(item.name)}</span></button>`;
}
const whoConfirmInner = (item) => `<div class="who-confirm-info"><strong>${esc(item.name)}</strong><small>${esc(item.kind === 'admin' ? '影棚管理 · 需要密码' : (item.role || item.team || '影棚成员'))}</small></div><button type="button" class="who-confirm-go" data-action="confirm-identity">${item.kind === 'admin' ? '验证「管理员」密码' : `以「${esc(item.name)}」进入`}</button>`;
function whoConfirmBar() {
  const item = selectedIdentity();
  return `<div class="who-confirm-bar" data-open="${!!item}">${item ? whoConfirmInner(item) : ''}</div>`;
}
const whoHeader = () => `<header class="who-header"><div class="who-brand"><img class="who-brand-icon" src="/icons/icon-source.svg?v=violet-glass" alt="" width="28" height="28"><span class="who-brand-name">镜间</span><span class="who-brand-sub">光影之艺</span></div><div class="who-header-actions">${appearanceControl()}</div></header>`;
function refreshWhoSelection() {
  $$('.hc-cell[data-identity-key]').forEach((el) => {
    const selected = el.dataset.identityKey === state.selectedIdentityKey;
    Object.assign(el.dataset, { selected: String(selected), entering: String(el.dataset.identityKey === state.enteringIdentityKey) });
    el.setAttribute('aria-pressed', String(selected));
  });
  const bar = $('.who-confirm-bar');
  if (!bar) return;
  const item = selectedIdentity();
  bar.dataset.open = String(!!item);
  bar.innerHTML = item ? whoConfirmInner(item) : '';
}
async function loadIdentities() {
  if (state.identitiesLoading) return;
  Object.assign(state, { identitiesLoading: true, identitiesError: '' });
  try {
    const result = await api('/api/identities');
    state.identities = Array.isArray(result.identities) ? result.identities : [];
    state.identitiesLoaded = true;
    writeIdentitiesCache(state.identities);
  } catch (error) {
    state.identitiesError = error.message || '无法加载人员，请重试';
  } finally {
    state.identitiesLoading = false;
    if (!state.user) render();
  }
}
/* 四条登录落地路径（选人、管理员验证、首次改密、刷新自动登录）统一走这里。 */
function completeSignIn(result, { goHome = true, reset = true, readAgain = true } = {}) {
  state.user = result.user;
  if (state.user.role !== 'admin' && state.user.personId) writeLastIdentity(state.user.personId);
  if (reset) Object.assign(state, { revision: 0, loading: true, enteringIdentityKey: '', selectedIdentityKey: '' });
  if (goHome) history.replaceState(null, '', '#home');
  if (!result.workspace) return enterWorkspace();
  applyWorkspace(result.workspace);
  if (readAgain) readHash();
  render();
}
async function enterIdentity(item) {
  if (!item || state.enteringIdentityKey) return;
  if (item.kind === 'admin') { state.selectedIdentityKey = ''; openAdminLoginModal(); return; }
  state.enteringIdentityKey = identityKey(item);
  refreshWhoSelection();
  try {
    await completeSignIn(await api('/api/session?bootstrap=1', 'POST', { personId: item.id }));
  } catch (error) {
    Object.assign(state, { enteringIdentityKey: '', selectedIdentityKey: '' });
    if (error.status === 404) state.identitiesLoaded = false;
    toast(error.message || '无法进入，请重试', true);
    render();
  }
}
function openAdminLoginModal() {
  if (state.user) return;
  state.selectedIdentityKey = '';
  refreshWhoSelection();
  state.modal = { kind: 'admin-login', busy: false };
  modal('管理员验证', '请输入管理员密码以进入管理视图', `<form id="admin-login-form"><div class="form-grid">${field('password', '管理员密码', '', 'password', true, '', true)}</div>${formActions('进入')}</form>`, 'editor-dialog account-dialog admin-auth-dialog');
  const form = $('#admin-login-form', dialogs);
  if (!form) return;
  form.elements.password.autocomplete = 'current-password';
  setTimeout(() => form.elements.password.focus(), 30);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    busyForm(form, async () => {
      const result = await api('/api/session?bootstrap=1', 'POST', { role: 'admin', password: form.elements.password.value });
      closeModal(true);
      await completeSignIn(result);
    });
  });
}
function login() {
  if (!state.identitiesLoaded && !state.identitiesLoading && !state.identitiesError) loadIdentities();
  const items = state.identities, counts = honeycombLayout(items.length, isMobile() ? 4 : 5);
  let offset = 0, prevParity = 0;
  const rowMeta = counts.map((count, index) => {
    const shift = index === 0 ? false : count % 2 === prevParity;
    prevParity = index === 0 ? count % 2 : (count + (shift ? 1 : 0)) % 2;
    const cells = items.slice(offset, offset + count).map(identityCell).join('');
    offset += count;
    return { shift, cells };
  });
  const stage = !state.identitiesLoaded && state.identitiesLoading ? '<div class="who-loading">正在载入人员…</div>'
    : state.identitiesError ? `<div class="who-error">${icon('circle-alert', 20)}<p>${esc(state.identitiesError)}</p><button type="button" class="secondary-button" data-action="retry-identities">重试</button></div>`
    : `<div class="honeycomb" data-has-shift="${rowMeta.some((r) => r.shift)}" role="list" aria-label="选择你的身份">${rowMeta.map((r) => `<div class="hc-row" data-shift="${r.shift}" role="presentation">${r.cells}</div>`).join('')}</div>`;
  app.innerHTML = `<main class="login-page is-who">${whoHeader()}<section class="who-stage"><h1 class="who-title">你是谁？</h1>${stage}${whoConfirmBar()}</section></main>`;
}
function initialPasswordScreen() {
  if (app.querySelector('#initial-password-form')) return;
  app.innerHTML = `<main class="login-page"><section class="login-panel"><h1>设置管理员密码</h1><p>首次使用前，请将初始密码改为至少 8 个字符的新密码。</p><form id="initial-password-form">${field('currentPassword', '初始密码', '', 'password', true, '', true)}${field('newPassword', '新密码', '', 'password', true, '至少 8 个字符', true)}${field('confirmPassword', '确认新密码', '', 'password', true, '', true)}<p class="form-error" role="alert" hidden></p><button type="submit" class="primary-button">设置密码并进入工作区</button>${button('logout', '退出登录')}</form></section></main>`;
  const form = $('form', app), buttons = $$('button', form), error = $('.form-error', form);
  form.elements.currentPassword.autocomplete = 'current-password';
  form.elements.newPassword.minLength = form.elements.confirmPassword.minLength = 8;
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    buttons.forEach((b) => (b.disabled = true));
    error.hidden = true;
    try {
      const values = Object.fromEntries(new FormData(form));
      if (values.newPassword !== values.confirmPassword) throw Error('两次输入的新密码不一致');
      await completeSignIn({ user: (await api('/api/password', 'POST', values)).user }, { goHome: false });
    } catch (e) {
      Object.assign(error, { hidden: false, textContent: e.message });
    } finally { buttons.forEach((b) => (b.disabled = false)); }
  });
}
/* ==================== 预约统计卡片 ==================== */
function bookingSummary(bookings) {
  const counts = { 待开始: 0, 使用中: 0, 已结束: 0 }, now = Date.now();
  for (const booking of bookings) counts[bookingStatus(booking, now)]++;
  return `<div class="section-summary"><span><b>${bookings.length}</b> 条预约</span><i></i><span>${counts['待开始']} 条待开始</span><span class="amber-text">${counts['使用中']} 条使用中</span><span>${counts['已结束']} 条已结束</span>${admin() ? button('new', '新建预约', 'primary-button summary-create', 'plus', !state.revision || state.saving ? 'disabled' : '') : ''}</div>`;
}
function bookingPeople(rows, bookings) {
  const visible = new Set(rows.map((booking) => booking.personId)), totals = new Map(), now = Date.now();
  for (const booking of bookings) {
    const count = totals.get(booking.personId) || { active: 0, total: 0 };
    totals.set(booking.personId, { active: count.active + (bookingStatus(booking, now) !== '已结束' ? 1 : 0), total: count.total + 1 });
  }
  return [...getIndex(state.data).peopleById.values()].filter((p) => visible.has(p.id) && (admin() || !p.disabled)).map((p) => ({ person: p, ...totals.get(p.id) })).sort((a, b) => b.total - a.total);
}
function bookingPersonCard({ person: p, active, total }, index) {
  const medal = ['🥇', '🥈', '🥉'][index], rank = index + 1, drill = !isMobile();
  return `<article class="person-card booking-person-card ${drill ? 'is-clickable' : ''} ${esc(p.color)}" ${drill ? `data-action="drill-person:${esc(p.id)}"` : ''}>${medal ? `<span class="booking-rank-medal" role="img" aria-label="第 ${rank} 名">${medal}</span>` : ''}<div class="person-accent ${esc(p.color)}"></div><div class="booking-person-head"><span class="booking-person-avatar">${avatar(p, true)}${rank === 1 ? '<span class="booking-avatar-crown" aria-hidden="true">👑</span>' : ''}</span><div><h2>${esc(p.name)}</h2><p>${esc(p.team || '未分组')}</p></div></div><div class="booking-person-stats"><div><span>正在预约</span><strong>${active}</strong><small>条</small></div><div><span>累计预约</span><strong>${total}</strong><small>条</small></div></div></article>`;
}
/* ==================== 首页：预约入口 + 排期时间轴 ==================== */
const homeView = () => `<div class="home-hero">${button('new-booking', `${icon('calendar-plus', 24)}<strong>我要预约</strong>`, 'home-cta', '', !state.revision || state.saving ? 'disabled' : '')}</div>${timelineView(state.data.bookings)}`;
const TL_PAST = 30, TL_FUTURE = 30, TL_TOTAL = TL_PAST + 1 + TL_FUTURE;
function timelineBounds() {
  const today = dayKey(Date.now());
  return { today, start: addDays(today, -TL_PAST), end: addDays(today, TL_FUTURE), total: TL_TOTAL, todayIdx: TL_PAST };
}
function getTimelineMetrics(scrollEl) {
  const lane = scrollEl?.querySelector('.tl-lane'), corner = scrollEl?.querySelector('.tl-corner');
  return { roomW: corner?.offsetWidth || (isMobile() ? 74 : 180), dayW: lane?.offsetWidth ? lane.offsetWidth / TL_TOTAL : (isMobile() ? 44 : 58) };
}
const timelineFocusScroll = (dayW) => Math.max(0, Math.round((TL_PAST - (isMobile() ? 0 : 2)) * dayW));
const dayClass = (iso, i, today) => [weekdayOf(iso) === 0 || weekdayOf(iso) === 6 ? 'is-weekend' : '', iso === today ? 'is-today' : '', i > 0 && iso.endsWith('-01') ? 'is-month-start' : ''].join(' ');
function syncTimelineViewport(scrollEl) {
  if (!scrollEl) return;
  const { roomW, dayW } = getTimelineMetrics(scrollEl), bounds = timelineBounds();
  const startIdx = Math.max(0, Math.min(TL_TOTAL - 1, Math.round(scrollEl.scrollLeft / dayW))), visibleDays = Math.max(1, Math.round(Math.max(dayW, scrollEl.clientWidth - roomW) / dayW)), endIdx = Math.max(startIdx, Math.min(TL_TOTAL - 1, startIdx + visibleDays - 1));
  $('#tl-range')?.replaceChildren(`${shortDay(addDays(bounds.start, startIdx))} – ${shortDay(addDays(bounds.start, endIdx))}`);
  const maxScroll = Math.max(0, scrollEl.scrollWidth - scrollEl.clientWidth), prevBtn = $('[data-action="tl-shift:-7"]'), nextBtn = $('[data-action="tl-shift:7"]');
  if (prevBtn) prevBtn.disabled = scrollEl.scrollLeft <= 2;
  if (nextBtn) nextBtn.disabled = scrollEl.scrollLeft >= maxScroll - 2;
}
function bindTimelineScroll(scrollEl) {
  if (!scrollEl) return;
  const { dayW } = getTimelineMetrics(scrollEl);
  const clamped = Math.max(0, Math.min(Math.max(0, scrollEl.scrollWidth - scrollEl.clientWidth), state.tlScrollLeft === null ? timelineFocusScroll(dayW) : state.tlScrollLeft));
  scrollEl.scrollLeft = state.tlScrollLeft = clamped;
  syncTimelineViewport(scrollEl);
  let raf = 0;
  scrollEl.addEventListener('scroll', () => {
    state.tlScrollLeft = scrollEl.scrollLeft;
    if (raf) return;
    raf = requestAnimationFrame(() => { raf = 0; syncTimelineViewport(scrollEl); });
  }, { passive: true });
}
function timelineView(rows) {
  const d = state.data, { today, start: tlStart, end: endIso, total: tlDays, todayIdx } = timelineBounds();
  const days = Array.from({ length: tlDays }, (_, i) => addDays(tlStart, i));
  if (!d.rooms.length) return `<div class="empty-state">${icon('door-open')}<h3>还没有摄影间</h3>${admin() ? button('nav:rooms', '前往影棚状态', 'secondary-button') : ''}</div>`;
  const lanesHtml = d.rooms.map((r) => {
    const barsHtml = rows.filter((b) => b.roomId === r.id && endDay(b) >= tlStart && dayKey(b.start) <= endIso).map((b) => {
      const p = person(b.personId), bStart = dayKey(b.start), bEnd = endDay(b), clippedLeft = bStart < tlStart, clippedRight = bEnd > endIso, cStart = clippedLeft ? tlStart : bStart, cEnd = clippedRight ? endIso : bEnd, span = diffDays(cStart, cEnd) + 1, totalDays = diffDays(bStart, bEnd) + 1, editable = canEdit(b, 'bookings') && !r.blocked;
      return `<div class="tl-bar ${esc(r.color)} ${bookingStatus(b) === '使用中' ? 'is-live' : ''} ${editable ? 'is-draggable' : ''} ${clippedLeft ? 'is-clipped-left' : ''} ${clippedRight ? 'is-clipped-right' : ''}" data-tl-booking="${esc(b.id)}" data-editable="${editable}" data-left="${((diffDays(tlStart, cStart) / tlDays) * 100).toFixed(4)}" data-width="${((span / tlDays) * 100).toFixed(4)}" title="${esc(b.name)} · ${esc(p?.name || '')} · ${shortDay(bStart)}${bStart !== bEnd ? '–' + shortDay(bEnd) : ''}"><div class="tl-bar-content">${avatar(p)}<div class="tl-bar-info"><div class="tl-bar-title">${esc(b.name)}</div><div class="tl-bar-meta">${esc(p?.name || '—')} · ${totalDays}天</div></div></div>${editable ? `<div class="tl-resize-handle" data-tl-resize="${esc(b.id)}"></div>` : ''}</div>`;
    }).join('');
    const cellsHtml = days.map((iso, i) => `<div class="tl-cell ${dayClass(iso, i, today)}" data-tl-room="${esc(r.id)}" data-tl-day="${iso}"></div>`).join('');
    return `<div class="tl-row"><div class="tl-room-cell ${esc(r.color)}"><div class="tl-room-name" title="${esc(r.name)}"><span class="tl-room-full">${esc(r.name)}</span><span class="tl-room-short">${esc(shortRoomName(r.name))}</span></div>${r.code ? `<div class="tl-room-sub"><span>${esc(r.code)}</span></div>` : ''}</div><div class="tl-lane ${r.blocked ? 'is-blocked' : ''}" data-lane-room="${esc(r.id)}" data-days="${tlDays}">${cellsHtml}${todayIdx >= 0 ? `<div class="tl-today-line" data-left="${(((todayIdx + 0.5) / tlDays) * 100).toFixed(4)}"></div>` : ''}<div class="tl-bars-layer">${barsHtml}</div></div></div>`;
  }).join('');
  const initStart = addDays(today, isMobile() ? 0 : -2), initEnd = addDays(initStart, isMobile() ? 6 : 19), headHtml = days.map((iso, i) => `<div class="tl-day-th ${dayClass(iso, i, today)}"><span>${iso === today ? '今日' : '周' + WEEKDAYS[weekdayOf(iso)]}</span><strong>${Number(iso.slice(5, 7))}/${Number(iso.slice(8))}</strong></div>`).join('');
  return `<div class="tl-panel"><div class="tl-toolbar"><div class="tl-nav">${button('tl-shift:-7', '', 'secondary-button compact', 'chevron-left', 'aria-label="上一周" title="向左滑动一周"')}${button('tl-today', '今日', 'secondary-button compact')}${button('tl-shift:7', '', 'secondary-button compact', 'chevron-right', 'aria-label="下一周" title="向右滑动一周"')}<span class="tl-range" id="tl-range">${shortDay(initStart)} – ${shortDay(initEnd)}</span></div></div><div class="tl-scroll" id="tl-scroll"><div class="tl-grid" data-days="${tlDays}"><div class="tl-row tl-header"><div class="tl-corner">摄影间</div><div class="tl-days-head" data-days="${tlDays}">${headHtml}</div></div>${lanesHtml}</div></div></div>`;
}
// CSP-safe CSSOM positioning (zero inline style attributes)
function applyTimelineStyles() {
  $$('[data-days]').forEach((el) => el.style.setProperty('--tl-days', el.dataset.days));
  $$('.tl-today-line[data-left]').forEach((el) => (el.style.left = el.dataset.left + '%'));
  $$('.tl-bar[data-left]').forEach((el) => { el.style.left = `calc(${el.dataset.left}% + 4px)`; el.style.width = `calc(${el.dataset.width}% - 8px)`; });
}
/* ==================== 记录区：表格 / 卡片 / 空状态 ==================== */
function emptyState() {
  const e = state.entity, filtered = state.filter !== 'all' || !!state.search || !!state.filterPerson;
  return `<div class="empty-state">${icon('file-text')}<h3>${filtered ? '暂无匹配记录' : '还没有' + singular[e]}</h3>${filtered ? button('clear-filters', '查看全部', 'secondary-button') : canCreate() ? button('new', '新建' + singular[e], 'secondary-button', 'plus', !state.revision ? 'disabled' : '') : ''}</div>`;
}
function recordsBody(e, rows, cards, ranked, bookingCards) {
  if (state.loading && !state.bootSnapshot) return `<div class="empty-state">${icon('refresh-cw')}<h3>正在连接</h3></div>`;
  if (!rows.length) return emptyState();
  if (!cards) return table(rows);
  if (e === 'rooms') return `<div class="room-grid">${rows.map(roomCard).join('')}</div>`;
  if (ranked) return `<div class="people-grid booking-people-grid">${bookingCards.map(bookingPersonCard).join('')}</div>`;
  return `<div class="people-grid">${rows.map(personCard).join('')}</div>`;
}
function recordsView() {
  const e = state.entity, { all, rows } = records(), view = isMobile() ? 'cards' : state.views[e], cards = view === 'cards', ranked = e === 'bookings' && cards;
  const bookingCards = ranked ? bookingPeople(rows, all) : [];
  const body = recordsBody(e, rows, cards, ranked, bookingCards);
  return { all, rows, view, cards, body, count: ranked ? bookingCards.length + ' 位' : all.length + ' 条', footer: ranked ? `共 ${bookingCards.length} 位` : `共 ${rows.length} 条` };
}
/* 搜索时只换数据区，避免整页替换导致输入框失焦与闪烁。 */
function updateRecordsArea() {
  const area = $('#data-area');
  if (!area) return render();
  const rec = recordsView(), count = $('.record-count'), foot = $('.table-footer span');
  area.innerHTML = rec.body;
  if (count) count.textContent = rec.count;
  if (foot) foot.textContent = rec.footer;
}
function render() {
  if (!state.user) return login();
  if (state.user.mustChangePassword) return initialPasswordScreen();
  const existingTlScroll = $('#tl-scroll');
  if (existingTlScroll) state.tlScrollLeft = existingTlScroll.scrollLeft;
  const activeSearch = document.activeElement?.id === 'list-search' ? document.activeElement.selectionStart : null;
  const e = state.entity, d = state.data, rec = recordsView(), me = person(state.user.personId), errorMessage = state.connectionError || state.error;
  const busy = d.rooms.filter((r) => roomInfo(r, d).active).length, available = d.rooms.filter((r) => roomStatus(r, d) === '可预约').length, blocked = d.rooms.filter((r) => r.blocked).length, teams = [...new Set(visiblePeople().map((p) => p.team).filter(Boolean))], disabledCount = d.people.filter((p) => p.disabled).length, filterPersonObj = state.filterPerson ? person(state.filterPerson) : null, disabled = !state.revision || state.saving ? 'disabled' : '';
  const metric = [['全部预约', d.bookings.length, '条', 'calendar-days', 'bookings', 'all', 'table'], ['我的预约', d.bookings.filter(ownBooking).length, '条', 'calendar-check', 'bookings', 'mine', 'table'], ['空闲摄影间', available, '间', 'door-open', 'rooms', '可预约', 'cards'], ['在忙摄影间', busy, '间', 'aperture', 'rooms', '使用中', 'cards']];
  const summary = state.home ? `<div class="stats-grid">${metric.map(([label, value, unit, i, target, filter, v]) => `<button type="button" class="stat-card" data-action="stat:${target}:${encodeURIComponent(filter)}:${v}"><div class="stat-top">${label}${icon(i, 18)}</div><div class="stat-number">${String(value).padStart(2, '0')}<span>${unit}</span></div></button>`).join('')}</div>`
    : e === 'bookings' ? bookingSummary(d.bookings)
    : `<div class="section-summary">${e === 'rooms' ? `<span><b>${d.rooms.length}</b> 个摄影空间</span><i></i><span class="green-text">${available} 间可预约</span><span class="amber-text">${busy} 间使用中</span>${blocked ? `<span>${blocked} 间不可预约</span>` : ''}` : `<span><b>${admin() ? d.people.length : visiblePeople().length}</b> 位人员</span><i></i><span>${teams.length} 个团队</span>${admin() && disabledCount ? `<span>${disabledCount} 位已停用</span>` : ''}`}${admin() ? button('new', '新建' + singular[e], 'primary-button summary-create', 'plus', disabled) : ''}</div>`;
  const menuItems = [['home', 'house'], ['bookings', 'calendar-days'], ['rooms', 'door-open'], ['people', 'users']].map(([k, i]) => {
    const active = k === 'home' ? state.home : !state.home && e === k, count = k === 'home' ? '' : k === 'people' ? visiblePeople().length : d[k].length;
    return `<li>${button('nav:' + k, `${icon(i, 18)}<span class="nav-label">${k === 'home' ? '主页' : titles[k]}</span>${count === '' ? '' : `<span class="nav-count ${active ? '' : 'is-inactive'}" aria-hidden="${!active}">${count}</span>`}`, 'nav-button', '', `data-active="${active}"`)}</li>`;
  }).join('');
  const dockItems = [['home', 'house', '主页'], ['bookings', 'calendar-days', '预约'], ['rooms', 'door-open', '影棚'], ['people', 'users', '人员']].map(([k, i, l]) => {
    const active = k === 'home' ? state.home : !state.home && e === k;
    return `<button type="button" data-action="nav:${k}" data-active="${active}"${active ? ' aria-current="page"' : ''}>${icon(i, 22)}<span>${l}</span></button>`;
  }).join('');
  const filters = rec.cards && e === 'bookings' ? ['all'] : ['all', ...(e === 'bookings' && !admin() ? ['mine'] : []), ...(e === 'people' ? [...teams, ...(admin() && disabledCount > 0 ? ['已停用'] : [])] : e === 'bookings' ? ['待开始', '使用中', '已结束'] : ['可预约', '使用中', '不可预约'])];
  const tabs = [['cards', e === 'bookings' ? 'trophy' : 'layout-grid'], ['table', 'table-2']].map(([v, ico]) => button('view:' + v, viewTitle(e, v), '', ico, `data-slot="tabs-trigger" data-state="${rec.view === v ? 'active' : 'inactive'}" role="tab" aria-selected="${rec.view === v}"`)).join('');
  const toolbarRight = state.selected.length ? `<div class="selection-actions"><span>已选 ${state.selected.length} 条</span>${button('delete-selected', e === 'bookings' ? '取消预约' : '删除', 'danger-text', e === 'bookings' ? 'ban' : 'trash-2')}${ib('unselect', 'x', '取消选择')}</div>`
    : state.sorting ? '<span class="sort-hint">拖动或方向键调序</span>'
    : !(e === 'bookings' && rec.cards) ? `<input type="search" id="list-search" class="toolbar-search" value="${esc(state.search)}" placeholder="搜索…">`
    : '';
  const panel = `<section class="records-panel ${rec.cards ? 'cards-panel' : ''} ${e === 'bookings' && rec.cards ? 'booking-stats-panel' : ''}"><div class="panel-top ${admin() && !(e === 'bookings' && rec.cards) ? 'has-mobile-actions' : ''}"><div><div role="tablist" class="view-tabs">${tabs}</div></div><div class="panel-actions">${admin() && !(e === 'bookings' && rec.cards) ? button('sorting', state.sorting ? '完成排序' : '调整顺序', 'secondary-button compact', 'arrow-up-down', `aria-pressed="${state.sorting}" ${!state.revision || state.saving || d[e].length < 2 ? 'disabled' : ''}`) : ''}${admin() && e === 'bookings' && rec.view === 'table' && d.bookingOrder === 'manual' ? button('auto', '恢复自动排序', 'secondary-button compact', '', 'title="恢复按结束时间自动排序"') : ''}<span class="record-count">${rec.count}</span>${admin() ? button('fields', '字段设置', 'secondary-button compact', 'sliders-horizontal', disabled) : ''}</div></div><div class="table-toolbar"><div class="status-filters">${filters.map((f) => button('filter:' + encodeURIComponent(f), (f === 'all' ? '全部' : f === 'mine' ? '我的预约' : esc(f)) + (f === 'all' ? `<span>${rec.all.length}</span>` : f === 'mine' ? `<span>${d.bookings.filter(ownBooking).length}</span>` : ''), state.filter === f ? 'active' : '', '', state.sorting ? 'disabled' : '')).join('')}${filterPersonObj ? button('clear-person', `${esc(filterPersonObj.name)} ${icon('x', 13)}`, 'person-chip') : ''}</div><div class="toolbar-right">${toolbarRight}</div></div><div id="data-area">${rec.body}</div><div class="table-footer"><span>${rec.footer}</span><span>${icon('clock-3', 14)}北京时间</span></div></section>`;
  const sidebar = `<aside data-slot="sidebar"><div data-slot="sidebar-container" class="studio-sidebar"><div data-slot="sidebar-inner"><div data-slot="sidebar-header"><div class="brand"><img class="brand-image" src="/icons/icon-source.svg?v=violet-glass" alt="" width="39" height="39"> <div>镜间<span>光影之艺影棚管理系统</span></div></div></div><div data-slot="sidebar-content"><ul data-slot="sidebar-menu">${menuItems}</ul></div><div data-slot="sidebar-footer"><div class="workspace-user">${currentUserAvatar(me, false)} <div class="workspace-name">${esc(state.user.name)}<small>${esc(userSubtitle(me))}</small></div>${admin() ? ib('password', 'key-round', '修改密码') : ''}${ib('logout', 'log-out', '退出登录')}</div></div></div></div></aside>`;
  const topbar = `<header class="topbar"><div><img class="mobile-brand" src="/icons/icon-source.svg?v=violet-glass" alt="" width="24" height="24"> <strong>${state.home ? '主页' : titles[e]}</strong></div><div class="topbar-controls"><button type="button" class="cmd-trigger" data-action="cmd-open" aria-label="快捷搜索" title="快捷搜索 (⌘K)">${icon('search', 14)}<span class="cmd-label">搜索</span><span class="cmd-kbd">⌘K</span></button>${appearanceControl()}<span class="save-status"></span>${mobileUserControl(me)}</div></header>`;
  const main = `<main class="main-shell">${topbar}<div class="page-content">${summary}${errorMessage ? `<div class="error-banner" role="alert">${icon('circle-alert', 18)}<span>${esc(errorMessage)}</span>${button('reload', '重新加载', '')}</div>` : ''}${state.home ? homeView() : panel}</div></main>`;
  app.innerHTML = `<div data-slot="sidebar-wrapper">${sidebar}${main}<nav class="mobile-dock" aria-label="快捷导航">${dockItems}</nav></div>`;
  updateSaveStatus();
  applyTimelineStyles();
  bindTimelineScroll($('#tl-scroll'));
  const selectAll = $('[data-select="all"]');
  if (selectAll) selectAll.indeterminate = rec.rows.some((r) => state.selected.includes(r.id)) && !rec.rows.every((r) => state.selected.includes(r.id));
  const searchInput = $('#list-search');
  if (!searchInput) return;
  searchInput.addEventListener('input', (ev) => { state.search = ev.target.value; updateRecordsArea(); });
  if (activeSearch === null) return;
  searchInput.focus();
  searchInput.setSelectionRange(activeSearch, activeSearch);
}
/* ==================== 表格与卡片 ==================== */
function cell(r, key) {
  const e = state.entity;
  if (key === 'name') {
    const content = (e === 'people' ? avatar(r) : '') + `<strong>${esc(r.name)}</strong>` + (e === 'people' && admin() && r.disabled ? '<i class="disabled-badge">已停用</i>' : '') + (self(r) ? '<i class="self-badge">本人</i>' : '');
    return canEdit(r) && !state.sorting ? button('edit:' + r.id, content, 'record-name') : `<span class="record-name is-static">${content}</span>`;
  }
  if (key.startsWith('custom-')) return `<span class="text-value">${esc(r.extra[key] || '—')}</span>`;
  if (key === 'status') return status(rowStatus(r));
  if (e === 'bookings' && key === 'roomId') return `<span class="room-tag ${esc(room(r.roomId)?.color || 'slate')}">${esc(room(r.roomId)?.name || '—')}</span>`;
  if (e === 'bookings' && key === 'personId') return personName(person(r.personId));
  if (e === 'bookings' && key === 'time') return bookingTime(r);
  if (e === 'rooms' && key === 'recent') return roomInfo(r, state.data).recent ? personName(person(roomInfo(r, state.data).recent.personId)) : '<span class="muted">尚未使用</span>';
  return `<span class="text-value ${key === 'note' ? 'note-value' : ''}">${esc(r[key] || '—')}</span>`;
}
function actions(r) {
  const e = state.entity;
  return `${canCreate() && e !== 'bookings' ? ib('copy:' + r.id, 'copy', '以' + r.name + '为模板新建', '以此为模板新建') : ''}${canEdit(r) ? ib('edit:' + r.id, 'pencil', '编辑' + r.name, '编辑记录') : ''}${admin() && e === 'people' ? ib('toggle-disable:' + r.id, r.disabled ? 'shield-check' : 'ban', (r.disabled ? '启用' : '停用') + r.name, r.disabled ? '启用账户' : '停用账户') : ''}${canDelete(r) ? ib('delete:' + r.id, e === 'bookings' ? 'ban' : 'trash-2', (e === 'bookings' ? '取消预约' : '删除') + r.name, e === 'bookings' ? '取消预约' : '删除记录') : ''}`;
}
function table(rows) {
  const e = state.entity, selection = admin() || (e === 'bookings' && state.filter === 'mine'), rowActions = admin() || e === 'people' || e === 'bookings';
  const cols = orderedColumns(e, state.data).filter(([key]) => !state.data.hidden[e].includes(key));
  const head = cols.map(([key, label]) => {
    if (!(e === 'bookings' && ['roomId', 'personId', 'time'].includes(key))) return `<th>${esc(label)}</th>`;
    const active = state.sort?.key === key;
    return `<th class="sortable-th" aria-sort="${active ? (state.sort.direction === 'asc' ? 'ascending' : 'descending') : 'none'}">${button('sort:' + key, esc(label) + icon(active ? (state.sort.direction === 'asc' ? 'arrow-up' : 'arrow-down') : 'arrow-up-down', 13), 'sort-header' + (active ? ' active' : ''), '', `${state.sorting ? 'disabled' : ''} title="按${esc(label)}排序"`)}</th>`;
  }).join('');
  const body = rows.map((r, i) => `<tr data-card-id="${esc(r.id)}"${e === 'people' && r.disabled ? ' class="is-disabled"' : ''} ${state.selected.includes(r.id) ? 'data-state="selected"' : ''}>${selection ? `<td class="selection-cell"><input type="checkbox" aria-label="选择${esc(r.name)}" data-select="${esc(r.id)}" ${state.selected.includes(r.id) ? 'checked' : ''}></td>` : ''}<td class="row-number">${state.sorting && admin() ? `<button type="button" class="row-drag" draggable="true" data-drag="${esc(r.id)}" aria-label="拖动排序${esc(r.name)}">${String(i + 1).padStart(2, '0')}</button>` : String(i + 1).padStart(2, '0')}</td>${cols.map(([key, label]) => {
    const html = cell(r, key), empty = html.replace(/<[^>]*>/g, '').trim() === '—';
    return `<td data-label="${esc(label)}" data-edit="${esc(r.id)}"${empty ? ' data-empty="true"' : ''}>${html}</td>`;
  }).join('')}${rowActions && (admin() || ownBooking(r) || self(r)) ? `<td class="record-actions-cell"><div class="row-buttons">${actions(r)}</div></td>` : ''}</tr>`).join('');
  return `<div data-slot="table-container"><table class="records-table"><thead><tr>${selection ? `<th class="selection-cell"><input type="checkbox" aria-label="全选" data-select="all" ${rows.every((r) => state.selected.includes(r.id)) ? 'checked' : ''}></th>` : ''}<th class="row-number">#</th>${head}${rowActions ? '<th class="row-actions">操作</th>' : ''}</tr></thead><tbody>${body}</tbody></table></div>`;
}
function orderControls(r) {
  if (!admin() || !state.sorting) return '';
  const rows = state.data[state.entity], at = rows.findIndex((x) => x.id === r.id);
  return `<div class="card-order" role="group" aria-label="${esc(r.name)}排序"><button type="button" class="drag-handle" draggable="true" data-drag="${esc(r.id)}" aria-label="拖动排序${esc(r.name)}">${icon('grip-vertical', 16)}<span>第 ${at + 1} 位</span></button><div>${button('move-up:' + r.id, '', 'icon-button', 'arrow-up', `aria-label="前移${esc(r.name)}" ${at === 0 || state.saving ? 'disabled' : ''}`)}${button('move-down:' + r.id, '', 'icon-button', 'arrow-down', `aria-label="后移${esc(r.name)}" ${at === rows.length - 1 || state.saving ? 'disabled' : ''}`)}</div></div>`;
}
const customDetails = (r, e) => (state.data.fields[e].length ? `<dl class="custom-details">${state.data.fields[e].map((f) => `<div><dt>${esc(f.name)}</dt><dd>${esc(r.extra[f.id] || '—')}</dd></div>`).join('')}</dl>` : '');
function roomCard(r) {
  const info = roomInfo(r, state.data), recent = person(info.recent?.personId), active = info.active, whole = active && allDay(active), end = active ? (whole ? endDay(active) : dayKey(active.end)) : '', today = dayKey(Date.now());
  return `<article class="space-card ${esc(r.color)} ${esc(r.color)}-space ${r.blocked ? 'is-blocked' : ''}" data-card-id="${esc(r.id)}"><div class="space-accent ${esc(r.color)}"></div>${orderControls(r)}<div class="space-card-head"><span class="space-code">${esc(r.code || '未编号')}</span><div>${status(roomStatus(r, state.data))}${admin() ? ib('copy:' + r.id, 'copy', '以' + r.name + '为模板新建', '以此为模板新建') + ib('edit:' + r.id, 'pencil', '编辑' + r.name) : ''}</div></div><div class="space-name"><div class="space-icon ${esc(r.color)}">${icon('aperture', 29)}</div><div><h2>${esc(r.name)}</h2><span>${esc(r.kind || '摄影空间')}</span></div></div><div class="space-details"><span>${icon('maximize', 13)}${esc(r.area ? r.area + ' ㎡' : '—')}</span><span>${icon('map-pin', 13)}${esc(r.location || '—')}</span></div>${r.equipment ? `<p class="space-equipment">${esc(r.equipment)}</p>` : ''}${r.note ? `<p class="space-note">${esc(r.note)}</p>` : ''}<div class="space-session"><div class="recent-person"><span>${active ? '正在使用' : '最近使用'}</span>${recent ? personName(recent) : '<strong>尚未使用</strong>'}</div><div class="session-time"><span>${active ? '本场结束' : '最近拍摄'}</span><strong>${active ? (whole ? (end === today ? '今天结束' : dateText(end) + '结束') : (end !== today ? dateText(end) + ' ' : '') + timeText(active.end)) : info.recent ? dateText(info.recent.start) : '—'}</strong></div></div><div class="next-booking">${icon('clock-3', 14)}<span>${info.next ? `下一场 · ${dateText(info.next.start)}${allDay(info.next) ? '' : ' ' + timeText(info.next.start)} · ${esc(person(info.next.personId)?.name)}` : '暂无后续预约'}</span></div>${customDetails(r, 'rooms')}<div class="space-footer">${button('book:' + r.id, (r.blocked ? '不可预约' : '点击预约') + icon('arrow-up-right', 15), 'text-button', '', r.blocked || state.saving ? 'disabled' : '')}${admin() ? button('block:' + r.id, `<span>${r.blocked ? '解除屏蔽' : '屏蔽'}</span>`, 'room-block-button', r.blocked ? 'shield-check' : 'ban', `aria-label="${r.blocked ? '解除屏蔽' : '屏蔽'}${esc(r.name)}"`) + ib('delete:' + r.id, 'trash-2', '删除' + r.name) : ''}</div></article>`;
}
function personCard(p) {
  const history = getIndex(state.data).bookingsByPerson.get(p.id) || [], latest = history.filter((b) => Date.parse(b.start) <= Date.now()).sort((a, b) => Date.parse(b.start) - Date.parse(a.start))[0];
  return `<article class="person-card ${esc(p.color)} ${self(p) ? 'is-self' : ''}${p.disabled ? ' is-disabled' : ''}" data-card-id="${esc(p.id)}">${orderControls(p)}<div class="person-accent ${esc(p.color)}"></div><div class="person-card-top">${avatar(p, true)}<div class="card-actions">${admin() ? ib('copy:' + p.id, 'copy', '以' + p.name + '为模板新建', '以此为模板新建') : ''}${canEdit(p) ? ib('edit:' + p.id, 'pencil', '编辑' + p.name, '编辑记录') : ''}</div></div><h2>${esc(p.name)}${admin() && p.disabled ? '<i class="disabled-badge">已停用</i>' : ''}${self(p) ? '<i class="self-badge">本人</i>' : ''}<span>${esc(p.role || '未填写')}</span></h2><p class="person-team">${esc(p.team || '未分组')}</p><div class="person-contacts"><div>${icon('mail', 15)}${p.email ? `<a href="mailto:${esc(p.email)}">${esc(p.email)}</a>` : '<span>—</span>'}</div><div>${icon('phone', 15)}${p.phone ? `<a href="tel:${esc(p.phone)}">${esc(p.phone)}</a>` : '<span>—</span>'}</div></div>${p.note ? `<p class="person-note">${esc(p.note)}</p>` : ''}${customDetails(p, 'people')}<div class="person-card-footer"><div><strong>${String(history.length).padStart(2, '0')}</strong><span>累计预约</span></div><div><span>最近使用</span><b>${latest ? dateText(latest.start) : '暂无'}</b></div>${admin() ? `<div class="person-footer-actions">${button('toggle-disable:' + p.id, `<span>${p.disabled ? '启用' : '停用'}</span>`, 'room-block-button person-disable-button', p.disabled ? 'shield-check' : 'ban', `aria-label="${p.disabled ? '启用' : '停用'}${esc(p.name)}"`)}${ib('delete:' + p.id, 'trash-2', '删除' + p.name)}</div>` : ''}</div></article>`;
}
/* ==================== 弹窗与表单控件 ==================== */
let previousFocus;
function modal(title, description, content, cls = 'editor-dialog', hideDescription = false) {
  previousFocus = document.activeElement;
  dialogs.innerHTML = `<dialog class="${cls}" aria-labelledby="dialog-title" aria-describedby="dialog-description"><div data-slot="dialog-header"><h2 data-slot="dialog-title" id="dialog-title">${esc(title)}</h2><p data-slot="dialog-description" id="dialog-description" ${hideDescription ? 'class="sr-only"' : ''}>${esc(description)}</p></div>${content}${button('close', icon('x', 16), '', '', 'data-slot="dialog-close" aria-label="关闭"')}</dialog>`;
  const el = $('dialog', dialogs);
  el.addEventListener('cancel', (event) => { event.preventDefault(); closeModal(); });
  el.addEventListener('click', (event) => {
    const r = el.getBoundingClientRect();
    if (event.target === el && (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom)) closeModal();
  });
  el.showModal();
}
function closeModal(force = false) {
  if (!force && (state.saving || state.modal?.busy)) return;
  closeSheet();
  if (state.modal?.previewURL) URL.revokeObjectURL(state.modal.previewURL);
  $('dialog', dialogs)?.close();
  dialogs.replaceChildren();
  state.modal = null;
  previousFocus?.focus();
}
function showError(error) {
  const target = $('.modal-error', dialogs);
  if (!target) return;
  Object.assign(target, { hidden: false, innerHTML: esc(error.message || error) + (error.status === 409 || String(error.message).includes('其他页面') ? button('modal-reload', '加载最新数据', '') : '') });
}
const formActions = (label, extraLeft = '') => `<div class="modal-error form-error" role="alert" hidden></div><div class="form-actions">${extraLeft}${button('close', '取消', 'secondary-button')}<button class="primary-button" type="submit">${label}</button></div>`;
function field(key, label, value = '', type = 'text', required = false, placeholder = '', wide = false) {
  return `<label class="form-field ${wide || ['name', 'equipment', 'note'].includes(key) ? 'span-two' : ''}"><span>${esc(label)}${required ? '<em>*</em>' : ''}</span>${['note', 'equipment'].includes(key) ? `<textarea name="${esc(key)}" maxlength="2000" rows="3" placeholder="${esc(placeholder)}">${esc(value)}</textarea>` : `<input name="${esc(key)}" value="${esc(value)}" type="${type}" ${required ? 'required' : ''} maxlength="${key === 'name' ? 100 : type === 'password' ? 128 : key.startsWith('custom-') ? 2000 : 200}" ${type === 'number' && key === 'area' ? 'min="0"' : ''} placeholder="${esc(placeholder)}" ${type === 'password' ? 'autocomplete="new-password"' : ''}>`}${type === 'date' ? `<button type="button" class="touch-select touch-date" data-action="date-open:${esc(key)}" data-label="${esc(label)}" aria-haspopup="dialog" aria-expanded="false"><span class="touch-select-value">${value ? dateLabel(value) : '选择日期'}</span>${icon('calendar-days', 16)}</button>` : ''}</label>`;
}
const dateLabel = (iso) => { const [y, m, d] = String(iso).slice(0, 10).split('-'); return `${Number(y)}年${Number(m)}月${Number(d)}日`; };
function picker(key, label, value, options, existingId = '') {
  const chosen = options.find((o) => o.id === value);
  return `<label class="form-field"><span>${label}<em>*</em></span><select name="${key}" class="form-select" aria-label="${label}"><option value="" disabled ${!value ? 'selected' : ''}>请选择${label}</option>${options.map((o) => `<option value="${esc(o.id)}" ${o.id === value ? 'selected' : ''} ${(o.blocked || o.disabled) && o.id !== existingId ? 'disabled' : ''}>${esc(o.name)}${o.blocked ? '（不可预约）' : o.disabled ? '（已停用）' : ''}</option>`).join('')}</select><button type="button" class="touch-select" data-action="picker:${key}" data-label="${esc(label)}" aria-haspopup="dialog" aria-expanded="false"><span class="touch-select-value${chosen ? '' : ' is-placeholder'}">${chosen ? esc(chosen.name) : '请选择' + label}</span>${icon('chevron-down', 16)}</button></label>`;
}
const toggle = (key, label, description, value) => `<label class="switch-field span-two"><input type="checkbox" role="switch" name="${key}" ${value ? 'checked' : ''}><span>${label}<small>${description}</small></span></label>`;
function colorPalette(selected) {
  const list = groups.map((g) => [g[0], g[1].slice()]);
  if (!palette.includes(selected)) list.push(['原有', [selected]]);
  return `<div class="form-field span-two"><span>标识颜色</span><input type="hidden" name="color" value="${esc(selected)}"><div class="color-palette">${list.map(([label, entries]) => `<div class="color-group" role="group" aria-label="${label}标识颜色"><span class="color-group-label">${label}</span><div class="color-choices">${entries.map((c) => button('color:' + c, `<span class="color-swatch">${c === selected ? icon('check', 16) : ''}</span>`, 'color-choice ' + c + (c === selected ? ' selected' : ''), '', `aria-label="${colors[c]}" title="${colors[c]}" aria-pressed="${c === selected}"`)).join('')}</div></div>`).join('')}</div><small class="color-caption" aria-live="polite">已选 · ${colors[selected] || '自选颜色'}</small></div>`;
}
/* ==================== 单弹窗区间日历 ==================== */
function conflictText(conflicts) {
  return `${shortDay(conflicts[0].day)} 已被 ${person(conflicts[0].booking.personId)?.name || ''}（${conflicts[0].booking.name}）占用`;
}
function renderInlineRangeCalendar() {
  const m = state.modal, host = $('#rc-box', dialogs);
  if (!m || m.entity !== 'bookings' || !host) return;
  const today = dayKey(Date.now()), vs = m.start, ve = m.end, excludeId = m.row?.id || '';
  const conflicts = m.roomId && vs && ve ? rangeConflicts(state.data.bookings, m.roomId, vs, ve, excludeId) : [], conflictSet = new Set(conflicts.map((c) => c.day)), spanDays = vs && ve ? diffDays(vs, ve) + 1 : 0;
  const firstDow = new Date(Date.UTC(m.calYear, m.calMonth, 1)).getUTCDay(), daysInMon = new Date(Date.UTC(m.calYear, m.calMonth + 1, 0)).getUTCDate(), cells = Array.from({ length: firstDow }, () => '<span></span>');
  for (let d = 1; d <= daysInMon; d++) {
    const iso = `${m.calYear}-${String(m.calMonth + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`, hit = m.roomId ? bookingOnDay(state.data.bookings, m.roomId, iso, excludeId) : null, hitPerson = hit ? person(hit.personId) : null;
    const cls = ['rc-day', iso === today ? 'is-today' : '', hit ? 'is-taken' : '', vs && ve && iso > vs && iso < ve ? 'in-range' : '', (iso === vs || iso === ve) && !hit ? 'is-edge' : '', conflictSet.has(iso) ? 'is-collision' : ''].filter(Boolean).join(' ');
    cells.push(`<button type="button" class="${cls}" data-rc-day="${iso}" ${hit ? `data-taken="${esc((hitPerson?.name || '') + ' · ' + hit.name)}"` : ''}><span>${d}</span>${hit ? `<span class="taken-tag">${esc(hitPerson?.name?.slice(0, 1) || '•')}</span>` : ''}</button>`);
  }
  const startInput = $('#record-form input[name="start"]', dialogs), endInput = $('#record-form input[name="end"]', dialogs), submitBtn = $('#record-form [type="submit"]', dialogs);
  if (startInput) startInput.value = vs || '';
  if (endInput) endInput.value = ve || '';
  if (submitBtn && !m.busy) submitBtn.disabled = conflicts.length > 0;
  const inspText = conflicts.length ? conflictText(conflicts) : m.inspectText || '';
  host.innerHTML = `<div class="rc-top"><div class="rc-summary"><span>${vs ? (vs !== ve ? `${shortDay(vs)} – ${shortDay(ve)}` : shortDay(vs)) : '选择日期'}</span>${spanDays ? `<span class="rc-days-badge">${spanDays} 天</span>` : ''}</div><div class="rc-shortcuts"><button type="button" class="rc-chip" data-rc-quick="today">今天</button><button type="button" class="rc-chip" data-rc-quick="tomorrow">明天</button><button type="button" class="rc-chip" data-rc-quick="3days">3天</button><button type="button" class="rc-chip" data-rc-quick="weekend">本周末</button></div></div><div class="rc-nav"><button type="button" class="rc-nav-btn" data-rc-mon="-1" aria-label="上月">${icon('chevron-left', 15)}</button><strong>${m.calYear}年${m.calMonth + 1}月</strong><button type="button" class="rc-nav-btn" data-rc-mon="1" aria-label="下月">${icon('chevron-right', 15)}</button></div><div class="rc-weekdays">${WEEKDAYS.map((w) => `<span>${w}</span>`).join('')}</div><div class="rc-days" id="rc-days">${cells.join('')}</div><div class="rc-inspector ${conflicts.length > 0 || m.inspectError ? 'is-error' : ''}" id="rc-inspector" ${inspText ? '' : 'hidden'}>${esc(inspText)}</div>`;
  const daysEl = $('#rc-days', host);
  daysEl.addEventListener('mouseover', (ev) => {
    const btn = ev.target.closest('[data-rc-day]');
    if (!btn || !state.modal) return;
    const iso = btn.dataset.rcDay, taken = btn.dataset.taken, insp = $('#rc-inspector', host);
    if (taken) {
      Object.assign(insp, { hidden: false, className: 'rc-inspector', textContent: `${shortDay(iso)} · ${taken}` });
      return;
    }
    if (!m.pickingEnd || m.hoverDay === iso) return;
    m.hoverDay = iso;
    const s = iso < m.start ? iso : m.start, en = iso < m.start ? m.start : iso;
    const cList = m.roomId ? rangeConflicts(state.data.bookings, m.roomId, s, en, excludeId) : [], cSet = new Set(cList.map((c) => c.day));
    $$('[data-rc-day]', daysEl).forEach((el) => {
      const dStr = el.dataset.rcDay;
      el.classList.toggle('in-range', dStr > s && dStr < en);
      el.classList.toggle('is-edge', !el.dataset.taken && (dStr === s || dStr === en));
      el.classList.toggle('is-collision', cSet.has(dStr));
    });
    const summary = $('.rc-summary', host);
    if (summary) summary.innerHTML = `<span>${s !== en ? `${shortDay(s)} – ${shortDay(en)}` : shortDay(s)}</span><span class="rc-days-badge">${diffDays(s, en) + 1} 天</span>`;
    Object.assign(insp, { hidden: !cList.length, className: 'rc-inspector' + (cList.length ? ' is-error' : '') });
    if (cList.length) insp.textContent = conflictText(cList);
  });
}
function onRoomChange(roomId) {
  const m = state.modal;
  if (!m || m.entity !== 'bookings') return;
  Object.assign(m, { roomId, pickingEnd: false, hoverDay: null, inspectText: '', inspectError: false });
  renderInlineRangeCalendar();
}
const RC_QUICK = {
  today: (t) => [t, t],
  tomorrow: (t) => [addDays(t, 1), addDays(t, 1)],
  '3days': (t) => [t, addDays(t, 2)],
  weekend: (t) => { const sat = addDays(t, weekdayOf(t) === 0 ? 6 : 6 - weekdayOf(t)); return [sat, addDays(sat, 1)]; },
};
const shiftMonth = (year, month, delta) => ({ year: year + Math.floor((month + Number(delta)) / 12), month: (((month + Number(delta)) % 12) + 12) % 12 });
function calendarClick(event) {
  const m = state.modal;
  if (m?.entity !== 'bookings') return false;
  const mon = event.target.closest('[data-rc-mon]'), quick = event.target.closest('[data-rc-quick]'), day = event.target.closest('[data-rc-day]');
  if (!mon && !quick && !day) return false;
  if (mon) {
    const next = shiftMonth(m.calYear, m.calMonth, mon.dataset.rcMon);
    Object.assign(m, { calMonth: next.month, calYear: next.year });
  } else if (quick) {
    const [start, end] = RC_QUICK[quick.dataset.rcQuick](dayKey(Date.now()));
    Object.assign(m, { start, end, pickingEnd: false, hoverDay: null, inspectText: '', inspectError: false, calYear: Number(start.slice(0, 4)), calMonth: Number(start.slice(5, 7)) - 1 });
  } else if (day.dataset.taken) {
    Object.assign(m, { inspectText: `${shortDay(day.dataset.rcDay)} · ${day.dataset.taken}`, inspectError: true });
  } else {
    const iso = day.dataset.rcDay, pickingEnd = m.pickingEnd;
    Object.assign(m, { start: pickingEnd ? (iso < m.start ? iso : m.start) : iso, end: pickingEnd ? (iso < m.start ? m.start : iso) : iso, pickingEnd: !pickingEnd, hoverDay: pickingEnd ? null : iso, inspectText: '', inspectError: false });
  }
  renderInlineRangeCalendar();
  return true;
}
/* ==================== 触屏底部选择器与日期 sheet ==================== */
let sheetState = null;
const openDialog = () => $('#dialogs dialog[open]');
function sheetDialog() {
  let el = document.getElementById('touch-sheet');
  if (!el) {
    el = Object.assign(document.createElement('dialog'), { id: 'touch-sheet', className: 'touch-sheet' });
    document.body.appendChild(el);
    el.addEventListener('close', () => { sheetState = null; });
  }
  return el;
}
function openSheet(html) {
  const el = sheetDialog();
  el.innerHTML = html;
  if (!el.open) el.showModal();
}
function closeSheet() {
  const el = document.getElementById('touch-sheet');
  if (el && el.open) el.close();
  sheetState = null;
}
const sheetHead = (label) => `<div class="touch-sheet-head"><strong>选择${esc(label)}</strong>${button('sheet-close', icon('x', 16), 'icon-button', '', 'aria-label="关闭"')}</div>`;
function openPickerSheet(key) {
  const dlg = openDialog(), select = dlg ? $(`select[name="${key}"]`, dlg) : null;
  if (!select) return;
  const trigger = $(`[data-action="picker:${key}"]`, dlg), label = (trigger && trigger.dataset.label) || '请选择';
  sheetState = { kind: 'picker', key };
  openSheet(sheetHead(label) + `<div class="touch-sheet-list" role="listbox" aria-label="${esc(label)}">${[...select.options].filter((o) => o.value).map((o) => `<button type="button" class="touch-option" role="option" aria-selected="${o.selected}" data-active="${o.selected}" data-action="picker-set:${key}:${esc(o.value)}" ${o.disabled ? 'disabled' : ''}><span class="touch-option-name">${esc(o.textContent)}</span>${o.disabled ? `<em>${key === 'personId' ? '已停用' : '不可预约'}</em>` : ''}<span class="touch-option-check">${o.selected ? icon('check', 16) : ''}</span></button>`).join('')}</div>`);
}
function openDateSheet(key) {
  const dlg = openDialog(), input = dlg ? $(`input[name="${key}"]`, dlg) : null;
  if (!input) return;
  const value = (input.value || dayKey(Date.now())).slice(0, 10), [y, m] = value.split('-').map(Number);
  sheetState = { kind: 'date', key, value, year: y, month: m - 1 };
  renderDateSheet();
}
function renderDateSheet() {
  const st = sheetState;
  if (!st || st.kind !== 'date') return;
  const dlg = openDialog(), trigger = dlg ? $(`[data-action="date-open:${st.key}"]`, dlg) : null, label = (trigger && trigger.dataset.label) || '日期';
  const first = new Date(st.year, st.month, 1).getDay(), days = new Date(st.year, st.month + 1, 0).getDate(), today = dayKey(Date.now()), cells = Array.from({ length: first }, () => '<span class="touch-cal-blank" aria-hidden="true"></span>');
  for (let d = 1; d <= days; d += 1) {
    const iso = `${st.year}-${String(st.month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    cells.push(`<button type="button" class="touch-cal-day" data-action="cal-pick:${iso}" data-active="${iso === st.value}" data-today="${iso === today}">${d}</button>`);
  }
  openSheet(sheetHead(label) + `<div class="touch-cal"><div class="touch-cal-nav">${button('cal-move:-1', icon('chevron-right', 16), 'cal-nav-button', '', 'aria-label="上个月"')}<strong>${st.year}年${st.month + 1}月</strong>${button('cal-move:1', icon('chevron-right', 16), 'cal-nav-button', '', 'aria-label="下个月"')}</div><div class="touch-cal-week">${WEEKDAYS.map((x) => `<span>${x}</span>`).join('')}</div><div class="touch-cal-grid">${cells.join('')}</div></div>`);
}
/* ==================== 记录编辑与保存 ==================== */
const RECORD_FIELDS = {
  rooms: [['code', '空间编号', 'text', '如 1 号棚'], ['kind', '摄影间类型', 'text', '如自然光棚'], ['area', '面积（㎡）', 'number'], ['location', '所在位置', 'text'], ['equipment', '设备配置'], ['note', '空间说明']],
  people: [['role', '角色', 'text'], ['team', '所属团队'], ['email', '邮箱', 'email'], ['phone', '联系电话', 'tel'], ['note', '人员备注']],
};
function editRecord(e, row = null, template = null, roomId = '', presetStart = '', presetEnd = '') {
  if (!state.revision) return;
  const d = state.data, source = row || template || {}, defaultDay = dayKey(Date.now()), initStart = row?.start ? dayKey(row.start) : (presetStart || defaultDay), initEnd = row?.end ? endDay(row) : (presetEnd || initStart);
  const values = { ...source, start: initStart, end: initEnd, roomId: source.roomId || roomId || (e === 'bookings' ? d.rooms.find((r) => !r.blocked)?.id || '' : ''), personId: source.personId || state.user.personId || '', color: source.color || palette[d[e].length % palette.length] };
  const [cy, cm] = initStart.split('-').map(Number);
  const m = (state.modal = { kind: 'record', entity: e, row, fieldSchema: JSON.stringify(d.fields[e]), template, id: row?.id || uuid(), avatarVersion: row?.avatar, avatarFile: null, avatarRemoved: false, busy: false, roomId: values.roomId, start: values.start, end: values.end, pickingEnd: false, hoverDay: null, calYear: cy, calMonth: cm - 1, inspectText: '', inspectError: false });
  let content = field('name', e === 'bookings' ? '拍摄主题' : e === 'rooms' ? '摄影间名称' : '姓名', source.name || '', 'text', true, e === 'bookings' ? '拍摄主题' : '请输入名称');
  if (e === 'people') content += `<div class="form-field span-two"><span>头像</span><div class="avatar-editor"><span class="avatar large ${esc(values.color)}" id="avatar-preview">${row?.avatar ? `<img src="${avatarSrc(row.id, row.avatar)}" alt="头像预览">` : esc(source.name?.slice(0, 1) || '—')}</span><div class="avatar-actions"><input id="avatar-file" class="sr-only" type="file" accept="image/png,image/jpeg,image/webp,image/gif">${button('pick-avatar', row?.avatar ? '更换图片' : '上传头像', 'secondary-button compact', 'image-up')}${button('clear-avatar', '移除头像', 'text-button', 'trash-2', row?.avatar ? '' : 'hidden')}<small class="avatar-hint">PNG / JPEG / WebP / GIF，最大 3MB</small></div></div><p id="avatar-error" class="form-error" role="alert" hidden></p></div>`;
  if (e === 'bookings') {
    content += picker('roomId', '摄影间', values.roomId, d.rooms.filter((r) => !r.blocked || r.id === row?.roomId), row?.roomId);
    content += !admin() ? `<label class="form-field"><span>预约人<em>*</em></span><div class="locked-value" aria-readonly="true">${esc(person(values.personId)?.name || '本人')}</div><input type="hidden" name="personId" value="${esc(values.personId)}"></label>` : picker('personId', '预约人', values.personId, d.people.filter((p) => !p.disabled || p.id === row?.personId), row?.personId);
    if (!d.rooms.some((r) => !r.blocked) && !row?.roomId) content += `<p class="form-error span-two">${d.rooms.length ? '没有可预约的摄影间' : '请先添加摄影间'}</p>`;
    if (!d.people.length) content += '<p class="form-error span-two">请先添加人员</p>';
    if (room(values.roomId)?.blocked) content += '<p class="form-notice span-two">该摄影间已屏蔽，仅可编辑备注或更换摄影间。</p>';
    content += `<div class="form-field span-two"><span>预约日期<em>*</em></span><input type="hidden" name="start" value="${esc(values.start)}"><input type="hidden" name="end" value="${esc(values.end)}"><div class="rc-box" id="rc-box"></div></div>`;
    content += field('note', '拍摄备注', source.note || '', 'text', false, '备注');
  } else {
    content += RECORD_FIELDS[e].map(([k, label, type = 'text', hint = '']) => field(k, label, source[k] || '', type, false, hint)).join('');
    if (admin()) content += e === 'rooms' ? toggle('blocked', '屏蔽摄影间', '停止新增预约，保留已有预约。', source.blocked) : toggle('disabled', '停用账户', '停用后在蜂窝煤选人页及其他成员视图中隐藏，保留历史预约记录。', !!source.disabled);
  }
  if (e !== 'bookings') content += colorPalette(values.color);
  if (d.fields[e].length) content += '<div class="form-divider span-two">自定义信息</div>';
  content += d.fields[e].map((f) => field(f.id, f.name, source.extra?.[f.id] || '', f.type)).join('');
  const extraLeft = row && e === 'bookings' && canDelete(row, 'bookings') ? button('modal-delete-booking:' + row.id, '取消预约', 'danger-button form-action-left') : '';
  modal((row ? '编辑' : template ? '以模板新建' : '新建') + singular[e], template ? '新记录独立保存。' : '', `<form id="record-form"><div class="form-grid">${content}</div>${formActions(row ? '保存' : '创建', extraLeft)}</form>`, 'editor-dialog', !template);
  if (e === 'bookings') renderInlineRangeCalendar();
  $('#record-form', dialogs).addEventListener('submit', saveRecord);
  const roomSelect = $('#record-form select[name="roomId"]', dialogs);
  if (roomSelect) roomSelect.addEventListener('change', () => onRoomChange(roomSelect.value));
  const input = $('#avatar-file', dialogs);
  if (!input) return;
  input.addEventListener('change', async () => {
    const file = input.files[0], error = $('#avatar-error', dialogs), invalid = file && !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type) ? '请上传 PNG、JPEG、WebP 或 GIF 图片' : '';
    input.value = '';
    if (!file) return;
    error.hidden = !invalid;
    if (invalid) { error.textContent = invalid; return; }
    const bad = avatarError(file.size, file.size <= 3 * 1024 * 1024 ? imageInfo(new Uint8Array(await file.arrayBuffer())) : null);
    error.hidden = !bad;
    if (bad) { error.textContent = bad; return; }
    if (m.previewURL) URL.revokeObjectURL(m.previewURL);
    Object.assign(m, { avatarFile: file, avatarRemoved: false, previewURL: URL.createObjectURL(file) });
    $('#avatar-preview', dialogs).innerHTML = `<img src="${m.previewURL}" alt="头像预览">`;
    $('[data-action="pick-avatar"]', dialogs).innerHTML = icon('image-up', 15) + '更换图片';
    $('[data-action="clear-avatar"]', dialogs).hidden = false;
  });
}
async function busyForm(form, work) {
  const buttons = $$('button', form), submit = $('[type="submit"]', form), label = submit?.innerHTML, m = state.modal;
  if (m?.busy) return;
  if (m) m.busy = true;
  buttons.forEach((b) => (b.disabled = true));
  if (submit) submit.textContent = '正在保存…';
  try {
    await work();
  } catch (error) {
    showError(error);
  } finally {
    if (m) m.busy = false;
    buttons.forEach((b) => (b.disabled = false));
    if (submit) submit.innerHTML = label;
  }
}
async function saveRecord(event) {
  event.preventDefault();
  const form = event.currentTarget;
  await busyForm(form, async () => {
    const m = state.modal, e = m.entity, v = Object.fromEntries(new FormData(form));
    if (m.fieldSchema !== JSON.stringify(state.data.fields[e])) throw Error('字段设置已更新，请先复制填写内容，再关闭并重新打开记录。');
    if (e === 'bookings') {
      if (!v.roomId || !v.personId || !v.start || !v.end) throw Error(!v.roomId ? '请先选择摄影间' : !v.personId ? '请先选择预约人' : '请选择预约日期');
      const conflicts = rangeConflicts(state.data.bookings, v.roomId, v.start.slice(0, 10), v.end.slice(0, 10), m.row?.id || '');
      if (conflicts.length) throw Error(`「${room(v.roomId)?.name || '该摄影间'}」在 ${shortDay(conflicts[0].day)} 已有预约`);
    }
    let avatarChange, result = { id: m.id, name: v.name.trim(), extra: Object.fromEntries(state.data.fields[e].map((f) => [f.id, v[f.id] || ''])) };
    if (e === 'bookings') result = { ...result, roomId: v.roomId || '', personId: v.personId || '', ...range(v.start, v.end, m.row), note: v.note || '' };
    else if (e === 'rooms') {
      for (const k of ['code', 'kind', 'area', 'location', 'equipment', 'note', 'color']) result[k] = v[k] || '';
      result.blocked = !!v.blocked;
    } else {
      for (const k of ['role', 'team', 'email', 'phone', 'note', 'color']) result[k] = v[k] || '';
      if (admin()) result.disabled = !!v.disabled;
      else if (m.row?.disabled) result.disabled = true;
      if (m.avatarFile) {
        const bytes = new Uint8Array(await m.avatarFile.arrayBuffer());
        let binary = '';
        for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
        avatarChange = { personId: m.id, base64: btoa(binary), mime: m.avatarFile.type };
      } else if (m.avatarRemoved) avatarChange = { personId: m.id, remove: true };
      result.avatar = m.avatarRemoved ? undefined : m.avatarVersion || undefined;
    }
    const rows = state.data[e];
    if (m.row) {
      const latest = rows.find((r) => r.id === m.id);
      if (avatarChange && latest && latest.avatar !== m.row.avatar) throw Error('头像已被其他人修改，请关闭并重新打开资料后核对。');
      result = mergeRecord(m.row, result, latest);
    }
    await persist({ ...state.data, [e]: m.row ? rows.map((r) => (r.id === m.id ? result : r)) : [...rows, result] }, avatarChange);
    closeModal(true);
  });
}
async function reloadModal() {
  const m = state.modal;
  if (!m || m.busy) return;
  m.busy = true;
  try {
    const loaded = await load();
    if (state.modal === m) showError(loaded ? '已加载最新数据，您的填写内容已保留。' : state.error || '加载失败，请重试。');
  } finally { m.busy = false; }
}
function passwordEditor() {
  state.modal = { kind: 'password', busy: false };
  modal('修改密码', '修改后其它设备需要重新登录。', `<form id="password-form"><div class="form-grid">${field('currentPassword', '当前密码', '', 'password', true, '', true)}${field('newPassword', '新密码', '', 'password', true, '至少 4 个字符', true)}${field('confirmPassword', '确认新密码', '', 'password', true, '', true)}</div>${formActions('保存新密码')}</form>`, 'editor-dialog account-dialog');
  const form = $('form', dialogs);
  form.elements.currentPassword.autocomplete = 'current-password';
  form.elements.newPassword.minLength = form.elements.confirmPassword.minLength = 4;
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    busyForm(form, async () => {
      const v = Object.fromEntries(new FormData(form));
      if (v.newPassword !== v.confirmPassword) throw Error('两次输入的新密码不一致');
      if (v.newPassword === v.currentPassword) throw Error('新密码不能与当前密码相同');
      await api('/api/password', 'POST', v);
      toast('密码已更新');
      closeModal(true);
    });
  });
}
/* ==================== 字段管理弹窗 ==================== */
const clearFieldDrop = (form) => $$('.field-drop-target', form).forEach((el) => el.classList.remove('field-drop-target'));
const reorderField = (id, target) => { state.modal.order = reorder(state.modal.order.map((key) => ({ id: key })), id, target).map((row) => row.id); renderFields(); };
function fieldsEditor() {
  if (!admin()) return;
  const e = state.entity;
  state.modal = { kind: 'fields', baseRevision: state.revision, fields: structuredClone(state.data.fields[e]), hidden: [...state.data.hidden[e]], order: orderedColumns(e, state.data).map(([id]) => id), busy: false };
  modal('管理表格字段', '拖动调整列顺序，删除字段会同时删除其内容。', `<form id="fields-form"><div class="fields-list"></div>${button('add-field', '添加自定义字段', 'add-field', 'plus')}${formActions('保存字段设置')}</form>`, 'fields-dialog');
  renderFields();
  const form = $('form', dialogs);
  let dragging = null;
  form.addEventListener('input', (event) => {
    const el = event.target, f = el.dataset.fieldId ? state.modal.fields.find((one) => one.id === el.dataset.fieldId) : null;
    if (f) f[el.dataset.property] = el.value;
  });
  form.addEventListener('change', (event) => {
    const el = event.target, m = state.modal;
    if (el.dataset.visible) m.hidden = el.checked ? m.hidden.filter((k) => k !== el.dataset.visible) : [...m.hidden, el.dataset.visible];
  });
  form.addEventListener('keydown', (event) => {
    const handle = event.target.closest('[data-field-drag]');
    if (!handle || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const id = handle.dataset.fieldDrag, other = state.modal.order[state.modal.order.indexOf(id) + (event.key === 'ArrowUp' ? -1 : 1)];
    if (!other) return;
    reorderField(id, other);
    $(`[data-field-drag="${CSS.escape(id)}"]`, dialogs)?.focus();
  });
  form.addEventListener('pointerdown', (event) => {
    const handle = event.target.closest('[data-field-drag]');
    if (!handle || event.button !== 0) return;
    dragging = { id: handle.dataset.fieldDrag, target: null };
    handle.setPointerCapture(event.pointerId);
  });
  form.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    const row = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-field-row]');
    clearFieldDrop(form);
    dragging.target = row && row.dataset.fieldRow !== dragging.id ? row.dataset.fieldRow : null;
    if (dragging.target) row.classList.add('field-drop-target');
  });
  const finish = (event) => {
    if (!dragging) return;
    const { id, target } = dragging;
    dragging = null;
    clearFieldDrop(form);
    if (event.type === 'pointerup' && target) reorderField(id, target);
  };
  ['pointerup', 'pointercancel'].forEach((type) => form.addEventListener(type, finish));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    busyForm(form, async () => {
      const m = state.modal, entity = state.entity;
      if (m.baseRevision !== state.revision) throw Error('工作区已更新，请关闭并重新打开字段设置。');
      const fields = m.fields.map((f) => ({ ...f, name: f.name.trim() })), ids = new Set(fields.map((f) => f.id));
      if (fields.some((f) => !f.name)) throw Error('请填写字段名称');
      await persist({ ...state.data, fields: { ...state.data.fields, [entity]: fields }, hidden: { ...state.data.hidden, [entity]: m.hidden.filter((id) => !id.startsWith('custom-') || ids.has(id)) }, columnOrder: { ...state.data.columnOrder, [entity]: m.order }, [entity]: state.data[entity].map((r) => ({ ...r, extra: Object.fromEntries(Object.entries(r.extra).filter(([k]) => ids.has(k))) })) });
      closeModal(true);
    });
  });
}
function renderFields() {
  const m = state.modal, e = state.entity, base = new Map(columns[e]), custom = new Map(m.fields.map((f) => [f.id, f]));
  $('.fields-list', dialogs).innerHTML = m.order.map((key, index) => {
    const label = base.get(key), f = custom.get(key), name = esc(label || f?.name || key);
    const handle = `<button type="button" class="field-drag" data-field-drag="${esc(key)}" aria-label="调整${name}顺序"><span class="field-position">${index + 1}</span>${icon('grip-vertical', 14)}</button>`, visible = `<input type="checkbox" data-visible="${esc(key)}" aria-label="显示${name}" ${m.hidden.includes(key) ? '' : 'checked'}>`;
    if (label) return `<div class="field-row" data-field-row="${esc(key)}">${handle}${visible}<span>${esc(label)}</span>${icon('lock-keyhole', 13)}<small>基础字段</small></div>`;
    if (!f) return '';
    return `<div class="field-row custom-field" data-field-row="${esc(key)}">${handle}${visible}<input aria-label="字段名称" data-field-id="${esc(f.id)}" data-property="name" value="${esc(f.name)}" maxlength="60"><select class="form-select" aria-label="字段类型" data-field-id="${esc(f.id)}" data-property="type">${[['text', '文本'], ['number', '数字'], ['date', '日期']].map(([value, lbl]) => `<option value="${value}" ${value === f.type ? 'selected' : ''}>${lbl}</option>`).join('')}</select>${ib('remove-field:' + f.id, 'trash-2', '删除字段' + f.name)}</div>`;
  }).join('');
  $('[data-action="add-field"]', dialogs).disabled = m.fields.length >= 30;
}
function deleteEditor(ids, entity = state.entity) {
  state.modal = { kind: 'delete', entity, baseRevision: state.revision, ids, busy: false };
  const booking = entity === 'bookings';
  modal(booking ? `取消 ${ids.length} 条预约？` : `删除 ${ids.length} 条${singular[entity]}记录？`, booking ? '将释放对应时段。' : '删除后无法恢复。', `<div class="modal-error form-error" role="alert" hidden></div><div class="form-actions">${button('close', '取消')}${button('confirm-delete', booking ? '确认取消' : '确认删除', 'danger-button')}</div>`, 'delete-dialog');
}
/* ==================== 全局搜索指令面板 (⌘K) ==================== */
function openCommandPalette() {
  if (!state.user || state.user.mustChangePassword) return;
  closeModal(true);
  state.modal = { kind: 'cmd', busy: false };
  dialogs.innerHTML = `<dialog class="cmd-dialog" aria-label="快捷搜索"><div class="cmd-input-wrap">${icon('search', 16)}<input id="cmd-input" placeholder="搜索主题、摄影间、设备、人员…" autocomplete="off"><span class="cmd-kbd">ESC</span></div><div class="cmd-list" id="cmd-list"></div></dialog>`;
  const dlg = $('dialog', dialogs), inp = $('#cmd-input', dlg), listEl = $('#cmd-list', dlg);
  const draw = (q = '') => {
    const kw = q.trim().toLowerCase(), today = dayKey(Date.now());
    const items = [{ label: '新建预约', sub: '操作', act: 'new-booking' }, { label: '排期时间轴', sub: '主页', act: 'nav:home' },
      ...state.data.rooms.map((r) => ({ label: `${r.code ? r.code + ' ' : ''}${r.name}`, sub: [r.location, r.equipment].filter(Boolean).join(' · ') || '摄影间', act: r.blocked ? 'nav:rooms' : `book-day:${r.id}:${today}` })),
      ...state.data.bookings.map((b) => ({ label: b.name, sub: `${room(b.roomId)?.name || ''} · ${person(b.personId)?.name || ''} · ${shortDay(dayKey(b.start))}`, act: `inspect-booking:${b.id}` })),
      ...visiblePeople().map((p) => ({ label: p.name, sub: [p.role, p.team, p.phone].filter(Boolean).join(' · ') || '人员', act: `drill-person:${p.id}` }))].filter((it) => !kw || `${it.label} ${it.sub}`.toLowerCase().includes(kw)).slice(0, 10);
    listEl.innerHTML = items.length ? items.map((it) => `<button type="button" class="cmd-item" data-cmd-act="${esc(it.act)}"><strong>${esc(it.label)}</strong><small>${esc(it.sub)}</small></button>`).join('') : '<div class="cmd-empty">无匹配结果</div>';
  };
  draw('');
  dlg.addEventListener('cancel', (ev) => { ev.preventDefault(); closeModal(true); });
  dlg.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-cmd-act]');
    if (ev.target === dlg) closeModal(true);
    if (!btn) return;
    closeModal(true);
    runAction(btn.dataset.cmdAct);
  });
  inp.addEventListener('input', (ev) => draw(ev.target.value));
  dlg.showModal();
  inp.focus();
}
async function move(source, target) {
  if (!admin() || state.saving || source === target) return;
  await persist({ ...state.data, [state.entity]: reorder(state.data[state.entity], source, target), ...(state.entity === 'bookings' ? { bookingOrder: 'manual' } : {}) });
}
/* ==================== 统一 Action 分发 ==================== */
const nextSort = (id) => (state.sort?.key !== id ? { key: id, direction: 'asc' } : state.sort.direction === 'asc' ? { key: id, direction: 'desc' } : null);
const ACTIONS = {
  appearance: () => toggleMenu('appearance'),
  'user-menu': () => toggleMenu('user'),
  theme: (id) => { store.set('jingjian-theme', id); applyTheme(); refreshMenus(); },
  skin: (id) => { store.set('jingjian-skin', id); applyTheme(); refreshMenus(); },
  'cmd-open': () => openCommandPalette(),
  nav: (id) => navigate(id === 'my-bookings' ? 'bookings' : id, id === 'my-bookings'),
  stat: (id, rest) => {
    const [entity, filterEnc, viewName] = rest, filter = decodeURIComponent(filterEnc || 'all');
    navigate(entity, filter === 'mine', filter, viewName || (entity === 'bookings' ? 'table' : null));
  },
  logout: async () => {
    userMenuOpen = false;
    await api('/api/session', 'DELETE');
    resetSession();
    Object.assign(state, { revision: 0, enteringIdentityKey: '' });
  },
  'pick-identity': (id) => {
    const item = state.identities.find((one) => identityKey(one) === id);
    if (!item) return;
    if (lastPointerType === 'touch' && state.selectedIdentityKey !== id) state.selectedIdentityKey = id;
    else return enterIdentity(item);
    refreshWhoSelection();
  },
  'confirm-identity': () => { if (selectedIdentity()) enterIdentity(selectedIdentity()); },
  'retry-identities': () => { state.identitiesError = ''; state.identitiesLoaded = false; loadIdentities(); },
  reload: () => load(),
  'modal-reload': () => reloadModal(),
  view: (id) => patch({ views: { ...state.views, [state.entity]: id }, sorting: false, selected: state.entity === 'bookings' ? [] : state.selected, ...(state.entity === 'bookings' && id === 'cards' ? { filter: 'all' } : {}) }),
  filter: (id) => patch({ filter: decodeURIComponent(id), selected: [] }),
  'clear-person': () => patch({ filterPerson: '' }),
  'clear-filters': () => patch({ filter: 'all', filterPerson: '', search: '' }),
  'drill-person': (id) => {
    if (isMobile()) return;
    patch({ home: false, entity: 'bookings', views: { ...state.views, bookings: 'table' }, filter: 'all', filterPerson: id, search: '' });
    history.replaceState(null, '', '#bookings');
  },
  'tl-shift': (id) => shiftTimeline(Number(id)),
  'tl-today': () => shiftTimeline(null),
  sort: (id) => patch({ sort: nextSort(id) }),
  sorting: async () => {
    if (!admin()) return;
    if (!state.sorting && state.entity === 'bookings' && state.data.bookingOrder !== 'manual') await persist({ ...state.data, bookings: [...state.data.bookings].sort(compareEnd), bookingOrder: 'manual' });
    patch({ sorting: !state.sorting, sort: null, filter: 'all' });
  },
  auto: () => persist({ ...state.data, bookingOrder: 'auto' }),
  'move-up': (id) => moveStep(id, -1),
  'move-down': (id) => moveStep(id, 1),
  new: () => { if (canCreate()) editRecord(state.entity); },
  'new-booking': () => { if (canCreate('bookings')) editRecord('bookings'); },
  edit: (id) => {
    const r = rowOf(state.entity, id);
    if (r && canEdit(r)) editRecord(state.entity, r);
  },
  'edit-booking': (id) => { const b = rowOf('bookings', id); if (b && canEdit(b, 'bookings')) editRecord('bookings', b); },
  'inspect-booking': (id) => {
    const b = rowOf('bookings', id);
    if (!b) return;
    return canEdit(b, 'bookings') ? editRecord('bookings', b) : toast(`${b.name} · ${person(b.personId)?.name || ''} · ${shortDay(dayKey(b.start))}–${shortDay(endDay(b))}`);
  },
  'modal-delete-booking': (id) => {
    const b = rowOf('bookings', id);
    if (!b || !canDelete(b, 'bookings')) return;
    closeModal(true);
    deleteEditor([b.id], 'bookings');
  },
  copy: (id) => {
    const r = rowOf(state.entity, id);
    if (admin() && r && state.entity !== 'bookings') editRecord(state.entity, null, { ...r, id: '', name: r.name.slice(0, 95) + ' · 副本', extra: { ...r.extra } });
  },
  book: (id) => { if (!room(id)?.blocked) editRecord('bookings', null, null, id); },
  'book-day': (id, rest) => { if (!room(rest[0])?.blocked && canCreate('bookings')) editRecord('bookings', null, null, rest[0], rest[1], rest[1]); },
  block: (id) => { if (admin()) return persist({ ...state.data, rooms: state.data.rooms.map((rm) => (rm.id === id ? { ...rm, blocked: !rm.blocked } : rm)) }, undefined, { undo: true, message: room(id)?.blocked ? '已解除屏蔽' : '已屏蔽摄影间' }); },
  'toggle-disable': (id) => {
    const target = person(id);
    return admin() && target && persist({ ...state.data, people: state.data.people.map((p) => (p.id === id ? { ...p, disabled: !p.disabled } : p)) }, undefined, { undo: true, message: target.disabled ? '已启用账户' : '已停用账户' });
  },
  delete: (id) => { if (canDelete(rowOf(state.entity, id))) deleteEditor([id], state.entity); },
  'delete-selected': () => {
    const e = state.entity, ids = state.selected.filter((x) => canDelete(rowOf(e, x)));
    if (ids.length) deleteEditor(ids, e);
  },
  unselect: () => patch({ selected: [] }),
  'confirm-delete': async (id, rest, triggerEl) => {
    const m = state.modal, targetEntity = m.entity || state.entity;
    if (m.baseRevision !== state.revision) throw Error('工作区已更新，请关闭窗口后重试。');
    if (triggerEl) triggerEl.disabled = true;
    m.busy = true;
    try {
      await persist({ ...state.data, [targetEntity]: state.data[targetEntity].filter((row) => !m.ids.includes(row.id)) }, undefined, { undo: true, message: targetEntity === 'bookings' ? '已取消预约' : '已删除记录' });
      state.selected = [];
      closeModal(true);
      render();
    } finally {
      m.busy = false;
      if (triggerEl) triggerEl.disabled = false;
    }
  },
  undo: () => {
    const snap = state.undoSnapshot;
    if (!snap || state.saving) return;
    state.undoSnapshot = null;
    return persist(snap, undefined, { message: '已撤销' });
  },
  password: () => { userMenuOpen = false; refreshMenus(); passwordEditor(); },
  fields: () => { if (admin()) fieldsEditor(); },
  'sheet-close': () => closeSheet(),
  picker: (id) => openPickerSheet(id),
  'picker-set': (id) => {
    const sep = id.indexOf(':'), key = id.slice(0, sep), val = id.slice(sep + 1), dlg = openDialog(), select = dlg ? $('form', dlg)?.elements[key] : null;
    if (select) select.value = val;
    const valueEl = dlg ? $(`[data-action="picker:${key}"]`, dlg)?.querySelector('.touch-select-value') : null;
    if (valueEl) Object.assign(valueEl, { textContent: select && select.selectedOptions[0] ? select.selectedOptions[0].textContent : val });
    valueEl?.classList.remove('is-placeholder');
    closeSheet();
    if (key === 'roomId' && state.modal?.entity === 'bookings') onRoomChange(val);
  },
  'date-open': (id) => openDateSheet(id),
  'cal-move': (id) => {
    if (!sheetState || sheetState.kind !== 'date') return;
    const next = shiftMonth(sheetState.year, sheetState.month, id);
    Object.assign(sheetState, { month: next.month, year: next.year });
    renderDateSheet();
  },
  'cal-pick': (id) => {
    if (!sheetState || sheetState.kind !== 'date') return;
    const dlg = openDialog(), input = dlg ? $(`input[name="${sheetState.key}"]`, dlg) : null, valueEl = dlg ? $(`[data-action="date-open:${sheetState.key}"]`, dlg)?.querySelector('.touch-select-value') : null;
    if (input) {
      input.value = id;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    if (valueEl) valueEl.textContent = dateLabel(id);
    closeSheet();
  },
  close: () => closeModal(),
  color: (id) => {
    $('[name=color]', dialogs).value = id;
    $$('.color-choice', dialogs).forEach((el) => {
      const active = el.dataset.action === 'color:' + id;
      el.classList.toggle('selected', active);
      el.setAttribute('aria-pressed', String(active));
      $('.color-swatch', el).innerHTML = active ? icon('check', 16) : '';
    });
    $('.color-caption', dialogs).textContent = '已选 · ' + colors[id];
    if ($('#avatar-preview', dialogs)) $('#avatar-preview', dialogs).className = 'avatar large ' + id;
  },
  'pick-avatar': () => $('#avatar-file', dialogs).click(),
  'clear-avatar': (id, rest, triggerEl) => {
    const m = state.modal;
    if (m.previewURL) URL.revokeObjectURL(m.previewURL);
    Object.assign(m, { avatarFile: null, avatarRemoved: true, previewURL: null });
    $('#avatar-preview', dialogs).textContent = $('[name=name]', dialogs).value.trim().slice(0, 1) || '—';
    if (triggerEl) triggerEl.hidden = true;
    $('[data-action="pick-avatar"]', dialogs).innerHTML = icon('image-up', 15) + '上传头像';
  },
  'add-field': () => {
    const f = { id: 'custom-' + uuid(), name: '新字段', type: 'text' };
    state.modal.fields.push(f);
    state.modal.order.push(f.id);
    renderFields();
  },
  'remove-field': (id) => {
    Object.assign(state.modal, { fields: state.modal.fields.filter((f) => f.id !== id), order: state.modal.order.filter((key) => key !== id), hidden: state.modal.hidden.filter((key) => key !== id) });
    renderFields();
  },
};
function reportError(error) {
  if (state.modal) return showError(error);
  state.error = error.message;
  render();
}
async function runAction(rawAction, triggerEl = null) {
  const [name, ...rest] = rawAction.split(':'), id = rest.join(':'), handler = ACTIONS[name];
  if (!handler) return;
  try {
    await handler(id, rest, triggerEl);
  } catch (error) {
    reportError(error);
  }
}
function shiftTimeline(deltaDays) {
  const scrollEl = $('#tl-scroll');
  if (!scrollEl) return;
  const { dayW } = getTimelineMetrics(scrollEl), maxScroll = Math.max(0, scrollEl.scrollWidth - scrollEl.clientWidth);
  const target = Math.max(0, Math.min(maxScroll, deltaDays === null ? timelineFocusScroll(dayW) : Math.round(scrollEl.scrollLeft + deltaDays * dayW)));
  state.tlScrollLeft = target;
  scrollEl.scrollTo({ left: target, behavior: 'smooth' });
}
async function moveStep(id, step) {
  const rows = state.data[state.entity], to = rows[rows.findIndex((x) => x.id === id) + step];
  if (to) await move(id, to.id);
}
/* ==================== 全局事件绑定 ==================== */
document.addEventListener('click', (event) => {
  if (calendarClick(event)) return;
  const target = event.target.closest('[data-action]');
  if (target && !target.disabled) {
    runAction(target.dataset.action, target);
    return;
  }
  const card = event.target.closest('.space-card');
  if (card && !state.sorting && !event.target.closest('[data-action],button,a,input,select,textarea,[data-drag]')) {
    const book = $('.space-footer [data-action^="book:"]', card);
    if (book && !book.disabled) book.click();
    return;
  }
  // Touch tap on timeline bar or empty cell (keeps native horizontal swipe scrolling intact)
  if (lastPointerType === 'touch' && !state.saving && state.revision && onTimeline()) {
    const barEl = event.target.closest('.tl-bar[data-tl-booking]');
    if (barEl) return runAction('inspect-booking:' + barEl.dataset.tlBooking);
    const cell = event.target.closest('.tl-cell[data-tl-room]');
    if (cell && canCreate('bookings')) {
      const r = room(cell.dataset.tlRoom);
      if (r && !r.blocked) editRecord('bookings', null, null, r.id, cell.dataset.tlDay, cell.dataset.tlDay);
      return;
    }
  }
  if (appearanceOpen && !event.target.closest('.appearance-control')) { appearanceOpen = false; refreshMenus(); }
  if (userMenuOpen && !event.target.closest('.mobile-user-control')) { userMenuOpen = false; refreshMenus(); }
  if (!state.user && state.selectedIdentityKey && !event.target.closest('.hc-cell') && !event.target.closest('.who-confirm-bar') && !event.target.closest('.appearance-control')) {
    state.selectedIdentityKey = '';
    refreshWhoSelection();
  }
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && (appearanceOpen || userMenuOpen)) {
    appearanceOpen = userMenuOpen = false;
    refreshMenus();
  }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    openCommandPalette();
  }
});
app.addEventListener('change', (event) => {
  const el = event.target, id = el.dataset.select;
  if (!id) return;
  state.selected = id === 'all' ? (el.checked ? records().rows.map((r) => r.id) : []) : el.checked ? [...state.selected, id] : state.selected.filter((x) => x !== id);
  render();
});
app.addEventListener('dblclick', (event) => {
  const id = event.target.closest('[data-edit]')?.dataset.edit, r = id ? rowOf(state.entity, id) : null;
  if (r && !state.sorting && canEdit(r)) editRecord(state.entity, r);
});
/* ==================== 时间轴拖拽直约 / 改期 / 拉伸延展 ==================== */
let tlDrag = null, lastPointerType = 'mouse';
document.addEventListener('pointerdown', (event) => { lastPointerType = event.pointerType || 'mouse'; }, { passive: true });
const onTimeline = () => state.home;
function showDragPill(x, y, text, isError = false) {
  if (!dragPill) return;
  Object.assign(dragPill, { hidden: false, className: 'drag-pill' + (isError ? ' is-error' : ''), textContent: text });
  dragPill.style.left = x + 'px';
  dragPill.style.top = y + 'px';
}
const hideDragPill = () => { if (dragPill) dragPill.hidden = true; };
const clearTlCells = () => $$('.tl-cell.drag-select, .tl-cell.drag-conflict').forEach((el) => el.classList.remove('drag-select', 'drag-conflict'));
const pillText = (conflicts, text) => (conflicts.length ? `${shortDay(conflicts[0].day)} 已有冲突` : text);
function updateTlCreateHighlight(cx, cy) {
  clearTlCells();
  if (!tlDrag || tlDrag.mode !== 'create') return;
  const s = tlDrag.anchorDay <= tlDrag.currentDay ? tlDrag.anchorDay : tlDrag.currentDay, en = tlDrag.anchorDay <= tlDrag.currentDay ? tlDrag.currentDay : tlDrag.anchorDay;
  const conflicts = rangeConflicts(state.data.bookings, tlDrag.roomId, s, en), lane = $(`.tl-lane[data-lane-room="${CSS.escape(tlDrag.roomId)}"]`);
  if (lane) $$('.tl-cell', lane).forEach((c) => { if (c.dataset.tlDay >= s && c.dataset.tlDay <= en) c.classList.add(conflicts.length ? 'drag-conflict' : 'drag-select'); });
  showDragPill(cx, cy, pillText(conflicts, `${shortDay(s)}${s !== en ? ' – ' + shortDay(en) : ''} · ${diffDays(s, en) + 1}天`), conflicts.length > 0);
}
app.addEventListener('pointerdown', (event) => {
  lastPointerType = event.pointerType || 'mouse';
  if (event.pointerType === 'touch' || event.button !== 0 || !onTimeline() || state.saving || !state.revision) return;
  const resizeEl = event.target.closest('[data-tl-resize]'), barEl = event.target.closest('.tl-bar[data-tl-booking]'), cell = event.target.closest('.tl-cell[data-tl-room]');
  if (resizeEl) {
    const b = rowOf('bookings', resizeEl.dataset.tlResize);
    if (!b || !canEdit(b, 'bookings') || room(b.roomId)?.blocked) return;
    event.preventDefault();
    tlDrag = { mode: 'resize', booking: b, lane: resizeEl.closest('.tl-lane'), origStart: dayKey(b.start), origEnd: endDay(b), targetEnd: endDay(b), startX: event.clientX, moved: false };
  } else if (barEl) {
    const b = rowOf('bookings', barEl.dataset.tlBooking);
    if (!b) return;
    tlDrag = { mode: 'move', booking: b, barEl, lane: barEl.closest('.tl-lane'), editable: barEl.dataset.editable === 'true', origStart: dayKey(b.start), origEnd: endDay(b), startX: event.clientX, deltaDays: 0, moved: false };
  } else if (cell && canCreate('bookings')) {
    const r = room(cell.dataset.tlRoom);
    if (!r || r.blocked) return;
    event.preventDefault();
    tlDrag = { mode: 'create', roomId: r.id, anchorDay: cell.dataset.tlDay, currentDay: cell.dataset.tlDay };
    updateTlCreateHighlight(event.clientX, event.clientY);
  }
});
document.addEventListener('pointermove', (event) => {
  if (!tlDrag) return;
  if (tlDrag.mode === 'create') {
    const el = document.elementFromPoint(event.clientX, event.clientY)?.closest('.tl-cell[data-tl-room]');
    if (el && el.dataset.tlRoom === tlDrag.roomId) tlDrag.currentDay = el.dataset.tlDay;
    updateTlCreateHighlight(event.clientX, event.clientY);
    return;
  }
  if (tlDrag.mode === 'move' && !tlDrag.editable) return;
  const dx = event.clientX - tlDrag.startX;
  if (!tlDrag.moved && Math.abs(dx) < (tlDrag.mode === 'move' ? 8 : 6)) return;
  tlDrag.moved = true;
  const dayW = tlDrag.lane.getBoundingClientRect().width / TL_TOTAL, b = tlDrag.booking;
  if (tlDrag.mode === 'move') {
    const shift = Math.round(dx / dayW), ns = addDays(tlDrag.origStart, shift), ne = addDays(tlDrag.origEnd, shift);
    const conflicts = rangeConflicts(state.data.bookings, b.roomId, ns, ne, b.id);
    tlDrag.deltaDays = shift;
    tlDrag.barEl.classList.add('is-dragging');
    tlDrag.barEl.style.transform = `translateX(${shift * dayW}px)`;
    showDragPill(event.clientX, event.clientY, pillText(conflicts, `${shortDay(ns)}${ns !== ne ? ' – ' + shortDay(ne) : ''}`), conflicts.length > 0);
    return;
  }
  let nextEnd = addDays(tlDrag.origEnd, Math.round(dx / dayW));
  if (nextEnd < tlDrag.origStart) nextEnd = tlDrag.origStart;
  tlDrag.targetEnd = nextEnd;
  const conflicts = rangeConflicts(state.data.bookings, b.roomId, tlDrag.origStart, nextEnd, b.id);
  showDragPill(event.clientX, event.clientY, pillText(conflicts, `${shortDay(tlDrag.origStart)} – ${shortDay(nextEnd)} · ${diffDays(tlDrag.origStart, nextEnd) + 1}天`), conflicts.length > 0);
});
async function persistTimelineChange(booking, start, end, message) {
  try {
    await persist({ ...state.data, bookings: state.data.bookings.map((b) => (b.id === booking.id ? { ...booking, ...range(start, end, booking) } : b)) }, undefined, { undo: true, message });
  } catch (error) {
    reportError(error);
  }
}
document.addEventListener('pointerup', async () => {
  if (!tlDrag) return;
  const op = tlDrag, b = op.booking;
  tlDrag = null;
  hideDragPill();
  clearTlCells();
  if (op.mode === 'create') {
    const s = op.anchorDay <= op.currentDay ? op.anchorDay : op.currentDay, en = op.anchorDay <= op.currentDay ? op.currentDay : op.anchorDay;
    if (!rangeConflicts(state.data.bookings, op.roomId, s, en).length) editRecord('bookings', null, null, op.roomId, s, en);
  } else if (op.mode === 'move') {
    op.barEl.classList.remove('is-dragging');
    op.barEl.style.transform = '';
    if (!op.moved) {
      if (canEdit(b, 'bookings')) editRecord('bookings', b);
      else toast(`${b.name} · ${person(b.personId)?.name || ''} · ${shortDay(op.origStart)}–${shortDay(op.origEnd)}`);
    } else if (op.deltaDays !== 0) {
      const ns = addDays(op.origStart, op.deltaDays), ne = addDays(op.origEnd, op.deltaDays);
      if (!rangeConflicts(state.data.bookings, b.roomId, ns, ne, b.id).length) await persistTimelineChange(b, ns, ne, `已改期至 ${shortDay(ns)}${ns !== ne ? ' – ' + shortDay(ne) : ''}`);
    }
  } else if (op.moved && op.targetEnd !== op.origEnd && !rangeConflicts(state.data.bookings, b.roomId, op.origStart, op.targetEnd, b.id).length) {
    await persistTimelineChange(b, op.origStart, op.targetEnd, `已调整结束日至 ${shortDay(op.targetEnd)}`);
  }
});
/* ==================== 表格/卡片原有拖拽排序 ==================== */
let dragId = null;
const clearDrop = () => $$('.drop-before,.drop-after,.drop-target', app).forEach((el) => el.classList.remove('drop-before', 'drop-after', 'drop-target'));
const guardedMove = async (source, target) => {
  try {
    await move(source, target);
  } catch (error) {
    reportError(error);
  }
};
app.addEventListener('dragstart', (event) => {
  const el = event.target.closest('[data-drag]');
  if (!el || !state.sorting || state.saving) { event.preventDefault(); return; }
  dragId = el.dataset.drag;
  el.closest('[data-card-id]').classList.add('is-dragging');
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', dragId);
});
app.addEventListener('dragover', (event) => {
  const el = event.target.closest('[data-card-id]');
  if (!el || !dragId || !state.sorting || state.saving) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
  clearDrop();
  const target = el.dataset.cardId, rows = state.data[state.entity];
  if (target !== dragId) el.classList.add('drop-target', rows.findIndex((r) => r.id === dragId) < rows.findIndex((r) => r.id === target) ? 'drop-after' : 'drop-before');
});
app.addEventListener('dragleave', (event) => {
  const el = event.target.closest('[data-card-id]');
  if (el && !el.contains(event.relatedTarget)) el.classList.remove('drop-before', 'drop-after', 'drop-target');
});
app.addEventListener('drop', (event) => {
  const el = event.target.closest('[data-card-id]');
  if (!el || !dragId) return;
  event.preventDefault();
  const source = dragId;
  dragId = null;
  clearDrop();
  guardedMove(source, el.dataset.cardId);
});
app.addEventListener('dragend', () => {
  dragId = null;
  clearDrop();
  $$('.is-dragging', app).forEach((el) => el.classList.remove('is-dragging'));
});
app.addEventListener('keydown', async (event) => {
  const el = event.target.closest('[data-drag]'), step = ['ArrowUp', 'ArrowLeft'].includes(event.key) ? -1 : ['ArrowDown', 'ArrowRight'].includes(event.key) ? 1 : 0;
  if (!el || !step) return;
  event.preventDefault();
  const rows = state.data[state.entity], id = el.dataset.drag, target = rows[rows.findIndex((r) => r.id === id) + step];
  if (!target) return;
  await guardedMove(id, target.id);
  $(`[data-drag="${CSS.escape(id)}"]`, app)?.focus();
});
/* ==================== 路由与智能同步 ==================== */
function readHash() {
  const h = location.hash.slice(1), home = !h || h === 'home', entity = home || h === 'my-bookings' ? 'bookings' : titles[h] && h !== 'home' ? h : 'bookings';
  Object.assign(state, { home, entity, selected: [], sorting: false, filterPerson: '' });
  state.filter = entity === 'bookings' && state.views.bookings === 'cards' ? 'all' : h === 'my-bookings' || (!admin() && entity === 'bookings') ? 'mine' : 'all';
}
window.addEventListener('hashchange', () => {
  if (!state.user) return;
  readHash();
  render();
});
const canAutoRefresh = () => !document.hidden && state.user && !state.user.mustChangePassword && !state.modal && !state.sorting && !state.saving && !tlDrag;
/* 定时重画只为跟随时间推移（今日、预约与影棚状态）；状态没变就不重画。 */
function statusSignature() {
  const now = Date.now();
  return [dayKey(now), state.data.bookings.map((b) => b.id + bookingStatus(b, now)).join(), state.data.rooms.map((r) => r.id + roomStatus(r, state.data, now)).join()].join('|');
}
let lastSignature = '';
setInterval(() => {
  if (!canAutoRefresh()) return;
  const signature = statusSignature();
  if (signature === lastSignature) return;
  lastSignature = signature;
  render();
}, 15000);
setInterval(() => { if (canAutoRefresh()) load(true); }, 30000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && canAutoRefresh()) load(true); });
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { applyTheme(); if (state.user) render(); });
matchMedia('(max-width: 767px)').addEventListener('change', () => { state.tlScrollLeft = null; render(); });
window.addEventListener('resize', () => { const scrollEl = $('#tl-scroll'); if (scrollEl) syncTimelineViewport(scrollEl); });
applyTheme();
async function enterWorkspace() {
  state.loading = true;
  readHash();
  render();
  await load();
}
async function start() {
  applyAuthEpochOnce();
  const rootCls = document.documentElement.classList;
  if (rootCls.add) {
    rootCls.add('app-enter');
    setTimeout(() => rootCls.remove('app-enter'), 900);
  }
  // 先看本地快照：命中就 0ms 画出界面，再静默请求真实数据覆盖。
  const cached = readBootCache();
  let hydrated = '';
  if (cached?.kind === 'workspace' && !cached.user?.mustChangePassword) {
    Object.assign(state, { user: cached.user, data: cached.data, revision: 0, loading: true, bootSnapshot: true });
    readHash();
    hydrated = 'workspace';
  } else if (cached?.kind === 'identities' && cached.identities.length > 0) {
    Object.assign(state, { identities: cached.identities, identitiesLoaded: true });
    hydrated = 'identities';
  }
  if (hydrated) render();
  try {
    const boot = await api('/api/session?bootstrap=1');
    if (hydrated) rootCls.remove('app-enter');
    if (boot.user) {
      if (boot.user.mustChangePassword) state.bootSnapshot = false;
      return completeSignIn(boot, { goHome: false, reset: false, readAgain: hydrated !== 'workspace' });
    }
    const bootIdentities = Array.isArray(boot.identities) ? boot.identities : null, saved = readLastIdentity();
    if (saved) {
      try {
        await completeSignIn(await api('/api/session?bootstrap=1', 'POST', { personId: saved.personId }), { goHome: false });
        return;
      } catch (error) {
        clearLastIdentity();
      }
    }
    // 最终未登录：清掉可能来自旧快照的身份，回到「你是谁？」
    Object.assign(state, { user: null, revision: 0, loading: false, bootSnapshot: false });
    const same = !!bootIdentities && hydrated === 'identities' && JSON.stringify(bootIdentities) === JSON.stringify(state.identities);
    if (bootIdentities) {
      Object.assign(state, { identities: bootIdentities, identitiesLoaded: true });
      writeIdentitiesCache(state.identities);
    }
    if (!same) render();
  } catch (error) {
    if (hydrated === 'workspace') {
      Object.assign(state, { loading: false, bootSnapshot: false, connectionError: error.message || '无法连接工作区，当前显示为本地快照。' });
      render();
      return;
    }
    if (hydrated === 'identities') return toast(error.message || '无法连接服务器，请检查网络', true);
    app.innerHTML = `<main class="login-page is-who">${whoHeader()}<section class="who-stage"><h1 class="who-title">你是谁？</h1><div class="who-error">${icon('circle-alert', 20)}<p>${esc(error.message)}</p><button type="button" class="secondary-button" id="reconnect">重新连接</button></div></section></main>`;
    $('#reconnect', app)?.addEventListener('click', start);
  }
}
start();
if (document.modelContext?.registerTool) {
  document.modelContext.registerTool({
    name: 'get_studio_availability', title: '查看摄影间实时状态', description: '读取摄影间、当前预约、最近使用人和下一场预约，不修改记录。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true, untrustedContentHint: true },
    execute: (input) => {
      if (!input || typeof input !== 'object' || Object.keys(input).length) throw Error('此工具不接受参数');
      if (!state.user) throw Error('请先登录');
      return state.data.rooms.map((r) => {
        const info = roomInfo(r, state.data);
        return { id: r.id, name: r.name, status: roomStatus(r, state.data), recentUser: person(info.recent?.personId)?.name || null, nextBooking: info.next ? { name: info.next.name, start: info.next.start, end: info.next.end } : null };
      });
    },
  });
}
