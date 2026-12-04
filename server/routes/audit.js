'use strict';
/**
 * 宿网通 · 审计日志路由
 * 分页检索 + CSV 导出（带 BOM，Excel 打开中文不乱码）
 */
module.exports = function register(router, ctx) {
  const { db, json } = ctx;

  router.get('/api/audit', { auth: true, roles: ['admin'] }, (c) => {
    const { q, user, page = '1', pageSize = '20' } = c.query;
    let rows = [...db.data.auditLogs].reverse(); // 最新在前
    if (user) rows = rows.filter(r => r.user === user);
    if (q) rows = rows.filter(r => (r.path + r.method).toLowerCase().includes(q.toLowerCase()));
    const p = Math.max(1, parseInt(page, 10) || 1);
    const ps = Math.max(1, Math.min(100, parseInt(pageSize, 10) || 20));
    return json(c.res, 200, {
      ok: true,
      data: {
        total: rows.length,
        page: p,
        pageSize: ps,
        list: rows.slice((p - 1) * ps, p * ps),
      },
    });
  });

  /** 导出：GET /api/audit/export?token=xxx（下载场景以 query 传令牌，支持 q/user 过滤与公式注入防护） */
  router.get('/api/audit/export', { auth: true, roles: ['admin'] }, (c) => {
    const { q, user } = c.query;
    let rows = [...db.data.auditLogs].reverse();
    if (user) rows = rows.filter(r => r.user === user);
    if (q) rows = rows.filter(r => (r.path + r.method).toLowerCase().includes(q.toLowerCase()));
    const head = '时间,用户,方法,路径,状态码,耗时(ms),来源IP';
    const csvCell = (v) => {
      let s = String(v == null ? '' : v);
      if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
      return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = rows.map(r =>
      [r.ts, r.user, r.method, r.path, r.status, r.ms, r.ip]
        .map(csvCell)
        .join(',')
    );
    const csv = '\uFEFF' + head + '\n' + lines.join('\n');
    const buf = Buffer.from(csv, 'utf8');
    c.res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="audit-log.csv"',
      'Content-Length': buf.length,
    });
    c.res.end(buf);
  });
};
