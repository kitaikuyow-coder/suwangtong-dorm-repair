'use strict';
/**
 * 宿网通 · 内容路由
 * 门户看板汇总 / 网络公告 CRUD / 文明上网倡议签署 / 维修网管名录
 */
const { computeStats } = require('./tickets');

function pad(n) { return String(n).padStart(2, '0'); }
function stamp(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

module.exports = function register(router, ctx) {
  const { db, json, WAF } = ctx;
  const clean = s => WAF.sanitize(String(s == null ? '' : s));

  /* ---- 门户看板汇总 ---- */
  router.get('/api/dashboard/summary', (c) => {
    const s = db.data.stats || {};
    const st = computeStats(db);
    const pledges = db.data.pledges || { initialCount: 0, list: [] };
    return json(c.res, 200, {
      ok: true,
      data: {
        preview: c.previewEnabled(), demoMode: process.env.SWT_MODE === 'demo',
        hero: s.hero || {},
        sla: s.sla || {},
        facts: s.facts || {},
        ticketStats: {
          total: st.total, open: st.open, pending: st.pending, processing: st.processing,
          confirmed: st.confirmed, valid: st.valid, ratingCount: st.ratingCount, resolvedRate: st.resolvedRate, satisfaction: st.satisfaction, todayNew: st.todayNew,
          avgResponseMin: st.avgResponseMin, avgResolveHours: st.avgResolveHours,
        },
        announcementCount: (db.data.announcements || []).length,
        pledgeCount: (pledges.initialCount || 0) + (pledges.list || []).length,
      },
    });
  });

  /* ---- 网络公告 ---- */
  router.get('/api/announcements', (c) => {
    const list = (db.data.announcements || []).slice()
      .sort((a, b) => String(b.ts).localeCompare(String(a.ts)));
    return json(c.res, 200, { ok: true, data: { list, total: list.length } });
  });

  router.post('/api/announcements', { auth: true, roles: ['admin'] }, (c) => {
    const b = c.body || {};
    const title = clean(String(b.title || '').trim());
    const body = clean(String(b.body || '').trim());
    const level = b.level === 'important' ? 'important' : 'normal';
    const publisher = clean(String(b.publisher || '').trim()) || c.user.name;
    if (title.length < 4 || title.length > 80) return json(c.res, 400, { ok: false, error: '公告标题需 4-80 字' });
    if (body.length < 10 || body.length > 1000) return json(c.res, 400, { ok: false, error: '公告正文需 10-1000 字' });
    const row = { id: db.nextId('announcements'), title, body, level, publisher, ts: stamp() };
    db.data.announcements.unshift(row);
    db.save();
    return json(c.res, 200, { ok: true, data: row });
  });

  router.delete('/api/announcements/:id', { auth: true, roles: ['admin'] }, (c) => {
    const arr = db.data.announcements || [];
    const i = arr.findIndex(x => String(x.id) === String(c.params.id));
    if (i < 0) return json(c.res, 404, { ok: false, error: '公告不存在' });
    arr.splice(i, 1);
    db.save();
    return json(c.res, 200, { ok: true, data: { deleted: true } });
  });

  /* ---- 文明上网倡议 ---- */
  router.get('/api/pledge', (c) => {
    const p = db.data.pledges || { initialCount: 0, list: [] };
    const list = (p.list || []).slice().sort((a, b) => String(b.ts).localeCompare(String(a.ts))).slice(0, 12);
    return json(c.res, 200, { ok: true, data: { count: (p.initialCount || 0) + (p.list || []).length, list } });
  });

  router.post('/api/pledge', (c) => {
    const b = c.body || {};
    const name = clean(String(b.name || '').trim());
    const grade = clean(String(b.grade || '').trim());
    if (name.length < 2 || name.length > 20) return json(c.res, 400, { ok: false, error: '请填写真实姓名（2-20 字）' });
    const p = db.data.pledges || (db.data.pledges = { initialCount: 0, list: [] });
    p.list = p.list || [];
    const row = { id: db.nextId('pledges'), name, grade, ts: new Date().toISOString() };
    p.list.push(row);
    db.save();
    return json(c.res, 200, { ok: true, data: { count: (p.initialCount || 0) + p.list.length, row } });
  });

  /* ---- 维修网管名录（派单下拉用）---- */
  router.get('/api/technicians', { auth: true }, (c) => {
    return json(c.res, 200, { ok: true, data: { list: db.data.technicians || [] } });
  });

  /* ---- 今日值班老师与维护团队（实时聚合工单接单状态）---- */
  router.get('/api/duty-roster', (c) => {
    const statusLabel = { pending: '待派单', assigned: '已派单', processing: '处理中', resolved: '待确认', closed: '已关闭' };
    const tickets = db.data.tickets || [];
    const list = (db.data.technicians || []).map(tech => {
      const mine = tickets.filter(t => t.assignee === tech.name);
      const active = mine.filter(t => !['resolved', 'closed'].includes(t.status))
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
      const doneCount = mine.filter(t => t.status === 'closed' && t.followUps?.length).length;
      const top = active[0];
      return {
        id: tech.id, name: tech.name, title: tech.title, area: tech.area, shift: tech.shift,
        activeCount: active.length,
        doneCount,
        status: active.length ? 'busy' : 'standby',
        statusText: active.length ? '已接单' : '值班待命',
        currentTicket: top ? `已接工单：${top.no}（${statusLabel[top.status] || top.status}）` : '暂无在办工单',
      };
    });
    return json(c.res, 200, { ok: true, data: { list } });
  });
};