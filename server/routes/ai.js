'use strict';
/**
 * 宿网通 · AI 报修助手「小宿」
 * 三路融合应答：① 手机号 → 实时工单进度；② 楼栋名 → 网络状态；③ 关键词加权检索知识库。
 * 纯本地规则实现，零外部依赖，离线可演示。
 */

const STATUS_NAME = { pending: '待派单', assigned: '已派单', processing: '处理中', resolved: '已解决', closed: '已关闭' };
const CHIPS = ['怎么报修', 'WiFi连不上', '认证页面打不开', '查工单 13812345678', '男生宿舍楼网络状态', '响应时限'];

module.exports = function register(router, ctx) {
  const { db, json } = ctx;

  function kbSearch(q) {
    const ql = q.toLowerCase();
    let best = null, bestScore = 0;
    for (const item of db.data.knowledge || []) {
      let score = 0;
      for (const k of item.keywords || []) if (ql.includes(String(k).toLowerCase())) score += k.length + 1;
      if (ql.includes(String(item.q || '').toLowerCase())) score += item.q.length + 2;
      if (score > bestScore) { bestScore = score; best = item; }
    }
    return bestScore > 0 ? best : null;
  }

  router.get('/api/ai/ask', (c) => {
    const q = String(c.query.q || '').trim();
    if (!q) return json(c.res, 400, { ok: false, error: '请输入问题' });

    /* ① 手机号 → 工单进度（登录本人/后台返回完整明细，游客返回脱敏进度概览） */
    const pm = q.match(/1\d{10}/);
    if (pm) {
      const phone = pm[0];
      const stu = c.getStudent(c.req, c.url);
      const isOwnerOrStaff = !!(c.user || (stu && stu.phone === phone));
      const maskedPhone = phone.slice(0, 3) + '****' + phone.slice(-4);
      const list = (db.data.tickets || []).filter(t => t.phone === phone)
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
      if (list.length) {
        const lines = list.map(t => isOwnerOrStaff
          ? `· ${t.no}「${t.title}」— ${STATUS_NAME[t.status] || t.status}${t.assignee ? '（' + t.assignee + '）' : ''}`
          : `· ${t.no}（${t.building}）— ${STATUS_NAME[t.status] || t.status}`);
        const tip = isOwnerOrStaff
          ? '在门户「我的工单」可查看完整流转时间线；「已解决」的工单还可以打分回访。'
          : '为保护同学隐私，游客模式仅显示脱敏工单状态；请登录对应学号后在「我的工单」查看完整详情与回访。';
        const answer = `查到手机号 ${maskedPhone} 名下 ${list.length} 张工单：\n${lines.join('\n')}\n\n${tip}`;
        return json(c.res, 200, { ok: true, data: { answer, type: 'ticket', links: [], suggestions: ['怎么报修', '回访评价', '响应时限'] } });
      }
      return json(c.res, 200, { ok: true, data: { answer: `未查到手机号 ${maskedPhone} 名下的工单。可能尚未提交，或提交时用了其他号码。可在「在线报修」新建工单，系统会生成工单号供你跟踪。`, type: 'fallback', links: [], suggestions: ['怎么报修', 'WiFi连不上'] } });
    }

    /* ② 楼栋名 → 网络状态 */
    const bld = (db.data.buildings || []).find(b => q.includes(b.name) || q.includes(b.name.replace('楼', '')) || (b.id === 'M1' && /男寝|男生/.test(q)) || (b.id === 'F1' && /女寝|女生/.test(q)));
    if (bld) {
      const open = (db.data.tickets || []).filter(t => t.buildingId === bld.id && !['closed', 'resolved'].includes(t.status)).length;
      const st = bld.status === 'normal' ? '运行正常' : bld.status === 'warning' ? '部分告警' : '故障抢修中';
      const answer = `${bld.name}（${bld.gender}生宿舍，${bld.floors}层/${bld.rooms}间）当前网络${st}：\n· 在线率 ${bld.online}% ｜ 时延 ${bld.latency}ms ｜ 丢包 ${bld.loss}%\n· 面板AP ${bld.apCount} 个 ｜ 楼层交换机 ${bld.switchCount} 台\n· 在办工单 ${open} 张\n${bld.note}。如需报修可在状态图点击该楼「一键报修」。`;
      return json(c.res, 200, { ok: true, data: { answer, type: 'building', links: [], suggestions: ['怎么报修', 'WiFi连不上', '响应时限'] } });
    }

    /* ③ 知识库检索 */
    const hit = kbSearch(q);
    if (hit) {
      return json(c.res, 200, { ok: true, data: { answer: hit.answer, type: 'kb', links: hit.links || [], suggestions: CHIPS.slice(0, 4) } });
    }

    /* ④ 兜底 */
    return json(c.res, 200, {
      ok: true,
      data: {
        answer: '我是报修助手小宿，可以帮你：查询工单进度（发送手机号）、了解楼栋网络状态（如"男生宿舍"或"女生宿舍"）、解答 WiFi/网线/认证/网速常见问题。\n\n如果问题紧急，可直接在「在线报修」提交工单并勾选"紧急"，或拨打网络中心热线 0512-58981234。',
        type: 'fallback', links: [], suggestions: CHIPS,
      },
    });
  });
};