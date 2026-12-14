'use strict';
/* 宿网通 · 报修工单后台（Vue 3）
   登录 / 数据总览 / 工单流转处理 / 回访管理 / 公告推送 / 审计日志导出 */
const { createApp, reactive, ref, computed } = Vue;

const TOKEN_KEY = 'swt_admin_token';
const tabToken = 'swt_preview_staff';
const getToken = () => sessionStorage.getItem(tabToken) || localStorage.getItem(TOKEN_KEY) || '';
function setToken(t,preview=false) {
  if (!t && sessionStorage.getItem(tabToken)) { sessionStorage.removeItem(tabToken); return; }
  if (preview) sessionStorage.setItem(tabToken,t);
  else if (t) localStorage.setItem(TOKEN_KEY,t);
  else localStorage.removeItem(TOKEN_KEY);
}

const STATUS = { pending: '待派单', assigned: '已派单', processing: '处理中', resolved: '待确认', closed: '已关闭' };
const STATUS_CLS = { pending: 'st-pending', assigned: 'st-assigned', processing: 'st-processing', resolved: 'st-resolved', closed: 'st-closed' };
const STATUS_COLOR = { pending: '#D97706', assigned: '#1E6FE0', processing: '#0EA5E9', resolved: '#16A34A', closed: '#64748B' };
const FAULT = { wifi: 'WiFi故障', cable: '网线故障', port: '墙面端口', auth: '认证问题', speed: '网速慢/掉线', other: '其他' };
const TYPE_NAMES = {
  router: '路由器', security: '安全设备', core: '核心交换', agg: '汇聚交换', access: '接入交换',
  wifi: '无线控制', server: '服务器',
  sqli: 'SQL 注入', xss: 'XSS 攻击', bruteforce: '爆破防护', auth: '学籍实名拦截', scan: '扫描探测', firewall: '防火墙',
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
    const localDemo = ref(false);
    if (['127.0.0.1','localhost'].includes(location.hostname)) {
      fetch('/api/health').then(r=>r.json()).then(j=>{ localDemo.value = j.data?.preview === true; }).catch(()=>{});
    }
    const loginForm = reactive({ username: '', password: '' });
    const loginErr = ref(''), logging = ref(false);
    function fillDemo(which) {
      loginErr.value='';
      loginForm.username=which;
      loginForm.password=which==='admin'?'admin123':'duty2026';
    }
    async function doLogin() {
      if (logging.value) return;
      loginErr.value = '';
      if (!loginForm.username || !loginForm.password) { loginErr.value = '请输入用户名和密码'; return; }
      logging.value = true;
      try {
        const res = await fetch('/api/auth/login', { signal:AbortSignal.timeout(10000), method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(loginForm) });
        const json = await res.json();
        if (!json.ok) throw new Error(json.error || '登录失败');
        setToken(json.data.token,localDemo.value); user.value = json.data.user;
        showToast('欢迎回来，' + json.data.user.name, 'ok');
        bootAfterLogin();
      } catch (e) { loginErr.value = e.message === 'Failed to fetch' || e.name === 'TimeoutError' ? '连接超时或网络不可用，请重试' : e.message; }
      logging.value = false;
    }
    let healthTimer = null;
    function logout() {
      fetch('/api/auth/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + getToken() } }).catch(() => {});
      setToken(''); user.value = null; serial++; queue.value=[]; wbAll.value=[]; tkList.value=[]; detail.value=null; fuPending.value=[]; fuRecords.value=[]; chooseTab('all');
      clearInterval(healthTimer); healthTimer = null;
      loginForm.username = ''; loginForm.password = '';
    }

    /* ---------- 请求封装 ---------- */
    async function api(url, options = {}) {
      const current = getToken();
      const res = await fetch(url, { signal: AbortSignal.timeout(10000), ...options, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + getToken(), ...(options.headers || {}) } });
      const json = await res.json().catch(() => ({ ok: false, error: '响应解析失败' }));
      if (current !== getToken()) throw new Error('用户已切换');
      if (res.status === 401) { logout(); throw new Error('会话已过期，请重新登录'); }
      if (!json.ok) throw new Error(json.error || '请求失败');
      return json.data;
    }

    /* ---------- 菜单 ---------- */
    const adminMenus = [
      { k: 'overview', label: '工作台' },
      { k: 'tickets', label: '工单管理' },
      { k: 'students', label: '学籍与账号' },
      { k: 'followup', label: '回访管理' },
      { k: 'announce', label: '公告推送' },
      { k: 'audit', label: '审计日志' },
    ];
    const teacherMenus = [
      { k: 'workbench', label: '值班接单台' },
      { k: 'tickets', label: '工单管理' },
      { k: 'followup', label: '回访评价' },
    ];
    const visibleMenus = computed(() => (user.value && user.value.role === 'admin') ? adminMenus : teacherMenus);
    const section = ref('overview');

    /* ---------- 元数据 ---------- */
    const faultTypes = ref([]), statuses = ref([]), buildings = ref([]), technicians = ref([]);
    async function loadMeta() {
      const [meta, bld, tech] = await Promise.all([api('/api/tickets/meta'), api('/api/buildings'), api('/api/technicians')]);
      closeReasons.value = meta.closeReasons || [];
      faultTypes.value = meta.faultTypes; statuses.value = meta.statuses;
      buildings.value = bld.list; technicians.value = tech.list;
    }

    /* ---------- 总览 ---------- */
    const ov = reactive({ total: 0, open: 0, todayNew: 0, resolvedRate: 0, satisfaction: 0, avgResponseMin: 0, avgResolveHours: 0 });
    const statusDist = ref([]);
    const queue = ref([]), queueFilter = ref('all'), queuePage = ref(1), updated = ref(''), queueError = ref('');
    const channels = ref({student:{count:0},admin:{count:0}}), closeReasons = ref([]);
    const now = ref(Date.now());
    function slaText(t) {
      const s = t.service;
      if (!s?.due) return s?.reason || (s?.outcome === 'confirmed' ? '已确认修复' : '—');
      const mins = Math.ceil(Math.abs(s.due-now.value)/60000);
      const duration = mins>=1440 ? Math.floor(mins/1440)+'天'+(mins%1440>=60 ? Math.floor(mins%1440/60)+'小时' : '')
        : (mins>=60 ? Math.floor(mins/60)+'小时' : '')+mins%60+'分';
      return s.phase + (s.due<=now.value ? '已超时 ' : '剩余 ') + duration;
    }
    const activity = ref({});
    const filters = [
      ['all','全部待办',t=>true],['pending','待派单',t=>t.status==='pending'],
      ['urgent','紧急',t=>t.priority==='urgent'],['late','已超时',t=>t.service.level==='late'],
      ['soon','即将超时',t=>t.service.level==='soon'],['rework','返工中',t=>t.service.count && t.status!=='resolved'],
      ['cluster','集中报修',t=>t.clustered],['visit','待确认',t=>t.status==='resolved']
    ];
    const tabs = computed(()=>filters.map(([id,label,test])=>({id,label,count:queue.value.filter(test).length})));
    const filtered = computed(()=>queue.value.filter(filters.find(f=>f[0]===queueFilter.value)[2]));
    const visibleTasks = computed(()=>filtered.value.slice((queuePage.value-1)*6,queuePage.value*6));
    function chooseTab(id) { queueFilter.value=id; queuePage.value=1; }
    let serial = 0;
    async function loadQueue() {
      const id=++serial;
      const teacher = user.value?.role !== 'admin';
      if (!user.value) return;
      try {
        const data = await api('/api/tickets/work/queue?tab='+(teacher?'teacher':'overview'));
        if (id!==serial || !user.value) return;
        activity.value=data.activity || {};
        if (teacher) wbAll.value=data.list;
        else {
          const stats = data.stats;
          Object.assign(ov, stats);
          statusDist.value = statuses.value.map(s => ({
            key: s.key, name: s.name, count: stats.byStatus[s.key] || 0, color: STATUS_COLOR[s.key],
            pct: stats.total ? Math.round((stats.byStatus[s.key] || 0) / stats.total * 100) : 0,
          }));
        }
        queue.value=data.list.filter(t=>t.status!=='closed');
        queuePage.value=Math.min(queuePage.value,Math.max(1,Math.ceil(filtered.value.length/6)));
        now.value=Date.now(); updated.value=new Date().toLocaleTimeString('zh-CN',{hour12:false}); queueError.value='';
      } catch { queueError.value='更新失败，请重试'; }
    }
    setInterval(()=>{
      now.value=Date.now();
      if (user.value && !document.hidden && ['overview','workbench'].includes(section.value)) loadQueue();
    },30000);
    const health = reactive({ nodes: [], healthRate: 100, avgLatency: 0, avgLoss: 0 });
    const ovEvents = ref([]);
    const healthFailed = ref(false);
    const storage = ref(null);
    async function checkStore() {
      try {
        const r=await fetch('/api/health',{cache:'no-store',signal:AbortSignal.timeout(5000)});
        storage.value=(await r.json()).data;
      } catch {storage.value=null}
    }
    setInterval(()=>{ if(user.value && !document.hidden) checkStore() }, 10000);
    async function loadHealth() { try { Object.assign(health, await api('/api/network/health')); healthFailed.value = false; } catch { healthFailed.value = true; } }
    async function loadOverview() {
      loadQueue();
      try {
        const events = await api('/api/security/events?limit=8');
        ovEvents.value = events.list;
        if (section.value === 'overview') {
          loadHealth();
          clearInterval(healthTimer); healthTimer = setInterval(loadHealth, 3000);
        }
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
    const act = reactive({ mode: '', assignee: '', note: '', resolution: '', stars: 0, comment: '', reason:'', busy: false });
    async function openDetail(id) {
      try {
        detail.value = await api('/api/tickets/' + id);
        Object.assign(act, { mode: '', assignee: detail.value.assignee || '', note: '', resolution: '', stars: 0, comment: '', reason:'', busy: false });
      } catch (e) { showToast(e.message, 'err'); }
    }
    function closeDetail() { detail.value = null; act.mode = ''; }
    function setMode(m) { act.mode = act.mode === m ? '' : m; act.note = ''; act.resolution = ''; act.comment = ''; act.reason=''; act.stars=0; }
    function setStars(n) { act.stars = n; }
    function refreshSection() {
      if (section.value === 'workbench') loadWorkbench();
      else if (section.value === 'tickets') loadTickets(tkPage.value);
      else if (section.value === 'followup') loadFollowup();
      else if (section.value === 'overview') loadOverview();
    }
    async function runAction(url, method, body, okMsg) {
      if (act.busy) return;
      const selected = detail.value?.id;
      act.busy = true;
      try {
        const data = await api(url, { method, body: JSON.stringify(body) });
        if (selected && detail.value?.id === selected) {detail.value = data; act.mode = '';}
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
      if (!act.reason || !act.note.trim()) return showToast('请选择类型并填写关闭说明','err');
      runAction('/api/tickets/' + detail.value.id + '/close', 'PUT', { reason:act.reason, note: act.note }, '工单已关闭');
    }
    function doFollowup(result) {
      if (!act.comment.trim()) return showToast('请填写代访记录或返工原因','err');
      if (result==='fixed' && !act.stars) return showToast('请先选择星级','err');
      runAction('/api/tickets/' + detail.value.id + '/followup', 'POST', {result, revision:detail.value.service.revision, rating:act.stars,comment:act.comment},result==='fixed'?'代访已归档':'已退回维修');
    }

    /* ---------- 回访管理 ---------- */
    const fuPending = ref([]), fuRecords = ref([]);
    async function loadFollowup() {
      try {
        const data = await api('/api/tickets/work/queue?tab=followup');
        fuPending.value = data.pending; fuRecords.value = data.records;
        channels.value = data.channels;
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
    const delConfirmId = ref(null);
    async function delAnnouncement(a) {
      if (delConfirmId.value !== a.id) {
        delConfirmId.value = a.id;
        showToast('再次点击「确认撤回？」即可撤回该公告', '');
        setTimeout(() => { if (delConfirmId.value === a.id) delConfirmId.value = null; }, 4000);
        return;
      }
      delConfirmId.value = null;
      try { await api('/api/announcements/' + a.id, { method: 'DELETE' }); showToast('公告已撤回', 'ok'); loadAnnouncements(); }
      catch (e) { showToast(e.message, 'err'); }
    }

    /* ---------- 学籍与账号 ---------- */
    const stuFilters = reactive({ q: '', department: 'all', status: 'all' });
    const stuList = ref([]);
    const stuMeta = reactive({ totalAll: 43, activeCount: 0, pendingCount: 0, departments: ['信息工程系', '机电工程系', '财经商贸系', '现代服务系'], deptCounts: {} });
    async function loadStudents() {
      try {
        const p = new URLSearchParams({ q: stuFilters.q, department: stuFilters.department, status: stuFilters.status });
        const data = await api('/api/admin/students?' + p.toString());
        stuList.value = data.list;
        Object.assign(stuMeta, { totalAll: data.totalAll, activeCount: data.activeCount, pendingCount: data.pendingCount, departments: data.departments, deptCounts: data.deptCounts });
      } catch (e) { showToast(e.message, 'err'); }
    }
    const resetting=ref(false),replaying=ref(false);
    async function replayCluster(){
      if(replaying.value || !localDemo.value || user.value?.role!=='admin')return;
      replaying.value=true;
      try {
        const result=await api('/api/preview/replay',{method:'POST',body:'{}'});
        await loadQueue();
        chooseTab('cluster');
        showToast(result.added+result.renewed ? '已重演女生楼集中报修，原处理记录已保留' : '演示样例仍在 30 分钟内，无需重复生成','ok');
      } catch(e){showToast(e.message,'err')}
      finally {replaying.value=false}
    }
    async function resetStudentPwd(r) {
      if(resetting.value || !window.confirm('确认重置 '+r.name+'（'+r.studentId+'）的登录密码？\n原密码将立即失效，此操作不可撤销。'))return;
      resetting.value=true;
      try {
        await api('/api/admin/students/' + encodeURIComponent(r.studentId) + '/reset-password', { method: 'POST', body: '{}' });
        showToast(`已将 ${r.name}（${r.studentId}）的密码重置为初始密码`, 'ok');
      } catch (e) { showToast(e.message, 'err'); }
      finally {resetting.value=false}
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

    /* ---------- 值班老师接单工作台 ---------- */
    const wbAll = ref([]);
    const wbPending = computed(() => wbAll.value.filter(t => t.status === 'pending'));
    const wbMineActive = computed(() => wbAll.value.filter(t => user.value && t.assignee === user.value.name && ['assigned', 'processing'].includes(t.status)));
    const wbMineDone = computed(() => wbAll.value.filter(t => user.value && t.assignee === user.value.name && t.service?.outcome==='confirmed'));
    function loadWorkbench() { return loadQueue(); }
    async function claimTicket(t) {
      try {
        await api('/api/tickets/' + t.id + '/claim', { method: 'PUT', body: '{}' });
        showToast(`接单成功：${t.no} 已加入你的在办工单`, 'ok');
        loadWorkbench();
      } catch (e) { showToast(e.message, 'err'); }
    }

    /* ---------- 切换 / 启动 ---------- */
    function switchSection(k) {
      section.value = k;
      clearInterval(healthTimer); healthTimer = null;
      if (k === 'workbench') loadWorkbench();
      else if (k === 'overview') loadOverview();
      else if (k === 'tickets') loadTickets(1);
      else if (k === 'students') loadStudents();
      else if (k === 'followup') loadFollowup();
      else if (k === 'announce') loadAnnouncements();
      else if (k === 'audit') loadAudit(1);
    }
    async function bootAfterLogin() {
      checkStore();
      const isTeacher = user.value && user.value.role !== 'admin';
      section.value = isTeacher ? 'workbench' : 'overview';
      try { await loadMeta(); } catch (e) { showToast(e.message, 'err'); }
      if (isTeacher) loadWorkbench();
      else loadOverview();
    }
    (async function restore() {
      if (!getToken()) return;
      try { user.value = await api('/api/auth/me'); bootAfterLogin(); } catch { setToken(''); }
    })();

    return {
      activity, queueFilter, queuePage, filtered, tabs, visibleTasks, updated, queueError, loadQueue, chooseTab, slaText, channels, closeReasons,
      toastMsg, toastType, toastShow,
      user, storage, replayCluster, replaying, resetting, localDemo, fillDemo, loginForm, loginErr, logging, healthFailed, doLogin, logout,
      visibleMenus, section, switchSection,
      wbPending, wbMineActive, wbMineDone, loadWorkbench, claimTicket,
      fmtTime, statusName, statusClass, faultName, typeName, sevClass,
      ov, statusDist, health, ovEvents,
      faultTypes, statuses, buildings, technicians,
      tkFilters, tkList, tkTotal, tkPage, tkPageSize, loadTickets, resetFilters,
      printRecord:()=>window.print(), detail, act, openDetail, closeDetail, setMode, setStars, doAssign, doProgress, doResolve, doClose, doFollowup,
      fuPending, fuRecords,
      announcements, annForm, annPosting, postAnnouncement, delAnnouncement, delConfirmId,
      stuFilters, stuList, stuMeta, loadStudents, resetStudentPwd,
      auditLogs, auditTotal, auditPage, auditQ, auditUser, loadAudit, exportAudit,
    };
  },
}).mount('#app');