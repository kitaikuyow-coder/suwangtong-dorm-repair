'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {local,enabled}=require('../server/routes/preview');
const {replay}=require('../server/lib/showcase');
const {incidents}=require('../server/lib/incident');
const fixture=()=>({meta:{showcase:true},tickets:[],buildings:[{id:'F1',name:'女生楼'}]});
test('演示入口只在明确启用的独立 JSON 环境中开放',t=>{
  const env={SWT_MODE:'demo',SWT_PREVIEW:'1',SWT_SHOWCASE:'1'};
  const prior={...process.env};
  t.after(()=>{for(const k of Object.keys(env))if(prior[k]===undefined)delete process.env[k];else process.env[k]=prior[k]});
  Object.assign(process.env,env);
  const db={engine:'json',data:fixture()};
  assert.ok(enabled(db));
  assert.ok(!enabled({...db,engine:'mysql'}));
  for (const k of Object.keys(env)){delete process.env[k];assert.ok(!enabled(db));Object.assign(process.env,env)}
});
test('一键体验限本机同源请求',()=>{
  const req={socket:{remoteAddress:'127.0.0.1',localPort:8093},headers:{host:'127.0.0.1:8093',origin:'http://127.0.0.1:8093','content-type':'application/json'}};
  assert.ok(local(req));
  for (const change of [{origin:'http://localhost:8091'},{'x-forwarded-for':'192.0.2.1'},{host:'example.org'}])
    assert.ok(!local({...req,headers:{...req.headers,...change}}));
});
test('重演不会重复创建活跃样例，过期后原位刷新',()=>{
  const d=fixture(),now=Date.now();
  assert.deepEqual(replay(d,now),{added:3,renewed:0});
  assert.deepEqual(replay(d,now),{added:0,renewed:0});
  const later=now+31*60000;
  assert.equal(incidents(d.tickets,later).F1.clusters.length,0);
  assert.deepEqual(replay(d,later),{added:0,renewed:3});
  assert.equal(incidents(d.tickets,later).F1.clusters[0].rooms,3);
});
test('已处理样例和学生手动提交的同房间工单保持原样',()=>{
  const d=fixture(),now=Date.now();
  replay(d,now);
  d.tickets[0].status='assigned';
  d.tickets.push({...structuredClone(d.tickets[1]),id:90,no:'GX90',previewSample:undefined});
  const before=structuredClone(d.tickets);
  assert.deepEqual(replay(d,now+3600000),{added:1,renewed:2});
  assert.deepEqual(d.tickets[0],before[0]);assert.deepEqual(d.tickets[3],before[3]);
  assert.equal(new Set(d.tickets.map(t=>t.no)).size,5);
});
