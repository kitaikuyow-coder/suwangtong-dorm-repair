'use strict';
// 同楼、同类、30 分钟内，至少三个不同房间。对门户只返回汇总。
const WINDOW = 30 * 60 * 1000;
function inWindow(t,now) {
  const age=now-Date.parse(t.createdAt);
  return ['assigned','processing','pending'].includes(t.status) && !!String(t.room||'').trim() && age>=0 && age<=WINDOW;
}
function incidents(tickets, now=Date.now()) {
  const result = {};
  for (const id of ['M1','F1']) {
    const open = tickets.filter(t=>t.buildingId===id && ['assigned','processing','pending'].includes(t.status));
    const groups = new Map();
    for (const t of open) {
      if (!inWindow(t,now)) continue;
      const room = String(t.room || '').trim().toUpperCase();
      if (!groups.has(t.faultType)) groups.set(t.faultType,new Set());
      groups.get(t.faultType).add(room);
    }
    const clusters = [...groups].filter(([,rooms])=>rooms.size>=3)
      .map(([type,rooms])=>({type,rooms:rooms.size})).sort((a,b)=>b.rooms-a.rooms);
    result[id] = {open:open.length, urgent:open.filter(t=>t.priority==='urgent').length, clusters};
  }
  return result;
}
module.exports = {incidents,inWindow};
