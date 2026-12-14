'use strict';
// 只在独立答辩库首次生成时重排种子时间。既有演示工单、正式库都不重写。
module.exports = function showcase(data,now=Date.now()) {
  const H=3600000, local=ms=>{const d=new Date(ms);return new Date(ms-d.getTimezoneOffset()*60000).toISOString().slice(0,19)};
  const rows=data.tickets || [];
  let idx=0;
  for (const t of rows) {
    const offset = t.status==='closed' ? (1+idx++%13)*24 : ({pending:1.75,assigned:22.5,processing:26,resolved:6}[t.status] || 3);
    const end = Date.parse(t.updatedAt);
    const start = Date.parse(t.createdAt);
    const created = now-offset*H;
    const scale = Math.min(1, offset*H*0.8/Math.max(1,end-start));
    const shift = time=>local(created + Math.min(offset*H*0.9,Math.max(0,(Date.parse(time)-start)*scale)));
    for (const event of [...(t.logs||[]),...(t.followUps||[])]) event.ts=shift(event.ts);
    t.createdAt = local(created); t.updatedAt=shift(t.updatedAt);
    t.no='DEMO-'+String(t.id).padStart(4,'0');
  }
  if (process.env.SWT_PREVIEW==='1' && process.env.SWT_MODE==='demo') {
    const id=1+Math.max(0,...data.students.map(s=>Number(s.id)));
    data.students.push({id,studentId:'DEMO-M1',previewStudent:true,name:'体验同学',gender:'男',className:'演示班',phone:'',createdAt:local(now)});
  }
  replay(data,now,true);
  data.meta.showcase=true;
};

function replay(data,now=Date.now(),initial=false) {
  const rows=data.tickets, local=ms=>{const d=new Date(ms);return new Date(ms-d.getTimezoneOffset()*60000).toISOString().slice(0,19)};
  let added=0,renewed=0;
  const building=data.buildings.find(b=>b.id==='F1');
  for(let i=0;i<3;i++) {
    const sample='F1-wifi-'+i;
    const t=rows.find(t=>t.previewSample===sample && t.status==='pending' && !t.assignee && t.logs?.length===1 && !t.followUps?.length);
    const createdAt=local(now-(initial?(6+i*4)*60000:i*1000));
    if(t){
      const age=now-Date.parse(t.createdAt);
      if (!(age>=0 && age<=1800000)) {
        t.createdAt=t.updatedAt=t.logs[0].ts=createdAt;
        renewed++;
      }
      continue;
    }
    const id=1+Math.max(data.meta.seq?.tickets||0,...rows.map(t=>Number(t.id)));
    added++;
    rows.push({previewSample:sample,id,no:'DEMO-'+String(id).padStart(4,'0'),buildingId:building.id,building:building.name,
      studentId:'DEMO-'+id,studentName:'演示学生',className:'演示班',phone:'',room:String(310+i),
      title:'无线连接间歇中断',desc:'答辩样例：多个房间出现连接中断，等待核查。',
      faultType:'wifi',priority:i===0?'urgent':'normal',status:'pending',createdAt,updatedAt:createdAt,
      assignee:'',resolution:'',followUps:[],logs:[{action:'提交工单',actor:'演示学生',ts:createdAt,note:'教学演示'}]});
  }
  return {added,renewed};
}
module.exports.replay=replay;
