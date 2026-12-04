'use strict';
/**
 * 宿网通 · WAF 规则引擎（【匠心·强技】核心演示件）
 * 教学用模拟实现：SQL 注入 / XSS 特征检测 + 输出净化。
 * 规则表同时暴露给前端展示，可作为"防火墙规则触发"演示素材。
 */
const RULES = {
  sqli: [
    { id: 'R-SQL-001', name: 'UNION 联合查询注入', severity: '高危', re: /union\s+(all\s+)?select/i },
    { id: 'R-SQL-002', name: '恒真条件注入', severity: '高危', re: /(?:'|%27)\s*(?:or|and)\s*['"\d]|\bor\s+1\s*=\s*1\b|'\s*or\s*'/i },
    { id: 'R-SQL-003', name: '危险 DDL/DML 语句', severity: '高危', re: /\b(?:drop|truncate|alter)\s+table\b|\bdelete\s+from\b/i },
    { id: 'R-SQL-004', name: '数据库指纹探测', severity: '中危', re: /information_schema|sleep\s*\(|benchmark\s*\(|pg_sleep\s*\(|sqlite_master/i },
    { id: 'R-SQL-005', name: '注释截断攻击', severity: '中危', re: /'\s*(?:--|#|\/\*)|;\s*--/i },
  ],
  xss: [
    { id: 'R-XSS-001', name: '脚本标签注入', severity: '高危', re: /<\s*script|<\s*\/\s*script/i },
    { id: 'R-XSS-002', name: 'HTML 事件句柄注入', severity: '高危', re: /on(?:error|load|click|mouseover|focus)\s*=/i },
    { id: 'R-XSS-003', name: 'JavaScript 伪协议', severity: '高危', re: /javascript\s*:|vbscript\s*:/i },
    { id: 'R-XSS-004', name: '敏感函数调用', severity: '中危', re: /\balert\s*\(|document\.cookie|\beval\s*\(|window\.location/i },
  ],
};

/** 按类型扫描，返回命中的第一条规则（含命中片段），未命中返回 null */
function scan(type, text) {
  const t = String(text || '');
  for (const rule of RULES[type] || []) {
    const m = t.match(rule.re);
    if (m) return { id: rule.id, name: rule.name, severity: rule.severity, kind: type, hit: m[0].slice(0, 48) };
  }
  return null;
}

/** 全类型扫描（全局 WAF 中间件使用） */
function scanAll(text) {
  const t = String(text || '');
  for (const kind of Object.keys(RULES)) {
    const hit = scan(kind, t);
    if (hit) return hit;
  }
  return null;
}

/**
 * 入库净化（【仁心·修身】：前端 Vue 文本插值已默认防 XSS，后端仅剔除控制字符并全角化尖括号，
 * 既纵深防御存储型 XSS，又避免 &、引号等正常字符在页面上出现 &amp; 双重转义）
 */
function sanitize(str) {
  return String(str == null ? '' : str)
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .replace(/</g, '＜')
    .replace(/>/g, '＞');
}

module.exports = { RULES, scan, scanAll, sanitize };
