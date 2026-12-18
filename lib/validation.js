'use strict';
/** 服务端字段、权限、预约与图片头校验。 */
const COLORS = 'violet blue orange green rose slate crimson amber lime emerald teal cyan sky indigo plum fuchsia coral sand'.split(' ');
const ENTITIES = ['rooms', 'people', 'bookings'];
const BASE_COLUMNS = {
  bookings: ['name', 'roomId', 'personId', 'time', 'status', 'note'],
  rooms: ['name', 'code', 'status', 'recent', 'kind', 'area', 'location', 'equipment', 'note'],
  people: ['name', 'role', 'team', 'email', 'phone', 'note'],
};
const ENTITY_FIELDS = {
  rooms: ['code', 'kind', 'area', 'location', 'equipment', 'note', 'color'],
  people: ['role', 'team', 'email', 'phone', 'note', 'color'],
  bookings: ['roomId', 'personId', 'start', 'end', 'note'],
};
const ROW_LIMITS = { rooms: 500, people: 2000, bookings: 5000 };
const MAX_AVATAR = 3 * 1024 * 1024;

class Invalid extends Error {
  constructor(message = '数据格式错误') {
    super(message);
    this.name = 'Invalid';
  }
}

function must(condition, message = '数据格式错误') {
  if (!condition) throw new Invalid(message);
}

/** 按 Unicode 码点计数，与 Python 的 len(str) 一致。 */
function length(value) {
  if (!/[\uD800-\uDFFF]/.test(value)) return value.length;
  let total = 0;
  for (const ignored of value) total += 1;
  return total;
}

function string(value, maximum = 200, minimum = 0) {
  must(typeof value === 'string');
  const size = length(value);
  must(size >= minimum && size <= maximum);
  return value;
}

function plainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const MONTH_OFFSETS = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];

function isLeapYear(year) {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function daysInMonth(year, month) {
  const effective = year < 100 ? year + 1900 : year;
  if (month === 2 && isLeapYear(effective)) return 29;
  return MONTH_DAYS[month - 1];
}

function daysSinceEpoch(year, month, day) {
  const effective = year < 100 ? year + 1900 : year;
  const before = effective - 1;
  const daysBeforeYear = before * 365 + Math.floor(before / 4) - Math.floor(before / 100) + Math.floor(before / 400);
  let days = daysBeforeYear + MONTH_OFFSETS[month - 1] + (day - 1);
  if (month > 2 && isLeapYear(effective)) days += 1;
  return days - 719162;
}

function invalidFormat() {
  throw new Invalid('数据格式错误');
}

function digitsAt(value, index, count) {
  let total = 0;
  for (let offset = 0; offset < count; offset += 1) {
    const code = value.charCodeAt(index + offset);
    if (code < 48 || code > 57) invalidFormat();
    total = total * 10 + (code - 48);
  }
  return total;
}

/** 返回毫秒时间戳，语义与 datetime.fromisoformat(value).timestamp() 对齐。 */
function timestamp(value) {
  if (typeof value !== 'string') invalidFormat();
  const size = value.length;
  if (size < 20) invalidFormat();
  if (
    value.charCodeAt(4) !== 45 ||
    value.charCodeAt(7) !== 45 ||
    value.charCodeAt(10) !== 84 ||
    value.charCodeAt(13) !== 58 ||
    value.charCodeAt(16) !== 58
  ) {
    invalidFormat();
  }
  const year = digitsAt(value, 0, 4);
  const month = digitsAt(value, 5, 2);
  const day = digitsAt(value, 8, 2);
  const hour = digitsAt(value, 11, 2);
  const minute = digitsAt(value, 14, 2);
  const second = digitsAt(value, 17, 2);
  let fraction = 0;
  const edge = value.charCodeAt(19);
  if (edge === 90) {
    if (size !== 20) invalidFormat();
  } else if (edge === 46) {
    if (size < 22 || value.charCodeAt(size - 1) !== 90) invalidFormat();
    let count = 0;
    for (let index = 20; index < size - 1; index += 1) {
      const code = value.charCodeAt(index);
      if (code < 48 || code > 57) invalidFormat();
      if (count < 3) {
        fraction = fraction * 10 + (code - 48);
        count += 1;
      }
    }
    while (count < 3) {
      fraction *= 10;
      count += 1;
    }
  } else {
    invalidFormat();
  }
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month) || hour > 23 || minute > 59 || second > 59) {
    throw new Invalid('日期格式错误');
  }
  return daysSinceEpoch(year, month, day) * 86400000 + hour * 3600000 + minute * 60000 + second * 1000 + fraction;
}

