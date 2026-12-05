'use strict';
/**
 * 宿网通 · MySQL 8.4 持久化适配层（mysql2/promise）
 * 负责自动建库建表（server/sql/schema.sql）、首次种子迁移、启动回载与实时事务同步写入。
 */
const fs = require('fs');
const path = require('path');

let mysql = null;
try {
  mysql = require('mysql2/promise');
} catch {
  mysql = null;
}

const ROOT = path.join(__dirname, '..', '..');
const CFG_FILE = path.join(ROOT, 'server', 'config', 'db.config.json');
const SCHEMA_FILE = path.join(ROOT, 'server', 'sql', 'schema.sql');

function loadConfig() {
  let fileCfg = {};
  if (fs.existsSync(CFG_FILE)) {
    try { fileCfg = JSON.parse(fs.readFileSync(CFG_FILE, 'utf8')); } catch { /* ignore */ }
  }
  return {
    host: process.env.MYSQL_HOST || fileCfg.host || '127.0.0.1',
    port: Number(process.env.MYSQL_PORT || fileCfg.port || 3306),
    user: process.env.MYSQL_USER || fileCfg.user || 'root',
    password: process.env.MYSQL_PASSWORD !== undefined ? process.env.MYSQL_PASSWORD : (fileCfg.password || ''),
    database: process.env.MYSQL_DATABASE || fileCfg.database || 'suwangtong',
  };
}

function jstr(v) {
  try { return JSON.stringify(v ?? null); } catch { return 'null'; }
}
function jparse(s, fallback) {
  if (!s) return fallback;
  try { return JSON.parse(s); } catch { return fallback; }
}

class MysqlStore {
  constructor() {
    this.cfg = loadConfig();
    this.pool = null;
    this.connected = false;
    this.version = '';
    this._syncChain = Promise.resolve();
  }

