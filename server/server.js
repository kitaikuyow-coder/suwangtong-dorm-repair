'use strict';
/**
 * 宿网通 · 校园宿舍网络故障报修工单系统 —— 服务入口
 * 架构：零依赖 Node 内置 http 服务 = 静态托管 + JSON API + 全局 WAF + 审计中间件
 * 启动：node server/server.js  （或双击项目根目录 start.bat）
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { exec } = require('child_process');

const { db, sha256, ROOT } = require('./lib/db');
const {CommitGate}=require('./lib/commit');
const gate=new CommitGate(db);
const Router = require('./lib/router');
const WAF = require('./lib/security');

const isolatedDemo = process.env.SWT_MODE === 'demo';
const bindHost = isolatedDemo ? '127.0.0.1' : '0.0.0.0';
let PORT = Number(process.env.PORT || (isolatedDemo ? 8090 : 8080));
const PUBLIC_DIR = path.join(ROOT, 'public');
const TOKEN_TTL = 8 * 60 * 60 * 1000; // 会话 8 小时

/* ---------------- 会话管理（内存态，重启即失效，教学演示足够） ---------------- */
const sessions = new Map(); // token -> { username, name, role, expires }

function issueToken(user) {
  // 顺带清理过期会话，避免长时间运行内存缓慢膨胀
  for (const [k, v] of sessions) if (v.expires < Date.now()) sessions.delete(k);
  const token = crypto.randomBytes(24).toString('hex');
  sessions.set(token, {
    username: user.username,
    name: user.name,
    role: user.role,
    expires: Date.now() + TOKEN_TTL,
  });
  return token;
}

function getUser(req, url) {
  const h = req.headers['authorization'] || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : (url.searchParams.get('token') || '');
  if (!token) return null;
  const s = sessions.get(token);
  if (!s || s.expires < Date.now()) {
    sessions.delete(token);
    return null;
  }
  return s;
}

function deleteSession(req, url) {
  const h = req.headers['authorization'] || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : (url.searchParams.get('token') || '');
  if (token) sessions.delete(token);
}

/* ---------------- 学生实名会话管理（独立于管理员会话，24h TTL） ---------------- */
const studentSessions = new Map(); // token -> { studentId, expires }
const STUDENT_TTL = 24 * 60 * 60 * 1000;

function issueStudentToken(stu) {
  for (const [k, v] of studentSessions) if (v.expires < Date.now()) studentSessions.delete(k);
  const token = 'stu_' + crypto.randomBytes(24).toString('hex');
  studentSessions.set(token, { studentId: stu.studentId, expires: Date.now() + STUDENT_TTL });
  return token;
}

function getStudent(req, url) {
  const token = String(req.headers['x-student-token'] || url.searchParams.get('studentToken') || '').trim();
  if (!token) return null;
  const s = studentSessions.get(token);
  if (!s || s.expires < Date.now()) {
    studentSessions.delete(token);
    return null;
  }
  return (db.data.students || []).find(x => x.studentId === s.studentId) || null;
}

function deleteStudentSession(req, url) {
  const token = String(req.headers['x-student-token'] || url.searchParams.get('studentToken') || '').trim();
  if (token) studentSessions.delete(token);
}

/* --------------- 登录限流（弱口令爆破防护 ·【恒心】可靠性演示） --------------- */
const loginFails = new Map(); // key -> { fails, lockedUntil }
function recordLoginFail(key) {
  const rec = loginFails.get(key) || { fails: 0, lockedUntil: 0 };
  rec.fails += 1;
  if (rec.fails >= 5) {
    rec.lockedUntil = Date.now() + 10 * 60 * 1000; // 锁定 10 分钟
    rec.fails = 0;
  }
  loginFails.set(key, rec);
}
function loginLimiter(key) {
  const rec = loginFails.get(key);
  if (rec && rec.lockedUntil > Date.now()) {
    return { blocked: true, waitSec: Math.ceil((rec.lockedUntil - Date.now()) / 1000) };
  }
  return { blocked: false, waitSec: 0 };
}
/** 登录成功后清空失败计数（此前缺失：成功后计数残留会导致误锁定） */
function clearLoginFails(key) {
  loginFails.delete(key);
}

