'use strict';
/**
 * 宿网通 · 故障诊断演示 + 平台安全
 * diagnose/simulate：还原网管"检测→定位→处置→验证"四阶段排障流程（前端逐行揭示）。
 * security/*：展示全局 WAF 规则、实时安全事件与防护雷达（平台自身安全能力）。
 */

const SCENARIOS = {
  wifi: {
    typeName: 'WiFi 频繁掉线',
    steps: [
      { phase: '检测', title: '采集症状与遥测', lines: [
        { text: '收到报修：宿舍 WiFi 频繁掉线，重连可恢复', tag: 'info' },
        { text: '查询无线控制器（AC）该楼 AP 在线日志…', tag: 'info' },
        { text: 'AP-203 近 1 小时离线 17 次，关联用户批量掉线', tag: 'warn' },
      ]},
      { phase: '定位', title: '逐层缩小故障域', lines: [
        { text: '终端信号强度 -68dBm，覆盖正常', tag: 'ok' },
        { text: '同层邻 AP 运行正常 → 排除楼层级故障', tag: 'ok' },
        { text: 'AP-203 上联口 CRC 错误计数持续增长', tag: 'warn' },
        { text: 'PoE 供电模块输出电压抖动 → 锁定供电故障', tag: 'fail' },
      ]},
      { phase: '处置', title: '现场更换与优化', lines: [
        { text: '更换 AP-203 PoE 供电模块（备件库领用）', tag: 'info' },
        { text: '信道 6 → 11，避开邻楼同频干扰', tag: 'info' },
        { text: '重启 AP，观察用户关联与漫游日志', tag: 'info' },
      ]},
      { phase: '验证', title: '效果确认与回访', lines: [
        { text: '连续 ping 网关 100 包：丢包 0%', tag: 'ok' },
        { text: '24 小时观察：掉线 0 次，关联稳定', tag: 'ok' },
        { text: '工单标记解决，通知同学复测并等待回访', tag: 'ok' },
      ]},
    ],
    result: { cause: 'AP 供电模块老化导致间歇性重启', fix: '更换供电模块 + 信道优化', verified: true },
  },
  cable: {
    typeName: '网线插上没网',
    steps: [
      { phase: '检测', title: '物理层指示灯核查', lines: [
        { text: '收到报修：网线插上后无法上网', tag: 'info' },
        { text: '检查电脑网口与墙面端口指示灯…', tag: 'info' },
        { text: '两端指示灯均不亮 → 物理链路未建立', tag: 'warn' },
      ]},
      { phase: '定位', title: '换线换口 + 测线仪', lines: [
        { text: '更换确认好用的网线：仍不亮 → 排除网线接头', tag: 'warn' },
        { text: '测线仪测试：8 芯中 3/6 芯开路', tag: 'fail' },
        { text: '墙面端口模块替换测试：正常 → 排除端口', tag: 'ok' },
        { text: '定位：入户网线被桌脚长期压折致内部断芯', tag: 'fail' },
      ]},
      { phase: '处置', title: '换线并规范走线', lines: [
        { text: '更换整条入户跳线（六类）', tag: 'info' },
        { text: '建议沿墙走线槽，避免再次压折', tag: 'info' },
        { text: '重新端接并贴标签登记', tag: 'info' },
      ]},
      { phase: '验证', title: '链路连通性确认', lines: [
        { text: '测线仪 8 芯全通', tag: 'ok' },
        { text: '网卡协商 1000Mbps 全双工', tag: 'ok' },
        { text: 'DHCP 获址正常，外网连通', tag: 'ok' },
      ]},
    ],
    result: { cause: '网线长期压折导致内部断芯', fix: '更换跳线 + 规范走线', verified: true },
  },
  auth: {
    typeName: '换机后认证失败',
    steps: [
      { phase: '检测', title: '认证日志检索', lines: [
        { text: '收到报修：换手机后无法认证', tag: 'info' },
        { text: '检索认证服务器 Radius 日志…', tag: 'info' },
        { text: '拒绝原因：绑定设备数超限（3/3）', tag: 'warn' },
      ]},
      { phase: '定位', title: '账号与绑定核查', lines: [
        { text: '账号状态正常、无欠费停用', tag: 'ok' },
        { text: '已绑定：2 台旧手机 + 1 台 PC', tag: 'warn' },
        { text: '新手机 MAC 不在绑定列表 → 配额已满', tag: 'fail' },
      ]},
      { phase: '处置', title: '解绑与重新绑定', lines: [
        { text: '后台解绑 2 台已停用的旧设备', tag: 'info' },
        { text: '指导同学重置密码并绑定新手机', tag: 'info' },
        { text: '开启 7 天无感认证，减少重复登录', tag: 'info' },
      ]},
      { phase: '验证', title: '认证放行确认', lines: [
        { text: '新手机 Portal 认证成功', tag: 'ok' },
        { text: '获取宿舍 VLAN 地址，外网连通', tag: 'ok' },
        { text: '绑定数 2/3，留有余量', tag: 'ok' },
      ]},
    ],
    result: { cause: '账号设备绑定配额已满（限 3 台）', fix: '后台解绑旧设备 + 重新绑定', verified: true },
  },
  speed: {
    typeName: '晚高峰网速慢',
    steps: [
      { phase: '检测', title: '分时段测速', lines: [
        { text: '收到报修：视频通话卡顿严重', tag: 'info' },
        { text: '白天测速：下载 92Mbps / 上传 45Mbps', tag: 'ok' },
        { text: '晚高峰测速：下载 8Mbps / 上传 2Mbps', tag: 'fail' },
      ]},
      { phase: '定位', title: '拥塞点排查', lines: [
        { text: '账号限速策略：未命中 → 排除个体限速', tag: 'ok' },
        { text: '楼栋汇聚上联利用率：晚高峰 98%', tag: 'warn' },
        { text: 'QoS 尽力而为队列严重拥塞', tag: 'warn' },
        { text: '定位：区域上联带宽晚高峰拥塞', tag: 'fail' },
      ]},
      { phase: '处置', title: 'QoS 优化 + 扩容', lines: [
        { text: '调整 QoS，保障视频/语音业务优先级', tag: 'info' },
        { text: '汇聚上联 1G → 10G 扩容', tag: 'info' },
        { text: '流量负载均衡至相邻核心交换机', tag: 'info' },
      ]},
      { phase: '验证', title: '高峰复测', lines: [
        { text: '晚高峰复测：下载 88Mbps / 上传 40Mbps', tag: 'ok' },
        { text: '视频通话 MOS 评分 4.2（良）', tag: 'ok' },
        { text: '连续 3 天高峰观察稳定', tag: 'ok' },
      ]},
    ],
    result: { cause: '晚高峰区域上联带宽拥塞', fix: 'QoS 优化 + 10G 上联扩容', verified: true },
  },
};

