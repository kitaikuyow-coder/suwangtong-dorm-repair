'use strict';
/**
 * 宿网通 · 工单路由（系统核心）
 * 学生侧：实名登录在线提交 / 查看我的工单 / 回访评价
 * 管理侧：列表筛选 / 详情 / 抢单 / 派单 / 进展 / 解决 / 关闭（需登录 + RBAC）
 * 工单流转：pending 待派单 → assigned 已派单 → processing 处理中 → resolved 已解决 → closed 已关闭
 */

const policy = require('../lib/ticketPolicy');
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
  { key: 'resolved', name: '待确认' },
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
  let respSum = 0, respN = 0, resolveSum = 0, resolveN = 0, todayNew = 0;
  const today = dayKey(localTs());
  for (const t of ts) {
    byStatus[t.status] = (byStatus[t.status] || 0) + 1;
    byType[t.faultType] = (byType[t.faultType] || 0) + 1;
    byBuilding[t.building] = (byBuilding[t.building] || 0) + 1;
    if (dayKey(t.createdAt) === today) todayNew++;
    const al = (t.logs || []).find(l => l.action === '派单');
    if (al) { const m = (new Date(al.ts) - new Date(t.createdAt)) / 60000; if (m >= 0) { respSum += m; respN++; } }
    const rl = policy.outcome(t) === 'confirmed' && policy.lastFix(t);
    if (rl) { const h = (new Date(rl.ts) - new Date(t.createdAt)) / 3600000; if (h >= 0) { resolveSum += h; resolveN++; } }
  }
  const trend = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date(); d.setDate(d.getDate() - i);
    const key = dayKey(localTs(d));
    let created = 0, resolved = 0;
    for (const t of ts) {
      if (dayKey(t.createdAt) === key) created++;
      const rl = policy.outcome(t) === 'confirmed' && t.followUps.at(-1);
      if (rl && dayKey(rl.ts) === key) resolved++;
    }
    trend.push({ date: key, label: key.slice(5), created, resolved });
  }
  const total = ts.length;

  return {
    total, byStatus, byType, byBuilding, todayNew,
    pending: byStatus.pending, assigned: byStatus.assigned, processing: byStatus.processing,
    resolved: byStatus.resolved, closed: byStatus.closed,
    open: byStatus.pending + byStatus.assigned + byStatus.processing,
    ...policy.scores(ts),
    avgResponseMin: respN ? Math.round(respSum / respN) : 0,
    avgResolveHours: resolveN ? Number((resolveSum / resolveN).toFixed(1)) : 0,
    trend,
  };
}

