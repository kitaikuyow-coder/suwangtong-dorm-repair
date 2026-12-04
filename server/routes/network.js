'use strict';
/**
 * 宿网通 · 宿舍网络态势模拟器
 * 对出口/核心/汇聚/接入/无线/认证节点做随机游走仿真：
 * 每 2s 生成一次吞吐量 / 延迟 / 丢包采样，保留 40 个历史点供大屏绘制曲线。
 * 女生宿舍接入（3楼西侧AP信号告警）轻微波动，与工单/楼栋状态呼应。
 */

const state = new Map(); // nodeId -> { throughput, latency, loss, status, history[] }
let simTimer = null;
const DEGRADED = new Set(['SW-F1']);

function clamp(v, min, max) { return Math.min(max, Math.max(min, v)); }
function capOf(n) { return (Number(n.baseThroughput) || 500) * 2; }

function ensureSim(db) {
  if (simTimer) return;
  for (const n of db.data.netNodes) {
    state.set(n.id, {
      throughput: n.baseThroughput,
      latency: n.baseLatency,
      loss: n.baseLoss,
      status: DEGRADED.has(n.id) ? 'degraded' : 'up',
      history: [],
    });
  }
  simTimer = setInterval(() => tick(db), 2000);
  tick(db);
  console.log('[network] 宿舍网络节点模拟器已启动（2s/采样）');
}

function tick(db) {
  const now = Date.now();
  for (const n of db.data.netNodes) {
    const s = state.get(n.id);
    if (!s) continue;
    const cap = capOf(n);
    s.throughput = clamp(s.throughput + (Math.random() - 0.48) * cap * 0.05, cap * 0.05, cap * 0.92);
    s.latency = clamp(s.latency + (Math.random() - 0.5) * 1.6, 0.4, 90);
    s.loss = clamp(s.loss + (Math.random() - 0.5) * 0.06, 0, 8);
    if (DEGRADED.has(n.id)) {
      s.status = 'degraded';
      const baseL = Number(n.baseLatency) || 24;
      const baseP = Number(n.baseLoss) || 1.2;
      s.latency = clamp(baseL + (Math.random() - 0.35) * 14, Math.max(12, baseL - 6), Math.min(68, baseL + 18));
      s.loss = clamp(baseP + (Math.random() - 0.35) * 1.4, Math.max(0.4, baseP - 0.5), Math.min(4.5, baseP + 1.6));
    } else if (Math.random() < 0.02) {
      s.status = s.status === 'up' ? 'degraded' : 'up';
    } else if (s.status === 'degraded' && Math.random() < 0.5) {
      s.status = 'up';
    }
    s.history.push({ t: now, v: Math.round(s.throughput), l: Number(s.latency.toFixed(1)), p: Number(s.loss.toFixed(2)) });
    if (s.history.length > 40) s.history.shift();
  }
}

module.exports = function register(router, ctx) {
  const { db, json } = ctx;
  ensureSim(db);

  router.get('/api/network/topology', (c) => {
    const nodes = db.data.netNodes.map(n => {
      const s = state.get(n.id) || {};
      return {
        ...n,
        capMbps: capOf(n),
        live: {
          throughput: Math.round(s.throughput || 0),
          latency: Number((s.latency || 0).toFixed(1)),
          loss: Number((s.loss || 0).toFixed(2)),
          status: s.status || 'up',
          history: s.history || [],
        },
      };
    });
    return json(c.res, 200, { ok: true, data: { nodes, links: db.data.netLinks, vlans: db.data.vlans, ts: Date.now() } });
  });

  router.get('/api/network/health', (c) => {
    const rows = db.data.netNodes.map(n => {
      const s = state.get(n.id) || {};
      return {
        id: n.id, name: n.name, type: n.type, location: n.location,
        status: s.status || 'up',
        throughput: Math.round(s.throughput || 0),
        capacity: n.capacity, capMbps: capOf(n),
        latency: Number((s.latency || 0).toFixed(1)),
        loss: Number((s.loss || 0).toFixed(2)),
      };
    });
    const up = rows.filter(r => r.status === 'up').length;
    const avg = key => rows.length ? Number((rows.reduce((a, r) => a + r[key], 0) / rows.length).toFixed(2)) : 0;
    return json(c.res, 200, {
      ok: true,
      data: {
        total: rows.length, up, degraded: rows.length - up,
        healthRate: Number(((up / (rows.length || 1)) * 100).toFixed(1)),
        avgThroughput: avg('throughput'), avgLatency: avg('latency'), avgLoss: avg('loss'),
        nodes: rows, ts: Date.now(),
      },
    });
  });
};