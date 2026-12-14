'use strict';
/**
 * 宿网通 · 学生学籍实名认证路由（v1.4.0）
 * 功能：学号密码登录 / 手机验证码登录 / 学籍对照表+身份证唯一性核验注册 / 手机验证码找回学号与重置密码
 * 安全：加盐 SHA-256 存口令与身份证哈希、GB 11643 身份证校验码、60s 短信频控、人机验证前置、一次性验证码作废
 */
const crypto = require('crypto');

const ID_WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
const ID_CHECKS = '10X98765432';
const VALID_PROV = new Set([
  '11','12','13','14','15','21','22','23','31','32','33','34','35','36','37',
  '41','42','43','44','45','46','50','51','52','53','54','61','62','63','64','65','71','81','82',
]);

function isValidChinaIdCard(raw) {
  const s = String(raw || '').trim().toUpperCase();
  if (!/^\d{17}[\dX]$/.test(s)) return false;
  if (!VALID_PROV.has(s.slice(0, 2))) return false;
  const yr = Number(s.slice(6, 10)), mo = Number(s.slice(10, 12)), dy = Number(s.slice(12, 14));
  const curYr = new Date().getFullYear();
  if (yr < 1900 || yr > curYr || mo < 1 || mo > 12 || dy < 1 || dy > 31) return false;
  const dt = new Date(yr, mo - 1, dy);
  if (dt.getFullYear() !== yr || dt.getMonth() !== mo - 1 || dt.getDate() !== dy) return false;
  let sum = 0;
  for (let i = 0; i < 17; i++) sum += Number(s[i]) * ID_WEIGHTS[i];
  return s[17] === ID_CHECKS[sum % 11];
}

function maskPhone(p) {
  const s = String(p || '');
  return s.length >= 7 ? s.slice(0, 3) + '****' + s.slice(-4) : s;
}

function maskIdCard(id) {
  const s = String(id || '').trim().toUpperCase();
  return s.length === 18 ? s.slice(0, 6) + '********' + s.slice(-4) : '******************';
}

function publicStudent(stu) {
  if (!stu) return null;
  return {
    id: stu.id,
    studentId: stu.studentId,
    name: stu.name,
    className: stu.className || '计算机223班',
    phone: stu.phone,
    phoneMask: maskPhone(stu.phone),
    idCardMask: stu.idCardMask || '320582********0000',
    gender: stu.gender || '男',
  };
}

// 内存模拟短信验证码池：key = `${scene}|${phone}` -> { code, expires, sentAt, attempts }
const smsStore = new Map();
const SMS_TTL = 5 * 60 * 1000;
const SMS_COOLDOWN = 60 * 1000;
const SMS_MAX_ATTEMPTS = 5;

// 服务端人机挑战一次性令牌池：token -> { issuedAt, expires }
const captchaStore = new Map();
const CAPTCHA_TTL = 5 * 60 * 1000;