  async init() {
    if (!mysql) {
      throw new Error('未安装 mysql2 驱动（请运行 npm install mysql2）');
    }
    // 1) 使用建库连接初始化数据库与 10 张表
    const bootstrap = await mysql.createConnection({
      host: this.cfg.host,
      port: this.cfg.port,
      user: this.cfg.user,
      password: this.cfg.password,
      multipleStatements: true,
      connectTimeout: 4000,
    });
    try {
      const [[vRow]] = await bootstrap.query('SELECT VERSION() AS v');
      this.version = vRow ? String(vRow.v) : '8.x';
      const ddl = fs.readFileSync(SCHEMA_FILE, 'utf8')
        .replace(/`suwangtong`/g, '`' + this.cfg.database.replace(/`/g, '') + '`');
      await bootstrap.query(ddl);
    } finally {
      await bootstrap.end();
    }

    // 2) 建立业务连接池
    this.pool = mysql.createPool({
      host: this.cfg.host,
      port: this.cfg.port,
      user: this.cfg.user,
      password: this.cfg.password,
      database: this.cfg.database,
      waitForConnections: true,
      connectionLimit: 6,
      charset: 'utf8mb4',
    });
    this.connected = true;
    return this;
  }

  async hasData() {
    const [[row]] = await this.pool.query('SELECT COUNT(*) AS cnt FROM `tickets`');
    return Number(row && row.cnt || 0) > 0;
  }

  /** 从 MySQL 10 张表完整回载到运行态数据对象 */
  async loadAll(baseData) {
    const data = { ...baseData };
    const [kvRows] = await this.pool.query('SELECT k, v_json FROM `kv_store`');
    for (const r of kvRows) {
      data[r.k] = jparse(r.v_json, data[r.k]);
    }

    const [tRows] = await this.pool.query('SELECT * FROM `tickets` ORDER BY id ASC');
    data.tickets = tRows.map(r => {
      const logs = jparse(r.logs_json, []);
      const followUps = jparse(r.followups_json, []);
      return {
        id: r.id,
        no: r.no,
        studentName: r.student_name,
        phone: r.student_phone,
        studentId: r.student_id || '',
        buildingId: r.building_id,
        building: r.building,
        room: r.room,
        faultType: r.fault_type,
        title: r.title,
        desc: r.description || '',
        status: r.status,
        priority: r.priority,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        assignee: r.assignee || '',
        resolution: r.resolution || '',
        logs: Array.isArray(logs) ? logs : [],
        followUps: Array.isArray(followUps) ? followUps : [],
      };
    });

    const [sRows] = await this.pool.query('SELECT * FROM `students` ORDER BY id ASC');
    data.students = sRows.map(r => {
      const extra = jparse(r.extra_json, {});
      return {
        ...extra,
        id: r.id,
        studentId: r.student_id,
        name: r.name,
        className: r.class_name,
        gender: r.gender,
        phone: r.phone,
        salt: r.password_salt,
        passwordHash: r.password_hash,
        idCardHash: r.id_card_hash,
        idCardSalt: r.id_card_salt,
        idCardMask: r.id_card_mask,
        createdAt: r.created_at,
      };
    });

    const [uRows] = await this.pool.query('SELECT * FROM `users` ORDER BY id ASC');
    if (uRows.length) {
      data.users = uRows.map(r => {
        const extra = jparse(r.extra_json, {});
        return {
          ...extra,
          id: r.id,
          username: r.username,
          name: r.name,
          role: r.role,
          area: r.scope_building || extra.area || '',
          salt: r.salt,
          passwordHash: r.password_hash,
        };
      });
    }

    const [aRows] = await this.pool.query('SELECT * FROM `announcements` ORDER BY id ASC');
    data.announcements = aRows.map(r => ({
      id: r.id, title: r.title, body: r.body || '', level: r.level, publisher: r.publisher, ts: r.ts,
    }));

    const [pRows] = await this.pool.query('SELECT * FROM `pledges` ORDER BY id DESC');
    const pledgeInit = typeof data.pledgeInitialCount === 'number'
      ? data.pledgeInitialCount
      : (baseData.pledges && typeof baseData.pledges.initialCount === 'number' ? baseData.pledges.initialCount : 1268);
    data.pledges = {
      initialCount: pledgeInit,
      list: pRows.map(r => ({ id: r.id, name: r.name, grade: r.grade, ts: r.ts })),
    };

    const [auRows] = await this.pool.query('SELECT * FROM `audit_logs` ORDER BY id ASC');
    data.auditLogs = auRows.map(r => ({
      id: r.id, ts: r.ts, user: r.user_name, method: r.method, path: r.path, status: r.status_code, ms: r.ms, ip: r.ip,
    }));

    const [seRows] = await this.pool.query('SELECT * FROM `security_events` ORDER BY id ASC');
    data.securityEvents = seRows.map(r => ({
      id: r.id, ts: r.ts, type: r.type, ruleId: r.rule_id, ruleName: r.rule_name,
      severity: r.severity, sourceIp: r.source_ip, target: r.target, action: r.action, payload: r.payload_preview,
    }));

    const [bRows] = await this.pool.query('SELECT * FROM `buildings` ORDER BY id ASC');
    if (bRows.length) {
      data.buildings = bRows.map(r => {
        const extra = jparse(r.extra_json, {});
        return {
          ...extra,
          id: r.id, name: r.name, gender: r.gender, floors: r.floors, rooms: r.rooms,
          apCount: r.ap_count, switchCount: r.switch_count, status: r.status,
          online: r.online_rate, latency: r.latency_ms, loss: r.loss_rate, note: r.note,
        };
      });
    }

    const [gRows] = await this.pool.query('SELECT * FROM `guides` ORDER BY id ASC');
    if (gRows.length) {
      data.guides = gRows.map(r => {
        const content = jparse(r.content_json, {});
        return {
          ...content,
          id: r.id, tag: r.tag, title: r.title, minutes: r.minutes, summary: r.summary,
        };
      });
    }

    return data;
  }

  /** 串行化写入队列，确保高并发写请求按序原子提交 MySQL */
  enqueueSync(data) {
    if (!this.connected || !this.pool) return Promise.resolve();
    const snapshot = JSON.parse(JSON.stringify(data));
    this._syncChain = this._syncChain
      .then(() => this.syncAll(snapshot))
      .catch(err => {
        console.error('[mysql] 同步写入失败（本地 JSON 兜底已落盘）：', err.message);
      });
    return this._syncChain;
  }

  async flush() {
    if (this._syncChain) await this._syncChain;
  }

  async _pruneRemoved(conn, table, ids) {
    if (!ids.length) {
      await conn.query(`DELETE FROM \`${table}\``);
    } else {
      await conn.query(`DELETE FROM \`${table}\` WHERE id NOT IN (?)`, [ids]);
    }
  }

  /** 将全部核心业务集合与元数据原子事务同步至 MySQL 10 张表 */
  async syncAll(data) {
    if (!this.pool) return;
    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();

      // 1) tickets
      const tickets = Array.isArray(data.tickets) ? data.tickets : [];
      for (const t of tickets) {
        await conn.query(
          `INSERT INTO \`tickets\`
           (id, no, title, building_id, building, room, fault_type, description, priority, status,
            student_id, student_name, student_phone, assignee, resolution, logs_json, followups_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE
            no=VALUES(no), title=VALUES(title), building_id=VALUES(building_id), building=VALUES(building),
            room=VALUES(room), fault_type=VALUES(fault_type), description=VALUES(description), priority=VALUES(priority),
            status=VALUES(status), student_id=VALUES(student_id), student_name=VALUES(student_name),
            student_phone=VALUES(student_phone), assignee=VALUES(assignee), resolution=VALUES(resolution),
            logs_json=VALUES(logs_json), followups_json=VALUES(followups_json),
            created_at=VALUES(created_at), updated_at=VALUES(updated_at)`,
          [
            t.id, t.no || '', t.title || '', t.buildingId || '', t.building || '', t.room || '',
            t.faultType || 'other', t.desc || '', t.priority || 'normal', t.status || 'pending',
            t.studentId || '', t.studentName || '', t.phone || '', t.assignee || '', t.resolution || '',
            jstr(t.logs || []), jstr(t.followUps || []), t.createdAt || '', t.updatedAt || '',
          ]
        );
      }
      await this._pruneRemoved(conn, 'tickets', tickets.map(x => x.id));

      // 2) students（仅存加盐哈希与掩码）
      const students = Array.isArray(data.students) ? data.students : [];
      for (const s of students) {
        const phoneMask = s.phone ? String(s.phone).replace(/^(\d{3})\d{4}(\d{4})$/, '$1****$2') : '';
        const bldId = s.gender === '女' ? 'F1' : (s.gender === '男' ? 'M1' : '');
        await conn.query(
          `INSERT INTO \`students\`
           (id, student_id, name, class_name, gender, building_id, phone, phone_mask,
            id_card_mask, id_card_hash, id_card_salt, password_hash, password_salt, created_at, extra_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE
            student_id=VALUES(student_id), name=VALUES(name), class_name=VALUES(class_name), gender=VALUES(gender),
            building_id=VALUES(building_id), phone=VALUES(phone), phone_mask=VALUES(phone_mask),
            id_card_mask=VALUES(id_card_mask), id_card_hash=VALUES(id_card_hash), id_card_salt=VALUES(id_card_salt),
            password_hash=VALUES(password_hash), password_salt=VALUES(password_salt),
            created_at=VALUES(created_at), extra_json=VALUES(extra_json)`,
          [
            s.id, s.studentId || '', s.name || '', s.className || '', s.gender || '', bldId,
            s.phone || '', phoneMask, s.idCardMask || '', s.idCardHash || '', s.idCardSalt || '',
            s.passwordHash || '', s.salt || '', s.createdAt || '', jstr({}),
          ]
        );
      }
      await this._pruneRemoved(conn, 'students', students.map(x => x.id));

      // 3) users
      const users = Array.isArray(data.users) ? data.users : [];
      for (const u of users) {
        await conn.query(
          `INSERT INTO \`users\` (id, username, name, role, scope_building, salt, password_hash, extra_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE
            username=VALUES(username), name=VALUES(name), role=VALUES(role),
            scope_building=VALUES(scope_building), salt=VALUES(salt),
            password_hash=VALUES(password_hash), extra_json=VALUES(extra_json)`,
          [
            u.id, u.username || '', u.name || '', u.role || 'teacher',
            u.area || '', u.salt || '', u.passwordHash || '',
            jstr({ title: u.title || '', area: u.area || '' }),
          ]
        );
      }
      await this._pruneRemoved(conn, 'users', users.map(x => x.id));

      // 4) announcements
      const anns = Array.isArray(data.announcements) ? data.announcements : [];
      for (const a of anns) {
        await conn.query(
          `INSERT INTO \`announcements\` (id, title, body, level, publisher, ts)
           VALUES (?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE
            title=VALUES(title), body=VALUES(body), level=VALUES(level), publisher=VALUES(publisher), ts=VALUES(ts)`,
          [a.id, a.title || '', a.body || '', a.level || 'normal', a.publisher || '', a.ts || '']
        );
      }
      await this._pruneRemoved(conn, 'announcements', anns.map(x => x.id));

      // 5) pledges
      const pledgeList = data.pledges && Array.isArray(data.pledges.list) ? data.pledges.list : [];
      for (const p of pledgeList) {
        await conn.query(
          `INSERT INTO \`pledges\` (id, name, grade, ts)
           VALUES (?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE name=VALUES(name), grade=VALUES(grade), ts=VALUES(ts)`,
          [p.id, p.name || '', p.grade || '', p.ts || '']
        );
      }
      await this._pruneRemoved(conn, 'pledges', pledgeList.map(x => x.id));

      // 6) audit_logs（保留最近 1000 条到 MySQL，保证写入毫秒级）
      const audits = Array.isArray(data.auditLogs) ? data.auditLogs.slice(-1000) : [];
      if (audits.length) {
        const vals = audits.map(a => [
          a.id, a.ts || '', a.user || 'guest', a.method || 'GET',
          String(a.path || '').slice(0, 255), Number(a.status || 200), Number(a.ms || 0), a.ip || '',
        ]);
        await conn.query(
          `INSERT INTO \`audit_logs\` (id, ts, user_name, method, path, status_code, ms, ip)
           VALUES ?
           ON DUPLICATE KEY UPDATE status_code=VALUES(status_code), ms=VALUES(ms)`,
          [vals]
        );
      }

      // 7) security_events（保留最近 500 条）
      const secEvs = Array.isArray(data.securityEvents) ? data.securityEvents.slice(-500) : [];
      if (secEvs.length) {
        const vals = secEvs.map(e => [
          e.id, e.ts || '', e.type || '', e.ruleId || '', e.ruleName || '',
          e.severity || '中危', e.sourceIp || '', String(e.target || '').slice(0, 255),
          e.action || 'blocked', String(e.payload || '').slice(0, 512),
        ]);
        await conn.query(
          `INSERT INTO \`security_events\` (id, ts, type, rule_id, rule_name, severity, source_ip, target, action, payload_preview)
           VALUES ?
           ON DUPLICATE KEY UPDATE action=VALUES(action)`,
          [vals]
        );
      }

      // 8) buildings
      const blds = Array.isArray(data.buildings) ? data.buildings : [];
      for (const b of blds) {
        await conn.query(
          `INSERT INTO \`buildings\`
           (id, name, gender, floors, rooms, ap_count, switch_count, status, online_rate, latency_ms, loss_rate, note, extra_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE
            name=VALUES(name), gender=VALUES(gender), floors=VALUES(floors), rooms=VALUES(rooms),
            ap_count=VALUES(ap_count), switch_count=VALUES(switch_count), status=VALUES(status),
            online_rate=VALUES(online_rate), latency_ms=VALUES(latency_ms), loss_rate=VALUES(loss_rate),
            note=VALUES(note), extra_json=VALUES(extra_json)`,
          [
            b.id, b.name || '', b.gender || '', b.floors || 6, b.rooms || 120,
            b.apCount || 24, b.switchCount || 6, b.status || 'normal',
            Number(b.online || 99), Number(b.latency || 12), Number(b.loss || 0.2),
            b.note || '', jstr({ x: b.x, y: b.y, w: b.w, h: b.h }),
          ]
        );
      }

      // 9) guides
      const guides = Array.isArray(data.guides) ? data.guides : [];
      const byGuide = (data.guideStats && data.guideStats.byGuide) || {};
      for (const g of guides) {
        await conn.query(
          `INSERT INTO \`guides\` (id, tag, title, minutes, summary, done_count, content_json)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE
            tag=VALUES(tag), title=VALUES(title), minutes=VALUES(minutes),
            summary=VALUES(summary), done_count=VALUES(done_count), content_json=VALUES(content_json)`,
          [
            g.id, g.tag || '', g.title || '', g.minutes || 3, g.summary || '',
            Number(byGuide[g.id] || 0), jstr({ color: g.color, paragraphs: g.paragraphs || [], quiz: g.quiz || [] }),
          ]
        );
      }

      // 10) kv_store（元数据与参考集合）
      const kvKeys = ['meta', 'stats', 'knowledge', 'netNodes', 'netLinks', 'vlans', 'studentRegistry', 'technicians', 'guideStats'];
      for (const k of kvKeys) {
        if (data[k] !== undefined) {
          await conn.query(
            `INSERT INTO \`kv_store\` (k, v_json) VALUES (?, ?) ON DUPLICATE KEY UPDATE v_json=VALUES(v_json)`,
            [k, jstr(data[k])]
          );
        }
      }
      if (data.pledges && typeof data.pledges.initialCount === 'number') {
        await conn.query(
          `INSERT INTO \`kv_store\` (k, v_json) VALUES ('pledgeInitialCount', ?) ON DUPLICATE KEY UPDATE v_json=VALUES(v_json)`,
          [jstr(data.pledges.initialCount)]
        );
      }

      await conn.commit();
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }

  async close() {
    try { await this.flush(); } catch { /* ignore */ }
    if (this.pool) {
      await this.pool.end();
      this.pool = null;
      this.connected = false;
    }
  }
}

module.exports = { MysqlStore, loadConfig };
