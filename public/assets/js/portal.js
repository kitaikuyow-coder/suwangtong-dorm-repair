'use strict';
/* 宿网通 · 学生门户逻辑（Vue 3 in-DOM） */
const { createApp, ref, reactive, computed, onMounted, nextTick } = Vue;

const STATUS = { pending: '待派单', assigned: '已派单', processing: '处理中', resolved: '待确认', closed: '已关闭' };
const STATUS_CLS = { pending: 'st-pending', assigned: 'st-assigned', processing: 'st-processing', resolved: 'st-resolved', closed: 'st-closed' };
const FAULT = { wifi: 'WiFi故障', cable: '网线故障', port: '墙面端口', auth: '认证问题', speed: '网速慢/掉线', other: '其他' };

const STU_TOKEN_KEY = 'swt_student_token';
const getStuToken = () => { try { return localStorage.getItem(STU_TOKEN_KEY) || ''; } catch { return ''; } };
const setStuToken = t => { try { if (t) localStorage.setItem(STU_TOKEN_KEY, t); else localStorage.removeItem(STU_TOKEN_KEY); } catch {} };

async function request(url, options = {}, retries = 2) {
  try {
    const headers = { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) };
    const st = getStuToken();
    if (st) headers['X-Student-Token'] = st;
    const res = await fetch(url, { signal: AbortSignal.timeout(10000), ...options, headers });
    const data = await res.json();
    if (!res.ok || data.ok === false) {
      const err = new Error(data.error || ('请求失败 ' + res.status));
      err.status = res.status;
      throw err;
    }
    return data;
  } catch (e) {
    if (retries > 0 && (options.method || 'GET') === 'GET' && !(e && e.status >= 400 && e.status < 500)) {
      await new Promise(r => setTimeout(r, 300));
      return request(url, options, retries - 1);
    }
    if (!e.status) throw new Error('请求未完成，请检查网络；如已提交，请先查询结果。');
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
      { id:'home', label:'首页' }, { id:'report', label:'在线报修' },
      { id:'mytickets', label:'我的工单' }, { id:'map', label:'网络状态' },
      { id:'guides', label:'帮助中心' },
    ];
    const helpLinks = [
      {id:'guides', label:'自助排查', note:'WiFi、网线与认证问题', icon:'M3 6Q12 -1 21 6M6 10Q12 5 18 10M9 14Q12 11 15 14M12 18v1'},
      {id:'diagnose', label:'故障诊断', note:'模拟检测宿舍网络链路', icon:'M2 12h5l3-8 4 16 3-8h5'},
      {id:'flow', label:'报修流程', note:'了解从提交到回访的五个步骤', icon:'M3 4h5v5H3zM16 15h5v5h-5zM11 6h7v6M6 12v6h7'},
    ];
    const page = ref('home'), editing = ref(false);
    const activeNav = computed(() => helpLinks.some(x=>x.id===page.value) ? 'guides' : page.value);
    const routes = new Set([...navItems.map(x=>x.id), ...helpLinks.map(x=>x.id), 'pledge','announcements']);
    const buildingError = ref(false), noticeError = ref(false), bootError = ref(false), guideError = ref(false);
    const offline = ref(!navigator.onLine);
    const connectionIssue = computed(() => offline.value ? '网络已断开，当前内容可能已过期。' :
      bootError.value ? '报修服务加载失败，请重试。' : buildingError.value ? '楼栋状态更新失败，正在重连。' :
      noticeError.value ? '公告加载失败。' : guideError.value ? '排查指南加载失败。' : '');

    /* ---------- 五步闭环（Flashduty 式紧凑折叠滚动切换） ---------- */
    const flowSteps = [
      {no:'01',en:'Submit',title:'在线提交',target:'report',cta:'前往在线报修',
        lead:'登录后系统会带入学号和姓名，并按学籍预选楼栋。',
        sub:'请核对楼栋、填写房间号，描述故障现象和发生时间。提交成功后会生成工单号。'},
      {no:'02',en:'Dispatch',title:'中心派单',target:'map',cta:'查看楼栋状态',
        lead:'网络中心将工单分派给值班老师，老师也可以直接接单。',
        sub:'如果整层或整栋宿舍都断网，请在提交时勾选紧急故障。'},
      {no:'03',en:'On-site',title:'排查处理',target:'mytickets',cta:'查看处理进度',
        lead:'老师排查故障，必要时到宿舍现场处理。',
        sub:'在「我的工单」里展开对应工单，刷新后可查看负责人和最新处理记录。'},
      {no:'04',en:'Resolve',title:'标记解决',target:'mytickets',cta:'查看维修方案',
        lead:'老师提交维修方案后，工单进入「待确认」。',
        sub:'请在原来出问题的设备上重新连接网络，试试能否正常上网。'},
      {no:'05',en:'Feedback',title:'回访评价',target:'mytickets',cta:'去我的工单评价',
        lead:'打开待确认的工单。网络已恢复，就打分并提交评价。',
        sub:'如果仍有问题，填写具体情况并申请返工，不用重新报修。'},
    ];
    const activeFlowStep = ref(0);
    const flowSlideClass = idx => idx === activeFlowStep.value ? 'is-active' : idx < activeFlowStep.value ? 'is-past' : 'is-next';
    let lastWheel = -Infinity, wheelSum = 0, wheelDir = 0, switchedAt = -Infinity;
    function jumpFlowStep(idx) {
      if (idx >= 0 && idx < flowSteps.length) activeFlowStep.value = idx;
      wheelSum = 0;
    }
    // 只处理卡片范围内的纵向滚动。边界直接交给浏览器，不移动页面或锁定滚动条。
    function wheelFlow(e) {
      if (!e.cancelable || e.ctrlKey || e.metaKey || e.shiftKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      const box=e.currentTarget.getBoundingClientRect();
      if (Math.min(innerHeight, box.bottom)-Math.max(66,box.top) < box.height*.65) return;
      const dir=Math.sign(e.deltaY), next=activeFlowStep.value+dir;
      if (next<0 || next>=flowSteps.length) {wheelSum=0;wheelDir=0;return}
      e.preventDefault();
      const now=performance.now();
      const gap=now-lastWheel;
      if (gap>150 || wheelDir!==dir) {wheelSum=0; switchedAt=-Infinity}
      lastWheel=now;
      wheelDir=dir;
      const amount=Math.abs(e.deltaY)*(e.deltaMode===1?16:e.deltaMode===2?innerHeight:1);
      if (now-switchedAt<300 || (gap<70 && amount<9 && switchedAt!==-Infinity)) return;
      wheelSum+=amount;
      if (wheelSum>=32) {jumpFlowStep(next);switchedAt=now}
    }
    let touchStart=null;
    function startFlowSwipe(e) {
      touchStart=e.touches.length===1 ? e.touches[0] : null;
    }
    function endFlowSwipe(e) {
      const start=touchStart;
      touchStart=null;
      if (e.type==="touchcancel" || !start || e.touches.length || !e.changedTouches.length) return;
      const dx=e.changedTouches[0].clientX-start.clientX;
      const dy=e.changedTouches[0].clientY-start.clientY;
      if (Math.abs(dx)>44 && Math.abs(dx)>1.5*Math.abs(dy)) jumpFlowStep(activeFlowStep.value-Math.sign(dx));
    }
    let campusReady = false;
    function go(id, push = true) {
      if (id === 'query') id = 'mytickets';
      if (!routes.has(id)) id = 'home';
      if (push && location.hash !== '#' + id) history.pushState(null, '', '#' + id);
      page.value = id;
      ai.open = false;
      auth.open = false;
      annModal.open = guide.open = false;
      nextTick(() => {
        window.scrollTo({top:0, behavior:'instant'});
        if (id === 'map' && !campusReady) { initDorm3D(); campusReady = true; }
        window.dispatchEvent(new Event('resize'));
      });
      if (id === 'mytickets' && student.value) loadMine();
    }
    const readRoute = () => go(location.hash.slice(1), false);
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
    /* ---------- 学生学籍实名认证 & 校园拼图人机验证 ---------- */
    const student = ref(null);
    const smsBanner = reactive({ show: false, code: '' });
    let smsBannerTimer = null;
    function showSmsCode(code) {
      smsBanner.code = code; smsBanner.show = true;
      clearTimeout(smsBannerTimer); smsBannerTimer = setTimeout(() => { smsBanner.show = false; }, 18000);
    }

    const freshAuth = () => ({
      open: false, tab: 'pwd', busy: false, err: '', ok: '', promptTip: '',
      lSid: '', lPwd: '',
      sPhone: '', sCode: '', smsCd: 0,
      rSid: '', rName: '', rIdCard: '', rPhone: '', rPwd: '', rSmsCode: '', regStep: 1, regCd: 0, regVerified: {},
      fPhone: '', fCode: '', fgtCd: 0, resetStep: 1, recovered: {}, fNewPwd: '', fConfirmPwd: '',
    });
    const auth = reactive(freshAuth());
    const cdTimers = { sms: null, reg: null, fgt: null };
    function startCd(key, field) {
      auth[field] = 60;
      clearInterval(cdTimers[key]);
      cdTimers[key] = setInterval(() => {
        auth[field] -= 1;
        if (auth[field] <= 0) clearInterval(cdTimers[key]);
      }, 1000);
    }
    function openAuth(tab = 'pwd', tip = '') {
      auth.promptTip = summary.demoMode === false ? tip.replace('登录/注册','登录') : tip;
      auth.open = true;
      switchAuthTab(tab);
    }
    function switchAuthTab(tab) {
      auth.tab = tab; auth.err = ''; auth.ok = '';
      if (tab === 'reg') auth.regStep = 1;
      if (tab === 'reset') auth.resetStep = 1;
    }
    /* ---- 校园实景拼图人机验证（12 张实景图 × 4 种几何图案） ---- */
    const CAP_IMGS = [
      { label: '双子宿舍楼全景', src: '/assets/img/captcha/cap-07.jpg' },
      { label: '男生宿舍楼与操场', src: '/assets/img/captcha/cap-08.jpg' },
      { label: '宿舍楼立面近景', src: '/assets/img/captcha/cap-09.jpg' },
      { label: '男生宿舍楼实景', src: '/assets/img/captcha/cap-10.jpg' },
      { label: '女生宿舍楼实景', src: '/assets/img/captcha/cap-11.jpg' },
      { label: '校园总平面导览图', src: '/assets/img/captcha/cap-12.jpg' },
      { label: '校门航拍全景', src: '/assets/img/captcha/cap-01.jpg' },
      { label: '校园建筑群全景', src: '/assets/img/captcha/cap-02.jpg' },
      { label: '教学楼立面', src: '/assets/img/captcha/cap-03.jpg' },
      { label: '教学楼广场', src: '/assets/img/captcha/cap-04.jpg' },
      { label: '红砖教学楼', src: '/assets/img/captcha/cap-05.jpg' },
      { label: '校园主干道', src: '/assets/img/captcha/cap-06.jpg' },
    ];
    const CAP_SHAPES = ['经典拼图', '对称双耳', '苏式八角', '榫卯切角'];
    const capImgCache = CAP_IMGS.map(it => ({ label: it.label, src: it.src, img: null }));
    function getCapImg(idx) {
      const it = capImgCache[idx] || capImgCache[0];
      if (!it.img) { it.img = new Image(); it.img.src = it.src; }
      return it;
    }
    const cap = reactive({
      open: false, state: '', slideX: 0, trackText: '按住滑块向右拖动对齐缺口 →',
      msg: '安全策略：每手机号 60 秒限发 1 次，且须通过人机挑战',
    });
    let capIdx = Math.floor(Math.random() * CAP_IMGS.length);
    let capShapeIdx = Math.floor(Math.random() * CAP_SHAPES.length);
    let capTargetX = 180, capTargetY = 48, capDrag = false, capStartX = 0, capStartT = 0, capCb = null, capToken = '';
    const CAP_SZ = 40;

    function traceJigsaw(ctx, x, y, sz, shapeIdx = capShapeIdx) {
      const r = 7;
      ctx.beginPath();
      if (shapeIdx === 1) {
        // 对称双耳拼图（上下外凸 + 左右内凹）
        ctx.moveTo(x, y);
        ctx.lineTo(x + sz / 2 - r, y);
        ctx.arc(x + sz / 2, y - r + 2, r, Math.PI * 0.85, Math.PI * 0.15, false);
        ctx.lineTo(x + sz, y);
        ctx.lineTo(x + sz, y + sz / 2 - r);
        ctx.arc(x + sz - r + 2, y + sz / 2, r, -Math.PI * 0.65, Math.PI * 0.65, true);
        ctx.lineTo(x + sz, y + sz);
        ctx.lineTo(x + sz / 2 + r, y + sz);
        ctx.arc(x + sz / 2, y + sz + r - 2, r, -Math.PI * 0.15, Math.PI * 1.15, false);
        ctx.lineTo(x, y + sz);
        ctx.lineTo(x, y + sz / 2 + r);
        ctx.arc(x + r - 2, y + sz / 2, r, Math.PI * 0.65, -Math.PI * 0.65, true);
      } else if (shapeIdx === 2) {
        // 苏式八角花窗切角块
        const c = 10;
        ctx.moveTo(x + c, y);
        ctx.lineTo(x + sz - c, y);
        ctx.lineTo(x + sz, y + c);
        ctx.lineTo(x + sz, y + sz - c);
        ctx.lineTo(x + sz - c, y + sz);
        ctx.lineTo(x + c, y + sz);
        ctx.lineTo(x, y + sz - c);
        ctx.lineTo(x, y + c);
      } else if (shapeIdx === 3) {
        // 建筑榫卯切角盾形块
        const s = 9;
        ctx.moveTo(x + s, y);
        ctx.lineTo(x + sz - s, y);
        ctx.lineTo(x + sz, y + s);
        ctx.lineTo(x + sz, y + sz / 2 - 6);
        ctx.lineTo(x + sz + 7, y + sz / 2);
        ctx.lineTo(x + sz, y + sz / 2 + 6);
        ctx.lineTo(x + sz, y + sz - 6);
        ctx.lineTo(x + sz / 2, y + sz + 6);
        ctx.lineTo(x, y + sz - 6);
        ctx.lineTo(x, y + s);
      } else {
        // 经典凹凸拼图
        ctx.moveTo(x, y);
        ctx.lineTo(x + sz / 2 - r, y);
        ctx.arc(x + sz / 2, y - r + 2, r, Math.PI * 0.85, Math.PI * 0.15, false);
        ctx.lineTo(x + sz, y);
        ctx.lineTo(x + sz, y + sz / 2 - r);
        ctx.arc(x + sz + r - 2, y + sz / 2, r, -Math.PI * 0.65, Math.PI * 0.65, false);
        ctx.lineTo(x + sz, y + sz);
        ctx.lineTo(x, y + sz);
        ctx.lineTo(x, y + sz / 2 + r);
        ctx.arc(x + r - 2, y + sz / 2, r, Math.PI * 0.65, -Math.PI * 0.65, true);
      }
      ctx.closePath();
    }
    function getCapMaxSlide() {
      const tr = document.getElementById('sliderTrack');
      return tr ? Math.max(100, tr.clientWidth - 42) : 276;
    }
    function drawCapCanvas(offsetX) {
      const canvas = document.getElementById('captchaCanvas');
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      const W = canvas.width, H = canvas.height, sz = CAP_SZ;
      ctx.clearRect(0, 0, W, H);
      const cur = getCapImg(capIdx);
      const ready = cur && cur.img && cur.img.complete && cur.img.naturalWidth > 0;
      if (ready) ctx.drawImage(cur.img, 0, 0, W, H);
      else {
        ctx.fillStyle = '#0D121F'; ctx.fillRect(0, 0, W, H);
        if (cur && cur.img) cur.img.onload = () => drawCapCanvas(0);
      }
      ctx.fillStyle = 'rgba(10,10,10,0.52)'; ctx.fillRect(0, H - 22, W, 22);
      ctx.fillStyle = 'rgba(255,255,255,0.92)'; ctx.font = '500 10.5px "Noto Sans SC", sans-serif';
      ctx.fillText(`张家港中专 · ${cur.label} · ${CAP_SHAPES[capShapeIdx]}`, 10, H - 7);

      ctx.save(); traceJigsaw(ctx, capTargetX, capTargetY, sz);
      ctx.fillStyle = 'rgba(10,10,10,0.58)'; ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.88)'; ctx.lineWidth = 1.5; ctx.stroke(); ctx.restore();

      const px = Math.max(8, Math.min(W - sz - 14, 8 + offsetX));
      ctx.save(); ctx.shadowColor = 'rgba(0,0,0,0.55)'; ctx.shadowBlur = 8; ctx.shadowOffsetY = 2;
      traceJigsaw(ctx, px, capTargetY, sz); ctx.fillStyle = '#1B37FF'; ctx.fill(); ctx.restore();

      ctx.save(); traceJigsaw(ctx, px, capTargetY, sz); ctx.clip();
      if (ready) ctx.drawImage(cur.img, px - capTargetX, 0, W, H);
      ctx.restore();

      ctx.save(); traceJigsaw(ctx, px, capTargetY, sz);
      ctx.strokeStyle = '#FFFFFF'; ctx.lineWidth = 1.8; ctx.stroke(); ctx.restore();
    }
    function refreshCaptcha() {
      capIdx = (capIdx + 1) % capImgCache.length;
      capShapeIdx = (capShapeIdx + 1) % CAP_SHAPES.length;
      getCapImg((capIdx + 1) % capImgCache.length); // 预热下一张
      capTargetX = Math.floor(115 + Math.random() * 140);
      capTargetY = Math.floor(24 + Math.random() * 58);
      cap.slideX = 0; cap.state = ''; cap.trackText = '按住滑块向右拖动对齐缺口 →';
      cap.msg = '安全策略：每手机号 60 秒限发 1 次，且须通过人机挑战';
      nextTick(() => drawCapCanvas(0));
    }
    async function openCaptcha(onPass) {
      capCb = onPass; capToken = ''; cap.open = true;
      refreshCaptcha();
      try {
        const res = await request('/api/student/captcha/challenge');
        capToken = res.data.token || '';
      } catch (e) {
        cap.state = 'err';
        cap.msg = '人机挑战初始化失败：' + e.message;
      }
    }
    function onCapDown(e) {
      capDrag = true; capStartX = e.clientX; capStartT = performance.now();
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
      cap.trackText = '';
    }
    function onCapMove(e) {
      if (!capDrag) return;
      const maxS = getCapMaxSlide();
      const dx = Math.max(0, Math.min(maxS, e.clientX - capStartX));
      cap.slideX = dx;
      drawCapCanvas((dx / maxS) * (320 - CAP_SZ - 22));
    }
    function onCapUp() {
      if (!capDrag) return;
      capDrag = false;
      const maxS = getCapMaxSlide();
      const pieceX = 8 + (cap.slideX / maxS) * (320 - CAP_SZ - 22);
      const elapsed = performance.now() - capStartT;
      if (Math.abs(pieceX - capTargetX) <= 8 && elapsed >= 180) {
        cap.state = 'ok'; cap.trackText = `✓ 验证通过（${(elapsed / 1000).toFixed(2)}s）`;
        cap.msg = '人机核验通过，正在下发短信验证码…';
        const fn = capCb;
        const meta = { captchaToken: capToken, elapsedMs: Math.round(elapsed) };
        setTimeout(() => { cap.open = false; if (fn) fn(meta); }, 420);
      } else {
        cap.state = 'err'; cap.trackText = '× 验证未通过';
        cap.msg = (elapsed < 180 ? '滑动速度异常' : '拼图未对齐缺口') + '，已刷新拼图';
        setTimeout(refreshCaptcha, 680);
      }
    }

    function applyStudentSession(token, stu) {
      const guest = !student.value;
      clearPrivateView();
      setStuToken(token);
      bindDraft(stu, guest);
      loadMine();
    }
    async function restoreStudent() {
      const token = getStuToken();
      if (!token) { bindDraft(null); return; }
      try {
        const res = await request('/api/student/me');
        if (token !== getStuToken()) return;
        bindDraft(res.data);
        loadMine();
      } catch (e) {
        if (token !== getStuToken()) return;
        if (e.status === 401) { setStuToken(''); bindDraft(null); }
        else showToast('身份加载失败，请刷新重试','err');
      }
    }
    async function studentLogout() {
      const done = request('/api/student/logout', {method:'POST'}).catch(()=>null);
      setStuToken(''); clearPrivateView(); student.value = null; resetReport();
      const ok = await done;
      showToast(ok ? '已退出，个人草稿已清除' : '已退出本机，服务端注销未确认', '');
    }
    window.addEventListener('storage', e => {
      if (e.key !== STU_TOKEN_KEY && e.key !== null) return;
      clearPrivateView(); student.value = null; resetReport(); restoreStudent();
    });
    function fillDemoPwd(){auth.lSid='910000055';auth.lPwd='123456';auth.err='';auth.ok='';}
    async function doStudentLoginPwd() {
      auth.err = ''; auth.ok = '';
      if (!auth.lSid || !auth.lPwd) { auth.err = '请输入学校学号和密码'; return; }
      auth.busy = true;
      try {
        const res = await request('/api/student/login', { method: 'POST', body: JSON.stringify({ studentId: auth.lSid, password: auth.lPwd }) });
        applyStudentSession(res.data.token, res.data.student);
        showToast(`欢迎回来，${res.data.student.name}（${res.data.student.studentId}）`, 'ok');
      } catch (e) { auth.err = e.message; }
      auth.busy = false;
    }
    function triggerSms(scene) {
      auth.err = ''; auth.ok = '';
      const phone = scene === 'login' ? auth.sPhone : (scene === 'reset' ? auth.fPhone : auth.rPhone);
      if (!/^1\d{10}$/.test(phone)) { auth.err = '请输入正确的 11 位手机号'; return; }
      openCaptcha(async (meta = {}) => {
        try {
          const res = await request('/api/student/sms/send', {
            method: 'POST',
            body: JSON.stringify({ phone, scene, captchaPassed: true, captchaToken: meta.captchaToken, elapsedMs: meta.elapsedMs }),
          });
          showSmsCode(res.data.demoCode);
          if (scene === 'login') { auth.sCode = res.data.demoCode; startCd('sms', 'smsCd'); auth.ok = '人机验证通过，验证码已发送（见右上角模拟短信）。'; }
          else if (scene === 'reset') { auth.fCode = res.data.demoCode; startCd('fgt', 'fgtCd'); auth.ok = '人机验证通过，找回验证码已发送（见右上角模拟短信）。'; }
          else { auth.rSmsCode = ''; startCd('reg', 'regCd'); auth.regStep = 2; auth.ok = '人机验证通过，请输入右上角收到的 6 位短信验证码完成创建。'; }
        } catch (e) { auth.err = e.message; }
      });
    }
    async function doStudentLoginSms() {
      auth.err = ''; auth.ok = '';
      if (!/^1\d{10}$/.test(auth.sPhone)) { auth.err = '请输入 11 位手机号'; return; }
      if (!auth.sCode) { auth.err = '请输入 6 位短信验证码'; return; }
      auth.busy = true;
      try {
        const res = await request('/api/student/login-sms', { method: 'POST', body: JSON.stringify({ phone: auth.sPhone, code: auth.sCode }) });
        applyStudentSession(res.data.token, res.data.student);
        showToast(`验证码登录成功：${res.data.student.name}`, 'ok');
      } catch (e) { auth.err = e.message; }
      auth.busy = false;
    }
    async function doRegStep1() {
      auth.err = ''; auth.ok = '';
      auth.busy = true;
      try {
        const res = await request('/api/student/register/verify', {
          method: 'POST',
          body: JSON.stringify({ studentId: auth.rSid, name: auth.rName, idCard: auth.rIdCard, phone: auth.rPhone, password: auth.rPwd }),
        });
        auth.regVerified = res.data;
        auth.busy = false;
        triggerSms('register');
      } catch (e) { auth.err = e.message; auth.busy = false; }
    }
    async function doRegFinish() {
      auth.err = ''; auth.ok = '';
      if (!auth.rSmsCode) { auth.err = '请输入 6 位注册短信验证码'; return; }
      auth.busy = true;
      try {
        const res = await request('/api/student/register', {
          method: 'POST',
          body: JSON.stringify({ studentId: auth.rSid, name: auth.rName, idCard: auth.rIdCard, phone: auth.rPhone, password: auth.rPwd, smsCode: auth.rSmsCode }),
        });
        applyStudentSession(res.data.token, res.data.student);
        showToast(`实名注册并登录成功：${res.data.student.name}`, 'ok');
      } catch (e) { auth.err = e.message; }
      auth.busy = false;
    }
    async function doResetStep1() {
      auth.err = ''; auth.ok = '';
      if (!/^1\d{10}$/.test(auth.fPhone) || !auth.fCode) { auth.err = '请输入手机号与 6 位验证码'; return; }
      auth.busy = true;
      try {
        const res = await request('/api/student/reset/verify', { method: 'POST', body: JSON.stringify({ phone: auth.fPhone, code: auth.fCode }) });
        auth.recovered = res.data; auth.resetStep = 2; auth.fNewPwd = ''; auth.fConfirmPwd = '';
        auth.ok = '验证通过，已找回你的实名学号，请设置新密码。';
      } catch (e) { auth.err = e.message; }
      auth.busy = false;
    }
    async function doResetFinish() {
      auth.err = ''; auth.ok = '';
      if (auth.fNewPwd.length < 6) { auth.err = '新密码长度至少 6 位'; return; }
      if (auth.fNewPwd !== auth.fConfirmPwd) { auth.err = '两次输入的新密码不一致'; return; }
      auth.busy = true;
      try {
        const res = await request('/api/student/reset', { method: 'POST', body: JSON.stringify({ phone: auth.fPhone, code: auth.fCode, newPassword: auth.fNewPwd }) });
        switchAuthTab('pwd');
        auth.lSid = res.data.studentId; auth.lPwd = '';
        auth.ok = `密码重置成功！已自动填入学号 ${res.data.studentId}，请用新密码登录。`;
        showToast('密码重置成功，请用新密码登录', 'ok');
      } catch (e) { auth.err = e.message; }
      auth.busy = false;
    }

    /* ---------- 在线报修 ---------- */
    const faultTypes = ref([]);
    const buildings = ref([]);
    const bldCount = computed(() => {
      const c = { normal: 0, warning: 0, fault: 0 };
      (buildings.value || []).forEach(b => { if (c[b.status] !== undefined) c[b.status]++; });
      return c;
    });
    const report = reactive({ buildingId: '', room: '', faultType: '', title: '', desc: '', priority: 'normal' });
    const submitting = ref(false), reportDone = ref(null);
    const defaultBuildingId = () => (student.value && student.value.gender) ? (student.value.gender === '男' ? 'M1' : 'F1') : '';
    const draftInfo = ref('');
    const draftKey = 'swt:report:v2';
    let paused = false;
    function saveDraft() {
      if (paused) return;
      const entered = report.title || report.desc || report.faultType || report.room ||
        report.buildingId !== defaultBuildingId() || report.priority === 'urgent';
      try {
        if (entered) sessionStorage.setItem(draftKey, JSON.stringify({
          owner: student.value?.studentId || '', fields: {...report}
        }));
        else sessionStorage.removeItem(draftKey);
        draftInfo.value = entered ? '草稿已保存在当前标签页，刷新后可继续。' : '';
      } catch { draftInfo.value = '浏览器未允许保存草稿，请勿刷新。'; }
    }
    Vue.watch(report, () => { reportDone.value = null; saveDraft(); }, {flush:'sync'});
    function resetReport() {
      paused = true;
      Object.assign(report, { buildingId:defaultBuildingId(),room:'',faultType:'',title:'',desc:'',priority:'normal' });
      paused = false;
      reportDone.value = null;
      saveDraft();
    }
    function bindDraft(stu, takeGuest = false) {
      let saved;
      try { saved = JSON.parse(sessionStorage.getItem(draftKey)); } catch {}
      const owner = stu?.studentId || '';
      const match = saved && (saved.owner === owner || (takeGuest && !saved.owner));
      const fields = match ? saved.fields : takeGuest && !student.value ? {...report} : null;
      student.value = stu;
      resetReport();
      if (!fields) return;
      paused = true;
      for (const key of Object.keys(report)) {
        if (typeof fields[key] === 'string') report[key] = fields[key];
      }
      const previous = report.buildingId;
      if (defaultBuildingId()) report.buildingId = defaultBuildingId();
      paused = false;
      saveDraft();
      if (previous && previous !== report.buildingId) draftInfo.value = '已按学籍切换楼栋，请重新核对房间号及故障描述。';
    }
    function clearPrivateView() {
      clearMineFilter(); myList.value = []; mySearched.value = false; expandedId.value = null; queryPhone.value = '';
      Object.assign(rating,{stars:0,comment:'',result:''});
      Object.assign(auth, freshAuth());
      Object.values(cdTimers).forEach(clearInterval);
      smsBanner.show = false; smsBanner.code = ''; cap.open = false;
    }
    async function submitReport() {
      if (!student.value) { return openAuth('pwd', '学生您好，报修请先登录/注册'); }
      if (!report.buildingId) return showToast('请选择宿舍楼栋', 'err');
      if (!report.room.trim()) return showToast('请填写房间号', 'err');
      if (!report.faultType) return showToast('请选择故障类型', 'err');
      if (report.title.trim().length < 4) return showToast('故障标题至少 4 字', 'err');
      if (report.desc.trim().length < 10) return showToast('故障描述至少 10 字', 'err');
      if (submitting.value) return;
      const ownerToken = getStuToken();
      submitting.value = true;
      try {
        const res = await request('/api/tickets', { method: 'POST', body: JSON.stringify(report) });
        if (ownerToken !== getStuToken()) { submitting.value = false; return; }
        resetReport();
        reportDone.value = res.data;
        showToast('工单提交成功：' + res.data.no, 'ok');
        loadMine();
      } catch (e) { showToast(e.message, 'err'); }
      submitting.value = false;
    }
    function goMineAfterReport() { clearMineFilter(); go('mytickets'); }

    /* ---------- 我的工单 ---------- */
    const queryPhone = ref(''), myLoading = ref(false), myList = ref([]), mySearched = ref(false), expandedId = ref(null);
    const rating = reactive({ result:'', stars: 0, comment: '' }), followupBusy = ref(false);
    const mineFilter=ref('all'), mineTerm=ref('');
    const mineGroup=t=>t.status==='closed'?'done':t.status==='resolved'?'confirm':'open';
    const mineTabs=computed(()=>Object.entries({all:'全部',open:'在办',confirm:'待确认',done:'已关闭'}).map(([id,label])=>({
      id,label,count:myList.value.filter(t=>id==='all'||mineGroup(t)===id).length
    })));
    const mineRows=computed(()=>{
      const term=mineTerm.value.trim().toLowerCase();
      return myList.value.filter(t=>(mineFilter.value==='all'||mineGroup(t)===mineFilter.value)
        && [t.no,t.title,t.room].some(s=>String(s??'').toLowerCase().includes(term)));
    });
    function clearMineFilter(){mineFilter.value='all';mineTerm.value=''}
    function nextAction(t){
      if(t.status==='resolved')return '请测试网络，确认修复或申请返工';
      if(t.status==='closed')return '查看处理记录';
      if(t.status==='pending')return '等待网络中心派单';
      if(t.status==='assigned')return '已派单，请留意维修人员联系';
      return t.service?.count?'正在返工，查看最新进度':'查看维修进度';
    }
    async function loadMine() {
      if (!student.value) return;
      myLoading.value = true;
      try {
        const res = await request('/api/tickets/mine');
        if (!student.value || String(student.value.studentId) !== String(res.data.studentId)) { myLoading.value = false; return; }
        myList.value = res.data.list; mySearched.value = true; expandedId.value = null;
      } catch (e) { showToast(e.message, 'err'); }
      myLoading.value = false;
    }
    function useDemoPhone() { openAuth('pwd'); }
    function toggleExpand(id) { expandedId.value = expandedId.value === id ? null : id; rating.stars = 0; rating.result = ''; rating.comment = ''; }
    function setStars(n) { rating.stars = n; }
    async function submitFollowup(t) {
      if (followupBusy.value || !rating.result) return;
      if (rating.result === 'rework' && !rating.comment.trim()) return showToast('请说明未修好的原因','err');
      if (rating.result === 'fixed' && !rating.stars) return showToast('请选择星级','err');
      const result = rating.result, token = getStuToken();
      followupBusy.value = true;
      try {
        const res = await request('/api/tickets/' + t.id + '/followup', { method: 'POST', body: JSON.stringify({result, revision:t.service.revision, rating:rating.stars, comment:rating.comment}) });
        if (token !== getStuToken()) { followupBusy.value = false; return; }
        const i = myList.value.findIndex(x => x.id === t.id);
        if (i >= 0) {
          myList.value[i] = res.data;
          if(expandedId.value===t.id && mineFilter.value==='confirm')mineFilter.value=mineGroup(res.data);
        }
        showToast(result === 'rework' ? '已退回维修，请留意工单进度' : '已确认修复并归档', 'ok');
      } catch (e) { showToast(e.message, 'err'); }
      followupBusy.value = false;
    }

    /* ---------- 宿舍网络三维数字孪生态势图（零依赖 Canvas 3D 引擎） ---------- */
    const selBuilding = ref(null);
    const map3dMode = ref('iso');
    const cam3d = {
      yaw: -0.34, pitch: 0.44, zoom: 1.08,
      tYaw: -0.34, tPitch: 0.44, tZoom: 1.08,
      hovered: null,
    };
    function setMap3dView(cmd) {
      if (cmd === 'iso' || cmd === 'reset') {
        map3dMode.value = 'iso';
        cam3d.tYaw = -0.34; cam3d.tPitch = 0.44; cam3d.tZoom = 1.08;
      } else if (cmd === 'top') {
        map3dMode.value = 'top';
        cam3d.tYaw = 0; cam3d.tPitch = 1.18; cam3d.tZoom = 1.02;
      } else if (cmd === 'in') {
        cam3d.tZoom = Math.min(1.45, Number((cam3d.tZoom + 0.14).toFixed(2)));
      } else if (cmd === 'out') {
        cam3d.tZoom = Math.max(0.76, Number((cam3d.tZoom - 0.14).toFixed(2)));
      }
    }
    async function loadBuildings() {
      try {
        const res = await request('/api/buildings');
        buildingError.value = false; buildings.value = res.data.list;
        if (selBuilding.value && selBuilding.value.id !== 'CENTER') {
          const nb = res.data.list.find(b => b.id === selBuilding.value.id);
          if (nb) selBuilding.value = nb;
        }
      } catch (e) { buildingError.value = true; }
    }
    function selectBuilding(b) { selBuilding.value = (selBuilding.value && selBuilding.value.id === b.id) ? null : b; }
    function selectCenter() {
      if (selBuilding.value && selBuilding.value.id === 'CENTER') { selBuilding.value = null; return; }
      selBuilding.value = { id: 'CENTER', name: '图文中心', status: 'normal', online: 100, latency: 2, loss: 0, live: null, note: '全校宿舍网络的核心枢纽，部署核心交换机、无线控制器与认证服务器，7×24 小时监控告警。' };
    }
    function initDorm3D() {
      const canvas = document.getElementById('dorm3dCanvas');
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      const W = 1024, H = 590;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = W * dpr;
      canvas.height = H * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const L = { x: -0.45, y: 0.78, z: 0.43 };
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      let hitPolys = [];
      let hitBoxes = [];
      let inView = true;
      let phase = 0.25;

      function project(x, y, z) {
        const cy = Math.cos(cam3d.yaw), sy = Math.sin(cam3d.yaw);
        const cp = Math.cos(cam3d.pitch), sp = Math.sin(cam3d.pitch);
        const x1 = x * cy - z * sy;
        const z1 = x * sy + z * cy;
        const y2 = y * cp - z1 * sp;
        const z2 = y * sp + z1 * cp;
        const fov = 840 * cam3d.zoom;
        const dist = 560;
        const scale = fov / (dist - z2);
        return { x: W * 0.51 + x1 * scale, y: H * 0.59 - y2 * scale, z: z2, s: scale };
      }

      function shadeHex(hex, factor) {
        const n = parseInt(hex.slice(1), 16);
        const r = Math.max(0, Math.min(255, Math.round(((n >> 16) & 255) * factor)));
        const g = Math.max(0, Math.min(255, Math.round(((n >> 8) & 255) * factor)));
        const b = Math.max(0, Math.min(255, Math.round((n & 255) * factor)));
        return `rgb(${r},${g},${b})`;
      }

      function pushBox(faces, opts) {
        const { cx, cy, cz, w, h, d, color, stroke, strokeW = 0.85, id = null, windows = null, roofAccent = null, highlight = null } = opts;
        const x0 = cx - w / 2, x1 = cx + w / 2;
        const y0 = cy, y1 = cy + h;
        const z0 = cz - d / 2, z1 = cz + d / 2;
        const pts = [
          [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1],
          [x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1],
        ];
        const quads = [
          { idx: [4, 5, 6, 7], n: [0, 1, 0], isRoof: true },
          { idx: [3, 2, 6, 7], n: [0, 0, 1], isFront: true },
          { idx: [0, 1, 5, 4], n: [0, 0, -1], isBack: true },
          { idx: [1, 2, 6, 5], n: [1, 0, 0], isSide: true },
          { idx: [0, 3, 7, 4], n: [-1, 0, 0], isSide: true },
        ];
        const cyA = Math.cos(cam3d.yaw), syA = Math.sin(cam3d.yaw);
        const cpA = Math.cos(cam3d.pitch), spA = Math.sin(cam3d.pitch);
        for (const q of quads) {
          const [nx, ny, nz] = q.n;
          const nz1 = nx * syA + nz * cyA;
          const nz2 = ny * spA + nz1 * cpA;
          if (nz2 <= -0.05 && !q.isRoof) continue;
          const p2 = q.idx.map(i => project(pts[i][0], pts[i][1], pts[i][2]));
          const avgZ = (p2[0].z + p2[1].z + p2[2].z + p2[3].z) / 4;
          const ndotl = Math.max(0, nx * L.x + ny * L.y + nz * L.z);
          const bright = q.isRoof ? 1.02 : (0.76 + ndotl * 0.26);
          const fillCol = (highlight && q.isRoof) ? highlight.roofFill : shadeHex(color, bright);
          faces.push({
            z: avgZ, id, pts2: p2,
            draw: () => {
              ctx.beginPath();
              ctx.moveTo(p2[0].x, p2[0].y);
              for (let i = 1; i < 4; i++) ctx.lineTo(p2[i].x, p2[i].y);
              ctx.closePath();
              ctx.fillStyle = fillCol;
              ctx.fill();
              if (highlight && highlight.tint) { ctx.fillStyle = highlight.tint; ctx.fill(); }
              if (windows && (q.isFront || q.isBack)) {
                const { cols, rows, winColor, warnRow } = windows;
                const b0 = pts[q.idx[0]], b1 = pts[q.idx[1]], t1 = pts[q.idx[2]], t0 = pts[q.idx[3]];
                const lerp3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
                for (let r = 0; r < rows; r++) {
                  const v0 = (r + 0.20) / rows, v1 = (r + 0.72) / rows;
                  for (let c = 0; c < cols; c++) {
                    const u0 = (c + 0.18) / cols, u1 = (c + 0.82) / cols;
                    const pA = project(...lerp3(lerp3(b0, b1, u0), lerp3(t0, t1, u0), v0));
                    const pB = project(...lerp3(lerp3(b0, b1, u1), lerp3(t0, t1, u1), v0));
                    const pC = project(...lerp3(lerp3(b0, b1, u1), lerp3(t0, t1, u1), v1));
                    const pD = project(...lerp3(lerp3(b0, b1, u0), lerp3(t0, t1, u0), v1));
                    ctx.beginPath();
                    ctx.moveTo(pA.x, pA.y); ctx.lineTo(pB.x, pB.y); ctx.lineTo(pC.x, pC.y); ctx.lineTo(pD.x, pD.y);
                    ctx.closePath();
                    const isWarnWin = (warnRow === r && c < 4 && q.isFront);
                    ctx.fillStyle = isWarnWin ? 'rgba(217, 119, 6, 0.78)' : winColor;
                    ctx.fill();
                  }
                }
              }
              if (q.isRoof && roofAccent) {
                ctx.strokeStyle = roofAccent; ctx.lineWidth = 2; ctx.stroke();
              } else if (stroke) {
                ctx.strokeStyle = highlight ? highlight.stroke : stroke;
                ctx.lineWidth = highlight ? 1.8 : strokeW;
                ctx.stroke();
              }
            },
          });
        }
      }

      function drawGround() {
        const bg = ctx.createLinearGradient(0, 0, 0, H);
        bg.addColorStop(0, '#F4F5F7'); bg.addColorStop(1, '#ECEEEB');
        ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

        const Sx = 240, Sz = 175;
        const basePts = [project(-Sx, 0, -Sz), project(Sx, 0, -Sz), project(Sx, 0, Sz), project(-Sx, 0, Sz)];
        const botPts = [project(-Sx, -10, -Sz), project(Sx, -10, -Sz), project(Sx, -10, Sz), project(-Sx, -10, Sz)];
        const slabEdges = [[3, 2, '#D5D6D2'], [2, 1, '#C7C9C4'], [0, 3, '#CFD1CC'], [1, 0, '#C4C6C1']];
        for (const [a, b, col] of slabEdges) {
          if (basePts[a].z + basePts[b].z > -120) {
            ctx.fillStyle = col;
            ctx.beginPath();
            ctx.moveTo(basePts[a].x, basePts[a].y); ctx.lineTo(basePts[b].x, basePts[b].y);
            ctx.lineTo(botPts[b].x, botPts[b].y); ctx.lineTo(botPts[a].x, botPts[a].y);
            ctx.closePath(); ctx.fill();
          }
        }
        ctx.beginPath();
        ctx.moveTo(basePts[0].x, basePts[0].y);
        for (let i = 1; i < 4; i++) ctx.lineTo(basePts[i].x, basePts[i].y);
        ctx.closePath();
        ctx.fillStyle = '#FFFFFF'; ctx.fill();
        ctx.strokeStyle = '#0A0A0A'; ctx.lineWidth = 1.2; ctx.stroke();

        ctx.strokeStyle = 'rgba(10,10,10,0.055)'; ctx.lineWidth = 0.8;
        for (let x = -Sx; x <= Sx; x += 24) {
          const a = project(x, 0.2, -Sz), b = project(x, 0.2, Sz);
          ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
        }
        for (let z = -Sz; z <= Sz; z += 24) {
          const a = project(-Sx, 0.2, z), b = project(Sx, 0.2, z);
          ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
        }

        const roadPts = [[-228, 8], [228, 8], [228, 22], [-228, 22]].map(([x, z]) => project(x, 0.4, z));
        ctx.beginPath(); ctx.moveTo(roadPts[0].x, roadPts[0].y);
        for (let i = 1; i < 4; i++) ctx.lineTo(roadPts[i].x, roadPts[i].y);
        ctx.closePath(); ctx.fillStyle = 'rgba(10,10,10,0.055)'; ctx.fill();

        const path2 = [[-132, 22], [-118, 22], [-118, 155], [-132, 155]].map(([x, z]) => project(x, 0.4, z));
        ctx.beginPath(); ctx.moveTo(path2[0].x, path2[0].y);
        for (let i = 1; i < 4; i++) ctx.lineTo(path2[i].x, path2[i].y);
        ctx.closePath(); ctx.fillStyle = 'rgba(10,10,10,0.045)'; ctx.fill();

        function castShadow(cx, cz, w, d, h) {
          const sx = h * 0.34, sz = -h * 0.24;
          const poly = [
            [cx - w / 2, cz + d / 2], [cx + w / 2, cz + d / 2],
            [cx + w / 2 + sx, cz + d / 2 + sz], [cx + w / 2 + sx, cz - d / 2 + sz],
            [cx - w / 2 + sx, cz - d / 2 + sz], [cx - w / 2, cz - d / 2],
          ].map(([x, z]) => project(x, 0.4, z));
          ctx.beginPath(); ctx.moveTo(poly[0].x, poly[0].y);
          for (let i = 1; i < poly.length; i++) ctx.lineTo(poly[i].x, poly[i].y);
          ctx.closePath(); ctx.fillStyle = 'rgba(10, 18, 36, 0.085)'; ctx.fill();
        }
        castShadow(-16, -54, 102, 46, 112);
        castShadow(124, -54, 102, 46, 112);
        castShadow(-138, 76, 82, 58, 108);
      }

      function drawFiberArc(pStart, pEnd, color, ph) {
        const steps = 26;
        const midY = Math.max(pStart[1], pEnd[1]) + 34;
        ctx.beginPath();
        for (let i = 0; i <= steps; i++) {
          const t = i / steps;
          const x = pStart[0] + (pEnd[0] - pStart[0]) * t;
          const z = pStart[2] + (pEnd[2] - pStart[2]) * t;
          const y = (1 - t) * (1 - t) * pStart[1] + 2 * (1 - t) * t * midY + t * t * pEnd[1];
          const p = project(x, y, z);
          if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
        }
        ctx.strokeStyle = color; ctx.lineWidth = 1.8; ctx.setLineDash([5, 4]); ctx.stroke(); ctx.setLineDash([]);
        const t = ph % 1;
        const x = pStart[0] + (pEnd[0] - pStart[0]) * t;
        const z = pStart[2] + (pEnd[2] - pStart[2]) * t;
        const y = (1 - t) * (1 - t) * pStart[1] + 2 * (1 - t) * t * midY + t * t * pEnd[1];
        const p = project(x, y, z);
        ctx.beginPath(); ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
        ctx.fillStyle = color; ctx.fill();
        ctx.strokeStyle = '#FFFFFF'; ctx.lineWidth = 1.5; ctx.stroke();
      }

      function drawCallout(id, worldPos, title, sub, badge, badgeColor, active, offsetX, stemH) {
        const p = project(worldPos[0], worldPos[1], worldPos[2]);
        const bw = 188, bh = 46;
        const cx = Math.max(bw / 2 + 14, Math.min(W - bw / 2 - 14, p.x + offsetX));
        const topY = Math.max(bh + 18, p.y - stemH);
        ctx.beginPath();
        ctx.moveTo(p.x, p.y); ctx.lineTo(p.x, topY + 12); ctx.lineTo(cx, topY + 12); ctx.lineTo(cx, topY);
        ctx.strokeStyle = active ? '#1B37FF' : '#0A0A0A';
        ctx.lineWidth = active ? 1.8 : 1.15;
        ctx.stroke();
        ctx.beginPath(); ctx.arc(p.x, p.y, 3.8, 0, Math.PI * 2);
        ctx.fillStyle = badgeColor; ctx.fill();
        ctx.strokeStyle = '#FFFFFF'; ctx.lineWidth = 1.5; ctx.stroke();

        const bx = cx - bw / 2, by = topY - bh;
        hitBoxes.push({ id, x: bx, y: by, w: bw, h: bh });

        ctx.fillStyle = 'rgba(255, 255, 255, 0.96)'; ctx.fillRect(bx, by, bw, bh);
        ctx.strokeStyle = active ? '#1B37FF' : '#0A0A0A'; ctx.lineWidth = active ? 2 : 1.1; ctx.strokeRect(bx, by, bw, bh);
        ctx.fillStyle = badgeColor; ctx.fillRect(bx, by, 4, bh);

        ctx.fillStyle = '#0A0A0A'; ctx.font = '700 12.5px "Noto Sans SC", "Microsoft YaHei", sans-serif'; ctx.textAlign = 'left';
        ctx.fillText(title, bx + 12, by + 19);
        ctx.fillStyle = badgeColor; ctx.font = '700 12.5px "JetBrains Mono", Consolas, monospace'; ctx.textAlign = 'right';
        ctx.fillText(badge, bx + bw - 10, by + 19);
        ctx.fillStyle = '#666660'; ctx.font = '500 10px "JetBrains Mono", Consolas, monospace'; ctx.textAlign = 'left';
        ctx.fillText(sub, bx + 12, by + 36);
      }

      function statusCol(st) { return st === 'normal' ? '#127A3E' : (st === 'warning' ? '#D97706' : '#C41E1E'); }

      function render() {
        cam3d.yaw += (cam3d.tYaw - cam3d.yaw) * 0.14;
        cam3d.pitch += (cam3d.tPitch - cam3d.pitch) * 0.14;
        cam3d.zoom += (cam3d.tZoom - cam3d.zoom) * 0.14;
        if (!reduced) phase = (phase + 0.0065) % 1;

        ctx.clearRect(0, 0, W, H);
        drawGround();

        const bM1 = (buildings.value || []).find(b => b.id === 'M1') || { id: 'M1', name: '男生宿舍楼', status: 'normal', online: 99.2, latency: 11 };
        const bF1 = (buildings.value || []).find(b => b.id === 'F1') || { id: 'F1', name: '女生宿舍楼', status: 'warning', online: 94.6, latency: 24 };
        const mOnline = bM1.live ? bM1.live.online : bM1.online;
        const mLat = bM1.live ? bM1.live.latency : bM1.latency;
        const fOnline = bF1.live ? bF1.live.online : bF1.online;
        const fLat = bF1.live ? bF1.live.latency : bF1.latency;

        const selId = selBuilding.value ? selBuilding.value.id : null;
        const hiOf = (id) => (selId === id || cam3d.hovered === id)
          ? { stroke: '#1B37FF', roofFill: '#DCE3FF', tint: selId === id ? 'rgba(27,55,255,0.13)' : 'rgba(27,55,255,0.06)' } : null;

        const faces = [];
        const hiM1 = hiOf('M1'), hiF1 = hiOf('F1'), hiC = hiOf('CENTER');

        // 1. 男生宿舍楼 M1 (后排左侧)
        pushBox(faces, { cx: -16, cy: 0, cz: -54, w: 102, h: 20, d: 46, color: '#C67E71', stroke: '#7A463E', id: 'M1', highlight: hiM1 });
        pushBox(faces, {
          cx: -16, cy: 20, cz: -54, w: 98, h: 90, d: 42, color: '#F5F2EB', stroke: '#3A3A36', id: 'M1',
          windows: { cols: 10, rows: 7, winColor: 'rgba(54, 88, 128, 0.56)', warnRow: -1 },
          roofAccent: hiM1 ? '#1B37FF' : statusCol(bM1.status), highlight: hiM1,
        });
        pushBox(faces, { cx: -16, cy: 110, cz: -54, w: 76, h: 7, d: 28, color: '#EAE6DD', stroke: '#5A5A54', id: 'M1', highlight: hiM1 });

        // 2. 双子楼中间红陶连廊
        pushBox(faces, { cx: 54, cy: 0, cz: -54, w: 40, h: 16, d: 18, color: '#C67E71', stroke: '#7A463E' });

        // 3. 女生宿舍楼 F1 (后排右侧)
        pushBox(faces, { cx: 124, cy: 0, cz: -54, w: 102, h: 20, d: 46, color: '#C67E71', stroke: '#7A463E', id: 'F1', highlight: hiF1 });
        pushBox(faces, {
          cx: 124, cy: 20, cz: -54, w: 98, h: 90, d: 42, color: '#F5F2EB', stroke: '#3A3A36', id: 'F1',
          windows: { cols: 10, rows: 7, winColor: 'rgba(54, 88, 128, 0.56)', warnRow: bF1.status === 'normal' ? -1 : 2 },
          roofAccent: hiF1 ? '#1B37FF' : statusCol(bF1.status), highlight: hiF1,
        });
        pushBox(faces, { cx: 124, cy: 110, cz: -54, w: 76, h: 7, d: 28, color: '#EAE6DD', stroke: '#5A5A54', id: 'F1', highlight: hiF1 });

        // 4. 图文信息楼 · 网络中心（前左侧，8 层）
        pushBox(faces, {
          cx: -138, cy: 0, cz: 76, w: 82, h: 98, d: 58, color: '#EAECEB', stroke: '#0A0A0A', strokeW: 1.0, id: 'CENTER',
          windows: { cols: 6, rows: 8, winColor: 'rgba(27, 55, 255, 0.28)', warnRow: -1 },
          roofAccent: '#1B37FF', highlight: hiC,
        });
        pushBox(faces, { cx: -138, cy: 98, cz: 76, w: 52, h: 10, d: 36, color: '#1F2937', stroke: '#0A0A0A', id: 'CENTER', highlight: hiC });

        // 5. 步道极简沙盘绿植
        const trees = [[-96, -2], [-48, -2], [14, -2], [54, -2], [94, -2], [164, -2], [-78, 76], [-202, 76]];
        for (const [tx, tz] of trees) {
          const pTop = project(tx, 11, tz), pBot = project(tx, 0, tz);
          faces.push({
            z: pTop.z,
            draw: () => {
              ctx.strokeStyle = '#6B7068'; ctx.lineWidth = 1.4;
              ctx.beginPath(); ctx.moveTo(pBot.x, pBot.y); ctx.lineTo(pTop.x, pTop.y); ctx.stroke();
              ctx.beginPath(); ctx.arc(pTop.x, pTop.y, Math.max(3.5, 5.2 * pTop.s), 0, Math.PI * 2);
              ctx.fillStyle = 'rgba(126, 166, 134, 0.85)'; ctx.fill();
              ctx.strokeStyle = 'rgba(60, 96, 68, 0.45)'; ctx.lineWidth = 0.8; ctx.stroke();
            },
          });
        }

        faces.sort((a, b) => a.z - b.z);
        hitPolys = [];
        for (const f of faces) {
          f.draw();
          if (f.id && f.pts2) hitPolys.push({ id: f.id, pts: f.pts2 });
        }

        // 动态 3D 光纤脉冲弧线
        drawFiberArc([-118, 102, 62], [-32, 112, -46], '#1B37FF', phase);
        drawFiberArc([-112, 102, 66], [96, 112, -46], statusCol(bF1.status), (phase + 0.45) % 1);

        // 顶部悬浮 Swiss 标牌（零重叠）
        hitBoxes = [];
        drawCallout('M1', [-16, 118, -54], '男生宿舍楼 M1', `SW-M1 · VLAN 20 · ${mLat}ms`, `${mOnline}%`, statusCol(bM1.status), selId === 'M1', -24, 40);
        drawCallout('F1', [124, 118, -54], '女生宿舍楼 F1', `SW-F1 · VLAN 30 · ${fLat}ms`, `${fOnline}%`, statusCol(bF1.status), selId === 'F1', 28, 40);
        drawCallout('CENTER', [-138, 110, 76], '图文中心', '网络中心 · 核心机房', '100%', '#1B37FF', selId === 'CENTER', -58, 34);

        ctx.fillStyle = 'rgba(10,10,10,0.45)';
        ctx.font = '600 10px "JetBrains Mono", Consolas, monospace';
        ctx.textAlign = 'right';
        ctx.fillText('3D ARCHITECTURAL TWIN · 拖拽旋转 / 点击楼栋', W - 18, H - 14);
      }

      function pointInPoly(px, py, pts) {
        let inside = false;
        for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
          const xi = pts[i].x, yi = pts[i].y, xj = pts[j].x, yj = pts[j].y;
          if (((yi > py) !== (yj > py)) && (px < (xj - xi) * (py - yi) / (yj - yi + 1e-9) + xi)) inside = !inside;
        }
        return inside;
      }

      function canvasCoords(e) {
        const rect = canvas.getBoundingClientRect();
        return { x: (e.clientX - rect.left) * (W / rect.width), y: (e.clientY - rect.top) * (H / rect.height) };
      }

      function hitTest(x, y) {
        for (let i = hitBoxes.length - 1; i >= 0; i--) {
          const b = hitBoxes[i];
          if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) return b.id;
        }
        for (let i = hitPolys.length - 1; i >= 0; i--) {
          if (pointInPoly(x, y, hitPolys[i].pts)) return hitPolys[i].id;
        }
        return null;
      }

      let dragging = false, startX = 0, startY = 0, moved = 0;
      canvas.addEventListener('pointerdown', (e) => {
        dragging = true; startX = e.clientX; startY = e.clientY; moved = 0;
        canvas.classList.add('dragging');
        try { canvas.setPointerCapture(e.pointerId); } catch {}
      });
      canvas.addEventListener('pointermove', (e) => {
        if (dragging) {
          const dx = e.clientX - startX, dy = e.clientY - startY;
          startX = e.clientX; startY = e.clientY;
          moved += Math.hypot(dx, dy);
          cam3d.tYaw += dx * 0.008;
          cam3d.tPitch = Math.max(0.18, Math.min(1.22, cam3d.tPitch + dy * 0.006));
          map3dMode.value = cam3d.tPitch > 0.95 ? 'top' : 'iso';
        } else {
          const pt = canvasCoords(e);
          cam3d.hovered = hitTest(pt.x, pt.y);
          canvas.classList.toggle('pointing', !!cam3d.hovered);
        }
      });
      canvas.addEventListener('pointerup', (e) => {
        if (!dragging) return;
        dragging = false;
        canvas.classList.remove('dragging');
        if (moved < 6) {
          const pt = canvasCoords(e);
          const id = hitTest(pt.x, pt.y);
          if (id === 'CENTER') selectCenter();
          else if (id) {
            const b = (buildings.value || []).find(x => x.id === id);
            if (b) selectBuilding(b);
          } else {
            selBuilding.value = null;
          }
        }
      });
      canvas.addEventListener('pointerleave', () => { cam3d.hovered = null; canvas.classList.remove('pointing'); });

      if (window.IntersectionObserver) {
        new IntersectionObserver((es) => { inView = es[0].isIntersecting; }, { threshold: 0.05 }).observe(canvas);
      }
      function loop() {
        if (inView && !document.hidden) render();
        requestAnimationFrame(loop);
      }
      render();
      requestAnimationFrame(loop);
    }
    function liveVal(key) { const b = selBuilding.value; if (!b) return 0; return b.live ? b.live[key] : b[key]; }
    const clustersFor = id => buildings.value.find(b=>b.id===id)?.activity?.clusters || [];
    const reportCluster = computed(()=>clustersFor(report.buildingId).find(c=>!report.faultType || report.faultType===c.type));
    function oneClickReport() {
      const b = selBuilding.value;
      if (!b || b.id === 'CENTER') return;
      if (student.value && student.value.gender && b.gender && b.gender !== student.value.gender) {
        return showToast(`权限拦截：${student.value.gender}生实名账号仅可报修${student.value.gender}生宿舍楼，不可跨楼报修`, 'err');
      }
      if (report.buildingId && report.buildingId!==b.id && (report.room || report.desc || report.title)) {
        if (!window.confirm('切换报修楼栋？会清空原房间号，保留故障描述，请重新核对。')) return;
        report.room='';
      }
      report.buildingId=b.id;
      const groups=clustersFor(b.id);
      if (!buildingError.value && groups.length===1 && !report.faultType && !report.title && !report.desc) report.faultType=groups[0].type;
      go('report'); showToast('已带入楼栋，请核对故障类型并填写房间号','ok');
    }

    /* ---------- 自助排查指南 ---------- */
    const guideList = ref([]), learningCount = ref(0);
    const guide = reactive({ open: false, data: {}, answers: {} });
    function doneKey() { try { return JSON.parse(localStorage.getItem('swt_guides_done') || '[]'); } catch { return []; } }
    const doneIds = ref(doneKey());
    async function loadGuides() {
      try { const res = await request('/api/guides'); guideList.value = res.data.list; learningCount.value = res.data.learningCount; guideError.value = false; } catch { guideError.value = true; }
    }
    function isGuideDone(id) { return doneIds.value.includes(id); }
    async function openGuide(id) {
      try { const res = await request('/api/guides/' + id); guide.data = res.data; guide.answers = {}; guide.open = true; } catch (e) { showToast(e.message, 'err'); }
    }
    function closeGuide() { guide.open = false; }
    function resetQuiz() { guide.answers = {}; }
    function optClass(qi, oi, q) {
      const a = guide.answers[qi];
      if (a === undefined) return '';
      if (oi === q.answer) return 'right';
      if (oi === a) return 'wrong';
      return 'dim';
    }
    const quizAnsweredAll = computed(() => {
      const qs = guide.data.quiz || [];
      return qs.length > 0 && qs.every((_, i) => guide.answers[i] !== undefined);
    });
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
      const arr = doneKey(); if (!arr.includes(id)) { arr.push(id); localStorage.setItem('swt_guides_done', JSON.stringify(arr)); doneIds.value = arr; }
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
    const wafRules = ref([]), secEvents = ref([]), wafOpen = ref(false);
    async function loadSecurity() {
      try {
        const [r, e] = await Promise.all([request('/api/security/rules'), request('/api/security/events?limit=6')]);
        wafRules.value = r.data.list; secEvents.value = e.data.list;
      } catch (err) { /* 静默 */ }
    }

    /* ---------- 公告 ---------- */
    const annList = ref([]), annExpanded = ref(false), annModal = reactive({ open: false, data: {} });
    const visibleAnnList = computed(() => annExpanded.value ? annList.value : annList.value.slice(0, 3));
    async function loadAnnouncements() { try { const res = await request('/api/announcements'); annList.value = res.data.list; noticeError.value = false; } catch { noticeError.value = true; } }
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
    const ai = reactive({ open: false, input: '', msgs: [{ role: 'bot', text: '你好，我是报修助手小宿。\n发送手机号可查工单进度，或直接描述故障（如「WiFi连不上」「男生宿舍楼网络状态」「响应时限」）。', links: [] }] });
    const aiChips = ['怎么报修', 'WiFi连不上', '认证页面打不开', '怎么查询工单', '男生宿舍楼网络状态', '响应时限'];
    const aiBodyEl = ref(null);
    function toggleAi() { ai.open = !ai.open; }
    function handleAiLink(l) {
      const txt = `${l && l.label || ''} ${l && l.text || ''}`;
      let target = 'report';
      if (/自助指南/.test(txt)) target = 'guides';
      else if (/状态图|网络状态/.test(txt)) target = 'map';
      else if (/倡议/.test(txt)) target = 'pledge';
      else if (/诊断|演示/.test(txt)) target = 'diagnose';
      else if (/服务承诺/.test(txt)) target = 'home';
      go(target);
    }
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

    /* ---------- 启动 ---------- */
    function retryBoot() { offline.value = !navigator.onLine; if (!offline.value) boot(); }
    async function boot() {
      try {
        const [sum, meta] = await Promise.all([request('/api/dashboard/summary'), request('/api/tickets/meta')]);
        Object.assign(summary, sum.data);
        faultTypes.value = meta.data.faultTypes;
        bootError.value = false;
      } catch (e) { bootError.value = true; }
      loadBuildings(); loadGuides(); loadSecurity(); loadAnnouncements(); loadPledge();
    }

    onMounted(() => {
      if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
      readRoute();
      window.addEventListener('hashchange', readRoute);
      window.addEventListener('offline', () => { offline.value = true; });
      window.addEventListener('online', retryBoot);
      const focusChanged = () => { editing.value = document.activeElement.matches('input, textarea, select, [contenteditable]'); };
      document.addEventListener('focusin', focusChanged);
      document.addEventListener('focusout', () => requestAnimationFrame(focusChanged));
      boot();
      restoreStudent();
      setInterval(loadBuildings, 5000);
      let scrollTick = false;
      const onScroll = () => {
        if (scrollTick) return; scrollTick = true;
        requestAnimationFrame(() => {
          scrollTick = false;
          const h = document.documentElement;
          scrollProgress.value = h.scrollHeight > h.clientHeight ? (h.scrollTop / (h.scrollHeight - h.clientHeight)) * 100 : 0;


        });
      };
      window.addEventListener('scroll', onScroll, { passive: true });

      onScroll();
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
      flowSteps, activeFlowStep, flowSlideClass, jumpFlowStep, wheelFlow, startFlowSwipe, endFlowSwipe,
      fmtTime, statusName, statusClass, faultName, bldStatusName, bldStatusClass, sevClass, tagText,
      summary, page, editing, helpLinks, connectionIssue, retryBoot, buildingError, noticeError,
      student, smsBanner, auth, cap,
      openAuth, switchAuthTab, studentLogout,
      fillDemoPwd, doStudentLoginPwd, triggerSms, doStudentLoginSms, doRegStep1, doRegFinish, doResetStep1, doResetFinish,
      refreshCaptcha, onCapDown, onCapMove, onCapUp,
      draftInfo, faultTypes, buildings, mapBuildings: buildings, bldCount, report, submitting, reportDone, submitReport, resetReport, goMineAfterReport,
      mineFilter, mineTerm, mineTabs, mineRows, clearMineFilter, nextAction, queryPhone, myLoading, myList, mySearched, expandedId, loadMine, useDemoPhone, toggleExpand, rating, setStars, followupBusy, submitFollowup,
      reportCluster, selBuilding, map3dMode, setMap3dView, selectBuilding, selectCenter, liveVal, oneClickReport,
      guideList, learningCount, guide, openGuide, closeGuide, isGuideDone, optClass, chooseAnswer, quizAnsweredAll, quizPassed, resetQuiz,
      diagTypes, diagType, diagSymptom, diagRunning, diagResult, diagConsole, runDiagnose,
      wafRules, secEvents, wafOpen,
      annList, annExpanded, visibleAnnList, annModal, openAnn,
      pledge, pledgeBusy, signPledge,
      ai, aiChips, aiBodyEl, toggleAi, aiAsk, handleAiLink,
    };
  },
}).mount('#app');