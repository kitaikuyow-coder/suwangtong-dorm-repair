'use strict';
/* 宿网通 · 学生门户逻辑（Vue 3 in-DOM） */
const { createApp, ref, reactive, computed, onMounted, nextTick } = Vue;

const STATUS = { pending: '待派单', assigned: '已派单', processing: '处理中', resolved: '已解决', closed: '已关闭' };
const STATUS_CLS = { pending: 'st-pending', assigned: 'st-assigned', processing: 'st-processing', resolved: 'st-resolved', closed: 'st-closed' };
const FAULT = { wifi: 'WiFi故障', cable: '网线故障', port: '墙面端口', auth: '认证问题', speed: '网速慢/掉线', other: '其他' };

async function request(url, options = {}, retries = 2) {
  try {
    const res = await fetch(url, { headers: { 'Content-Type': 'application/json', ...(options.headers || {}) }, ...options });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) throw new Error(data.error || ('请求失败 ' + res.status));
    return data;
  } catch (e) {
    if (retries > 0 && !options.body) { await new Promise(r => setTimeout(r, 300)); return request(url, options, retries - 1); }
    throw e;
  }
}

createApp({
  setup() {
    /* ---------- 通用 ---------- */
    const toastMsg = ref(''), toastType = ref(''), toastShow = ref(false);
    let toastTimer = null;
    function showToast(msg, type = '') {
      toastMsg.value = msg; toastType.value = type; toastShow.value = true;
      clearTimeout(toastTimer); toastTimer = setTimeout(() => { toastShow.value = false; }, 2800);
    }
    const scrollProgress = ref(0);
    const navItems = [
      { id: 'home', label: '首页' }, { id: 'report', label: '在线报修' }, { id: 'mytickets', label: '我的工单' },
      { id: 'map', label: '网络状态' }, { id: 'guides', label: '自助排查' }, { id: 'diagnose', label: '诊断演示' },
      { id: 'announcements', label: '网络公告' }, { id: 'pledge', label: '文明倡议' },
    ];
    const activeNav = ref('home');
    const navIds = navItems.map(n => n.id);
    function go(id) { const el = document.getElementById(id); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
    const fmtTime = ts => String(ts || '').replace('T', ' ').slice(0, 16);
    const statusName = s => STATUS[s] || s;
    const statusClass = s => STATUS_CLS[s] || '';
    const faultName = f => FAULT[f] || f;
    const bldStatusName = s => s === 'normal' ? '运行正常' : s === 'warning' ? '部分告警' : '故障抢修';
    const bldStatusClass = s => s === 'normal' ? 'st-resolved' : s === 'warning' ? 'st-pending' : 'st-fault';
    const sevClass = s => s === '高危' ? 'high' : s === '中危' ? 'mid' : 'low';
    const tagText = t => ({ info: '信息', ok: '正常', warn: '告警', fail: '故障' }[t] || t);

    /* ---------- 看板 ---------- */
    const summary = reactive({ hero: {}, sla: {}, facts: {}, ticketStats: {}, pledgeCount: 0, announcementCount: 0 });
    const heroStats = reactive({ total: 0, open: 0, resolvedRate: 0, satisfaction: 0 });
    function animateStats(t) {
      const from = { ...heroStats }, start = performance.now(), dur = 1200;
      let done = false;
      const finish = () => { if (done) return; done = true; Object.assign(heroStats, { total: t.total, open: t.open, resolvedRate: t.resolvedRate, satisfaction: t.satisfaction }); };
      function frame(now) {
        const p = Math.min(1, (now - start) / dur), e = 1 - Math.pow(1 - p, 3);
        heroStats.total = Math.round(from.total + (t.total - from.total) * e);
        heroStats.open = Math.round(from.open + (t.open - from.open) * e);
        heroStats.resolvedRate = Number((from.resolvedRate + (t.resolvedRate - from.resolvedRate) * e).toFixed(1));
        heroStats.satisfaction = Number((from.satisfaction + (t.satisfaction - from.satisfaction) * e).toFixed(1));
        if (p < 1) requestAnimationFrame(frame); else finish();
      }
      requestAnimationFrame(frame);
      setTimeout(finish, 1900);
    }

    /* ---------- 在线报修 ---------- */
    const faultTypes = ref([]);
    const buildings = ref([]);
    const bldCount = computed(() => {
      const c = { normal: 0, warning: 0, fault: 0 };
      (buildings.value || []).forEach(b => { if (c[b.status] !== undefined) c[b.status]++; });
      return c;
    });
    const report = reactive({ studentName: '', phone: '', className: '', buildingId: '', room: '', faultType: '', title: '', desc: '', priority: 'normal' });
    const submitting = ref(false), reportDone = ref(null);
    let lastPhone = '';
    function resetReport() { Object.assign(report, { studentName: '', phone: '', className: '', buildingId: '', room: '', faultType: '', title: '', desc: '', priority: 'normal' }); reportDone.value = null; }
    async function submitReport() {
      if (report.studentName.trim().length < 2) return showToast('请填写真实姓名', 'err');
      if (!/^1\d{10}$/.test(report.phone.trim())) return showToast('请填写 11 位手机号', 'err');
      if (!report.buildingId) return showToast('请选择宿舍楼栋', 'err');
      if (!report.room.trim()) return showToast('请填写房间号', 'err');
      if (!report.faultType) return showToast('请选择故障类型', 'err');
      if (report.title.trim().length < 4) return showToast('故障标题至少 4 字', 'err');
      if (report.desc.trim().length < 10) return showToast('故障描述至少 10 字', 'err');
      submitting.value = true;
      try {
        const res = await request('/api/tickets', { method: 'POST', body: JSON.stringify(report) });
        reportDone.value = res.data; lastPhone = report.phone.trim();
        showToast('工单提交成功：' + res.data.no, 'ok');
        Object.assign(report, { buildingId: '', room: '', faultType: '', title: '', desc: '', priority: 'normal' });
      } catch (e) { showToast(e.message, 'err'); }
      submitting.value = false;
    }
    function goMineAfterReport() { queryPhone.value = lastPhone; go('mytickets'); loadMine(); }

    /* ---------- 我的工单 ---------- */
    const queryPhone = ref(''), myLoading = ref(false), myList = ref([]), mySearched = ref(false), expandedId = ref(null);
    const rating = reactive({ stars: 5, comment: '' }), followupBusy = ref(false);
    async function loadMine() {
      if (!/^1\d{10}$/.test(queryPhone.value.trim())) return showToast('请输入 11 位手机号', 'err');
      myLoading.value = true;
      try {
        const res = await request('/api/tickets/mine?phone=' + encodeURIComponent(queryPhone.value.trim()));
        myList.value = res.data.list; mySearched.value = true; expandedId.value = null;
        if (!res.data.list.length) showToast('未查到工单', '');
      } catch (e) { showToast(e.message, 'err'); }
      myLoading.value = false;
    }
    function useDemoPhone() { queryPhone.value = '13812345678'; loadMine(); }
    function toggleExpand(id) { expandedId.value = expandedId.value === id ? null : id; rating.stars = 5; rating.comment = ''; }
    function setStars(n) { rating.stars = n; }
    async function submitFollowup(t) {
      followupBusy.value = true;
      try {
        const res = await request('/api/tickets/' + t.id + '/followup', { method: 'POST', body: JSON.stringify({ phone: queryPhone.value.trim(), rating: rating.stars, comment: rating.comment }) });
        const i = myList.value.findIndex(x => x.id === t.id);
        if (i >= 0) myList.value[i] = res.data;
        showToast('回访成功，工单已关闭', 'ok');
      } catch (e) { showToast(e.message, 'err'); }
      followupBusy.value = false;
    }

    /* ---------- 宿舍网络状态图 ---------- */
    const selBuilding = ref(null);
    async function loadBuildings() {
      try {
        const res = await request('/api/buildings');
        buildings.value = res.data.list;
        if (selBuilding.value && selBuilding.value.id !== 'CENTER') {
          const nb = res.data.list.find(b => b.id === selBuilding.value.id);
          if (nb) selBuilding.value = nb;
        }
      } catch (e) { /* 静默 */ }
    }
    function selectBuilding(b) { selBuilding.value = b; }
    function selectCenter() {
      selBuilding.value = { id: 'CENTER', name: '网络中心', status: 'normal', online: 100, latency: 2, loss: 0, live: null, note: '全校宿舍网络的核心枢纽，部署核心交换机、无线控制器与认证服务器，7×24 小时监控告警。' };
    }
    function liveVal(key) { const b = selBuilding.value; if (!b) return 0; return b.live ? b.live[key] : b[key]; }
    function oneClickReport() { report.buildingId = selBuilding.value.id; go('report'); showToast('已选好楼栋，请填写故障信息', 'ok'); }

    /* ---------- 自助排查指南 ---------- */
    const guideList = ref([]), learningCount = ref(0);
    const guide = reactive({ open: false, data: {}, answers: {} });
    async function loadGuides() {
      try { const res = await request('/api/guides'); guideList.value = res.data.list; learningCount.value = res.data.learningCount; } catch (e) { /* 静默 */ }
    }
    function doneKey() { try { return JSON.parse(localStorage.getItem('swt_guides_done') || '[]'); } catch { return []; } }
    function isGuideDone(id) { return doneKey().includes(id); }
    async function openGuide(id) {
      try { const res = await request('/api/guides/' + id); guide.data = res.data; guide.answers = {}; guide.open = true; } catch (e) { showToast(e.message, 'err'); }
    }
    function closeGuide() { guide.open = false; }
    function optClass(qi, oi, q) {
      const a = guide.answers[qi];
      if (a === undefined) return '';
      if (oi === q.answer) return 'right';
      if (oi === a) return 'wrong';
      return 'dim';
    }
    const quizPassed = computed(() => {
      const qs = guide.data.quiz || [];
      return qs.length > 0 && qs.every((q, i) => guide.answers[i] === q.answer);
    });
    function chooseAnswer(qi, oi) {
      if (guide.answers[qi] !== undefined) return;
      guide.answers[qi] = oi;
      if (quizPassed.value && !isGuideDone(guide.data.id)) markDone();
    }
    async function markDone() {
      const id = guide.data.id;
      const arr = doneKey(); if (!arr.includes(id)) { arr.push(id); localStorage.setItem('swt_guides_done', JSON.stringify(arr)); }
      try {
        const res = await request('/api/guides/' + id + '/complete', { method: 'POST' });
        learningCount.value = res.data.learningCount;
        const g = guideList.value.find(x => x.id === id); if (g) g.done = res.data.done;
        showToast('学习打卡成功', 'ok');
      } catch (e) { /* 静默 */ }
    }

    /* ---------- 故障诊断演示 ---------- */
    const diagTypes = [{ key: 'wifi', name: 'WiFi掉线' }, { key: 'cable', name: '网线故障' }, { key: 'auth', name: '认证失败' }, { key: 'speed', name: '网速慢' }];
    const diagType = ref('wifi'), diagSymptom = ref(''), diagRunning = ref(false), diagResult = ref(null), shownSteps = ref(0);
    let diagTimer = null;
    function flattenSteps(steps) {
      const out = [];
      for (const st of steps) { out.push({ kind: 'phase', text: `【${st.phase}】${st.title}` }); for (const ln of st.lines) out.push({ kind: 'line', text: ln.text, tag: ln.tag }); }
      return out;
    }
    const diagConsole = computed(() => diagResult.value ? flattenSteps(diagResult.value.steps).slice(0, shownSteps.value) : []);
    async function runDiagnose() {
      clearInterval(diagTimer);
      diagRunning.value = true; diagResult.value = null; shownSteps.value = 0;
      try {
        const res = await request('/api/diagnose/simulate', { method: 'POST', body: JSON.stringify({ type: diagType.value, symptom: diagSymptom.value }) });
        diagResult.value = res.data;
        const total = flattenSteps(res.data.steps).length;
        diagTimer = setInterval(() => {
          shownSteps.value++;
          if (shownSteps.value >= total) { clearInterval(diagTimer); diagRunning.value = false; }
        }, 220);
      } catch (e) { showToast(e.message, 'err'); diagRunning.value = false; }
    }

    /* ---------- 平台安全 ---------- */
    const wafRules = ref([]), secEvents = ref([]);
    async function loadSecurity() {
      try {
        const [r, e] = await Promise.all([request('/api/security/rules'), request('/api/security/events?limit=6')]);
        wafRules.value = r.data.list; secEvents.value = e.data.list;
      } catch (err) { /* 静默 */ }
    }

    /* ---------- 公告 ---------- */
    const annList = ref([]), annModal = reactive({ open: false, data: {} });
    async function loadAnnouncements() { try { const res = await request('/api/announcements'); annList.value = res.data.list; } catch (e) { /* 静默 */ } }
    function openAnn(a) { annModal.data = a; annModal.open = true; }

    /* ---------- 文明倡议 ---------- */
    const pledge = reactive({ name: '', grade: '', count: 0, list: [], stampShow: false });
    const pledgeBusy = ref(false);
    async function loadPledge() { try { const res = await request('/api/pledge'); pledge.count = res.data.count; pledge.list = res.data.list; } catch (e) { /* 静默 */ } }
    async function signPledge() {
      if (pledge.name.trim().length < 2) return showToast('请填写姓名', 'err');
      pledgeBusy.value = true;
      try {
        const res = await request('/api/pledge', { method: 'POST', body: JSON.stringify({ name: pledge.name, grade: pledge.grade }) });
        pledge.count = res.data.count; pledge.list.unshift(res.data.row); pledge.stampShow = true;
        showToast('签署成功，争做校园好网民', 'ok');
      } catch (e) { showToast(e.message, 'err'); }
      pledgeBusy.value = false;
    }

    /* ---------- AI 报修助手 ---------- */
    const ai = reactive({ open: false, input: '', msgs: [{ role: 'bot', text: '你好，我是报修助手小宿。\n发送手机号可查工单进度，或直接描述故障（如「WiFi连不上」「3号楼网络状态」「响应时限」）。', links: [] }] });
    const aiChips = ['怎么报修', 'WiFi连不上', '认证页面打不开', '查工单 13812345678', '3号楼网络状态', '响应时限'];
    const aiBodyEl = ref(null);
    function toggleAi() { ai.open = !ai.open; }
    function scrollAi() { nextTick(() => { const el = aiBodyEl.value; if (el) el.scrollTop = el.scrollHeight; }); }
    async function aiAsk(text) {
      const q = String(text || '').trim(); if (!q) return;
      ai.msgs.push({ role: 'user', text: q }); ai.input = '';
      const bot = reactive({ role: 'bot', text: '', links: [], typing: true });
      ai.msgs.push(bot); scrollAi();
      try {
        const res = await request('/api/ai/ask?q=' + encodeURIComponent(q));
        bot.typing = false;
        const full = res.data.answer; let i = 0;
        const t = setInterval(() => { i += 2; bot.text = full.slice(0, i); scrollAi(); if (i >= full.length) { clearInterval(t); bot.text = full; bot.links = res.data.links || []; scrollAi(); } }, 24);
        setTimeout(() => { clearInterval(t); bot.text = full; bot.links = res.data.links || []; bot.typing = false; scrollAi(); }, full.length * 24 + 600);
      } catch (e) { bot.typing = false; bot.text = '抱歉，查询失败：' + e.message; scrollAi(); }
    }

    /* ---------- Hero 网络粒子 ---------- */
    function initNetCanvas() {
      const cv = document.getElementById('netCanvas'); if (!cv) return;
      const ctx = cv.getContext('2d');
      let w = 0, h = 0, nodes = [];
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      function resize() { const r = cv.parentElement.getBoundingClientRect(); w = cv.width = Math.max(1, r.width); h = cv.height = Math.max(1, r.height); }
      function seed() { nodes = []; const n = Math.min(72, Math.floor(w * h / 15000)); for (let i = 0; i < n; i++) nodes.push({ x: Math.random() * w, y: Math.random() * h, vx: (Math.random() - .5) * .45, vy: (Math.random() - .5) * .45, r: Math.random() * 1.8 + .8 }); }
      function draw() {
        ctx.clearRect(0, 0, w, h);
        for (let i = 0; i < nodes.length; i++) {
          const a = nodes[i];
          for (let j = i + 1; j < nodes.length; j++) {
            const b = nodes[j], d = Math.hypot(a.x - b.x, a.y - b.y);
            if (d < 130) { ctx.strokeStyle = 'rgba(94,200,248,' + (0.18 * (1 - d / 130)) + ')'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
          }
        }
        for (const a of nodes) { ctx.fillStyle = 'rgba(127,179,232,.75)'; ctx.beginPath(); ctx.arc(a.x, a.y, a.r, 0, 7); ctx.fill(); }
      }
      function step() { for (const a of nodes) { a.x += a.vx; a.y += a.vy; if (a.x < 0 || a.x > w) a.vx *= -1; if (a.y < 0 || a.y > h) a.vy *= -1; } draw(); }
      function loop() { step(); requestAnimationFrame(loop); }
      resize(); seed(); draw();
      if (!reduced) { requestAnimationFrame(loop); setInterval(() => { if (document.hidden) step(); }, 320); }
      if (window.ResizeObserver) new ResizeObserver(() => { resize(); seed(); draw(); }).observe(cv.parentElement);
    }

    /* ---------- 启动 ---------- */
    async function boot() {
      try {
        const [sum, meta] = await Promise.all([request('/api/dashboard/summary'), request('/api/tickets/meta')]);
        Object.assign(summary, sum.data);
        faultTypes.value = meta.data.faultTypes;
        animateStats(sum.data.ticketStats);
      } catch (e) { console.error('[boot]', e); }
      loadBuildings(); loadGuides(); loadSecurity(); loadAnnouncements(); loadPledge();
    }

    onMounted(() => {
      initNetCanvas();
      boot();
      setInterval(loadBuildings, 5000);
      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const heroEl = document.querySelector('.hero'), heroInner = document.querySelector('.hero-inner');
      function heroParallax() {
        if (!heroEl || !heroInner || reducedMotion) return;
        const h = heroEl.offsetHeight || 1;
        const p = Math.min(1, Math.max(0, window.scrollY / (h * 0.85)));
        heroInner.style.setProperty('--hy', (p * 44).toFixed(1) + 'px');
        heroInner.style.setProperty('--ho', (1 - p * 0.85).toFixed(3));
      }
      let scrollTick = false;
      const spyNav = () => {
        const y = window.scrollY + 140;
        let cur = 'home';
        for (const id of navIds) {
          const el = document.getElementById(id);
          if (el && el.offsetTop <= y) cur = id;
        }
        activeNav.value = cur;
      };
      const onScroll = () => {
        if (scrollTick) return; scrollTick = true;
        requestAnimationFrame(() => {
          scrollTick = false;
          const h = document.documentElement;
          scrollProgress.value = h.scrollHeight > h.clientHeight ? (h.scrollTop / (h.scrollHeight - h.clientHeight)) * 100 : 0;
          heroParallax();
          spyNav();
        });
      };
      window.addEventListener('scroll', onScroll, { passive: true }); onScroll();
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      let io = null;
      function observeReveals() {
        const els = document.querySelectorAll('.reveal:not(.in)');
        if (reduced || !window.IntersectionObserver) { els.forEach(el => el.classList.add('in')); return; }
        if (!io) io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { threshold: .12 });
        els.forEach(el => io.observe(el));
      }
      observeReveals();
      // 查询后才渲染的 .reveal（如工单列表）也需入场；合并高频 DOM 变更
      let revealPending = false;
      new MutationObserver(() => {
        if (revealPending) return; revealPending = true;
        requestAnimationFrame(() => { revealPending = false; observeReveals(); });
      }).observe(document.getElementById('app'), { childList: true, subtree: true });
    });

    return {
      toastMsg, toastType, toastShow, scrollProgress, navItems, activeNav, go,
      fmtTime, statusName, statusClass, faultName, bldStatusName, bldStatusClass, sevClass, tagText,
      summary, heroStats,
      faultTypes, buildings, mapBuildings: buildings, bldCount, report, submitting, reportDone, submitReport, resetReport, goMineAfterReport,
      queryPhone, myLoading, myList, mySearched, expandedId, loadMine, useDemoPhone, toggleExpand, rating, setStars, followupBusy, submitFollowup,
      selBuilding, selectBuilding, selectCenter, liveVal, oneClickReport,
      guideList, learningCount, guide, openGuide, closeGuide, isGuideDone, optClass, chooseAnswer, quizPassed,
      diagTypes, diagType, diagSymptom, diagRunning, diagResult, diagConsole, runDiagnose,
      wafRules, secEvents,
      annList, annModal, openAnn,
      pledge, pledgeBusy, signPledge,
      ai, aiChips, aiBodyEl, toggleAi, aiAsk,
    };
  },
}).mount('#app');