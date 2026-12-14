'use strict';
/* 宿网通 · 宿舍网络报修运维大屏（冷白 GRID + 实时演练 + 值班接单联动） */
const { createApp, reactive, ref, computed, nextTick, watch, onMounted } = Vue;

// 每个数据源分别记录新鲜度；失败时保留最后一份数据。
const feeds = reactive({});
const online = ref(navigator.onLine);
async function request(url) {
  const key = url.split('?')[0];
  feeds[key] ||= { at:0, failed:false, pending:false };
  const feed = feeds[key];
  if (feed.pending) throw new Error('更新中');
  feed.pending = true;
  try {
    const res = await fetch(url, {signal:AbortSignal.timeout(4500), cache:'no-store'});
    const json = await res.json();
    if (!res.ok || !json.ok) throw new Error('更新失败');
    feed.at = Date.now(); feed.failed = false;
    return json.data;
  } catch (err) {
    feed.failed = true;
    throw err;
  } finally {
    feed.pending = false;
  }
}

const STATUS = { pending: '待派单', assigned: '已派单', processing: '处理中', resolved: '待确认', closed: '已关闭' };
const FAULT = { wifi: 'WiFi故障', cable: '网线故障', port: '墙面端口', auth: '认证问题', speed: '网速慢/掉线', other: '其他' };
const TYPE_INFO = {
  router: { n: '路由器', c: '#0A0A0A' },
  security: { n: '安全设备', c: '#0A0A0A' },
  core: { n: '核心交换', c: '#1B37FF' },
  agg: { n: '汇聚交换', c: '#1B37FF' },
  access: { n: '接入交换', c: '#127A3E' },
  wifi: { n: '无线控制', c: '#127A3E' },
  server: { n: '服务器', c: '#0A0A0A' },
};
const TPS_IDS = ['CORE-SW-01', 'AGG-A', 'SW-F1'];
const TPS_NAMES = { 'CORE-SW-01': '核心交换机A', 'AGG-A': '男生宿舍汇聚', 'SW-F1': '女生宿舍接入' };
const PIE_COLORS = ['#1B37FF', '#0A0A0A', '#4B5563', '#8C8C86', '#B8B8B2', '#DCDCD6'];
const AXIS = { axisLabel: { color: '#7A7A74', fontSize: 10.5, fontFamily: 'JetBrains Mono' }, axisLine: { lineStyle: { color: '#0A0A0A' } }, axisTick: { show: false } };
const SPLIT = { splitLine: { lineStyle: { color: '#E8E8E4', type: 'dashed' } } };
const TOOLTIP = { backgroundColor: '#FFFFFF', borderColor: '#0A0A0A', borderWidth: 1, textStyle: { color: '#0A0A0A', fontSize: 12 } };

