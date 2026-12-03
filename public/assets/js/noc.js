'use strict';
/* 宿网通 · 宿舍网络报修运维大屏
   工单态势（KPI/趋势/类型/楼栋/实时流）+ 网络拓扑遥测 + 安全雷达
   数据源：/api/tickets/stats/summary（5s）、/api/network/topology（2s）、/api/security/*（5s） */
const { createApp, reactive, ref, computed, nextTick, watch, onMounted } = Vue;

async function request(url) {
  const res = await fetch(url);
  const json = await res.json();
  if (!json.ok) throw new Error(json.error || '请求失败');
  return json.data;
}

const STATUS = { pending: '待派单', assigned: '已派单', processing: '处理中', resolved: '已解决', closed: '已关闭' };
const FAULT = { wifi: 'WiFi故障', cable: '网线故障', port: '墙面端口', auth: '认证问题', speed: '网速慢/掉线', other: '其他' };
const TYPE_INFO = {
  router: { n: '路由器', c: '#A78BFA', l: 'R' },
  security: { n: '安全设备', c: '#E0A030', l: 'F' },
  core: { n: '核心交换', c: '#1B37FF', l: 'C' },
  agg: { n: '汇聚交换', c: '#7B8CFF', l: 'A' },
  access: { n: '接入交换', c: '#64748B', l: 'L' },
  wifi: { n: '无线控制', c: '#3FCF8E', l: 'W' },
  server: { n: '服务器', c: '#F472B6', l: 'S' },
};
const TPS_IDS = ['CORE-SW-01', 'AGG-A', 'SW-D3'];
const TPS_NAMES = { 'CORE-SW-01': '核心交换机A', 'AGG-A': '男生区汇聚', 'SW-D3': '3号楼接入(抖动)' };
const TPS_COLORS = ['#1B37FF', '#7B8CFF', '#E0A030'];
const PIE_COLORS = ['#1B37FF', '#7B8CFF', '#A78BFA', '#E0A030', '#3FCF8E', '#64748B'];
const AXIS = { axisLabel: { color: 'rgba(255,255,255,.42)', fontSize: 10 }, axisLine: { lineStyle: { color: 'rgba(255,255,255,.16)' } } };
const SPLIT = { splitLine: { lineStyle: { color: 'rgba(255,255,255,.07)' } } };