/* ------------------------------- 路由装配 ------------------------------- */
const router = new Router();
const preview = require('./routes/preview');
const ctxBase = {
  previewEnabled:()=>preview.enabled(db),
  db, sha256, WAF, json,
  issueToken, getUser, deleteSession,
  issueStudentToken, getStudent, deleteStudentSession,
  recordLoginFail, loginLimiter, clearLoginFails,
};

if (isolatedDemo && process.env.SWT_PREVIEW==='1') preview.register(router,ctxBase);
require('./routes/auth')(router, ctxBase);
require('./routes/studentAuth')(router, ctxBase);
require('./routes/tickets')(router, ctxBase);
require('./routes/content')(router, ctxBase);
require('./routes/buildings')(router, ctxBase);
require('./routes/network')(router, ctxBase);
require('./routes/diagnose')(router, ctxBase);
require('./routes/ai')(router, ctxBase);
require('./routes/guides')(router, ctxBase);
require('./routes/audit')(router, ctxBase);

/* ------------------------------- 响应工具 ------------------------------- */
function json(res, code, payload) {
  if (res.deferJSON) { res.statusCode=code; res.reply={code,payload}; return; }
  const buf = Buffer.from(JSON.stringify(payload));
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': buf.length,
    'Cache-Control': 'no-store',
  });
  res.end(buf);
}

function clientIp(req) {
  return String(req.socket.remoteAddress || 'unknown')
    .replace('::ffff:', '').replace('::1', '127.0.0.1');
}

function redactPayload(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(redactPayload);
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (/password|idcard|secret|token/i.test(k)) out[k] = '***';
    else out[k] = (v && typeof v === 'object') ? redactPayload(v) : v;
  }
  return out;
}

const POLL_GET_PATHS = new Set([
  '/api/network/topology',
  '/api/network/health',
  '/api/buildings',
  '/api/tickets/stats/summary',
  '/api/tickets/work/queue',
  '/api/security/events',
  '/api/security/radar',
  '/api/duty-roster',
]);

/* ---------------------------- 静态资源托管 ---------------------------- */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function serveStatic(req, res, pathname) {
  let rel = pathname;
  if (rel === '/') rel = '/index.html';
  if (rel === '/admin') rel = '/admin.html';
  if (rel === '/noc') rel = '/noc.html';
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (file !== PUBLIC_DIR && !file.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403); res.end('Forbidden');
    return;
  }
  // 协商缓存：文件变更即刻生效（开发/答辩改稿友好），未变更返回 304
  fs.stat(file, (err, st) => {
    if (err || st.isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<meta charset="utf-8"><body style="font-family:sans-serif;background:#F9F8F4;color:#1F2D3D;display:grid;place-items:center;height:100vh"><div><h1 style="font-size:56px;margin:0">404</h1><p>页面不存在，请从 <a href="/">门户首页</a> 重新进入。</p></div></body>');
      return;
    }
    const mtime = st.mtime.toUTCString();
    if (req.headers['if-modified-since'] === mtime) {
      res.writeHead(304); res.end();
      return;
    }
    fs.readFile(file, (err2, buf) => {
      if (err2) {
        res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<meta charset="utf-8"><body style="font-family:sans-serif;background:#F9F8F4;color:#1F2D3D;display:grid;place-items:center;height:100vh"><div><h1 style="font-size:56px;margin:0">404</h1><p>页面不存在，请从 <a href="/">门户首页</a> 重新进入。</p></div></body>');
        return;
      }
      const ext = path.extname(file).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
        'Last-Modified': mtime,
      });
      res.end(buf);
    });
  });
}