createApp({
  setup() {
    const compact = ref(location.hash!=='#detail');
    const full = ref(false);
    document.addEventListener('fullscreenchange',()=>{full.value=!!document.fullscreenElement});
    async function fullscreen(){
      try {
        if (document.fullscreenElement) await document.exitFullscreen();
        else { compact.value=true; controls.value=false; await document.documentElement.requestFullscreen(); }
      } catch { pushNotif('danger','全屏未开启','请按 F11 切换全屏','浏览器未允许自动全屏',false); }
    }
    const controls = ref(false), now = ref(Date.now());
    const lastTime = key => feeds[key]?.at ? fmtClock(feeds[key].at) : '—';
    const lastTopo = computed(() => lastTime('/api/network/topology'));
    const lastStats = computed(() => lastTime('/api/tickets/stats/summary'));
    const feedState = computed(() => {
      if (!online.value) return '连接中断';
      const sources = Object.values(feeds);
      if (sources.length && sources.every(f=>f.failed)) return '连接中断';
      if (sources.some(f=>f.failed || (f.at && now.value - f.at > 11000))) return '数据延迟';
      return sources.length < 6 || sources.some(f=>!f.at) ? '连接中' : '正常';
    });
    const clock = ref(''), dateStr = ref('');
    function tickClock() {
      now.value = Date.now();
      const d = new Date(), p = x => String(x).padStart(2, '0');
      clock.value = `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
      dateStr.value = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} · 星期${'日一二三四五六'[d.getDay()]}`;
    }
    tickClock(); setInterval(tickClock, 1000);

    const fmtTime = ts => String(ts || '').slice(5, 16).replace('T', ' ');
    const fmtClock = t => { const d = new Date(t), p = x => String(x).padStart(2, '0'); return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; };
    const statusName = s => STATUS[s] || s;
    const sevClass = s => s === '高危' ? 'high' : s === '中危' ? 'mid' : 'low';

    /* ---------- 提示音 ---------- */
    const soundOn = ref(true);
    let audioCtx = null;
    function playTone(kind) {
      if (!soundOn.value) return;
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        if (!audioCtx) audioCtx = new AC();
        if (audioCtx.state === 'suspended') audioCtx.resume();
        const now = audioCtx.currentTime;
        const beep = (freq, start, dur, vol = 0.06) => {
          const osc = audioCtx.createOscillator(), g = audioCtx.createGain();
          osc.type = kind === 'alarm' ? 'square' : 'sine';
          osc.frequency.setValueAtTime(freq, now + start);
          g.gain.setValueAtTime(vol, now + start);
          g.gain.exponentialRampToValueAtTime(0.001, now + start + dur);
          osc.connect(g); g.connect(audioCtx.destination);
          osc.start(now + start); osc.stop(now + start + dur);
        };
        if (kind === 'alarm') { beep(880, 0, 0.14); beep(660, 0.18, 0.18); beep(880, 0.40, 0.16); }
        else if (kind === 'ticket') { beep(587, 0, 0.10); beep(880, 0.11, 0.18); }
        else if (kind === 'ok') { beep(523, 0, 0.10); beep(659, 0.10, 0.10); beep(784, 0.20, 0.18); }
      } catch {}
    }

    /* ---------- 演练状态 & 右上角通知 ---------- */
    const drill = reactive({
      outageM: false, outageF: false,
      extraTotal: 0, extraOpen: 0, extraToday: 0, extraM: 0, extraF: 0,
      extraByType: { wifi: 0, cable: 0, port: 0, auth: 0, speed: 0, other: 0 },
      seq: 1,
    });
    function todayCompact() {
      const d = new Date(), p = x => String(x).padStart(2, '0');
      return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
    }
    const hasOutage = computed(() => drill.outageM || drill.outageF);
    const outageSummary = computed(() => {
      const arr = [];
      if (drill.outageM) arr.push('男生宿舍楼（SW-M1 失联 · 丢包100%）');
      if (drill.outageF) arr.push('女生宿舍楼（SW-F1 失联 · 丢包100%）');
      return arr.join(' ｜ ');
    });
    const notifs = ref([]);
    function pushNotif(kind, tag, title, desc, canRepair = false) {
      const id = Date.now() + Math.random();
      notifs.value.unshift({ id, kind, tag, title, desc, canRepair, time: clock.value });
      if (notifs.value.length > 3) notifs.value.pop();
      setTimeout(() => { notifs.value = notifs.value.filter(x => x.id !== id); }, kind === 'danger' ? 9000 : 5000);
    }

    /* ---------- 首屏两栋宿舍实时健康卡 ---------- */
    const buildingsRaw = ref([]);
    const liveBuildings = computed(() => {
      if (!buildingsRaw.value.length) return [];
      const m = buildingsRaw.value.find(b => b.id === 'M1') || { id: 'M1', name: '男生宿舍楼', online: 99.2, latency: 11, note: '男生宿舍楼，网络运行正常' };
      const f = buildingsRaw.value.find(b => b.id === 'F1') || { id: 'F1', name: '女生宿舍楼', online: 94.6, latency: 24, note: '3楼西侧走廊AP信号偏弱告警' };
      return [
        {
          id: 'M1', name: m.name, swId: 'SW-M1', vlanLabel: 'VLAN 20',
          cardCls: drill.outageM ? 'down' : '',
          statusLabel: drill.outageM ? '演练断网' : m.status==='normal'?'运行正常':'网络告警',
          online: drill.outageM ? '0.0' : (m.live ? m.live.online : m.online),
          users: drill.outageM ? 0 : 586,
          latencyText: drill.outageM ? 'TIMEOUT' : `${m.live ? m.live.latency : m.latency} ms`,
          note: drill.outageM ? 'SW-M1 上联光口失联 · 丢包 100%' : m.note,
        },
        {
          id: 'F1', name: f.name, swId: 'SW-F1', vlanLabel: 'VLAN 30',
          cardCls: drill.outageF ? 'down' : 'warn',
          statusLabel: drill.outageF ? '演练断网' : f.status==='normal'?'运行正常':'网络告警',
          online: drill.outageF ? '0.0' : (f.live ? f.live.online : f.online),
          users: drill.outageF ? 0 : 542,
          latencyText: drill.outageF ? 'TIMEOUT' : `${f.live ? f.live.latency : f.latency} ms`,
          note: drill.outageF ? 'SW-F1 上联光口失联 · 丢包 100%' : f.note,
        },
      ];
    });

    /* ---------- 今日值班老师与维护团队 ---------- */
    const dutyBase = ref([]);
    const drillDutyOverrides = reactive({});
    const dutyList = computed(() => dutyBase.value.map(m => {
      const ov = drillDutyOverrides[m.name];
      return ov ? { ...m, ...ov } : m;
    }));
    async function loadDuty() {
      try { dutyBase.value = (await request('/api/duty-roster')).list; } catch {}
    }

    /* ---------- 工单态势 ---------- */
    const stats = reactive({ total: 0, open: 0, todayNew: 0, resolvedRate: 0, satisfaction: 0, avgResponseMin: 0, byType: {}, byBuilding: {}, trend: [], recent: [] });
    const trendEmpty = computed(() => stats.trend.length > 0 && !stats.trend.some(x=>x.created || x.resolved));
    watch(trendEmpty, empty => { if (!empty) nextTick(updateTrend); });
    const drillTickets = ref([]);
    const recent = computed(() => [...drillTickets.value, ...(stats.recent || [])].slice(0, 10));
    const kpis = computed(() => {
      const total = stats.total;
      const open = stats.open;
      // 演练新增仅进入在办数，不计入真实确认修复率。
      const rate = stats.resolvedRate;
      return [
        { label: '库内工单', value: total, unit: '单', color: '#0A0A0A' },
        { label: '在办工单', value: open, unit: '单', color: '#1B37FF' },
        { label: '今日新增', value: stats.todayNew, unit: '单', color: '#0A0A0A' },
        { label: '确认修复率', value: rate, unit: '%', color: '#127A3E' },
        { label: '学生满意度', value: stats.ratingCount ? stats.satisfaction : '—', unit: '分', color: '#0A0A0A' },
        { label: '平均响应', value: stats.avgResponseMin, unit: 'min', color: '#0A0A0A' },
      ];
    });

    let trendChart = null, faultChart = null, buildingChart = null;
    function updateTrend() {
      if (trendEmpty.value) return;
      const el = document.getElementById('chart-trend'); if (!el || !el.clientWidth || !el.clientHeight) return;
      if (!trendChart) trendChart = echarts.init(el); else trendChart.resize();
      const tr = stats.trend || [];
      trendChart.setOption({
        animation: false, color: ['#0A0A0A', '#1B37FF'],
        legend: { right: 4, top: 0, textStyle: { color: '#555550', fontSize: 11 } },
        grid: { left: 34, right: 16, top: 30, bottom: 26 },
        tooltip: { trigger: 'axis', ...TOOLTIP },
        xAxis: { type: 'category', data: tr.map(x => x.label), ...AXIS },
        yAxis: { type: 'value', minInterval: 1, ...AXIS, ...SPLIT },
        series: [
          { name: '提交工单', type: 'line', smooth: 0.25, symbol: 'circle', symbolSize: 5, data: tr.map(x => x.created), lineStyle: { width: 2 }, areaStyle: { color: 'rgba(10,10,10,.04)' } },
          { name: '确认修复', type: 'line', smooth: 0.25, symbol: 'circle', symbolSize: 5, data: tr.map(x => x.resolved), lineStyle: { width: 2 }, areaStyle: { color: 'rgba(27,55,255,.07)' } },
        ],
      }, true);
    }
    function updateFault() {
      const el = document.getElementById('chart-fault'); if (!el || !el.clientWidth || !el.clientHeight) return;
      if (!faultChart) faultChart = echarts.init(el);
      const data = Object.keys(FAULT).map(k => ({ name: FAULT[k], value: (stats.byType[k] || 0) })).filter(x => x.value > 0);
      faultChart.setOption({
        animation: false, color: PIE_COLORS,
        title: { text: '故障类型分布', left: 0, top: 0, textStyle: { color: '#0A0A0A', fontSize: 12.5, fontWeight: 700 } },
        tooltip: { trigger: 'item', ...TOOLTIP, formatter: '{b}: {c} 单 ({d}%)' },
        series: [{
          type: 'pie', radius: ['46%', '70%'], center: ['50%', '56%'], data,
          label: { color: '#0A0A0A', fontSize: 11, formatter: '{b} {c}' },
          labelLine: { length: 10, length2: 8, lineStyle: { color: '#BDBDB7' } },
          itemStyle: { borderColor: '#FFFFFF', borderWidth: 2 },
        }],
      }, true);
    }
    function updateBuilding() {
      const el = document.getElementById('chart-building'); if (!el || !el.clientWidth || !el.clientHeight) return;
      if (!buildingChart) buildingChart = echarts.init(el);
      const mVal = (stats.byBuilding['男生宿舍楼'] || 0);
      const fVal = (stats.byBuilding['女生宿舍楼'] || 0);
      buildingChart.setOption({
        animation: false,
        title: { text: '两栋宿舍楼报修对比', left: 0, top: 0, textStyle: { color: '#0A0A0A', fontSize: 12.5, fontWeight: 700 } },
        grid: { left: 82, right: 48, top: 42, bottom: 22 },
        tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, ...TOOLTIP },
        xAxis: { type: 'value', minInterval: 1, ...AXIS, ...SPLIT },
        yAxis: { type: 'category', data: ['女生宿舍楼', '男生宿舍楼'], axisLabel: { color: '#0A0A0A', fontSize: 12, fontWeight: 700 }, axisLine: { lineStyle: { color: '#0A0A0A' } }, axisTick: { show: false } },
        series: [{
          type: 'bar', barMaxWidth: 26,
          data: [
            { value: fVal, itemStyle: { color: drill.outageF ? '#C41E1E' : '#0A0A0A' } },
            { value: mVal, itemStyle: { color: drill.outageM ? '#C41E1E' : '#1B37FF' } },
          ],
          label: { show: true, position: 'right', color: '#0A0A0A', fontFamily: 'JetBrains Mono', fontSize: 12, fontWeight: 700, formatter: '{c} 单' },
        }],
      }, true);
    }
    async function loadStats() {
      try {
        const [st, bld] = await Promise.all([request('/api/tickets/stats/summary'), request('/api/buildings')]);
        Object.assign(stats, st);
        buildingsRaw.value = bld.list || [];
        updateTrend(); updateFault(); updateBuilding();
      } catch {}
    }

    /* ---------- 演练按钮动作 ---------- */
    const sampleNew = [
      { sid: 'DEMO-327', name: '吴*', bldId: 'M1', bld: '男生宿舍楼', room: '305', faultKey: 'wifi', faultName: 'WiFi故障', title: '宿舍WiFi连接后频繁断流', tech: '陈建军' },
      { sid: 'DEMO-320', name: '王*', bldId: 'M1', bld: '男生宿舍楼', room: '214', faultKey: 'cable', faultName: '网线故障', title: '书桌网口插上网线无反应', tech: '陈建军' },
      { sid: 'DEMO-310', name: '杨*', bldId: 'F1', bld: '女生宿舍楼', room: '412', faultKey: 'auth', faultName: '认证问题', title: '手机连ZX-Dorm弹不出认证页', tech: '周晓峰' },
    ];
    let sampleIdx = 0;

    function triggerOutage(bldId) {
      const isM = bldId === 'M1';
      if (isM ? drill.outageM : drill.outageF) return;
      if (isM) drill.outageM = true; else drill.outageF = true;
      const bldName = isM ? '男生宿舍楼' : '女生宿舍楼';
      const sw = isM ? 'SW-M1' : 'SW-F1';
      const no = 'SIM-' + todayCompact() + '9' + String(drill.seq++).padStart(2, '0');
      drill.extraTotal += 1; drill.extraOpen += 1; drill.extraToday += 1;
      drill.extraByType.wifi = (drill.extraByType.wifi || 0) + 1;
      if (isM) drill.extraM += 1; else drill.extraF += 1;
      playTone('alarm');
      pushNotif('danger', '紧急断网告警', `${bldName}整栋链路中断（${sw}）`, `在线率已暴跌至 0%，仅本页模拟派发工单 ${no}。`, true);
      drillTickets.value.unshift({ no, title: `${bldName}整栋断网，有线与WiFi均无法连接`, building: bldName, buildingId:bldId, room: '整栋', faultName: 'WiFi故障', student: '系统告警', status: 'assigned', priority: 'urgent', createdAt: new Date().toISOString(), _flash: 'flash-red' });
      drillEvents.value.unshift({ id: 'd' + Date.now(), ruleId: 'R-NET-DOWN', ruleName: `${bldName}整栋链路中断`, severity: '高危', ts: new Date().toISOString(), sourceIp: sw, action: 'alarm' });
      const lead = isM ? '陈建军' : '周晓峰';
      drillDutyOverrides[lead] = { status: 'dispatch', statusText: '紧急接单', currentTicket: `紧急工单：${no}（已派单）`, activeCount: 2 };
      drillDutyOverrides['赵志强'] = { status: 'dispatch', statusText: '协同接单', currentTicket: `协同工单：${no}（待处置）`, activeCount: 1 };
      updateTrend(); updateFault(); updateBuilding(); updateTps();
    }

    function simulateNewTicket() {
      const s = sampleNew[sampleIdx++ % sampleNew.length];
      const no = 'SIM-' + todayCompact() + '8' + String(drill.seq++).padStart(2, '0');
      drill.extraTotal += 1; drill.extraOpen += 1; drill.extraToday += 1;
      drill.extraByType[s.faultKey] = (drill.extraByType[s.faultKey] || 0) + 1;
      if (s.bldId === 'M1') drill.extraM += 1; else drill.extraF += 1;
      playTone('ticket');
      pushNotif('', '收到新工单', `${no} · ${s.title}`, `${s.bld} ${s.room} ｜ ${s.faultName} ｜ 实名：${s.sid} ${s.name}`, false);
      drillTickets.value.unshift({ no, title: s.title, building: s.bld, buildingId:s.bldId, room: s.room, faultName: s.faultName, student: `${s.sid} ${s.name}`, status: 'pending', priority: 'normal', createdAt: new Date().toISOString(), _flash: 'flash' });
      if (!drillDutyOverrides[s.tech] || drillDutyOverrides[s.tech].status !== 'dispatch') {
        drillDutyOverrides[s.tech] = { status: 'busy', statusText: '已接单', currentTicket: `已接工单：${no}（待处理）`, activeCount: 2 };
      }
      updateTrend(); updateFault(); updateBuilding();
    }

    function recoverAll() {
      const hadDrill = hasOutage.value || drill.extraTotal > 0 || drillTickets.value.length > 0;
      const wasDown = hasOutage.value;
      drill.outageM = false; drill.outageF = false;
      drill.extraTotal = 0; drill.extraOpen = 0; drill.extraToday = 0;
      drill.extraM = 0; drill.extraF = 0;
      for (const k of Object.keys(drill.extraByType)) drill.extraByType[k] = 0;
      drillTickets.value = [];
      for (const k of Object.keys(drillDutyOverrides)) delete drillDutyOverrides[k];
      if (wasDown) {
        playTone('ok');
        pushNotif('ok', '链路已恢复', '网管已完成上联光口抢修恢复', '受影响宿舍楼在线率、工单态势与吞吐量已恢复基线。', false);
        drillEvents.value.unshift({ id: 'r' + Date.now(), ruleId: 'R-NET-UP', ruleName: '宿舍区上联链路恢复正常', severity: '低危', ts: new Date().toISOString(), sourceIp: 'CORE-SW-01', action: 'recovered' });
      } else if (hadDrill) {
        playTone('ok');
        pushNotif('ok', '演练已复位', '前端模拟工单与态势已一键恢复至真实基线', '未改动后台真实工单数据。', false);
      }
      updateTrend(); updateFault(); updateBuilding(); updateTps();
    }

    /* ---------- 拓扑与吞吐 ---------- */
    const topo = reactive({ nodes: [], links: [], vlans: [] });
    const selId = ref(null);
    const focusId = computed(()=>['SW-M1','SW-F1'].includes(selId.value) ? selId.value.slice(3) : '');
    const activeRows = computed(()=>[...drillTickets.value,...(focusId.value ? stats.localActive?.[focusId.value] || [] : stats.active || [])].filter(t=>!focusId.value || t.buildingId===focusId.value));
    const sel = computed(() => topo.nodes.find(n => n.id === selId.value) || null);
    const nodeById = id => topo.nodes.find(n => n.id === id) || { x: 0, y: 0, live: {} };
    const typeInfo = t => TYPE_INFO[t] || { n: t, c: '#1B37FF' };
    const nodeDown = n => (n.id === 'SW-M1' && drill.outageM) || (n.id === 'SW-F1' && drill.outageF);
    const nodeTp = n => nodeDown(n) ? 0 : (n.live ? n.live.throughput : 0);
    const nodeStateText = n => nodeDown(n) ? '断网失联' : (n.live && n.live.status !== 'up' ? '轻微告警' : '正常');
    const nodeFill = n => nodeDown(n) ? '#FCEEEE' : '#FFFFFF';
    const nodeStroke = n => nodeDown(n) ? '#C41E1E' : (n.live && n.live.status !== 'up' ? '#A85E00' : '#0A0A0A');
    const nodeBar = n => nodeDown(n) ? '#C41E1E' : (n.live && n.live.status !== 'up' ? '#A85E00' : typeInfo(n.type).c);
    const nodeSubCol = n => nodeDown(n) ? '#C41E1E' : (n.live && n.live.status !== 'up' ? '#A85E00' : '#1B37FF');
    const nodePillCls = n => nodeDown(n) ? 'down' : (n.live && n.live.status === 'up' ? 'ok' : 'warn');
    function linkColor(lk) {
      if ((lk.to === 'SW-M1' && drill.outageM) || (lk.to === 'SW-F1' && drill.outageF)) return '#C41E1E';
      if (lk.to === 'SW-F1') return '#A85E00';
      return '#0A0A0A';
    }
    function linkWidth(lk) { return ((lk.to === 'SW-M1' && drill.outageM) || (lk.to === 'SW-F1' && drill.outageF)) ? 2.4 : 1.6; }
    function linkDash(lk) { return (lk.to === 'SW-F1' || (lk.to === 'SW-M1' && drill.outageM)) ? '5 3' : ''; }
    const linkTouches = lk => lk.from === selId.value || lk.to === selId.value;
    function selectNode(n) { selId.value = selId.value === n.id ? null : n.id; }

    let tpsChart = null, sparkChart = null, radarChart = null;
    function updateTps() {
      const el = document.getElementById('chart-tps'); if (!el || !el.clientWidth || !el.clientHeight) return;
      if (!tpsChart) tpsChart = echarts.init(el);
      const base = nodeById(TPS_IDS[0]);
      const labels = (base.live.history || []).map(p => fmtClock(p.t));
      const colors = ['#1B37FF', drill.outageM ? '#C41E1E' : '#0A0A0A', drill.outageF ? '#C41E1E' : '#A85E00'];
      const series = TPS_IDS.map((id, i) => ({
        name: TPS_NAMES[id] + ((id === 'AGG-A' && drill.outageM) || (id === 'SW-F1' && drill.outageF) ? '(断网)' : ''),
        type: 'line', smooth: 0.25, showSymbol: false, animation: false,
        data: (nodeById(id).live.history || []).map(p => ((id === 'AGG-A' && drill.outageM) || (id === 'SW-F1' && drill.outageF)) ? 0 : p.v),
        lineStyle: { width: 2, color: colors[i], type: i === 2 ? 'dashed' : 'solid' },
        itemStyle: { color: colors[i] },
        areaStyle: i === 0 ? { color: 'rgba(27,55,255,.06)' } : undefined,
      }));
      tpsChart.setOption({
        animation: false, color: colors,
        legend: { type:'scroll', bottom: 0, textStyle: { color: '#555550', fontSize: 11 } },
        grid: { left: 50, right: 22, top: 12, bottom: 48 },
        tooltip: { trigger: 'axis', ...TOOLTIP },
        xAxis: { type: 'category', data: labels, ...AXIS },
        yAxis: { type: 'value', axisLabel: { color: '#7A7A74', fontSize: 10, fontFamily: 'JetBrains Mono', formatter: '{value}M' }, ...SPLIT },
        series,
      }, true);
    }
    function updateSpark() {
      if (!sel.value || compact.value) return;
      const el = document.getElementById('chart-spark'); if (!el || !el.clientWidth || !el.clientHeight) return;
      if (!sparkChart) sparkChart = echarts.init(el);
      const hist = sel.value.live.history || [];
      sparkChart.setOption({
        animation: false, grid: { left: 32, right: 8, top: 8, bottom: 16 },
        xAxis: { type: 'category', show: false, data: hist.map(p => p.t) },
        yAxis: { type: 'value', axisLabel: { color: '#7A7A74', fontSize: 9 }, splitLine: { show: false } },
        series: [{ type: 'line', smooth: true, showSymbol: false, data: hist.map(p => nodeDown(sel.value) ? 0 : p.v), lineStyle: { width: 1.8, color: nodeDown(sel.value) ? '#C41E1E' : '#1B37FF' }, areaStyle: { color: 'rgba(27,55,255,.08)' } }],
      }, true);
    }
    watch(selId, () => nextTick(() => { if (sparkChart) { sparkChart.dispose(); sparkChart = null; } updateSpark(); }));

    async function loadTopo() {
      try {
        const data = await request('/api/network/topology');
        topo.nodes = data.nodes; topo.links = data.links; topo.vlans = data.vlans;
        updateTps(); if (sel.value) updateSpark();
      } catch {}
    }

    /* ---------- 安全事件 + 雷达 ---------- */
    const drillEvents = ref([]);
    const rawEvents = ref([]);
    const events = computed(() => [...drillEvents.value, ...rawEvents.value].slice(0, 10));
    async function loadSecurity() {
      try {
        const ev = await request('/api/security/events?limit=8');
        rawEvents.value = ev.list || [];
      } catch {}
      try {
        const st = await request('/api/security/radar');
        const el = document.getElementById('chart-radar');
        const inds = (st && (st.indicators || st.radar)) || [];
        if (el?.clientWidth && inds.length) {
          if (!radarChart) radarChart = echarts.init(el);
          radarChart.setOption({
            animation: false,
            radar: {
              indicator: inds.map(r => ({ name: r.name, max: 100 })),
              axisName: { color: '#0A0A0A', fontSize: 11, fontWeight: 600 },
              splitLine: { lineStyle: { color: '#DCDCD6' } },
              splitArea: { areaStyle: { color: ['#FFFFFF', '#F7F7F5'] } },
              axisLine: { lineStyle: { color: '#DCDCD6' } },
            },
            series: [{
              type: 'radar',
              data: [{ value: inds.map(r => r.value != null ? r.value : r.score), name: '安全态势' }],
              lineStyle: { color: '#1B37FF', width: 2 },
              itemStyle: { color: '#1B37FF' },
              areaStyle: { color: 'rgba(27,55,255,.14)' },
            }],
          }, true);
        }
      } catch {}
    }

    function redraw() {
      [trendChart,faultChart,buildingChart,tpsChart,radarChart,sparkChart].forEach(c=>{
        if (c && c.getDom()?.clientWidth) c.resize();
      });
      updateTrend(); updateFault(); updateBuilding(); updateTps();
      if(!compact.value) updateSpark();
    }
    watch(compact, () => {
      if(sparkChart) {sparkChart.dispose();sparkChart=null}
      if(!compact.value) nextTick(loadSecurity);
      history.replaceState(null,'',compact.value?'#overview':'#detail');
      nextTick(()=>{window.scrollTo(0,0);redraw()});
    });
    onMounted(() => {
      const refresh = () => { loadStats(); loadDuty(); loadTopo(); loadSecurity(); };
      window.addEventListener('offline', () => { online.value = false; });
      window.addEventListener('online', () => { online.value = true; refresh(); });
      refresh();
      setInterval(loadStats, 5000);
      setInterval(loadDuty, 5000);
      setInterval(loadTopo, 2000);
      setInterval(loadSecurity, 5000);
      window.addEventListener('resize', () => {
        requestAnimationFrame(redraw);
      });
    });

    return {
      compact, full, fullscreen, stats, focusId, activeRows, selId, controls, feedState, lastTopo, lastStats, trendEmpty, clock, dateStr, fmtTime, statusName, sevClass,
      soundOn, drill, hasOutage, outageSummary, notifs,
      liveBuildings, dutyList, recent, kpis, events,
      triggerOutage, simulateNewTicket, recoverAll,
      topo, sel, nodeById, typeInfo, nodeDown, nodeTp, nodeStateText, nodeFill, nodeStroke, nodeBar, nodeSubCol, nodePillCls,
      linkColor, linkWidth, linkDash, linkTouches, selectNode,
    };
  },
}).mount('#app');