module.exports = function register(router, ctx) {
  const { db, sha256, json } = ctx;

  function verifySmsCode(key, code) {
    const rec = smsStore.get(key);
    if (!rec || rec.expires < Date.now()) {
      smsStore.delete(key);
      return { ok: false, error: '短信验证码已过期或不存在，请重新获取' };
    }
    if (rec.code !== code) {
      rec.attempts = (rec.attempts || 0) + 1;
      if (rec.attempts >= SMS_MAX_ATTEMPTS) {
        smsStore.delete(key);
        return { ok: false, error: '验证码连续错误次数过多，已失效，请重新获取' };
      }
      return { ok: false, error: `短信验证码错误（还可重试 ${SMS_MAX_ATTEMPTS - rec.attempts} 次）` };
    }
    return { ok: true, rec };
  }

  function logSec(type, ruleId, ruleName, severity, ip, target, payload, action = 'blocked') {
    db.data.securityEvents = db.data.securityEvents || [];
    db.data.securityEvents.unshift({
      id: db.nextId('securityEvents'),
      ts: new Date().toISOString(),
      type,
      ruleId,
      ruleName,
      severity,
      sourceIp: ip,
      target,
      payload: String(payload || '').slice(0, 200),
      action,
    });
    if (db.data.securityEvents.length > 500) db.data.securityEvents.length = 500;
    db.save();
  }

  function findStudentByIdCard(idCardUpper) {
    return (db.data.students || []).find(
      s => s.idCardHash && s.idCardHash === sha256((s.idCardSalt || s.salt || '') + idCardUpper)
    );
  }

  function validateRegFields(b, ip, target) {
    const studentId = String(b.studentId || '').trim();
    const name = String(b.name || '').trim();
    const idCard = String(b.idCard || '').trim().toUpperCase();
    const phone = String(b.phone || '').trim();
    const password = String(b.password || '');

    if (!studentId || !name || !idCard || !phone || !password) {
      return { error: '请完整填写学号、姓名、身份证号、手机号与密码', status: 400 };
    }
    if (!isValidChinaIdCard(idCard)) {
      logSec('auth', 'R-REG-BLOCK', '学籍实名注册校验拦截', '中危', ip, target, `学号 ${studentId} 提交身份证号未通过国标校验位`);
      return { error: '身份证号格式校验不通过，请核对 18 位居民身份证号', status: 400 };
    }
    if (!/^1\d{10}$/.test(phone)) {
      return { error: '请输入有效的 11 位手机号', status: 400 };
    }
    if (password.length < 6 || password.length > 32) {
      return { error: '登录密码长度需在 6-32 位之间', status: 400 };
    }

    const reg = (db.data.studentRegistry || []).find(r => r.studentId === studentId);
    if (!reg) {
      logSec('auth', 'R-REG-BLOCK', '学籍对照表查无此人拦截', '中危', ip, target, `学号 ${studentId} 不在学校学籍对照表中`);
      return { error: '学籍核验失败：学校学籍对照表中未查到该学号，已拦截并记入安全日志', status: 403 };
    }
    if (reg.name !== name) {
      logSec('auth', 'R-REG-BLOCK', '学籍人物不匹配拦截', '高危', ip, target, `学号 ${studentId} 与提交姓名「${name}」不一致`);
      return { error: `人物错误：学号 ${studentId} 与姓名「${name}」在学籍对照表中不一致，请核对后重试！`, status: 403 };
    }

    const list = db.data.students || [];
    if (list.some(s => s.studentId === studentId) || findStudentByIdCard(idCard)) {
      logSec('auth', 'R-REG-DUP', '重复注册小号拦截', '中危', ip, target, `学号 ${studentId} 或对应身份证已绑定账号，拦截重复注册`);
      return { error: '防小号拦截：该学号或身份证已注册过账号，每人限注册一个账号，请直接登录', status: 409 };
    }
    if (list.some(s => s.phone === phone)) {
      return { error: '该手机号已被其他学号绑定，请更换手机号', status: 409 };
    }
    return { ok: true, studentId, name: reg.name, className: reg.className || '计算机223班', idCard, phone, password };
  }

  /* ---- 1. 当前学生会话 ---- */
  router.get('/api/student/me', (c) => {
    const stu = c.getStudent(c.req, c.url);
    if (!stu) return json(c.res, 401, { ok: false, error: '未登录' });
    return json(c.res, 200, { ok: true, data: publicStudent(stu) });
  });

  /* ---- 2. 退出登录 ---- */
  router.post('/api/student/logout', (c) => {
    c.deleteStudentSession(c.req, c.url);
    return json(c.res, 200, { ok: true, data: { bye: true } });
  });

  /* ---- 3. 学号 + 密码登录 ---- */
  router.post('/api/student/login', (c) => {
    const b = c.body || {};
    const studentId = String(b.studentId || '').trim();
    const password = String(b.password || '');
    if (!studentId || !password) return json(c.res, 400, { ok: false, error: '请输入学校学号和密码' });

    const key = 'stu|' + c.ip + '|' + studentId;
    const limit = c.loginLimiter(key);
    if (limit.blocked) {
      return json(c.res, 429, { ok: false, error: `失败次数过多，已临时锁定 ${limit.waitSec} 秒` });
    }
    const stu = (db.data.students || []).find(s => s.studentId === studentId);
    const pass = stu && stu.passwordHash === sha256((stu.salt || '') + password);
    if (!stu || !pass) {
      c.recordLoginFail(key);
      return json(c.res, 401, { ok: false, error: '学号或密码错误' });
    }
    c.clearLoginFails(key);
    const token = c.issueStudentToken(stu);
    return json(c.res, 200, { ok: true, data: { token, student: publicStudent(stu) } });
  });

  /* ---- 3.5 下发服务端一次性人机验证挑战令牌 ---- */
  router.get('/api/student/captcha/challenge', (c) => {
    const now = Date.now();
    for (const [k, v] of captchaStore) if (v.expires < now) captchaStore.delete(k);
    const token = 'cap_' + crypto.randomBytes(16).toString('hex');
    captchaStore.set(token, { issuedAt: now, expires: now + CAPTCHA_TTL });
    return json(c.res, 200, { ok: true, data: { token, expiresSec: 300 } });
  });

  /* ---- 4. 发送模拟短信验证码（需先通过前端校园拼图人机验证 + 服务端挑战令牌核验） ---- */
  router.post('/api/student/sms/send', (c) => {
    // 当前尚未接入短信提供商，验证码回显只允许在隔离的本机演示进程使用。
    if (process.env.SWT_MODE !== 'demo') {
      return json(c.res, 503, { ok: false, error: '短信服务未接入，请用学号登录或联系网络中心。' });
    }
    const b = c.body || {};
    const phone = String(b.phone || '').trim();
    const scene = ['login', 'reset', 'register'].includes(b.scene) ? b.scene : 'login';
    const capTok = String(b.captchaToken || '').trim();
    const capRec = capTok ? captchaStore.get(capTok) : null;
    const elapsed = Number(b.elapsedMs || 0);
    if (!b.captchaPassed || !capRec || capRec.expires < Date.now() || (elapsed > 0 && elapsed < 150)) {
      logSec('auth', 'R-SMS-BOT', '人机验证拦截', '中危', c.ip, '/api/student/sms/send', `未通过有效人机验证挑战尝试向 ${maskPhone(phone)} 下发短信`);
      return json(c.res, 403, { ok: false, error: '请先完成人机安全验证（挑战令牌无效或已过期）' });
    }
    captchaStore.delete(capTok); // 一次性作废，防重放
    if (!/^1\d{10}$/.test(phone)) return json(c.res, 400, { ok: false, error: '请输入正确的 11 位手机号' });

    if (scene === 'login' || scene === 'reset') {
      const stu = (db.data.students || []).find(s => s.phone === phone);
      if (!stu) {
        logSec('auth', 'R-PWD-BLOCK', '未绑定手机号拦截', '低危', c.ip, '/api/student/sms/send', `手机号 ${maskPhone(phone)} 未绑定学号`);
        return json(c.res, 404, { ok: false, error: '该手机号尚未绑定学校学号，请先实名创建账号或核对手机号' });
      }
    }

    const key = `${scene}|${phone}`;
    const prev = smsStore.get(key);
    if (prev && Date.now() - prev.sentAt < SMS_COOLDOWN) {
      const wait = Math.ceil((SMS_COOLDOWN - (Date.now() - prev.sentAt)) / 1000);
      return json(c.res, 429, { ok: false, error: `发送过于频繁，请 ${wait} 秒后再试` });
    }

    const code = String(Math.floor(100000 + Math.random() * 900000));
    smsStore.set(key, { code, sentAt: Date.now(), expires: Date.now() + SMS_TTL, attempts: 0 });
    return json(c.res, 200, {
      ok: true,
      data: {
        sent: true,
        phoneMask: maskPhone(phone),
        expiresSec: 300,
        // 离线答辩模拟短信网关回显（生产环境接入真实短信 API 后移除此字段）
        demoCode: code,
      },
    });
  });

  /* ---- 5. 手机验证码登录 ---- */
  router.post('/api/student/login-sms', (c) => {
    const b = c.body || {};
    const phone = String(b.phone || '').trim();
    const code = String(b.code || '').trim();
    if (!/^1\d{10}$/.test(phone)) return json(c.res, 400, { ok: false, error: '请输入 11 位手机号' });
    const key = `login|${phone}`;
    const v = verifySmsCode(key, code);
    if (!v.ok) return json(c.res, 400, { ok: false, error: v.error });
    const stu = (db.data.students || []).find(s => s.phone === phone);
    if (!stu) return json(c.res, 404, { ok: false, error: '该手机号未绑定学号' });
    smsStore.delete(key); // 一次性作废
    const token = c.issueStudentToken(stu);
    return json(c.res, 200, { ok: true, data: { token, student: publicStudent(stu) } });
  });

  /* ---- 6. 注册第一步：学籍与唯一性预核验（不发短信，通过后前端弹拼图） ---- */
  router.post('/api/student/register/verify', (c) => {
    const chk = validateRegFields(c.body || {}, c.ip, '/api/student/register/verify');
    if (!chk.ok) return json(c.res, chk.status, { ok: false, error: chk.error });
    return json(c.res, 200, {
      ok: true,
      data: { studentId: chk.studentId, name: chk.name, className: chk.className, phoneMask: maskPhone(chk.phone) },
    });
  });

  /* ---- 7. 注册第二步：核对短信验证码并正式创建学生账号 ---- */
  router.post('/api/student/register', (c) => {
    const b = c.body || {};
    const chk = validateRegFields(b, c.ip, '/api/student/register');
    if (!chk.ok) return json(c.res, chk.status, { ok: false, error: chk.error });

    const code = String(b.smsCode || '').trim();
    const key = `register|${chk.phone}`;
    const v = verifySmsCode(key, code);
    if (!v.ok) return json(c.res, 400, { ok: false, error: v.error });

    const salt = crypto.randomBytes(8).toString('hex');
    const idCardSalt = crypto.randomBytes(8).toString('hex');
    const newStu = {
      id: db.nextId('students'),
      studentId: chk.studentId,
      name: chk.name,
      className: chk.className,
      phone: chk.phone,
      salt,
      idCardSalt,
      passwordHash: sha256(salt + chk.password),
      idCardHash: sha256(idCardSalt + chk.idCard),
      idCardMask: maskIdCard(chk.idCard),
      gender: Number(chk.idCard[16]) % 2 === 1 ? '男' : '女',
      createdAt: new Date().toISOString().slice(0, 19),
    };
    db.data.students = db.data.students || [];
    db.data.students.push(newStu);
    smsStore.delete(key);
    db.save();

    const token = c.issueStudentToken(newStu);
    return json(c.res, 200, { ok: true, data: { token, student: publicStudent(newStu) } });
  });

  /* ---- 8. 找回账号密码第一步：验证手机验证码并回显学号 ---- */
  router.post('/api/student/reset/verify', (c) => {
    const b = c.body || {};
    const phone = String(b.phone || '').trim();
    const code = String(b.code || '').trim();
    const key = `reset|${phone}`;
    const v = verifySmsCode(key, code);
    if (!v.ok) return json(c.res, 400, { ok: false, error: v.error });
    const stu = (db.data.students || []).find(s => s.phone === phone);
    if (!stu) return json(c.res, 404, { ok: false, error: '未找到对应学号' });
    return json(c.res, 200, { ok: true, data: publicStudent(stu) });
  });

  /* ---- 9. 找回账号密码第二步：设置新密码并一次性作废验证码 ---- */
  router.post('/api/student/reset', (c) => {
    const b = c.body || {};
    const phone = String(b.phone || '').trim();
    const code = String(b.code || '').trim();
    const newPassword = String(b.newPassword || '');
    if (newPassword.length < 6 || newPassword.length > 32) {
      return json(c.res, 400, { ok: false, error: '新密码长度需在 6-32 位之间' });
    }
    const key = `reset|${phone}`;
    const v = verifySmsCode(key, code);
    if (!v.ok) return json(c.res, 400, { ok: false, error: v.error });
    const stu = (db.data.students || []).find(s => s.phone === phone);
    if (!stu) return json(c.res, 404, { ok: false, error: '未找到对应学号' });
    if (stu.passwordHash === sha256((stu.salt || '') + newPassword)) {
      return json(c.res, 400, { ok: false, error: '新密码不能与原密码相同，请换一个新密码' });
    }
    if (!stu.idCardSalt) stu.idCardSalt = stu.salt || '';
    stu.salt = crypto.randomBytes(8).toString('hex');
    stu.passwordHash = sha256(stu.salt + newPassword);
    smsStore.delete(key);
    db.save();
    return json(c.res, 200, { ok: true, data: { studentId: stu.studentId, name: stu.name } });
  });

  /* ---- 10. 管理后台（仅 admin）：学籍对照表 + 实名账号状态列表（支持系部/状态/关键词筛选） ---- */
  router.get('/api/admin/students', { auth: true, roles: ['admin'] }, (c) => {
    const q = String(c.query.q || '').trim().toLowerCase();
    const dept = String(c.query.department || '').trim();
    const status = String(c.query.status || '').trim();
    const departments = ['信息工程系', '机电工程系', '财经商贸系', '现代服务系'];
    const stuMap = new Map((db.data.students || []).map(s => [s.studentId, s]));

    let rows = (db.data.studentRegistry || []).map(r => {
      const reg = stuMap.get(r.studentId);
      return {
        studentId: r.studentId,
        name: r.name,
        department: r.department || '信息工程系',
        className: r.className || '计算机223班',
        registered: !!reg,
        phoneMask: reg ? maskPhone(reg.phone) : '',
        idCardMask: reg ? (reg.idCardMask || '') : '',
        createdAt: reg ? (reg.createdAt || '') : '',
      };
    });

    const totalAll = rows.length;
    const activeCount = rows.filter(r => r.registered).length;
    const deptCounts = {};
    for (const d of departments) deptCounts[d] = rows.filter(r => r.department === d).length;

    if (dept && dept !== 'all') rows = rows.filter(r => r.department === dept);
    if (status === 'active') rows = rows.filter(r => r.registered);
    else if (status === 'pending') rows = rows.filter(r => !r.registered);
    if (q) rows = rows.filter(r => r.studentId.toLowerCase().includes(q) || r.name.toLowerCase().includes(q));

    return json(c.res, 200, {
      ok: true,
      data: {
        list: rows,
        total: rows.length,
        totalAll,
        activeCount,
        pendingCount: totalAll - activeCount,
        departments,
        deptCounts,
      },
    });
  });

  /* ---- 11. 管理后台（仅 admin）：重置指定学生登录密码为 123456 ---- */
  router.post('/api/admin/students/:studentId/reset-password', { auth: true, roles: ['admin'] }, (c) => {
    const sid = String(c.params.studentId || '').trim();
    const stu = (db.data.students || []).find(s => s.studentId === sid);
    if (!stu) return json(c.res, 404, { ok: false, error: '该学号尚未注册激活，无需重置密码' });
    if (!stu.idCardSalt) stu.idCardSalt = stu.salt || '';
    stu.salt = crypto.randomBytes(8).toString('hex');
    stu.passwordHash = sha256(stu.salt + '123456');
    db.save();
    return json(c.res, 200, { ok: true, data: { studentId: stu.studentId, name: stu.name } });
  });
};

module.exports.publicStudent=publicStudent;
