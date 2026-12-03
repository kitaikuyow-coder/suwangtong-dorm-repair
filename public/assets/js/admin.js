'use strict';
/* 宿网通 · 报修工单后台（Vue 3）
   登录 / 数据总览 / 工单流转处理 / 回访管理 / 公告推送 / 审计日志导出 */
const { createApp, reactive, ref, computed } = Vue;

const TOKEN_KEY = 'swt_admin_token';
const getToken = () => localStorage.getItem(TOKEN_KEY) || '';
const setToken = t => t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY);

const STATUS = { pending: '待派单', assigned: '已派单', processing: '处理中', resolved: '已解决', closed: '已关闭' };
const STATUS_CLS = { pending: 'st-pending', assigned: 'st-assigned', processing: 'st-processing', resolved: 'st-resolved', closed: 'st-closed' };
const STATUS_COLOR = { pending: '#D97706', assigned: '#1E6FE0', processing: '#0EA5E9', resolved: '#16A34A', closed: '#64748B' };
const FAULT = { wifi: 'WiFi故障', cable: '网线故障', port: '墙面端口', auth: '认证问题', speed: '网速慢/掉线', other: '其他' };
const TYPE_NAMES = {
  router: '路由器', security: '安全设备', core: '核心交换', agg: '汇聚交换', access: '接入交换',
  wifi: '无线控制', server: '服务器',
  sqli: 'SQL 注入', xss: 'XSS 攻击', bruteforce: '爆破防护', scan: '扫描探测', firewall: '防火墙',
};

