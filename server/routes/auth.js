'use strict';
/**
 * 宿网通 · 认证路由
 * 登录（加盐哈希校验 + 弱口令爆破限流）/ 会话信息 / 注销
 */
module.exports = function register(router, ctx) {
  const { db, sha256, json } = ctx;

  router.post('/api/auth/login', (c) => {
    const { username, password } = c.body || {};
    if (!username || !password) {
      return json(c.res, 400, { ok: false, error: '请输入用户名和密码' });
    }
    const key = c.ip + '|' + username;
    const limit = c.loginLimiter(key);
    if (limit.blocked) {
      db.data.securityEvents.unshift({
        id: db.nextId('securityEvents'),
        ts: new Date().toISOString(),
        type: 'bruteforce',
        ruleId: 'R-AUTH-001',
        ruleName: '弱口令爆破防护（登录限流锁定）',
        severity: '中危',
        sourceIp: c.ip,
        target: '/api/auth/login',
        payload: `账号 ${username} 连续失败触发 10 分钟锁定`,
        action: 'blocked',
      });
      db.save();
      return json(c.res, 429, {
        ok: false,
        error: `失败次数过多，账号已临时锁定 ${limit.waitSec} 秒（防爆破保护）`,
      });
    }
    const user = db.data.users.find(u => u.username === username);
    const pass = user && user.passwordHash === sha256((user.salt || '') + password);
    if (!user || !pass) {
      c.recordLoginFail(key);
      return json(c.res, 401, { ok: false, error: '用户名或密码错误（连续 5 次失败将临时锁定）' });
    }
    c.clearLoginFails(key);
    const token = c.issueToken(user);
    return json(c.res, 200, {
      ok: true,
      data: { token, user: { username: user.username, name: user.name, role: user.role } },
    });
  });

  router.get('/api/auth/me', { auth: true }, (c) => {
    return json(c.res, 200, { ok: true, data: c.user });
  });

  router.post('/api/auth/logout', (c) => {
    c.deleteSession(c.req, c.url);
    return json(c.res, 200, { ok: true, data: { bye: true } });
  });
};