module.exports = function register(router, ctx) {
  const { incidents } = require('../lib/incident');
  const { db, json, WAF } = ctx;
  const clean = s => WAF.sanitize(String(s == null ? '' : s));

  const view = t => ({ ...t, service: policy.service(t) });
  const owns = (stu,t) => !!stu && !!stu.studentId && String(t.studentId) === String(stu.studentId);
  function allowed(user, t) {
    if (!user) return false;
    if (user.role === 'admin') return true;
    const area = db.data.users.find(u=>u.username===user.username)?.area;
    return area === '网络中心统筹' || !!area && (area === t.building || area === t.buildingId);
  }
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
    return json(c.res, 200, { ok: true, data: { faultTypes: FAULT_TYPES, statuses: STATUSES, workflow: 2, closeReasons: policy.reasons } });
  });

  /* ---- 学生：我的工单（强校验实名登录身份，防止未登录按手机号遍历他人隐私）---- */
  router.get('/api/tickets/mine', (c) => {
    const stu = c.getStudent(c.req, c.url);
    if (stu) {
      const list = (db.data.tickets || [])
        .filter(t => owns(stu,t))
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
      return json(c.res, 200, { ok: true, data: { list: list.map(view), total: list.length, studentId: stu.studentId } });
    }
    if (c.user) {
      const phone = String(c.query.phone || '').trim();
      if (!/^1\d{10}$/.test(phone)) return json(c.res, 400, { ok: false, error: '请提供有效的 11 位手机号' });
      const list = (db.data.tickets || []).filter(t => allowed(c.user,t) && t.phone === phone)
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
      return json(c.res, 200, { ok: true, data: { list, total: list.length } });
    }
    return json(c.res, 401, { ok: false, error: '请先登录学生实名账号以查看名下工单' });
  });

  /* ---- 学生：工单详情（工单号 + 手机号双重校验）---- */
  router.get('/api/tickets/detail', (c) => {
    const no = String(c.query.no || '').trim();
    const phone = String(c.query.phone || '').trim();
    const t = (db.data.tickets || []).find(x => x.no === no);
    if (!t) return json(c.res, 404, { ok: false, error: '工单不存在，请核对工单号' });
    if (!owns(c.getStudent(c.req,c.url),t) || t.phone !== phone) return json(c.res, 403, { ok: false, error: '手机号与工单不匹配，无法查看' });
    return json(c.res, 200, { ok: true, data: view(t) });
  });

  /* ---- 统计汇总（门户看板 / 大屏）---- */
  router.get('/api/tickets/stats/summary', (c) => {
    const stats = computeStats(db);
    const active = db.data.tickets.filter(t=>['pending','assigned','processing'].includes(t.status)).map(view).sort(policy.compare)
      .map(t=>({ no:t.no,building:t.building,buildingId:t.buildingId,priority:t.priority,status:t.status,
        faultName:faultName(t.faultType),createdAt:t.createdAt }));
    const recent = (db.data.tickets || [])
      .slice().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .slice(0, 10)
      .map(t => ({
        no: t.no, building: t.building, buildingId:t.buildingId,
        faultType: t.faultType, faultName: faultName(t.faultType),
        status: t.status, priority: t.priority, createdAt: t.createdAt,

      }));
    return json(c.res, 200, { ok: true, data: { ...stats, recent, active:active.slice(0,10), localActive:Object.fromEntries(['M1','F1'].map(id=>[id,active.filter(t=>t.buildingId===id).slice(0,4)])), demo:process.env.SWT_MODE==='demo', activity:incidents(db.data.tickets), ts: Date.now() } });
  });

  /* ---- 学生：在线提交工单（需学籍实名登录，身份自动绑定防冒充刷单）---- */
  router.post('/api/tickets', (c) => {
    const stu = c.getStudent(c.req, c.url);
    if (!stu) return json(c.res, 401, { ok: false, error: '请先完成学号实名登录后再提交报修' });

    const b = c.body || {};
    const studentId = stu.studentId;
    const studentName = stu.name;
    const phone = stu.phone;
    const className = stu.className || '计算机223班';
    const buildingId = String(b.buildingId || '').trim();
    const room = String(b.room || '').trim();
    const faultType = String(b.faultType || '').trim();
    const title = String(b.title || '').trim();
    const desc = String(b.desc || '').trim();
    const priority = b.priority === 'urgent' ? 'urgent' : 'normal';
    const bld = (db.data.buildings || []).find(x => x.id === buildingId);
    if (!bld) return json(c.res, 400, { ok: false, error: '请选择有效的宿舍楼栋' });
    if (stu.gender && bld.gender && stu.gender !== bld.gender) {
      return json(c.res, 403, { ok: false, error: `权限拦截：${stu.gender}生实名账号仅可报修${stu.gender}生宿舍楼，不可跨楼栋报修` });
    }
    if (!room || room.length > 10) return json(c.res, 400, { ok: false, error: '请填写宿舍房间号（如 305）' });
    if (!FAULT_KEYS.includes(faultType)) return json(c.res, 400, { ok: false, error: '请选择故障类型' });
    if (title.length < 4 || title.length > 60) return json(c.res, 400, { ok: false, error: '故障标题需 4-60 字' });
    if (desc.length < 10 || desc.length > 500) return json(c.res, 400, { ok: false, error: '故障描述需 10-500 字，越详细修得越快' });

    const now = localTs();
    const dayCompact = dayKey(now).replace(/-/g, '');
    const prefix = 'GX' + dayCompact;
    let maxSeq = 0;
    for (const tk of db.data.tickets || []) {
      const sNo = String(tk.no || '');
      if (sNo.startsWith(prefix)) {
        const n = parseInt(sNo.slice(prefix.length), 10);
        if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
      }
    }
    const no = prefix + String(maxSeq + 1).padStart(3, '0');
    const id = db.nextId('tickets');
    const ticket = {
      id, no, studentId,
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
    let list = db.data.tickets.filter(t => allowed(c.user,t)).map(view);
    if (status) list = list.filter(t => t.status === status);
    if (buildingId) list = list.filter(t => t.buildingId === buildingId);
    if (faultType) list = list.filter(t => t.faultType === faultType);
    if (priority) list = list.filter(t => t.priority === priority);
    if (q) {
      const k = String(q).toLowerCase();
      list = list.filter(t => [t.no, t.studentId, t.title, t.studentName, t.room, t.building, t.assignee]
        .some(v => String(v || '').toLowerCase().includes(k)));
    }
    list.sort(policy.compare);
    const total = list.length;
    const start = (page - 1) * pageSize;
    return json(c.res, 200, { ok: true, data: { list: list.slice(start, start + pageSize), total, page, pageSize } });
  });

  // 即使工单超过一页，待办和回访也按完整授权范围计算。
  router.get('/api/tickets/work/queue', { auth:true }, c => {
    const list = db.data.tickets.filter(t => allowed(c.user,t)).map(view).sort(policy.compare);
    const now=Date.now(), activity=incidents(list,now);
    const records = c.query.tab !== 'followup' ? [] : list.flatMap(t => (t.followUps || []).map(f => ({ ...f, no:t.no })))
      .sort((a,b) => String(b.ts).localeCompare(String(a.ts)));
    const active = list.filter(t=>t.status !== 'closed');
    const compact = t => {
      const {id,no,building,room,priority,title,status,assignee,createdAt,service,faultType,studentName,studentId,updatedAt,resolution} = t;
      const clustered = require('../lib/incident').inWindow(t,now) && !!activity[t.buildingId]?.clusters.some(c=>c.type===faultType);
      return {id,no,building,buildingId:t.buildingId,clustered,room,priority,title,status,assignee,createdAt,service,faultType,studentName,studentId,updatedAt,resolution};
    };
    const data = c.query.tab === 'followup' ? { pending:active.filter(t=>t.status==='resolved').map(t=>({...compact(t),phone:t.phone})), records, ...policy.scores(list) }
      : { list:(c.query.tab==='teacher' ? list : active).map(compact) };
    data.activity=activity;
    if (c.query.tab === 'overview') data.stats = computeStats({data:{tickets:list}});
    return json(c.res,200,{ok:true,data});
  });

  /* ---- 管理：工单详情 ---- */
  router.get('/api/tickets/:id', { auth: true }, (c) => {
    const t = findTicket(c.params.id);
    if (!t) return json(c.res, 404, { ok: false, error: '工单不存在' });
    if (!allowed(c.user,t)) return json(c.res,403,{ok:false,error:'请由所属楼栋负责人处理'});
    return json(c.res, 200, { ok: true, data: view(t) });
  });

  /* ---- 值班老师/管理员：一键接单（认领待派单工单）---- */
  router.put('/api/tickets/:id/claim', { auth: true }, (c) => {
    const t = findTicket(c.params.id);
    if (!t) return json(c.res, 404, { ok: false, error: '工单不存在' });
    if (!allowed(c.user,t)) return json(c.res,403,{ok:false,error:'请由所属楼栋负责人处理'});
    if (t.status !== 'pending') return json(c.res, 400, { ok: false, error: `该工单当前状态为「${t.status}」，已被其他老师接单或处理中` });
    t.assignee = c.user.name;
    t.status = 'assigned';
    addLog(t, c.user.name, '派单', `${c.user.name} 在值班工作台主动接单`);
    db.save();
    return json(c.res, 200, { ok: true, data: view(t) });
  });

  /* ---- 管理：派单 ---- */
  router.put('/api/tickets/:id/assign', { auth: true }, (c) => {
    const t = findTicket(c.params.id);
    if (!t) return json(c.res, 404, { ok: false, error: '工单不存在' });
    if (!allowed(c.user,t)) return json(c.res,403,{ok:false,error:'请由所属楼栋负责人处理'});
    if (!['pending', 'assigned'].includes(t.status)) return json(c.res, 400, { ok: false, error: `当前状态「${t.status}」不可派单` });
    const assignee = String((c.body || {}).assignee || '').trim();
    const tech = (db.data.technicians || []).find(x => x.name === assignee);
    if (!tech) return json(c.res, 400, { ok: false, error: '请选择有效的维修网管' });
    const staff = db.data.users.find(u=>u.name===assignee);
    if (staff && !allowed(staff,t)) return json(c.res,400,{ok:false,error:'请选择本楼栋或统筹维修人员'});
    t.assignee = assignee;
    t.status = 'assigned';
    addLog(t, c.user.name, '派单', `指派给 ${assignee}（${tech.skill}）`);
    db.save();
    return json(c.res, 200, { ok: true, data: view(t) });
  });

  /* ---- 管理：开始处理 / 补充进展 ---- */
  router.put('/api/tickets/:id/progress', { auth: true }, (c) => {
    const t = findTicket(c.params.id);
    if (!t) return json(c.res, 404, { ok: false, error: '工单不存在' });
    if (!allowed(c.user,t)) return json(c.res,403,{ok:false,error:'请由所属楼栋负责人处理'});
    if (!['assigned', 'processing'].includes(t.status)) return json(c.res, 400, { ok: false, error: `当前状态「${t.status}」不可记录进展` });
    if (c.user.role !== 'admin' && t.assignee && t.assignee !== c.user.name) {
      return json(c.res, 403, { ok: false, error: `权限拦截：该工单当前由 ${t.assignee} 负责，仅负责老师或管理员可记录进展` });
    }
    const note = clean(String((c.body || {}).note || '').trim());
    if (!note) return json(c.res, 400, { ok: false, error: '请填写处理进展说明' });
    const first = t.status === 'assigned';
    t.status = 'processing';
    addLog(t, c.user.name, first ? '开始处理' : '补充进展', note);
    db.save();
    return json(c.res, 200, { ok: true, data: view(t) });
  });

  /* ---- 管理：标记解决 ---- */
  router.put('/api/tickets/:id/resolve', { auth: true }, (c) => {
    const t = findTicket(c.params.id);
    if (!t) return json(c.res, 404, { ok: false, error: '工单不存在' });
    if (!allowed(c.user,t)) return json(c.res,403,{ok:false,error:'请由所属楼栋负责人处理'});
    if (!['assigned', 'processing'].includes(t.status)) return json(c.res, 400, { ok: false, error: `当前状态「${t.status}」不可标记解决` });
    if (c.user.role !== 'admin' && t.assignee && t.assignee !== c.user.name) {
      return json(c.res, 403, { ok: false, error: `权限拦截：该工单当前由 ${t.assignee} 负责，仅负责老师或管理员可标记解决` });
    }
    const resolution = clean(String((c.body || {}).resolution || '').trim());
    if (resolution.length < 5) return json(c.res, 400, { ok: false, error: '请填写解决方案（至少 5 字），便于回访与知识沉淀' });
    t.resolution = resolution;
    t.status = 'resolved';
    addLog(t, c.user.name, '标记解决', resolution);
    db.save();
    return json(c.res, 200, { ok: true, data: view(t) });
  });

  /* ---- 管理：手动关闭（如无效工单）---- */
  router.put('/api/tickets/:id/close', { auth: true, roles: ['admin'] }, (c) => {
    const t = findTicket(c.params.id);
    if (!t) return json(c.res, 404, { ok: false, error: '工单不存在' });
    if (!allowed(c.user,t)) return json(c.res,403,{ok:false,error:'请由所属楼栋负责人处理'});
    if (t.status === 'closed') return json(c.res, 400, { ok: false, error: '工单已关闭' });
    const reason = c.body?.reason;
    const note = clean(String(c.body?.note || '').trim()).slice(0,300);
    if (!policy.reasons.includes(reason) || !note) return json(c.res,400,{ok:false,error:'请选择关闭类型并填写原因'});
    t.status = 'closed';
    addLog(t, c.user.name, '关闭工单', reason + ' · ' + note);
    t.logs.at(-1).reason = reason;
    db.save();
    return json(c.res, 200, { ok: true, data: view(t) });
  });

  // 只有明确确认修好的回访可以归档；旧页面和过期详情不能替新一轮维修做确认。
  router.post('/api/tickets/:id/followup', (c) => {
    const t = findTicket(c.params.id);
    const stu = c.getStudent(c.req, c.url);
    if (!t || !(c.user ? allowed(c.user,t) : owns(stu,t))) {
      return json(c.res,403,{ok:false,error:'仅本人或所属值班人员可确认维修'});
    }
    const b = c.body || {};
    if (t.status !== 'resolved' || b.revision !== (t.logs || []).length) {
      return json(c.res,409,{ok:false,error:'工单已变化，请刷新后重新确认'});
    }
    const channel = c.user ? 'admin' : 'student';
    const by = c.user ? c.user.name : stu.name;
    const comment = clean(String(b.comment || '').trim()).slice(0,200);
    if (b.result === 'rework') {
      if (!comment) return json(c.res,400,{ok:false,error:'请填写未修好的原因'});
      const previous = t.resolution;
      t.status = t.assignee ? 'processing' : 'pending';
      t.resolution = '';
      addLog(t, by, '申请返工', comment);
      Object.assign(t.logs.at(-1), {channel,previous});
      db.save();
      return json(c.res,200,{ok:true,data:view(t)});
    }
    if (b.result !== 'fixed') return json(c.res,400,{ok:false,error:'请先确认维修结果'});
    const rating = Number(b.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) return json(c.res,400,{ok:false,error:'请给出 1-5 星评分'});
    if (c.user && !comment) return json(c.res,400,{ok:false,error:'代访请记录确认情况'});
    const now = localTs();
    t.followUps = t.followUps || [];
    t.followUps.push({ ts: now, by, channel, rating, comment });
    addLog(t, by, channel === 'student' ? '学生回访' : '工作人员代访', `评分${rating}星`);
    t.status = 'closed';
    addLog(t, c.user ? c.user.name : '系统', '关闭工单', '回访完成，归档');
    db.save();
    return json(c.res, 200, { ok: true, data: view(t) });
  });
};

module.exports.FAULT_TYPES = FAULT_TYPES;
module.exports.STATUSES = STATUSES;
module.exports.computeStats = computeStats;