/** 与 Python float() 对齐的宽松数字解析，便于兼容历史数据。 */
function number(value) {
  const text = String(value).trim();
  if (!text) return 0;
  const plain = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text.replace(/_/g, ''));
  if (plain) return Number(text.replace(/_/g, ''));
  const lower = text.toLowerCase().replace(/^[+-]/, '');
  if (lower === 'inf' || lower === 'infinity') return text.startsWith('-') ? -Infinity : Infinity;
  return NaN;
}

function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (!a || !b || typeof a !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => deepEqual(item, b[index]));
  }
  const keys = Object.keys(a);
  const other = Object.keys(b);
  if (keys.length !== other.length) return false;
  return keys.every((key) => Object.prototype.hasOwnProperty.call(b, key) && deepEqual(a[key], b[key]));
}

function schema(data) {
  must(plainObject(data));
  const result = {};
  for (const key of ENTITIES) {
    const rows = data[key];
    must(Array.isArray(rows) && rows.length <= ROW_LIMITS[key]);
    result[key] = [];
    for (const row of rows) {
      must(plainObject(row));
      const item = { id: string(row.id, 100, 1), name: string(row.name, 100, 1).trim() };
      must(!!item.name, '请填写名称');
      const extra = row.extra;
      must(plainObject(extra) && Object.keys(extra).length <= 40, '自定义字段过多');
      item.extra = {};
      for (const [name, value] of Object.entries(extra)) {
        must(typeof name === 'string' && length(name) >= 1 && length(name) <= 200);
        must(!['__proto__', 'constructor', 'prototype'].includes(name));
        item.extra[name] = string(value, 2000);
      }
      for (const field of ENTITY_FIELDS[key]) {
        item[field] = string(row[field], field === 'note' || field === 'equipment' ? 2000 : field === 'area' ? 20 : 200);
      }
      if (key === 'people' || key === 'rooms') must(COLORS.includes(item.color));
      if (key === 'people') {
        must(!item.email || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(item.email), '邮箱格式不正确');
        if ('avatar' in row) {
          must(Number.isInteger(row.avatar) && row.avatar >= 0);
          item.avatar = row.avatar;
        }
        if ('disabled' in row) {
          must(typeof row.disabled === 'boolean');
          item.disabled = row.disabled;
        }
      }
      if (key === 'rooms' && 'blocked' in row) {
        must(typeof row.blocked === 'boolean');
        item.blocked = row.blocked;
      }
      if (key === 'bookings') {
        must(!row.cancelled, '取消预约请删除记录');
        timestamp(item.start);
        timestamp(item.end);
      }
      result[key].push(item);
    }
  }
  for (const section of ['fields', 'hidden']) {
    must(plainObject(data[section]));
    result[section] = {};
    for (const key of ENTITIES) {
      const values = data[section][key];
      must(Array.isArray(values) && values.length <= (section === 'fields' ? 30 : 50));
      if (section === 'hidden') {
        result[section][key] = values.map((value) => string(value));
      } else {
        result[section][key] = [];
        for (const field of values) {
          must(plainObject(field) && ['text', 'number', 'date'].includes(field.type));
          const fieldName = string(field.name, 200, 1).trim();
          must(!!fieldName, '请填写字段名称');
          result[section][key].push({ id: string(field.id, 200, 1), name: fieldName, type: field.type });
        }
      }
    }
  }
  if ('columnOrder' in data) {
    const orders = data.columnOrder;
    must(plainObject(orders));
    result.columnOrder = {};
    for (const key of ENTITIES) {
      const values = orders[key] === undefined ? [] : orders[key];
      must(Array.isArray(values) && values.length <= 50);
      const ids = values.map((value) => string(value, 200, 1));
      const allowed = new Set([...BASE_COLUMNS[key], ...result.fields[key].map((field) => field.id)]);
      must(new Set(ids).size === ids.length && ids.every((id) => allowed.has(id)), '表格列顺序无效');
      result.columnOrder[key] = ids;
    }
  }
  if ('bookingOrder' in data) {
    must(data.bookingOrder === 'auto' || data.bookingOrder === 'manual');
    result.bookingOrder = data.bookingOrder;
  }
  return result;
}