/* ------------------------------ API 主流程 ------------------------------ */
async function handleApi(req, res, url, pathname, started) {
  const method = req.method.toUpperCase();
  const ip = clientIp(req);

  // 1) 读取请求体（上限 1MB）
  let body = null;
  if (method === 'POST' || method === 'PUT' || method === 'DELETE') {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 1024 * 1024) {
        return json(res, 413, { ok: false, error: '请求体超过 1MB 限制' });
      }
      chunks.push(chunk);
    }
    const raw = Buffer.concat(chunks).toString('utf8').trim();
    if (raw) {
      try { body = JSON.parse(raw); } catch { return json(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    }
  }

  const readOnly = method==='GET' && POLL_GET_PATHS.has(pathname);
  const direct = pathname==='/api/audit/export';
  res.deferJSON=!direct;
  try {
    await gate.execute(()=>dispatch(req,res,url,pathname,started,method,ip,body),readOnly);
  } catch(err) {
    res.deferJSON=false;
    console.error('[api] 处理或提交失败',err.code || err.name);
    if (!res.headersSent) return json(res,503,{ok:false,error:'操作未确认，请先刷新核对记录，再决定是否重试。'});
    return;
  }
  res.deferJSON=false;
  if(res.reply) return json(res,res.reply.code,res.reply.payload);
}
async function dispatch(req,res,url,pathname,started,method,ip,body) {
  // 2) 全局 WAF：对写请求体与查询串做注入特征扫描（工单/公告等所有写接口均受保护）
  if (method !== 'GET') {
    const hit = WAF.scanAll(body ? JSON.stringify(body) : '') || WAF.scanAll(url.search || '');
    if (hit) {
      const safeBody = body ? JSON.stringify(redactPayload(body)) : '';
      db.data.securityEvents.unshift({
        id: db.nextId('securityEvents'),
        ts: new Date().toISOString(),
        type: hit.kind,
        ruleId: hit.id,
        ruleName: hit.name,
        severity: hit.severity,
        sourceIp: ip,
        target: pathname,
        payload: String(safeBody || url.search).slice(0, 200),
        action: 'blocked',
      });
      if (db.data.securityEvents.length > 500) db.data.securityEvents.length = 500;
      db.save();
      return json(res, 403, {
        ok: false,
        blocked: hit,
        error: `WAF 拦截：请求命中安全规则 ${hit.id}（${hit.name}），已写入安全事件库`,
      });
    }
  }

  // 3) 路由匹配与鉴权
  const matched = router.match(method, pathname);
  if (!matched) {
    return json(res, 404, { ok: false, error: `接口不存在：${method} ${pathname}` });
  }
  const user = getUser(req, url);
  if (matched.route.auth && !user) {
    return json(res, 401, { ok: false, error: '未登录或会话已过期，请重新登录' });
  }
  if (matched.route.roles && (!user || !matched.route.roles.includes(user.role))) {
    return json(res, 403, { ok: false, error: '权限不足：仅管理员可执行此操作' });
  }

  // 4) 执行控制器
  const ctx = {
    ...ctxBase,
    req, res, url, ip, body, user,
    params: matched.params,
    query: Object.fromEntries(url.searchParams.entries()),
  };
  await matched.route.handler(ctx);

  // 5) 审计日志（【恒心·砺学】：剔除凭据；跳过高频只读轮询以防磁盘频繁同步覆写）
  if (!(method === 'GET' && POLL_GET_PATHS.has(pathname))) {
    const safeSearch = new URLSearchParams(url.search);
    safeSearch.delete('token');
    safeSearch.delete('studentToken');
    const qs = safeSearch.toString();
    const stu = getStudent(req, url);
    db.pushAudit({
      id: db.nextId('auditLogs'),
      ts: new Date().toISOString(),
      user: user ? user.username : (stu ? `stu:${stu.studentId}` : 'guest'),
      method,
      path: pathname + (qs ? '?' + qs : ''),
      status: res.statusCode,
      ms: Date.now() - started,
      ip,
    });
  }
}

