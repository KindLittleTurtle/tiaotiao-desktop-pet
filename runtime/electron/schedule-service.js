const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const REPEATS = new Set(['none', 'daily', 'weekdays', 'weekly']);

function normalizeSchedule(input) {
  const text = String(input.title || '').trim().slice(0, 80);
  const at = new Date(input.at);
  if (!text) throw new Error('日程标题不能为空');
  if (!Number.isFinite(at.getTime())) throw new Error('时间格式不正确');
  const repeat = REPEATS.has(input.repeat) ? input.repeat : 'none';
  const leadMinutes = Math.max(0, Math.min(1440, Math.round(Number(input.leadMinutes) || 0)));
  const dueAt = new Date(at.getTime() - leadMinutes * 60_000);
  if (repeat === 'none' && dueAt <= new Date()) throw new Error('一次性日程时间已经过去');
  return {
    id: crypto.randomUUID(),
    text,
    at: dueAt.toISOString(),
    repeat,
    daily: repeat !== 'none',
    enabled: true,
    lead_minutes: leadMinutes,
    action: String(input.action || 'wave'),
    createdAt: new Date().toISOString(),
    lastTriggeredAt: null,
  };
}

class ScheduleService {
  constructor(filePath) {
    this.filePath = filePath;
    this.items = this.load();
  }

  load() {
    try {
      const items = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      return Array.isArray(items) ? items.filter((item) => item?.id && item?.at) : [];
    } catch {
      return [];
    }
  }

  save() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const temporaryPath = `${this.filePath}.${process.pid}.tmp`;
    fs.writeFileSync(temporaryPath, JSON.stringify(this.items, null, 2), 'utf8');
    fs.renameSync(temporaryPath, this.filePath);
  }

  list() {
    return this.items.slice().sort((left, right) => new Date(left.at) - new Date(right.at));
  }

  create(input) {
    const item = normalizeSchedule(input);
    this.items.push(item);
    this.save();
    return item;
  }

  remove(id) {
    this.items = this.items.filter((item) => item.id !== id);
    this.save();
  }

  due(now = new Date()) {
    return this.items.filter((item) => item.enabled && !item.lastTriggeredAt
      && new Date(item.at) <= now && now.getTime() - new Date(item.at).getTime() < 30 * 60_000);
  }

  markTriggered(item) {
    item.lastTriggeredAt = new Date().toISOString();
    if (item.repeat === 'none') item.enabled = false;
    else {
      const next = new Date(item.at);
      do {
        next.setDate(next.getDate() + (item.repeat === 'weekly' ? 7 : 1));
      } while (item.repeat === 'weekdays' && (next.getDay() === 0 || next.getDay() === 6));
      item.at = next.toISOString();
      item.lastTriggeredAt = null;
    }
    this.save();
  }
}

module.exports = { ScheduleService };
