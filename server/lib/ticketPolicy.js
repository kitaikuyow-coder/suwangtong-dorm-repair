'use strict';
// 业务口径只从已有日志和回访记录推导，兼容 JSON 与 MySQL，避免额外维护状态列。
const HOUR = 3600000;
const reasons = ['重复工单','无效报修','学生撤销','其他关闭'];
function outcome(t) {
  if (t.status !== 'closed') return t.status;
  const close = (t.logs || []).findLast(l => l.action === '关闭工单');
  if (close?.reason) return reasons.slice(0,3).includes(close.reason) ? 'excluded' : 'manual';
  return t.followUps?.length ? 'confirmed' : 'manual';
}
function lastFix(t) {
  return (t.logs || []).findLast(l => l.action === '标记解决');
}
function service(t, now = Date.now()) {
  const logs = t.logs || [];
  const returns = logs.filter(l => l.action === '申请返工');
  const count = returns.length;
  const reason = logs.findLast(l => l.action === '关闭工单')?.reason;
  const base = { count, reason, outcome: outcome(t), revision: logs.length };
  if (t.status === 'closed') return base;
  const pending = t.status === 'pending', visit = t.status === 'resolved';
  // 重新处理时从最近一次退回计时；改派、补进展不会重置期限。
  const from = visit ? lastFix(t)?.ts || t.updatedAt : returns.at(-1)?.ts || t.createdAt;
  const hours = visit ? 48 : pending ? 2 : 24;
  const due = Date.parse(from) + hours * HOUR;
  if (!Number.isFinite(due)) return base;
  const remaining = due - now;
  return { ...base, due, hours, phase: visit ? '回访' : pending ? '响应' : count ? '返工' : '解决',
    level: remaining <= 0 ? 'late' : remaining <= (pending ? 0.5 : visit ? 4 : 2) * HOUR ? 'soon' : 'normal' };
}
function compare(a,b) {
  return Number(a.status === 'closed') - Number(b.status === 'closed')
    || Number(b.priority === 'urgent' && b.status !== 'closed') - Number(a.priority === 'urgent' && a.status !== 'closed')
    || (a.service.due ?? Infinity) - (b.service.due ?? Infinity)
    || String(b.createdAt).localeCompare(String(a.createdAt));
}
function scores(tickets) {
  const channels = { student: {count:0,sum:0}, admin: {count:0,sum:0} };
  let confirmed = 0, excluded = 0;
  for (const t of tickets) {
    const state = outcome(t);
    if (state === 'excluded') excluded++;
    if (state !== 'confirmed') continue;
    confirmed++;
    for (const f of t.followUps || []) {
      if (!['student','admin'].includes(f.channel) || !Number.isInteger(f.rating) || f.rating < 1 || f.rating > 5) continue;
      const channel = channels[f.channel];
      channel.count++; channel.sum += f.rating;
    }
  }
  for (const group of Object.values(channels)) {
    group.average = group.count ? Number((group.sum / group.count).toFixed(2)) : null;
    delete group.sum;
  }
  const valid = tickets.length - excluded;
  return { valid, confirmed, excluded, channels, resolvedRate: valid ? Number((100*confirmed/valid).toFixed(1)) : 0,
    satisfaction: channels.student.average ?? 0, ratingCount: channels.student.count };
}
module.exports = { reasons, service, compare, scores, lastFix, outcome };