/* -------------------------------- 启动 -------------------------------- */
const server = http.createServer(async (req, res) => {
  const started = Date.now();
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400); res.end('Bad Request');
    return;
  }

  try {
    if (pathname === '/api/health') {
      return json(res, 200, {
        ok: true,
        data: { preview:preview.enabled(db), mode: isolatedDemo ? 'demo' : 'standard', uptime: Math.round(process.uptime()), ts: Date.now(), sync: gate.state, storage: {engine:db.engine,version:db.mysqlInfo?.version,tables:db.mysqlInfo?.tables} },
      });
    }
    if (pathname.startsWith('/api/')) {
      await handleApi(req, res, url, pathname, started);
      return;
    }
    serveStatic(req, res, pathname);
  } catch (err) {
    console.error('[server] 未捕获异常：', err);
    if (!res.headersSent) json(res, 500, { ok: false, error: '服务器内部错误：' + err.message });
  }
});

function openBrowser(url) {
  const cmd = process.platform === 'win32' ? `start "" "${url}"`
    : process.platform === 'darwin' ? `open "${url}"`
      : `xdg-open "${url}"`;
  exec(cmd, () => { /* 打开失败不影响服务 */ });
}

function announce() {
  console.log('──────────────────────────────────────────────');
  console.log('  宿网通 · 校园宿舍网络故障报修工单系统');
  if (db.engine === 'mysql' && db.mysqlInfo) {
    console.log(`  数据存储：   MySQL ${db.mysqlInfo.version} (${db.mysqlInfo.host} / ${db.mysqlInfo.database})`);
  } else {
    console.log('  数据存储：   本机演示 · 独立 JSON 数据');
  }
  console.log(`  服务已启动： http://127.0.0.1:${PORT}`);
  console.log(`  学生门户：   http://127.0.0.1:${PORT}/`);
  console.log(`  后台管理：   http://127.0.0.1:${PORT}/admin.html`);
  console.log(`  工单大屏：   http://127.0.0.1:${PORT}/noc.html`);
  console.log(isolatedDemo ? '  本机演示 · 独立 JSON 数据' : '  常规服务 · 模拟短信已关闭');
  console.log('──────────────────────────────────────────────');
  console.log('  学生学号  910000055   密码  123456');
  console.log('  管理员    admin       密码  admin123');
  console.log('  演示期间请保留此窗口，结束后关闭即可。');
  if (process.env.OPEN_BROWSER) openBrowser(`http://127.0.0.1:${PORT}/`);
}

// 端口被占用时自动顺延（最多 +30），避免双击启动因 8080 被占而崩溃
let portTries = 0;
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE' && portTries < 30) {
    portTries += 1;
    console.log(`[server] 端口 ${PORT} 被占用，尝试 ${PORT + 1} …`);
    PORT += 1;
    setTimeout(() => server.listen(PORT, bindHost, announce), 120);
  } else {
    console.error('[server] 启动失败：', err.message);
    process.exit(1);
  }
});

(async () => {
  await db.connectMysql();
  gate.state.blocked=db.engine==='json-fallback';
  let probing=false;
  setInterval(async()=>{
    if (probing || (!db._mysql && !gate.state.blocked)) return;
    probing=true;
    try {
      if (gate.state.blocked) await gate.recover();
      else await gate.run(async()=>{
        try { await db._mysql.pool.query('SELECT 1'); }
        catch { gate.state.blocked=true; gate.state.lastFailure=Date.now(); }
      });
    } catch { console.warn('[db] 等待下一次恢复核对'); }
    finally { probing=false; }
  },15000).unref();
  server.listen(PORT, bindHost, announce);
})();

/** 优雅退出：确保数据与 MySQL 事务完整落盘（【恒心】） */
async function shutdown(signal) {
  console.log(`\n[server] 收到 ${signal}，正在同步数据库并退出…`);
  await new Promise(done=>server.close(done));
  await gate.tail;
  try { await db.close(); } catch (e) { console.error('[db] 落盘失败：', e.message); }
  process.exit(0);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
