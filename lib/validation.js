'use strict';
const { isDeepStrictEqual: deepEqual } = require('node:util');
const COLORS = 'violet blue orange green rose slate crimson amber lime emerald teal cyan sky indigo plum fuchsia coral sand'.split(' ');
const ENTITIES = ['rooms', 'people', 'bookings'];
const BASE_COLUMNS = {
  bookings: ['name', 'roomId', 'personId', 'time', 'status', 'note'], rooms: ['name', 'code', 'status', 'recent', 'kind', 'area', 'location', 'equipment', 'note'],
  people: ['name', 'role', 'team', 'email', 'phone', 'note'],
};
const ENTITY_FIELDS = {
  rooms: ['code', 'kind', 'area', 'location', 'equipment', 'note', 'color'], people: ['role', 'team', 'email', 'phone', 'note', 'color'],
  bookings: ['roomId', 'personId', 'start', 'end', 'note'],
};
const FIELD_LIMITS = { note: 2000, equipment: 2000, area: 20 };
const ROW_LIMITS = { rooms: 500, people: 2000, bookings: 5000 };
const ROW_OPTIONAL = {
  bookings: [], rooms: [['blocked', (value) => typeof value === 'boolean']], people: [['avatar', (value) => Number.isInteger(value) && value >= 0], ['disabled', (value) => typeof value === 'boolean']],
};
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_AVATAR = 3 * 1024 * 1024;
class Invalid extends Error {
  constructor(message = '数据格式错误') { super(message); this.name = 'Invalid'; }
}
function must(condition, message = '数据格式错误') { if (!condition) throw new Invalid(message); }
function length(value) { return /[\uD800-\uDFFF]/.test(value) ? [...value].length : value.length; }
function string(value, maximum = 200, minimum = 0) {
  const size = typeof value === 'string' ? length(value) : -1;
  must(size >= minimum && size <= maximum);
  return value;
}
const plainObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31], MONTH_OFFSETS = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
const isLeapYear = (year) => year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
const daysInMonth = (year, month) => (month === 2 && isLeapYear(year < 100 ? year + 1900 : year) ? 29 : MONTH_DAYS[month - 1]);
function invalidFormat() { throw new Invalid('数据格式错误'); }
function digitsAt(value, index, count) {
  let total = 0;
  for (let end = index + count; index < end; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 48 || code > 57) invalidFormat();
    total = total * 10 + code - 48;
  }
  return total;
}
function timestamp(value) {
  if (typeof value !== 'string' || value.length < 20 || value.charCodeAt(4) !== 45 || value.charCodeAt(7) !== 45 || value.charCodeAt(10) !== 84 || value.charCodeAt(13) !== 58 || value.charCodeAt(16) !== 58) invalidFormat();
  const size = value.length, year = digitsAt(value, 0, 4), month = digitsAt(value, 5, 2), day = digitsAt(value, 8, 2), hour = digitsAt(value, 11, 2), minute = digitsAt(value, 14, 2), second = digitsAt(value, 17, 2);
  const edge = value.charCodeAt(19);
  if ((edge !== 90 || size !== 20) && (edge !== 46 || size < 22 || value.charCodeAt(size - 1) !== 90)) invalidFormat();
  let fraction = 0;
  if (edge === 46) {
    for (let i = 20; i < size - 1; i += 1) if (value.charCodeAt(i) < 48 || value.charCodeAt(i) > 57) invalidFormat();
    for (let i = 20; i < Math.min(23, size - 1); i += 1) fraction = fraction * 10 + value.charCodeAt(i) - 48;
    fraction *= 10 ** Math.max(0, 3 - (size - 21));
  }
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month) || hour > 23 || minute > 59 || second > 59) throw new Invalid('日期格式错误');
  const before = (year < 100 ? year + 1900 : year) - 1;
  return (before * 365 + Math.floor(before / 4) - Math.floor(before / 100) + Math.floor(before / 400) + MONTH_OFFSETS[month - 1] + day - 1 + (month > 2 && isLeapYear(before + 1) ? 1 : 0) - 719162) * 86400000 + hour * 3600000 + minute * 60000 + second * 1000 + fraction;
}
function number(value) {
  const text = String(value).trim(), clean = text.replace(/_/g, '');
  if (!text) return 0;
  return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(clean) ? Number(clean) : (/^[+-]?inf(?:inity)?$/i.test(text) ? (text.startsWith('-') ? -Infinity : Infinity) : NaN);
}
function buildRow(entity, row) {
  must(plainObject(row));
  const item = { id: string(row.id, 100, 1), name: string(row.name, 100, 1).trim(), extra: {} };
  must(!!item.name, '请填写名称');
  must(plainObject(row.extra) && Object.keys(row.extra).length <= 40, '自定义字段过多');
  for (const [name, value] of Object.entries(row.extra)) {
    must(length(name) >= 1 && length(name) <= 200 && !FORBIDDEN_KEYS.has(name));
    item.extra[name] = string(value, 2000);
  }
  for (const field of ENTITY_FIELDS[entity]) item[field] = string(row[field], FIELD_LIMITS[field] || 200);
  if (entity !== 'bookings') must(COLORS.includes(item.color));
  if (entity === 'people') must(!item.email || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(item.email), '邮箱格式不正确');
  if (entity === 'bookings') must(!row.cancelled, '取消预约请删除记录');
  if (entity === 'bookings') timestamp(item.start);
  if (entity === 'bookings') timestamp(item.end);
  for (const [field, check] of ROW_OPTIONAL[entity]) if (field in row) {
    must(check(row[field]));
    item[field] = row[field];
  }
  return item;
}
function buildField(field) {
  must(plainObject(field) && ['text', 'number', 'date'].includes(field.type));
  const name = string(field.name, 200, 1).trim();
  must(!!name, '请填写字段名称');
  return { id: string(field.id, 200, 1), name, type: field.type };
}
function list(values, limit, parse) {
  must(Array.isArray(values) && values.length <= limit);
  return values.map(parse);
}
const SECTIONS = [['fields', 30, buildField], ['hidden', 50, (value) => string(value)]];
function schema(data) {
  must(plainObject(data));
  const result = {};
  for (const key of ENTITIES) result[key] = list(data[key], ROW_LIMITS[key], (row) => buildRow(key, row));
  for (const [section, limit, parse] of SECTIONS) {
    must(plainObject(data[section]));
    result[section] = {};
    for (const key of ENTITIES) result[section][key] = list(data[section][key], limit, parse);
  }
  if ('columnOrder' in data) {
    must(plainObject(data.columnOrder));
    result.columnOrder = {};
    for (const key of ENTITIES) {
      const ids = list(data.columnOrder[key] === undefined ? [] : data.columnOrder[key], 50, (value) => string(value, 200, 1));
      const allowed = new Set([...BASE_COLUMNS[key], ...result.fields[key].map((field) => field.id)]);
      must(new Set(ids).size === ids.length && ids.every((id) => allowed.has(id)), '表格列顺序无效');
      result.columnOrder[key] = ids;
    }
  }
  if ('bookingOrder' in data) must(data.bookingOrder === 'auto' || data.bookingOrder === 'manual');
  if ('bookingOrder' in data) result.bookingOrder = data.bookingOrder;
  return result;
}
function orderKept(nextRows, previousRows) {
  const oldIds = previousRows.map((row) => row.id), newIds = nextRows.map((row) => row.id), oldSet = new Set(oldIds), newSet = new Set(newIds);
  const kept = oldIds.filter((id) => newSet.has(id)), after = newIds.filter((id) => oldSet.has(id));
  return kept.length === after.length && kept.every((id, i) => id === after[i]);
}
function othersEqual(next, previous, pid) {
  const a = next.filter((row) => row.id !== pid), b = previous.filter((row) => row.id !== pid);
  return a.length === b.length && a.every((row, i) => deepEqual(row, b[i]));
}
function authorize(next, previous, user, options = {}) {
  if (user.role === 'admin') return;
  const pid = user.personId;
  for (const key of ENTITIES) if (!orderKept(next[key], previous[key])) return key === 'bookings' ? '只有管理员可以调整预约顺序' : '只有管理员可以调整卡片顺序';
  if (!deepEqual(next.rooms, previous.rooms)) return '只有管理员可以修改摄影间信息';
  if (!othersEqual(next.people, previous.people, pid)) return '只有管理员可以修改其他人员信息';
  const prevMe = previous.people.find((row) => row.id === pid), nextMe = next.people.find((row) => row.id === pid);
  if ((nextMe !== undefined) !== (prevMe !== undefined)) return '只有管理员可以新增或删除人员';
  if (!!prevMe?.disabled !== !!nextMe?.disabled) return '只有管理员可以停用或启用账户';
  if (!(options?.avatarChange && options.avatarChange.personId === pid) && (prevMe?.avatar ?? 0) !== (nextMe?.avatar ?? 0)) return '只能通过头像接口修改头像';
  if (!deepEqual(next.fields, previous.fields) || !deepEqual(next.hidden, previous.hidden)) return '只有管理员可以修改字段设置';
  if (!deepEqual(next.columnOrder, previous.columnOrder)) return '只有管理员可以修改表格列顺序';
  if ((next.bookingOrder || 'auto') !== (previous.bookingOrder || 'auto')) return '只有管理员可以调整预约顺序';
  const before = new Map(previous.bookings.map((row) => [row.id, row])), after = new Map(next.bookings.map((row) => [row.id, row]));
  for (const [id, booking] of after) {
    const old = before.get(id);
    if (!old && booking.personId !== pid) return '普通用户只能为自己创建预约';
    if (old && !deepEqual(old, booking) && (old.personId !== pid || old.personId !== booking.personId)) return old.personId !== pid ? '普通用户只能在自己的预约里调整记录' : '只有管理员可以更换预约人';
  }
  for (const [id, booking] of before) if (!after.has(id) && booking.personId !== pid) return '普通用户只能在自己的预约里调整记录';
}
const FIELD_TYPES = {
  number: (value, field) => must(Number.isFinite(number(value)), `「${field.name}」需要填写数字`),
  date(value, field) {
    must(/^\d{4}-\d{2}-\d{2}$/.test(value), `「${field.name}」需要填写日期`);
    const [year, month, day] = value.split('-').map(Number);
    must(month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month), `「${field.name}」需要填写日期`);
  },
};
function validate(data, previous) {
  for (const entity of ENTITIES) {
    const rows = data[entity], fields = data.fields[entity];
    must(new Set(rows.map((row) => row.id)).size === rows.length, '记录编号不能重复');
    must(new Set(fields.map((field) => field.id)).size === fields.length, '字段编号不能重复');
    for (const row of rows) for (const field of fields) if (row.extra[field.id] && FIELD_TYPES[field.type]) FIELD_TYPES[field.type](row.extra[field.id], field);
  }
  for (const { area } of data.rooms) if (area !== '') must(area.trim() !== '' && Number.isFinite(number(area)) && number(area) >= 0, '摄影间面积必须为非负数');
  const rooms = new Map(data.rooms.map((row) => [row.id, row])), people = new Map(data.people.map((row) => [row.id, row])), old = new Map(previous.bookings.map((row) => [row.id, row]));
  const times = data.bookings.map((booking) => {
    must(rooms.has(booking.roomId), '请先移除关联预约，再删除摄影间');
    must(people.has(booking.personId), '请先移除关联预约，再删除人员');
    const endMs = timestamp(booking.end), startMs = timestamp(booking.start);
    must(endMs > startMs, '结束日期不能早于开始日期');
    const room = rooms.get(booking.roomId), person = people.get(booking.personId);
    if (room.blocked) {
      const original = old.get(booking.id);
      must(!!original && original.roomId === booking.roomId && original.personId === booking.personId && (original === booking || (timestamp(original.start) === startMs && timestamp(original.end) === endMs)), `「${room.name}」已屏蔽，不可新增或调整预约，请选择其他摄影间或先解除屏蔽`);
    }
    if (person?.disabled) must(old.has(booking.id) && old.get(booking.id).personId === booking.personId, `「${person.name}」已停用，不可新增或更换为此预约人`);
    return { booking, startMs, endMs };
  });
  times.sort((a, b) => a.startMs - b.startMs);
  const latest = new Map();
  for (const { booking, startMs, endMs } of times) {
    must((latest.get(booking.roomId) ?? -Infinity) <= startMs, `「${rooms.get(booking.roomId).name}」在该时段已有预约，请调整时间`);
    latest.set(booking.roomId, endMs);
  }
}
function imageInfo(bytes) {
  const len = bytes.length;
  const has = (start, end, text) => bytes.subarray(start, end).toString('latin1') === text;
  const info = (mime, width, height) => (width && height ? { mime, width, height } : null);
  if (len >= 24 && has(0, 8, '\x89PNG\r\n\x1a\n') && has(12, 16, 'IHDR')) return info('image/png', bytes.readUInt32BE(16), bytes.readUInt32BE(20));
  if (len >= 10 && (has(0, 6, 'GIF87a') || has(0, 6, 'GIF89a'))) return info('image/gif', bytes.readUInt16LE(6), bytes.readUInt16LE(8));
  if (len >= 16 && has(0, 4, 'RIFF') && has(8, 12, 'WEBP')) {
    if (len >= 30 && has(12, 16, 'VP8 ')) return info('image/webp', bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff);
    if (len >= 25 && has(12, 16, 'VP8L')) return info('image/webp', (bytes.readUInt32LE(21) & 0x3fff) + 1, ((bytes.readUInt32LE(21) >> 14) & 0x3fff) + 1);
    if (len >= 30 && has(12, 16, 'VP8X')) return info('image/webp', bytes.readUIntLE(24, 3) + 1, bytes.readUIntLE(27, 3) + 1);
    return null;
  }
  if (len < 2 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  for (let offset = 2; offset + 9 <= len;) {
    const marker = bytes[offset + 1], size = bytes.readUInt16BE(offset + 2);
    if (bytes[offset] !== 255 || marker === 255) { offset += 1; continue; }
    if (marker === 0xda) break;
    if (marker === 1 || (marker >= 0xd0 && marker <= 0xd9)) { offset += 2; continue; }
    if (size < 2) break;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return info('image/jpeg', bytes.readUInt16BE(offset + 7), bytes.readUInt16BE(offset + 5));
    offset += 2 + size;
  }
  return null;
}
module.exports = { MAX_AVATAR, Invalid, schema, authorize, validate, imageInfo };