createApp({
  setup() {
    /* ---------- 提示 ---------- */
    const toastMsg = ref(''), toastType = ref(''), toastShow = ref(false);
    let toastTimer = null;
    function showToast(text, type = '') {
      toastMsg.value = text; toastType.value = type; toastShow.value = true;
      clearTimeout(toastTimer); toastTimer = setTimeout(() => { toastShow.value = false; }, 2600);
    }
    const fmtTime = ts => String(ts || '').replace('T', ' ').slice(0, 16);
    const statusName = s => STATUS[s] || s;
    const statusClass = s => STATUS_CLS[s] || '';
    const faultName = f => FAULT[f] || f;
    const typeName = t => TYPE_NAMES[t] || t;
    const sevClass = s => s === '高危' ? 'high' : s === '中危' ? 'mid' : 'low';

    /* ---------- 登录 ---------- */
    const user = ref(null);
    const loginForm = reactive({ username: '', password: '' });
    const loginErr = ref(''), logging = ref(false);
    function fillDemo() { loginForm.username = 'admin'; loginForm.password = 'admin123'; showToast('已填充演示账号，点击"登录"进入'); }
    async function doLogin() {
      if (logging.value) return;
      loginErr.value = '';
      if (!loginForm.username || !loginForm.password) { loginErr.value = '请输入用户名和密码'; return; }
      logging.value = true;
      try {
        const res = await fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(loginForm) });
        const json = await res.json();
        if (!json.ok) throw new Error(json.error || '登录失败');
        setToken(json.data.token); user.value = json.data.user;
        showToast('欢迎回来，' + json.data.user.name, 'ok');
        bootAfterLogin();
      } catch (e) { loginErr.value = e.message; }
      logging.value = false;
    }
    let healthTimer = null;
    function logout() {
      fetch('/api/auth/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + getToken() } }).catch(() => {});
      setToken(''); user.value = null;
      clearInterval(healthTimer); healthTimer = null;
      loginForm.username = ''; loginForm.password = '';
    }

    /* ---------- 请求封装 ---------- */
    async function api(url, options = {}) {
      const res = await fetch(url, { ...options, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + getToken(), ...(options.headers || {}) } });
      const json = await res.json().catch(() => ({ ok: false, error: '响应解析失败' }));
      if (res.status === 401) { logout(); throw new Error('会话已过期，请重新登录'); }
      if (!json.ok) throw new Error(json.error || '请求失败');
      return json.data;
    }

    /* ---------- 菜单 ---------- */
    const menus = [
      { k: 'overview', label: '数据总览' },
      { k: 'tickets', label: '工单管理' },
      { k: 'followup', label: '回访管理' },
      { k: 'announce', label: '公告推送' },
      { k: 'audit', label: '审计日志' },
    ];
    const section = ref('overview');

    /* ---------- 元数据 ---------- */
    const faultTypes = ref([]), statuses = ref([]), buildings = ref([]), technicians = ref([]);
    async function loadMeta() {
      const [meta, bld, tech] = await Promise.all([api('/api/tickets/meta'), api('/api/buildings'), api('/api/technicians')]);
      faultTypes.value = meta.faultTypes; statuses.value = meta.statuses;
      buildings.value = bld.list; technicians.value = tech.list;
    }

    /* ---------- 总览 ---------- */
    const ov = reactive({ total: 0, open: 0, todayNew: 0, resolvedRate: 0, satisfaction: 0, avgResponseMin: 0, avgResolveHours: 0 });
    const statusDist = ref([]);
    const health = reactive({ nodes: [], healthRate: 100, avgLatency: 0, avgLoss: 0 });
    const ovEvents = ref([]);
    async function loadHealth() { try { Object.assign(health, await api('/api/network/health')); } catch { /* 静默 */ } }
    async function loadOverview() {
      try {
        const [stats, events] = await Promise.all([api('/api/tickets/stats/summary'), api('/api/security/events?limit=8')]);
        Object.assign(ov, { total: stats.total, open: stats.open, todayNew: stats.todayNew, resolvedRate: stats.resolvedRate, satisfaction: stats.satisfaction, avgResponseMin: stats.avgResponseMin, avgResolveHours: stats.avgResolveHours });
        statusDist.value = statuses.value.map(s => ({
          key: s.key, name: s.name, count: stats.byStatus[s.key] || 0, color: STATUS_COLOR[s.key],
          pct: stats.total ? Math.round((stats.byStatus[s.key] || 0) / stats.total * 100) : 0,
        }));
        ovEvents.value = events.list;
        loadHealth();
        clearInterval(healthTimer); healthTimer = setInterval(loadHealth, 3000);
      } catch (e) { showToast(e.message, 'err'); }
    }

    /* ---------- 工单管理 ---------- */
    const tkFilters = reactive({ q: '', status: '', buildingId: '', faultType: '', priority: '' });
    const tkList = ref([]), tkTotal = ref(0), tkPage = ref(1), tkPageSize = ref(12);
    async function loadTickets(page) {
      tkPage.value = page || tkPage.value;
      try {
        const p = new URLSearchParams({ page: tkPage.value, pageSize: tkPageSize.value });
        for (const k of ['q', 'status', 'buildingId', 'faultType', 'priority']) if (tkFilters[k]) p.set(k, tkFilters[k]);
        const data = await api('/api/tickets?' + p.toString());
        tkList.value = data.list; tkTotal.value = data.total;
      } catch (e) { showToast(e.message, 'err'); }
    }
    function resetFilters() { Object.assign(tkFilters, { q: '', status: '', buildingId: '', faultType: '', priority: '' }); loadTickets(1); }

    /* ---------- 工单详情 / 处理 ---------- */
    const detail = ref(null);
    const act = reactive({ mode: '', assignee: '', note: '', resolution: '', stars: 5, comment: '', busy: false });
    async function openDetail(id) {
      try {
        detail.value = await api('/api/tickets/' + id);
        Object.assign(act, { mode: '', assignee: detail.value.assignee || '', note: '', resolution: '', stars: 5, comment: '', busy: false });
      } catch (e) { showToast(e.message, 'err'); }
    }
    function closeDetail() { detail.value = null; act.mode = ''; }
    function setMode(m) { act.mode = act.mode === m ? '' : m; act.note = ''; act.resolution = ''; act.comment = ''; }
    function setStars(n) { act.stars = n; }
    function refreshSection() {
      if (section.value === 'tickets') loadTickets(tkPage.value);
      else if (section.value === 'followup') loadFollowup();
      else if (section.value === 'overview') loadOverview();
    }
    async function runAction(url, method, body, okMsg) {
      if (act.busy) return;
      act.busy = true;
      try {
        const data = await api(url, { method, body: JSON.stringify(body) });
        detail.value = data; act.mode = '';
        showToast(okMsg, 'ok'); refreshSection();
      } catch (e) { showToast(e.message, 'err'); }
      act.busy = false;
    }
    function doAssign() {
      if (!act.assignee) return showToast('请选择维修网管', 'err');
      runAction('/api/tickets/' + detail.value.id + '/assign', 'PUT', { assignee: act.assignee }, '派单成功');
    }
    function doProgress() {
      if (!act.note.trim()) return showToast('请填写处理进展', 'err');
      runAction('/api/tickets/' + detail.value.id + '/progress', 'PUT', { note: act.note }, '进展已记录');
    }
    function doResolve() {
      if (act.resolution.trim().length < 5) return showToast('解决方案至少 5 字', 'err');
      runAction('/api/tickets/' + detail.value.id + '/resolve', 'PUT', { resolution: act.resolution }, '工单已标记解决');
    }
    function doClose() {
      runAction('/api/tickets/' + detail.value.id + '/close', 'PUT', { note: act.note }, '工单已关闭');
    }
    function doFollowup() {
      runAction('/api/tickets/' + detail.value.id + '/followup', 'POST', { rating: act.stars, comment: act.comment }, '回访成功，工单已归档');
    }

    /* ---------- 回访管理 ---------- */
    const fuPending = ref([]), fuRecords = ref([]);
    async function loadFollowup() {
      try {
        const data = await api('/api/tickets?pageSize=100');
        const all = data.list;
        fuPending.value = all.filter(t => t.status === 'resolved');
        const rec = [];
        for (const t of all) for (const f of t.followUps || []) rec.push({ ...f, no: t.no });
        rec.sort((a, b) => String(b.ts).localeCompare(String(a.ts)));
        fuRecords.value = rec;
        const rated = rec.filter(r => r.rating);
        ov.satisfaction = rated.length ? Number((rated.reduce((a, r) => a + r.rating, 0) / rated.length).toFixed(2)) : 0;
      } catch (e) { showToast(e.message, 'err'); }
    }

    /* ---------- 公告 ---------- */
    const announcements = ref([]);
    const annForm = reactive({ title: '', body: '', level: 'normal' });
    const annPosting = ref(false);
    async function loadAnnouncements() { try { announcements.value = (await api('/api/announcements')).list; } catch (e) { showToast(e.message, 'err'); } }
    async function postAnnouncement() {
      if (annPosting.value) return;
      if (annForm.title.trim().length < 4) return showToast('公告标题至少 4 字', 'err');
      if (annForm.body.trim().length < 10) return showToast('公告正文至少 10 字', 'err');
      annPosting.value = true;
      try {
        await api('/api/announcements', { method: 'POST', body: JSON.stringify(annForm) });
        showToast('公告已推送到门户与大屏', 'ok');
        Object.assign(annForm, { title: '', body: '', level: 'normal' });
        loadAnnouncements();
      } catch (e) { showToast(e.message, 'err'); }
      annPosting.value = false;
    }
    async function delAnnouncement(a) {
      if (!confirm(`确定撤回公告《${a.title}》吗？`)) return;
      try { await api('/api/announcements/' + a.id, { method: 'DELETE' }); showToast('已撤回', 'ok'); loadAnnouncements(); }
      catch (e) { showToast(e.message, 'err'); }
    }

    /* ---------- 审计 ---------- */
    const auditLogs = ref([]), auditTotal = ref(0), auditPage = ref(1), auditQ = ref(''), auditUser = ref('');
    async function loadAudit(page) {
      auditPage.value = page || auditPage.value;
      try {
        const data = await api('/api/audit?page=' + auditPage.value + '&pageSize=20&q=' + encodeURIComponent(auditQ.value) + '&user=' + encodeURIComponent(auditUser.value));
        auditLogs.value = data.list; auditTotal.value = data.total;
      } catch (e) { showToast(e.message, 'err'); }
    }
    function exportAudit() {
      const params = new URLSearchParams({ token: getToken(), q: auditQ.value, user: auditUser.value });
      window.open('/api/audit/export?' + params.toString());
      showToast('审计日志 CSV 已开始下载', 'ok');
    }

    /* ---------- 切换 / 启动 ---------- */
    function switchSection(k) {
      section.value = k;
      clearInterval(healthTimer); healthTimer = null;
      if (k === 'overview') loadOverview();
      else if (k === 'tickets') loadTickets(1);
      else if (k === 'followup') loadFollowup();
      else if (k === 'announce') loadAnnouncements();
      else if (k === 'audit') loadAudit(1);
    }
    async function bootAfterLogin() {
      try { await loadMeta(); } catch (e) { showToast(e.message, 'err'); }
      loadOverview();
    }
    (async function restore() {
      if (!getToken()) return;
      try { user.value = await api('/api/auth/me'); bootAfterLogin(); } catch { setToken(''); }
    })();

    return {
      toastMsg, toastType, toastShow,
      user, loginForm, loginErr, logging, fillDemo, doLogin, logout,
      menus, section, switchSection,
      fmtTime, statusName, statusClass, faultName, typeName, sevClass,
      ov, statusDist, health, ovEvents,
      faultTypes, statuses, buildings, technicians,
      tkFilters, tkList, tkTotal, tkPage, tkPageSize, loadTickets, resetFilters,
      detail, act, openDetail, closeDetail, setMode, setStars, doAssign, doProgress, doResolve, doClose, doFollowup,
      fuPending, fuRecords,
      announcements, annForm, annPosting, postAnnouncement, delAnnouncement,
      auditLogs, auditTotal, auditPage, auditQ, auditUser, loadAudit, exportAudit,
    };
  },
}).mount('#app');