function orderKept(nextRows, previousRows) {
  const oldIds = previousRows.map((row) => row.id);
  const newIds = nextRows.map((row) => row.id);
  const oldSet = new Set(oldIds);
  const newSet = new Set(newIds);
  let keptCount = 0;
  for (const id of oldIds) if (newSet.has(id)) keptCount += 1;
  let afterCount = 0;
  for (const id of newIds) if (oldSet.has(id)) afterCount += 1;
  if (keptCount !== afterCount) return false;
  let cursor = 0;
  for (const id of newIds) {
    if (!oldSet.has(id)) continue;
    while (cursor < oldIds.length && !newSet.has(oldIds[cursor])) cursor += 1;
    if (cursor >= oldIds.length || oldIds[cursor] !== id) return false;
    cursor += 1;
  }
  return true;
}

function othersEqual(nextPeople, previousPeople, pid) {
  let a = 0;
  let b = 0;
  while (true) {
    while (a < nextPeople.length && nextPeople[a].id === pid) a += 1;
    while (b < previousPeople.length && previousPeople[b].id === pid) b += 1;
    if (a >= nextPeople.length || b >= previousPeople.length) {
      return a >= nextPeople.length && b >= previousPeople.length;
    }
    if (!deepEqual(nextPeople[a], previousPeople[b])) return false;
    a += 1;
    b += 1;
  }
}

function authorize(next, previous, user, options = {}) {
  if (user.role === 'admin') return;
  const pid = user.personId;
  for (const key of ENTITIES) {
    if (!orderKept(next[key], previous[key])) {
      return key === 'bookings' ? '只有管理员可以调整预约顺序' : '只有管理员可以调整卡片顺序';
    }
  }
  if (!deepEqual(next.rooms, previous.rooms)) return '只有管理员可以修改摄影间信息';
  if (!othersEqual(next.people, previous.people, pid)) return '只有管理员可以修改其他人员信息';
  const prevMe = previous.people.find((row) => row.id === pid);
  const nextMe = next.people.find((row) => row.id === pid);
  if ((nextMe !== undefined) !== (prevMe !== undefined)) {
    return '只有管理员可以新增或删除人员';
  }
  if (!!prevMe?.disabled !== !!nextMe?.disabled) return '只有管理员可以停用或启用账户';
  if (!(options?.avatarChange && options.avatarChange.personId === pid)) {
    if ((prevMe?.avatar ?? 0) !== (nextMe?.avatar ?? 0)) return '只能通过头像接口修改头像';
  }
  if (!deepEqual(next.fields, previous.fields) || !deepEqual(next.hidden, previous.hidden)) return '只有管理员可以修改字段设置';
  if (!deepEqual(next.columnOrder, previous.columnOrder)) return '只有管理员可以修改表格列顺序';
  if ((next.bookingOrder || 'auto') !== (previous.bookingOrder || 'auto')) return '只有管理员可以调整预约顺序';
  const before = new Map(previous.bookings.map((row) => [row.id, row]));
  const after = new Map(next.bookings.map((row) => [row.id, row]));
  for (const [id, booking] of after) {
    const old = before.get(id);
    if (!old && booking.personId !== pid) return '普通用户只能为自己创建预约';
    if (old && !deepEqual(old, booking)) {
      if (old.personId !== pid) return '普通用户只能在自己的预约里调整记录';
      if (old.personId !== booking.personId) return '只有管理员可以更换预约人';
    }
  }
  for (const [id, booking] of before) if (!after.has(id) && booking.personId !== pid) return '普通用户只能在自己的预约里调整记录';
}

