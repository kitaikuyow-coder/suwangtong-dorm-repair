'use strict';
/**
 * 宿网通 · 工单路由（系统核心）
 * 学生侧：在线提交 / 手机号查我的工单 / 工单详情 / 回访评价（无需登录）
 * 管理侧：列表筛选 / 详情 / 派单 / 进展 / 解决 / 关闭（需登录）
 * 工单流转：pending 待派单 → assigned 已派单 → processing 处理中 → resolved 已解决 → closed 已关闭
 */

const FAULT_TYPES = [
  { key: 'wifi', name: 'WiFi故障' },
  { key: 'cable', name: '网线故障' },
  { key: 'port', name: '墙面端口' },
  { key: 'auth', name: '认证问题' },
  { key: 'speed', name: '网速慢/掉线' },
  { key: 'other', name: '其他' },
];
const STATUSES = [
  { key: 'pending', name: '待派单' },
  { key: 'assigned', name: '已派单' },
  { key: 'processing', name: '处理中' },
  { key: 'resolved', name: '已解决' },
  { key: 'closed', name: '已关闭' },
];
const FAULT_KEYS = FAULT_TYPES.map(t => t.key);

function pad(n) { return String(n).padStart(2, '0'); }
function localTs(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
function dayKey(ts) { return String(ts).slice(0, 10); }
function maskName(name) {
  const s = String(name || '');
  return s.length <= 1 ? s : s[0] + '*'.repeat(s.length - 1);
}
function faultName(key) {
  const t = FAULT_TYPES.find(x => x.key === key);
  return t ? t.name : key;
}

/** 工单统计聚合（门户看板 / 大屏共用） */
function computeStats(db) {
  const ts = db.data.tickets || [];
  const byStatus = {}; STATUSES.forEach(s => byStatus[s.key] = 0);
  const byType = {}; FAULT_TYPES.forEach(t => byType[t.key] = 0);
  const byBuilding = {};
  let ratingSum = 0, ratingN = 0, respSum = 0, respN = 0, resolveSum = 0, resolveN = 0, todayNew = 0;
  const today = dayKey(localTs());
  for (const t of ts) {
    byStatus[t.status] = (byStatus[t.status] || 0) + 1;
    byType[t.faultType] = (byType[t.faultType] || 0) + 1;
    byBuilding[t.building] = (byBuilding[t.building] || 0) + 1;
    if (dayKey(t.createdAt) === today) todayNew++;
    for (const f of t.followUps || []) if (f.rating) { ratingSum += f.rating; ratingN++; }
    const al = (t.logs || []).find(l => l.action === '派单');
    if (al) { const m = (new Date(al.ts) - new Date(t.createdAt)) / 60000; if (m >= 0) { respSum += m; respN++; } }
    const rl = (t.logs || []).find(l => l.action === '标记解决');
    if (rl) { const h = (new Date(rl.ts) - new Date(t.createdAt)) / 3600000; if (h >= 0) { resolveSum += h; resolveN++; } }
  }
  const trend = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date(); d.setDate(d.getDate() - i);
    const key = dayKey(localTs(d));
    let created = 0, resolved = 0;
    for (const t of ts) {
      if (dayKey(t.createdAt) === key) created++;
      const rl = (t.logs || []).find(l => l.action === '标记解决');
      if (rl && dayKey(rl.ts) === key) resolved++;
    }
    trend.push({ date: key, label: key.slice(5), created, resolved });
  }
  const total = ts.length;
  const done = byStatus.resolved + byStatus.closed;
  return {
    total, byStatus, byType, byBuilding, todayNew,
    pending: byStatus.pending, assigned: byStatus.assigned, processing: byStatus.processing,
    resolved: byStatus.resolved, closed: byStatus.closed,
    open: byStatus.pending + byStatus.assigned + byStatus.processing,
    resolvedRate: total ? Number((done / total * 100).toFixed(1)) : 0,
    satisfaction: ratingN ? Number((ratingSum / ratingN).toFixed(2)) : 0,
    ratingCount: ratingN,
    avgResponseMin: respN ? Math.round(respSum / respN) : 0,
    avgResolveHours: resolveN ? Number((resolveSum / resolveN).toFixed(1)) : 0,
    trend,
  };
}