createApp({
  setup() {
    /* ---------- 时钟 ---------- */
    const clock = ref(''), dateStr = ref('');
    function tickClock() {
      const d = new Date(), p = x => String(x).padStart(2, '0');
      clock.value = `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
      dateStr.value = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} · 星期${'日一二三四五六'[d.getDay()]}`;
    }
    tickClock(); setInterval(tickClock, 1000);

    const fmtTime = ts => String(ts || '').slice(5, 16).replace('T', ' ');
    const fmtClock = t => { const d = new Date(t), p = x => String(x).padStart(2, '0'); return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; };
    const statusName = s => STATUS[s] || s;
    const sevClass = s => s === '高危' ? 'high' : s === '中危' ? 'mid' : 'low';

    /* ---------- 工单态势 ---------- */
    const stats = reactive({ total: 0, open: 0, todayNew: 0, resolvedRate: 0, satisfaction: 0, avgResponseMin: 0, byType: {}, byBuilding: {}, trend: [], recent: [] });
    const recent = computed(() => stats.recent || []);
    const kpis = computed(() => [
      { label: '累计工单', value: stats.total, unit: '单', color: '#1B37FF' },
      { label: '待处理', value: stats.open, unit: '单', color: '#E0A030' },
      { label: '今日新增', value: stats.todayNew, unit: '单', color: '#7B8CFF' },
      { label: '解决率', value: stats.resolvedRate, unit: '%', color: '#3FCF8E' },
      { label: '回访满意度', value: stats.satisfaction, unit: '分', color: '#E0A030' },
      { label: '平均响应', value: stats.avgResponseMin, unit: 'min', color: '#1B37FF' },
    ]);

    let trendChart = null, faultChart = null, buildingChart = null;
    function updateTrend() {
      const el = document.getElementById('chart-trend'); if (!el) return;
      if (!trendChart) trendChart = echarts.init(el);
      const tr = stats.trend || [];
      trendChart.setOption({
        animation: false, color: ['#1B37FF', '#3FCF8E'],
        legend: { bottom: 0, textStyle: { color: 'rgba(255,255,255,.42)', fontSize: 11 } },
        grid: { left: 40, right: 18, top: 18, bottom: 40 },
        tooltip: { trigger: 'axis' },
        xAxis: { type: 'category', data: tr.map(x => x.label), ...AXIS },
        yAxis: { type: 'value', minInterval: 1, axisLabel: { color: 'rgba(255,255,255,.42)' }, ...SPLIT },
        series: [
          { name: '提交', type: 'line', smooth: false, showSymbol: false, data: tr.map(x => x.created), lineStyle: { width: 1.8 }, areaStyle: { color: 'rgba(27,55,255,.18)' } },
          { name: '解决', type: 'line', smooth: false, showSymbol: false, data: tr.map(x => x.resolved), lineStyle: { width: 1.8 }, areaStyle: { color: 'rgba(63,207,142,.14)' } },
        ],
      }, true);
    }
    function updateFault() {
      const el = document.getElementById('chart-fault'); if (!el) return;
      if (!faultChart) faultChart = echarts.init(el);
      const data = Object.keys(FAULT).map(k => ({ name: FAULT[k], value: stats.byType[k] || 0 })).filter(x => x.value > 0);
      faultChart.setOption({
        animation: false, color: PIE_COLORS,
        title: { text: '故障类型分布', left: 'center', top: 0, textStyle: { color: 'rgba(255,255,255,.42)', fontSize: 12, fontWeight: 400 } },
        tooltip: { trigger: 'item', formatter: '{b}: {c} 单 ({d}%)' },
        legend: { bottom: 0, textStyle: { color: 'rgba(255,255,255,.42)', fontSize: 10 }, itemWidth: 10, itemHeight: 10 },
        series: [{ type: 'pie', radius: ['36%', '62%'], center: ['50%', '48%'], data, label: { color: 'rgba(255,255,255,.80)', fontSize: 10, formatter: '{b}\n{c}' }, labelLine: { lineStyle: { color: 'rgba(255,255,255,.16)' } }, itemStyle: { borderColor: '#0A0A0A', borderWidth: 2 } }],
      }, true);
    }
    function updateBuilding() {
      const el = document.getElementById('chart-building'); if (!el) return;
      if (!buildingChart) buildingChart = echarts.init(el);
      const entries = Object.entries(stats.byBuilding || {}).sort((a, b) => b[1] - a[1]);
      buildingChart.setOption({
        animation: false,
        title: { text: '楼栋报修分布', left: 'center', top: 0, textStyle: { color: 'rgba(255,255,255,.42)', fontSize: 12, fontWeight: 400 } },
        grid: { left: 70, right: 24, top: 30, bottom: 20 },
        tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
        xAxis: { type: 'value', minInterval: 1, axisLabel: { color: 'rgba(255,255,255,.42)' }, ...SPLIT },
        yAxis: { type: 'category', data: entries.map(x => x[0]).reverse(), ...AXIS },
        series: [{ type: 'bar', data: entries.map(x => x[1]).reverse(), barWidth: '55%', itemStyle: { color: new echarts.graphic.LinearGradient(0, 0, 1, 0, [{ offset: 0, color: '#1B37FF' }, { offset: 1, color: '#1B37FF' }]), borderRadius: 0 }, label: { show: true, position: 'right', color: 'rgba(255,255,255,.80)', fontSize: 10 } }],
      }, true);
    }
    async function loadStats() {
      try {
        const data = await request('/api/tickets/stats/summary');
        Object.assign(stats, data);
        updateTrend(); updateFault(); updateBuilding();
      } catch { /* 大屏静默重试 */ }
    }

    /* ---------- 拓扑 ---------- */
    const topo = reactive({ nodes: [], links: [], vlans: [] });
    const selId = ref(null);
    const sel = computed(() => topo.nodes.find(n => n.id === selId.value) || null);
    const nodeById = id => topo.nodes.find(n => n.id === id) || { x: 0, y: 0, live: {} };
    const typeInfo = t => TYPE_INFO[t] || { n: t, c: '#1B37FF', l: '?' };
    const ratio = n => n.capMbps ? n.live.throughput / n.capMbps : 0;
    function linkColor(lk) { const u = Math.max(ratio(nodeById(lk.from)), ratio(nodeById(lk.to))); return u >= 0.85 ? '#FF6B6B' : (u >= 0.6 ? '#E0A030' : 'rgba(63,207,142,.5)'); }
    function linkWidth(lk) { const u = Math.max(ratio(nodeById(lk.from)), ratio(nodeById(lk.to))); return 1.6 + u * 3.4; }
    const linkTouches = lk => lk.from === selId.value || lk.to === selId.value;
    function selectNode(n) { selId.value = selId.value === n.id ? null : n.id; }

    let tpsChart = null, sparkChart = null;
    function updateTps() {
      const el = document.getElementById('chart-tps'); if (!el) return;
      if (!tpsChart) tpsChart = echarts.init(el);
      const base = nodeById(TPS_IDS[0]);
      const labels = (base.live.history || []).map(p => fmtClock(p.t));
      const series = TPS_IDS.map((id, i) => ({
        name: TPS_NAMES[id], type: 'line', smooth: true, showSymbol: false, animation: false,
        data: (nodeById(id).live.history || []).map(p => p.v),
        lineStyle: { width: 1.8, color: TPS_COLORS[i] }, itemStyle: { color: TPS_COLORS[i] }, areaStyle: { color: TPS_COLORS[i] + '22' },
      }));
      tpsChart.setOption({
        animation: false, color: TPS_COLORS,
        legend: { bottom: 0, textStyle: { color: 'rgba(255,255,255,.42)', fontSize: 11 } },
        grid: { left: 52, right: 20, top: 20, bottom: 44 },
        tooltip: { trigger: 'axis' },
        xAxis: { type: 'category', data: labels, ...AXIS },
        yAxis: { type: 'value', name: 'Mbps', nameTextStyle: { color: 'rgba(255,255,255,.42)' }, axisLabel: { color: 'rgba(255,255,255,.42)' }, ...SPLIT },
        series,
      }, true);
    }
    function updateSpark() {
      const el = document.getElementById('chart-spark'); if (!el || !sel.value) return;
      if (!sparkChart) sparkChart = echarts.init(el);
      const his = sel.value.live.history || [];
      sparkChart.setOption({
        animation: false, grid: { left: 46, right: 12, top: 10, bottom: 24 }, tooltip: { trigger: 'axis' },
        xAxis: { type: 'category', data: his.map(p => fmtClock(p.t)), axisLabel: { color: 'rgba(255,255,255,.42)', fontSize: 9 }, axisLine: { lineStyle: { color: 'rgba(255,255,255,.16)' } } },
        yAxis: { type: 'value', axisLabel: { color: 'rgba(255,255,255,.42)', fontSize: 9 }, ...SPLIT },
        series: [{ type: 'line', smooth: false, showSymbol: false, data: his.map(p => p.v), lineStyle: { width: 1.8, color: '#1B37FF' }, areaStyle: { color: 'rgba(27,55,255,.16)' } }],
      }, true);
    }
    watch(selId, () => nextTick(updateSpark));
    async function loadTopo() {
      try {
        const data = await request('/api/network/topology');
        topo.nodes = data.nodes; topo.links = data.links; topo.vlans = data.vlans;
        updateTps(); if (sel.value) updateSpark();
      } catch { /* 静默 */ }
    }

    /* ---------- 安全 ---------- */
    const events = ref([]);
    let radarChart = null;
    function updateRadar(ind) {
      const el = document.getElementById('chart-radar'); if (!el) return;
      const value = ind.map(x => Number(x.value.toFixed(1)));
      if (!radarChart) {
        radarChart = echarts.init(el);
        radarChart.setOption({
          animation: false, color: ['#1B37FF'], tooltip: {},
          radar: { indicator: ind.map(x => ({ name: x.name, max: 100 })), radius: '62%', axisName: { color: 'rgba(255,255,255,.42)', fontSize: 11 }, splitArea: { areaStyle: { color: ['rgba(27,55,255,.05)', 'rgba(27,55,255,.08)'] } }, splitLine: { lineStyle: { color: 'rgba(255,255,255,.1)' } }, axisLine: { lineStyle: { color: 'rgba(255,255,255,.16)' } } },
          series: [{ type: 'radar', data: [{ value, name: '安全态势', areaStyle: { color: 'rgba(255,255,255,.16)' }, lineStyle: { color: '#1B37FF', width: 1.8 }, itemStyle: { color: '#1B37FF' }, symbolSize: 3 }] }],
        });
      } else { radarChart.setOption({ series: [{ data: [{ value, name: '安全态势' }] }] }); }
    }
    async function loadEvents() {
      try {
        const ev = await request('/api/security/events?limit=12');
        events.value = ev.list;
        const ind = await request('/api/security/radar');
        updateRadar(ind.indicators);
      } catch { /* 静默 */ }
    }

    /* ---------- 启动 ---------- */
    onMounted(() => {
      loadStats(); loadTopo(); loadEvents();
      setInterval(loadTopo, 2000);
      setInterval(loadStats, 5000);
      setInterval(loadEvents, 5000);
      window.addEventListener('resize', () => {
        [trendChart, faultChart, buildingChart, tpsChart, radarChart, sparkChart].forEach(c => c && c.resize());
      });
    });

    return {
      clock, dateStr, kpis, recent, stats,
      fmtTime, statusName, sevClass,
      topo, selId, sel, nodeById, typeInfo, linkColor, linkWidth, linkTouches, selectNode,
      events,
    };
  },
}).mount('#app');