function validate(data, previous) {
  for (const entity of ENTITIES) {
    const rows = data[entity];
    const fields = data.fields[entity];
    must(new Set(rows.map((row) => row.id)).size === rows.length, '记录编号不能重复');
    must(new Set(fields.map((field) => field.id)).size === fields.length, '字段编号不能重复');
    for (const row of rows) {
      for (const field of fields) {
        const value = row.extra[field.id];
        if (value && field.type === 'number') must(Number.isFinite(number(value)), `「${field.name}」需要填写数字`);
        if (value && field.type === 'date') {
          must(/^\d{4}-\d{2}-\d{2}$/.test(value), `「${field.name}」需要填写日期`);
          const [year, month, day] = value.split('-').map(Number);
          must(month >= 1 && month <= 12, `「${field.name}」需要填写日期`);
          must(day >= 1 && day <= daysInMonth(year, month), `「${field.name}」需要填写日期`);
        }
      }
    }
  }
  for (const room of data.rooms) {
    if (room.area !== '') {
      must(
        room.area.trim() !== '' && Number.isFinite(number(room.area)) && number(room.area) >= 0,
        '摄影间面积必须为非负数',
      );
    }
  }
  const rooms = new Map(data.rooms.map((room) => [room.id, room]));
  const people = new Map(data.people.map((person) => [person.id, person]));
  const old = new Map(previous.bookings.map((booking) => [booking.id, booking]));
  const times = new Array(data.bookings.length);
  for (let index = 0; index < data.bookings.length; index += 1) {
    const booking = data.bookings[index];
    must(rooms.has(booking.roomId), '请先移除关联预约，再删除摄影间');
    must(people.has(booking.personId), '请先移除关联预约，再删除人员');
    const endMs = timestamp(booking.end);
    const startMs = timestamp(booking.start);
    must(endMs > startMs, '结束日期不能早于开始日期');
    const room = rooms.get(booking.roomId);
    if (room.blocked) {
      const original = old.get(booking.id);
      let unchanged = !!original && original.roomId === booking.roomId && original.personId === booking.personId;
      if (unchanged && original !== booking) {
        unchanged = timestamp(original.start) === startMs && timestamp(original.end) === endMs;
      }
      must(unchanged, `「${room.name}」已屏蔽，不可新增或调整预约，请选择其他摄影间或先解除屏蔽`);
    }
    const person = people.get(booking.personId);
    if (person?.disabled) {
      const original = old.get(booking.id);
      must(
        original && original.personId === booking.personId,
        `「${person.name}」已停用，不可新增或更换为此预约人`,
      );
    }
    times[index] = { booking, startMs, endMs };
  }
  times.sort((a, b) => a.startMs - b.startMs);
  const latest = new Map();
  for (const { booking, startMs, endMs } of times) {
    const until = latest.has(booking.roomId) ? latest.get(booking.roomId) : -Infinity;
    must(until <= startMs, `「${rooms.get(booking.roomId).name}」在该时段已有预约，请调整时间`);
    latest.set(booking.roomId, endMs);
  }
}

function imageInfo(bytes) {
  const at = (offset, size = 2, little = false) => {
    let value = 0;
    for (let index = 0; index < size; index += 1) {
      const position = little ? offset + size - 1 - index : offset + index;
      value = value * 256 + (bytes[position] || 0);
    }
    return value;
  };
  const slice = (start, end) => bytes.subarray(start, end);
  const equals = (start, end, text) => Buffer.compare(slice(start, end), Buffer.from(text, 'latin1')) === 0;
  let mime = null;
  let width = null;
  let height = null;
  if (bytes.length >= 24 && equals(0, 8, '\x89PNG\r\n\x1a\n') && equals(12, 16, 'IHDR')) {
    mime = 'image/png';
    width = at(16, 4);
    height = at(20, 4);
  } else if (bytes.length >= 10 && (equals(0, 6, 'GIF87a') || equals(0, 6, 'GIF89a'))) {
    mime = 'image/gif';
    width = at(6, 2, true);
    height = at(8, 2, true);
  } else if (bytes.length >= 16 && equals(0, 4, 'RIFF') && equals(8, 12, 'WEBP')) {
    mime = 'image/webp';
    if (equals(12, 16, 'VP8 ') && bytes.length >= 30) {
      width = at(26, 2, true) & 0x3fff;
      height = at(28, 2, true) & 0x3fff;
    } else if (equals(12, 16, 'VP8L') && bytes.length >= 25) {
      const bits = at(21, 4, true);
      width = (bits & 0x3fff) + 1;
      height = ((bits >> 14) & 0x3fff) + 1;
    } else if (equals(12, 16, 'VP8X') && bytes.length >= 30) {
      width = at(24, 3, true) + 1;
      height = at(27, 3, true) + 1;
    }
  } else if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 <= bytes.length) {
      if (bytes[offset] !== 255) {
        offset += 1;
        continue;
      }
      const marker = bytes[offset + 1];
      if (marker === 255) {
        offset += 1;
        continue;
      }
      if (marker === 1 || (marker >= 0xd0 && marker <= 0xd9)) {
        offset += 2;
        continue;
      }
      if (marker === 0xda) break;
      const size = at(offset + 2);
      if (size < 2) break;
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        mime = 'image/jpeg';
        height = at(offset + 5);
        width = at(offset + 7);
        break;
      }
      offset += 2 + size;
    }
  }
  return width && height ? { mime, width, height } : null;
}

module.exports = { MAX_AVATAR, Invalid, schema, authorize, validate, imageInfo };