module.exports = function register(router, ctx) {
  const { db, json, WAF } = ctx;
  const clean = s => WAF.sanitize(String(s == null ? '' : s));

  function findTicket(id) {
    return (db.data.tickets || []).find(t => String(t.id) === String(id));
  }
  function addLog(t, actor, action, note) {
    t.logs = t.logs || [];
    t.logs.push({ ts: localTs(), actor, action, note: note || '' });
    t.updatedAt = localTs();
  }

  /* ---- 元数据（故障类型 / 状态字典）---- */
  router.get('/api/tickets/meta', (c) => {
    return json(c.res, 200, { ok: true, data: { faultTypes: FAULT_TYPES, statuses: STATUSES } });
  });

  /* ---- 学生：我的工单（手机号查询）---- */
  router.get('/api/tickets/mine', (c) => {
    const phone = String(c.query.phone || '').trim();
    if (!/^1\d{10}$/.test(phone)) return json(c.res, 400, { ok: false, error: '请输入提交工单时使用的 11 位手机号' });
    const list = (db.data.tickets || []).filter(t => t.phone === phone)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    return json(c.res, 200, { ok: true, data: { list, total: list.length } });
  });

  /* ---- 学生：工单详情（工单号 + 手机号双重校验）---- */
  router.get('/api/tickets/detail', (c) => {
    const no = String(c.query.no || '').trim();
    const phone = String(c.query.phone || '').trim();
    const t = (db.data.tickets || []).find(x => x.no === no);
    if (!t) return json(c.res, 404, { ok: false, error: '工单不存在，请核对工单号' });
    if (t.phone !== phone) return json(c.res, 403, { ok: false, error: '手机号与工单不匹配，无法查看' });
    return json(c.res, 200, { ok: true, data: t });
  });

  /* ---- 统计汇总（门户看板 / 大屏）---- */
  router.get('/api/tickets/stats/summary', (c) => {
    const stats = computeStats(db);
    const recent = (db.data.tickets || [])
      .slice().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .slice(0, 10)
      .map(t => ({
        no: t.no, title: t.title, building: t.building, room: t.room,
        faultType: t.faultType, faultName: faultName(t.faultType),
        status: t.status, priority: t.priority, createdAt: t.createdAt,
        student: maskName(t.studentName), assignee: t.assignee,
      }));
    return json(c.res, 200, { ok: true, data: { ...stats, recent, ts: Date.now() } });
  });

  /* ---- 学生：在线提交工单（无需登录）---- */
  router.post('/api/tickets', (c) => {
    const b = c.body || {};
    const studentName = String(b.studentName || '').trim();
    const phone = String(b.phone || '').trim();
    const buildingId = String(b.buildingId || '').trim();
    const room = String(b.room || '').trim();
    const faultType = String(b.faultType || '').trim();
    const title = String(b.title || '').trim();
    const desc = String(b.desc || '').trim();
    const className = String(b.className || '').trim();
    const priority = b.priority === 'urgent' ? 'urgent' : 'normal';

    if (studentName.length < 2 || studentName.length > 20) return json(c.res, 400, { ok: false, error: '请填写真实姓名（2-20 字）' });
    if (!/^1\d{10}$/.test(phone)) return json(c.res, 400, { ok: false, error: '请填写 11 位手机号，用于查询工单进度' });
    const bld = (db.data.buildings || []).find(x => x.id === buildingId);
    if (!bld) return json(c.res, 400, { ok: false, error: '请选择有效的宿舍楼栋' });
    if (!room || room.length > 10) return json(c.res, 400, { ok: false, error: '请填写宿舍房间号（如 305）' });
    if (!FAULT_KEYS.includes(faultType)) return json(c.res, 400, { ok: false, error: '请选择故障类型' });
    if (title.length < 4 || title.length > 60) return json(c.res, 400, { ok: false, error: '故障标题需 4-60 字' });
    if (desc.length < 10 || desc.length > 500) return json(c.res, 400, { ok: false, error: '故障描述需 10-500 字，越详细修得越快' });

    const now = localTs();
    const dayCompact = dayKey(now).replace(/-/g, '');
    const prefix = 'GX' + dayCompact;
    const seq = (db.data.tickets || []).filter(t => String(t.no).startsWith(prefix)).length + 1;
    const no = prefix + String(seq).padStart(3, '0');
    const id = db.nextId('tickets');
    const ticket = {
      id, no,
      studentName: clean(studentName), phone, className: clean(className),
      buildingId, building: bld.name, room: clean(room),
      faultType, title: clean(title), desc: clean(desc),
      status: 'pending', priority,
      createdAt: now, updatedAt: now,
      assignee: '',
      logs: [{ ts: now, actor: clean(studentName), action: '提交工单', note: priority === 'urgent' ? '通过门户在线报修（紧急）' : '通过门户在线报修' }],
      resolution: '',
      followUps: [],
    };
    db.data.tickets.push(ticket);
    db.save();
    return json(c.res, 200, { ok: true, data: { id, no, status: 'pending' } });
  });

  /* ---- 管理：工单列表（筛选 + 分页）---- */
  router.get('/api/tickets', { auth: true }, (c) => {
    const { status, buildingId, faultType, priority, q } = c.query;
    const page = Math.max(1, Number(c.query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(c.query.pageSize) || 12));
    let list = (db.data.tickets || []).slice();
    if (status) list = list.filter(t => t.status === status);
    if (buildingId) list = list.filter(t => t.buildingId === buildingId);
    if (faultType) list = list.filter(t => t.faultType === faultType);
    if (priority) list = list.filter(t => t.priority === priority);
    if (q) {
      const k = String(q).toLowerCase();
      list = list.filter(t => [t.no, t.title, t.studentName, t.room, t.building, t.assignee]
        .some(v => String(v || '').toLowerCase().includes(k)));
    }
    list.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    const total = list.length;
    const start = (page - 1) * pageSize;
    return json(c.res, 200, { ok: true, data: { list: list.slice(start, start + pageSize), total, page, pageSize } });
  });

  /* ---- 管理：工单详情 ---- */
  router.get('/api/tickets/:id', { auth: true }, (c) => {
    const t = findTicket(c.params.id);
    if (!t) return json(c.res, 404, { ok: false, error: '工单不存在' });
    return json(c.res, 200, { ok: true, data: t });
  });

  /* ---- 管理：派单 ---- */
  router.put('/api/tickets/:id/assign', { auth: true }, (c) => {
    const t = findTicket(c.params.id);
    if (!t) return json(c.res, 404, { ok: false, error: '工单不存在' });
    if (!['pending', 'assigned'].includes(t.status)) return json(c.res, 400, { ok: false, error: `当前状态「${t.status}」不可派单` });
    const assignee = String((c.body || {}).assignee || '').trim();
    const tech = (db.data.technicians || []).find(x => x.name === assignee);
    if (!tech) return json(c.res, 400, { ok: false, error: '请选择有效的维修网管' });
    t.assignee = assignee;
    t.status = 'assigned';
    addLog(t, c.user.name, '派单', `指派给 ${assignee}（${tech.skill}）`);
    db.save();
    return json(c.res, 200, { ok: true, data: t });
  });

  /* ---- 管理：开始处理 / 补充进展 ---- */
  router.put('/api/tickets/:id/progress', { auth: true }, (c) => {
    const t = findTicket(c.params.id);
    if (!t) return json(c.res, 404, { ok: false, error: '工单不存在' });
    if (!['assigned', 'processing'].includes(t.status)) return json(c.res, 400, { ok: false, error: `当前状态「${t.status}」不可记录进展` });
    const note = clean(String((c.body || {}).note || '').trim());
    if (!note) return json(c.res, 400, { ok: false, error: '请填写处理进展说明' });
    const first = t.status === 'assigned';
    t.status = 'processing';
    addLog(t, t.assignee || c.user.name, first ? '开始处理' : '补充进展', note);
    db.save();
    return json(c.res, 200, { ok: true, data: t });
  });

  /* ---- 管理：标记解决 ---- */
  router.put('/api/tickets/:id/resolve', { auth: true }, (c) => {
    const t = findTicket(c.params.id);
    if (!t) return json(c.res, 404, { ok: false, error: '工单不存在' });
    if (!['assigned', 'processing'].includes(t.status)) return json(c.res, 400, { ok: false, error: `当前状态「${t.status}」不可标记解决` });
    const resolution = clean(String((c.body || {}).resolution || '').trim());
    if (resolution.length < 5) return json(c.res, 400, { ok: false, error: '请填写解决方案（至少 5 字），便于回访与知识沉淀' });
    t.resolution = resolution;
    t.status = 'resolved';
    addLog(t, t.assignee || c.user.name, '标记解决', resolution.slice(0, 60));
    db.save();
    return json(c.res, 200, { ok: true, data: t });
  });

  /* ---- 管理：手动关闭（如无效工单）---- */
  router.put('/api/tickets/:id/close', { auth: true }, (c) => {
    const t = findTicket(c.params.id);
    if (!t) return json(c.res, 404, { ok: false, error: '工单不存在' });
    if (t.status === 'closed') return json(c.res, 400, { ok: false, error: '工单已关闭' });
    const note = clean(String((c.body || {}).note || '').trim()) || '管理员手动关闭';
    t.status = 'closed';
    addLog(t, c.user.name, '关闭工单', note);
    db.save();
    return json(c.res, 200, { ok: true, data: t });
  });

  /* ---- 回访评价：学生（手机号校验）或管理员（登录）---- */
  router.post('/api/tickets/:id/followup', (c) => {
    const t = findTicket(c.params.id);
    if (!t) return json(c.res, 404, { ok: false, error: '工单不存在' });
    if (t.status !== 'resolved') return json(c.res, 400, { ok: false, error: '仅「已解决」的工单可回访评价' });
    const b = c.body || {};
    const rating = Number(b.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) return json(c.res, 400, { ok: false, error: '请给出 1-5 星评分' });
    const comment = clean(String(b.comment || '').trim()).slice(0, 200);
    let by, channel;
    if (c.user) {
      by = c.user.name; channel = 'admin';
    } else {
      const phone = String(b.phone || '').trim();
      if (phone !== t.phone) return json(c.res, 403, { ok: false, error: '手机号与工单不匹配，无法回访' });
      by = t.studentName; channel = 'student';
    }
    const now = localTs();
    t.followUps = t.followUps || [];
    t.followUps.push({ ts: now, by, channel, rating, comment });
    addLog(t, by, channel === 'student' ? '学生回访' : '管理员回访', `评分${rating}星`);
    t.status = 'closed';
    addLog(t, c.user ? c.user.name : '系统', '关闭工单', '回访完成，归档');
    db.save();
    return json(c.res, 200, { ok: true, data: t });
  });
};

module.exports.FAULT_TYPES = FAULT_TYPES;
module.exports.STATUSES = STATUSES;
module.exports.computeStats = computeStats;