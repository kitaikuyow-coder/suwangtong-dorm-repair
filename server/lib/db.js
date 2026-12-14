'use strict';
/**
 * 宿网通 · JSON 持久化引擎
 * 零依赖、原子写入、立即落盘，断电/强退不损坏数据。
 * 首次启动自动从 server/seed 载入全套种子数据（工单/楼栋/指南等）。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { MysqlStore } = require('./mysqlStore');

const ROOT = path.join(__dirname, '..', '..');
const DATA_DIR = path.join(ROOT, process.env.SWT_MODE === 'demo' ? 'data-demo' : 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const SEED_DIR = path.join(ROOT, 'server', 'seed');

function sha256(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex');
}

class Database {
  constructor() {
    this.data = {};
    this.dirty = false;
    this._exitHooked = false;
    this._mysql = null;
    this.engine = 'json';
    this.mysqlInfo = null;
  }

  /** 异步连接 MySQL 8.4 主库（自动建库建表 + 首次迁移 + 启动回载；断库自动降级 JSON 兜底） */
  async connectMysql() {
    if (process.env.SWT_MODE === 'demo' || process.env.DB_MODE === 'json') {
      this.engine = 'json';
      console.log('[db] 当前配置为纯 JSON 模式（DB_MODE=json）');
      return this;
    }
    const store = new MysqlStore();
    const previous=structuredClone(this.data);
    try {
      await store.init();
      const hasData = await store.hasData();
      if (hasData) {
        this.data = await store.loadAll(this.data);
        this._ensure();
        this._refreshDisplaySeeds();
        if (!this.data.users?.length) throw new Error("缺少用户数据，暂停写入");
        console.log(`[db] 已连接 MySQL ${store.version} (${store.cfg.host}:${store.cfg.port} / ${store.cfg.database}) · 已从 10 张数据表回载数据`);
      } else {
        if (this.engine==='json-fallback') throw new Error('恢复时主库为空，等待人工核对');
        await store.syncAll(this.data);
        console.log(`[db] 已连接 MySQL ${store.version} (${store.cfg.host}:${store.cfg.port} / ${store.cfg.database}) · 首次自动建表并导入种子数据完成`);
      }
      this._mysql = store;
      this.engine = 'mysql';
      this.mysqlInfo = {
        engine: 'mysql',
        version: store.version,
        host: `${store.cfg.host}:${store.cfg.port}`,
        database: store.cfg.database,
        tables: 10,
      };
      this.saveNow();
    } catch (e) {
      await store.close().catch(()=>{});
      this.data=previous;
      this._mysql = null;
      this.engine = 'json-fallback';
      this.mysqlInfo = { engine: 'json-fallback', readOnly: true };
      console.warn(`[db] MySQL 未连接（${e.message}），正在保护本地快照，等待恢复`);
    }
    return this;
  }

  _refreshDisplaySeeds() {
    try {
      for (const name of ['buildings', 'netNodes', 'netLinks', 'vlans', 'studentRegistry', 'technicians']) {
        this.data[name] = JSON.parse(fs.readFileSync(path.join(SEED_DIR, name + '.json'), 'utf8'));
      }
    } catch { /* ignore */ }
  }

  async close() {
    if (this._mysql) {
      await this._mysql.close();
    }
  }

  init() {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    if (fs.existsSync(DB_FILE)) {
      try {
        this.data = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
        console.log('[db] 已加载本地快照');
      } catch (e) {
        throw new Error('本地快照解析失败，已保留原文件，停止自动重建');
      }
    } else {
      this.data = this._fromSeed();
      if (process.env.SWT_MODE === "demo" && process.env.SWT_SHOWCASE === "1") require("./showcase")(this.data);
      this.saveNow();
    }
    this._ensure();
    this._migrate();
    this._hookExit();
    return this;
  }

  /** 进程退出兜底：无论 SIGINT/SIGTERM/exit，只要还有脏数据就尽力同步落盘 */
  _hookExit() {
    if (this._exitHooked) return;
    this._exitHooked = true;
    process.on('exit', () => {
      if (this.dirty) {
        try { this.saveNow(); } catch { /* 退出路径尽力而为 */ }
      }
    });
  }

  /** 轻量迁移：版本升级时刷新展示型集合，并为旧库补充新增集合 */
  _migrate() {
    const ver = this.data.meta.version || 1;
    // 楼栋、网络拓扑、链路、VLAN 均为"种子即真源"的展示数据（不经 CMS 编辑），
    // 每次启动都以种子刷新，调整布局后重启即生效。工单/公告等业务数据则持久保留。
    try {
      for (const name of ['buildings', 'netNodes', 'netLinks', 'vlans', 'studentRegistry', 'technicians']) {
        this.data[name] = JSON.parse(fs.readFileSync(path.join(SEED_DIR, name + '.json'), 'utf8'));
      }
      if (this.data.meta.version < 6) {
        this.data.meta.version = 6;
        console.log('[db] 已迁移到 v6：宿舍网络展示数据（楼栋/拓扑/链路/VLAN）已刷新');
      }
    } catch (e) {
      console.error('[db] 展示数据刷新失败：', e.message);
    }
    for (const file of fs.readdirSync(SEED_DIR).filter(f => f.endsWith('.json'))) {
      const name = path.basename(file, '.json');
      if (this.data[name] === undefined) {
        this.data[name] = JSON.parse(fs.readFileSync(path.join(SEED_DIR, file), 'utf8'));
        console.log(`[db] 迁移补充集合 ${name}`);
      }
    }
    if (ver < 6) this.saveNow();
  }

  /** 从 server/seed/*.json 构建初始数据库（文件名即集合名） */
  _fromSeed() {
    const data = { meta: { createdAt: new Date().toISOString(), version: 1, seq: {} } };
    const files = fs.readdirSync(SEED_DIR).filter(f => f.endsWith('.json'));
    for (const file of files) {
      const name = path.basename(file, '.json');
      const rows = JSON.parse(fs.readFileSync(path.join(SEED_DIR, file), 'utf8'));
      if (name === 'users') {
        // 种子明文口令仅在首次导入时散列，之后 db.json 中只存加盐哈希
        for (const u of rows) {
          if (u.plainPassword) {
            u.salt = crypto.randomBytes(8).toString('hex');
            u.passwordHash = sha256(u.salt + u.plainPassword);
            delete u.plainPassword;
          }
        }
      }
      data[name] = rows;
      if (Array.isArray(rows)) console.log(`[db] 载入种子集合 ${name}（${rows.length} 条）`);
      else console.log(`[db] 载入种子集合 ${name}（对象）`);
    }
    return data;
  }

  /** 保证运行期必需集合存在（兼容旧库升级） */
  _ensure() {
    for (const key of ['auditLogs', 'securityEvents', 'announcements', 'pledges', 'sessions', 'tickets']) {
      if (!this.data[key]) this.data[key] = [];
    }
  }

  save() {
    if (this.collecting) { this.changed=true; return; }
    if (this._mysql) throw new Error('MySQL 写入必须经过提交队列');
    this.saveNow();
  }

  saveNow() {
    const tmp=DB_FILE + '.tmp';
    fs.writeFileSync(tmp,JSON.stringify(this.data,null,2),{encoding:'utf8',flush:true});
    fs.renameSync(tmp,DB_FILE);
  }

  /** 集合内自增主键（对象型集合如 pledges 返回安全默认 0） */
  nextId(collection) {
    const seq = this.data.meta.seq || (this.data.meta.seq = {});
    const rows = Array.isArray(this.data[collection]) ? this.data[collection] : [];
    let max = seq[collection] || 0;
    for (const r of rows) if (typeof r.id === 'number' && r.id > max) max = r.id;
    seq[collection] = max + 1;
    return seq[collection];
  }

  /** 追加审计日志并控制容量（保留策略：最新 8000 条） */
  pushAudit(entry) {
    const logs = this.data.auditLogs;
    logs.push(entry);
    if (logs.length > 8000) logs.splice(0, logs.length - 8000);
    this.save();
  }
}

module.exports = { db: new Database().init(), sha256, ROOT };
