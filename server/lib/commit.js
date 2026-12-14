'use strict';
// 单进程单写者。先完成入站请求体读取，再串行处理业务，避免后续读请求看见未提交的数据。
class CommitGate {
  constructor(db) {
    this.db = db;
    this.tail = Promise.resolve();
    this.state = {pending:0, lastCommit:null, lastFailure:null, snapshotError:false, blocked:false};
  }
  run(fn) {
    this.state.pending++;
    const job = this.tail.then(fn).finally(()=>{this.state.pending--});
    this.tail = job.catch(()=>{});
    return job;
  }
  async execute(fn, readOnly=false) {
    return this.run(async()=>{
      const db = this.db;
      if (this.state.blocked && !readOnly) throw new Error('storage unavailable');
      if (readOnly) return fn();
      const before = structuredClone(db.data);
      db.collecting = true;
      db.changed = false;
      try {
        const result = await fn();
        if (!db.changed) return result;
        const sql = db._mysql;
        if (sql) {
          // 事务异常（包括提交结果未知）只回读，不自动重放整份写入。
          try { await sql.syncAll(structuredClone(db.data)); }
          catch (error) { this.state.blocked=true; throw error; }
        }
        try { db.saveNow(); this.state.snapshotError=false; }
        catch (error) {
          this.state.snapshotError=true;
          if (!sql) throw error;
          // MySQL 已提交，快照失败不能让客户端误重试业务。
          console.error('[db] 已提交，备份快照更新失败');
        }
        this.state.lastCommit=Date.now();
        return result;
      } catch (e) {
        this.state.lastFailure=Date.now();
        db.data=before; db.dirty=false;
        throw e;
      } finally { db.collecting=false; db.changed=false; }
    });
  }
  recover() {
    return this.run(async()=>{
      if (!this.state.blocked) return true;
      const db=this.db;
      if (!db._mysql) {
        await db.connectMysql();
        if (!db._mysql) return false;
      } else {
        const fresh=await db._mysql.loadAll(structuredClone(db.data));
        if (!Array.isArray(fresh.tickets) || !fresh.users?.length) throw new Error('invalid recovery data');
        const rows=new Map(fresh.tickets.map(t=>[String(t.id),t]));
        for (const t of db.data.tickets) {
          const row=rows.get(String(t.id));
          if (!row || row.no!==t.no || (row.logs||[]).length < (t.logs||[]).length)
            throw new Error('incomplete ticket history');
        }
        db.data=fresh;
        db._ensure();
        db._refreshDisplaySeeds();
      }
      db.saveNow();
      this.state.snapshotError=false;
      this.state.blocked=false;
      this.state.lastRecovery=Date.now();
      return true;
    });
  }
}
module.exports={CommitGate};
