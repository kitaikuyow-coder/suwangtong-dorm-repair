'use strict';
/**
 * 宿网通 · 宿舍楼栋网络状态路由
 * 提供全校 2 栋宿舍楼（男生宿舍楼 M1 / 女生宿舍楼 F1）的实时网络指标与故障状态，供门户状态图与一键报修使用。
 */

/** 在种子基线上叠加轻微抖动，营造"实时"观感（不改变故障定性） */
function jitter(base, amp, min, max) {
  const v = base + (Math.random() - 0.5) * amp;
  return Number(Math.min(max, Math.max(min, v)).toFixed(1));
}

module.exports = function register(router, ctx) {
  const { db, json } = ctx;

  router.get('/api/buildings', (c) => {
    const incidents = require('../lib/incident').incidents(db.data.tickets);
    const list = (db.data.buildings || []).map(b => ({
      ...b, activity:incidents[b.id],
      live: {
        online: b.status === 'fault' ? jitter(b.online, 3, 60, 90) : jitter(b.online, 0.6, 90, 100),
        latency: jitter(b.latency, b.status === 'normal' ? 3 : 10, 2, 120),
        loss: jitter(b.loss, b.status === 'normal' ? 0.2 : 1, 0, 12),
      },
    }));
    const fault = list.filter(b => b.status === 'fault').length;
    const warning = list.filter(b => b.status === 'warning').length;
    return json(c.res, 200, {
      ok: true,
      data: {
        list, fault, warning, normal: list.length - fault - warning,
        center: { name: '网络中心', location: '图文信息楼3楼', x: 800, y: 230, w: 150, h: 140 },
        ts: Date.now(),
      },
    });
  });

  router.get('/api/buildings/:id', (c) => {
    const b = (db.data.buildings || []).find(x => x.id === c.params.id);
    if (!b) return json(c.res, 404, { ok: false, error: '楼栋不存在' });
    return json(c.res, 200, { ok: true, data: b });
  });
};