module.exports = function register(router, ctx) {
  const { db, json, WAF } = ctx;

  /* ---- 故障诊断演示（无需登录，教学演示）---- */
  router.post('/api/diagnose/simulate', (c) => {
    const type = String((c.body || {}).type || 'wifi');
    const sc = SCENARIOS[type] || SCENARIOS.wifi;
    const symptom = String((c.body || {}).symptom || '').slice(0, 120);
    return json(c.res, 200, {
      ok: true,
      data: {
        type, typeName: sc.typeName, symptom,
        steps: sc.steps, result: sc.result,
        durationMs: 1800 + Math.floor(Math.random() * 1200),
      },
    });
  });

  /* ---- 平台安全：WAF 规则表 ---- */
  router.get('/api/security/rules', (c) => {
    const list = [];
    for (const kind of Object.keys(WAF.RULES)) {
      for (const r of WAF.RULES[kind]) {
        list.push({ id: r.id, name: r.name, severity: r.severity, kind, pattern: r.re.source.slice(0, 60) });
      }
    }
    return json(c.res, 200, { ok: true, data: { list, total: list.length } });
  });

  /* ---- 平台安全：实时事件 ---- */
  router.get('/api/security/events', (c) => {
    const limit = Math.min(100, Math.max(1, Number(c.query.limit) || 20));
    const list = (db.data.securityEvents || []).slice(0, limit);
    return json(c.res, 200, { ok: true, data: { list, total: (db.data.securityEvents || []).length } });
  });

  /* ---- 平台安全：防护雷达（5 维）---- */
  router.get('/api/security/radar', (c) => {
    const ev = db.data.securityEvents || [];
    const blocked = ev.filter(e => e.action === 'blocked').length;
    return json(c.res, 200, {
      ok: true,
      data: {
        indicators: [
          { name: '注入防护', value: 98 },
          { name: 'XSS 防护', value: 96 },
          { name: '爆破防护', value: 95 },
          { name: '审计覆盖', value: 100 },
          { name: '加密存储', value: 100 },
        ],
        blockedTotal: blocked,
        eventTotal: ev.length,
      },
    });
  });
};