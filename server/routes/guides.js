'use strict';
/**
 * 宿网通 · 自助排查指南路由
 * 指南列表 / 详情 / 学完打卡（学习人次统计）。结构与微课堂一致，前端复用逐课学习+测验交互。
 */

module.exports = function register(router, ctx) {
  const { db, json } = ctx;

  const BASE_GUIDE_STATS = { total: 1316, byGuide: { 1: 418, 2: 286, 3: 364, 4: 248 } };
  function ensureStats() {
    if (!db.data.guideStats || !db.data.guideStats.total) {
      db.data.guideStats = { total: BASE_GUIDE_STATS.total, byGuide: { ...BASE_GUIDE_STATS.byGuide } };
    }
    return db.data.guideStats;
  }

  router.get('/api/guides', (c) => {
    const stats = ensureStats();
    const list = (db.data.guides || []).map(g => ({
      id: g.id, tag: g.tag, color: g.color, title: g.title,
      minutes: g.minutes, summary: g.summary, quizCount: (g.quiz || []).length,
      done: stats.byGuide[g.id] || 0,
    }));
    return json(c.res, 200, { ok: true, data: { list, learningCount: stats.total } });
  });

  router.get('/api/guides/:id', (c) => {
    const g = (db.data.guides || []).find(x => String(x.id) === String(c.params.id));
    if (!g) return json(c.res, 404, { ok: false, error: '指南不存在' });
    return json(c.res, 200, { ok: true, data: g });
  });

  router.post('/api/guides/:id/complete', (c) => {
    const g = (db.data.guides || []).find(x => String(x.id) === String(c.params.id));
    if (!g) return json(c.res, 404, { ok: false, error: '指南不存在' });
    const stats = ensureStats();
    stats.total += 1;
    stats.byGuide[g.id] = (stats.byGuide[g.id] || 0) + 1;
    db.save();
    return json(c.res, 200, { ok: true, data: { learningCount: stats.total, done: stats.byGuide[g.id] } });
  });
};