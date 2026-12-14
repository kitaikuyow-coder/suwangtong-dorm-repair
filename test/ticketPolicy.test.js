'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {scores,service,compare}=require('../server/lib/ticketPolicy');
const Router=require('../server/lib/router');
const register=require('../server/routes/tickets');
const createdAt='2026-12-10T08:00:00', start=Date.parse(createdAt), H=3600000;
test('响应、解决、回访与返工的期限边界',()=>{
  const t={createdAt,status:'pending',logs:[]};
  assert.equal(service(t,start+1.5*H).level,'soon');
  assert.equal(service(t,start+2*H).level,'late');
  t.status='assigned';assert.equal(service(t,start).due,start+24*H);
  t.status='resolved';t.logs.push({action:'标记解决',ts:'2026-12-10T09:00:00'});
  assert.equal(service(t,start).due,start+49*H);
  t.status='processing';t.logs.push({action:'申请返工',ts:'2026-12-10T10:00:00'});
  assert.equal(service(t,start).due,start+26*H);
  assert.equal(service(t,start).count,1);
});
test('紧急优先，同级按期限，归档最后',()=>{
  const rows=[['closed','urgent',0],['assigned','normal',1],['assigned','urgent',3],['pending','urgent',2]];
  assert.deepEqual(rows.map(([status,priority,due])=>({status,priority,service:{due}})).sort(compare).map(x=>x.service.due),[2,3,1,0]);
});
test('人工关闭、排除项、待确认不算修好；学生与代访分开统计',()=>{
  const tickets=[{status:'closed',logs:[{action:'关闭工单',reason:'重复工单'}]},
    {status:'closed'}, {status:'resolved'},
    {status:'closed',followUps:[{channel:'student',rating:3}]},
    {status:'closed',followUps:[{channel:'admin',rating:5}]}];
  const r=scores(tickets);
  assert.equal(r.confirmed,2);assert.equal(r.valid,4);assert.equal(r.resolvedRate,50);
  assert.equal(r.satisfaction,3);assert.equal(r.channels.admin.average,5);
});
function fixture(){
  const router=new Router();
  const t={id:1,studentId:'S1',createdAt,building:'男生宿舍楼',buildingId:'M1',status:'resolved',assignee:'维修员',logs:[{action:'标记解决',ts:createdAt}],resolution:'第一次维修记录'};
  const db={data:{tickets:[t],users:[{username:'f1',area:'女生宿舍楼'}]},save(){}};
  register(router,{db,json:(res,code,j)=>code,WAF:{sanitize:x=>x}});
  function call(path,body,user=null,studentId='S1'){
    const route=router.routes.find(r=>r.parts.at(-1)===path);
    return route.handler({params:{id:1},user,body,getStudent:()=>({studentId,name:'测试学生'})});
  }
  return {t,call};
}
test('退回保留原方案；旧回访和重复提交不生效',()=>{
  const {t,call}=fixture();
  const request={revision:1,result:'rework',comment:'仍然掉线'};
  assert.equal(call('followup',{...request,comment:''}),400);
  assert.equal(call('followup',request),200);
  assert.equal(t.logs.at(-1).previous,'第一次维修记录');
  assert.equal(t.status,'processing');assert.equal(t.assignee,'维修员');
  assert.equal(call('resolve',{resolution:'第二次维修记录'},{role:'admin',name:'测试网管'}),200);
  const confirm={revision:1,result:'fixed',rating:4};
  assert.equal(call('followup',confirm),409);
  confirm.revision=t.logs.length;
  assert.equal(call('followup',confirm),200);
  assert.equal(call('followup',confirm),409);
  assert.equal(t.followUps.length,1);
});
test('仅本人和授权范围内人员可确认；代访需要记录',()=>{
  const {call,t}=fixture(), b={revision:1,result:'fixed',rating:5};
  assert.equal(call('followup',b,null,'S2'),403);
  assert.equal(call('followup',b,{username:'f1',role:'teacher'}),403);
  assert.equal(call('followup',b,{role:'admin'}),400);
  assert.equal(call('followup',{...b,comment:'电话确认恢复'},{role:'admin',name:'网管'}),200);
  assert.equal(t.followUps[0].channel,'admin');assert.equal(scores([t]).ratingCount,0);
});
test('关闭原因必填；无效单不计入分母',()=>{
  const {call,t}=fixture(),user={role:'admin',name:'网管'};
  assert.equal(call('close',{reason:'无效报修'},user),400);
  assert.equal(call('close',{reason:'无效报修',note:'登记错误'},user),200);
  assert.equal(scores([t]).valid,0);
});
