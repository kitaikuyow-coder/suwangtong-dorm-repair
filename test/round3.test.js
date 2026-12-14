'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {CommitGate}=require('../server/lib/commit');
const {MysqlStore}=require('../server/lib/mysqlStore');
const {incidents}=require('../server/lib/incident');
const showcase=require('../server/lib/showcase');
const fixture=()=>({tickets:[],buildings:[{id:'F1',name:'女宿'}],meta:{},users:[{}]});
const fake=()=>({data:fixture(),saveNow(){},_ensure(){},_refreshDisplaySeeds(){},_mysql:{}});
test('showcase: 3 rooms, no personal data, expires after window',()=>{
  const d=fixture(),now=Date.now();
  showcase(d,now);
  assert.deepEqual(incidents(d.tickets,now).F1,{open:3,urgent:1,clusters:[{type:'wifi',rooms:3}]});
  assert.deepEqual(incidents(d.tickets,now+17*60000).F1.clusters,[]);
});
test('same room, future, different building, resolved or different fault do not count',()=>{
  for(const diff of [{room:'310 '},{createdAt:new Date(Date.now()+60000).toISOString()},{buildingId:'M1'},{status:'resolved'},{faultType:'wired'}]){
    const d=fixture();showcase(d);Object.assign(d.tickets[2],diff);
    assert.deepEqual(incidents(d.tickets).F1.clusters,[]);
  }
});
test('ack and next read wait for commit',async()=>{
  const db=fake(),g=new CommitGate(db),order=[];
  let release;
  db._mysql.syncAll=()=>new Promise(r=>{release=r});
  const write=g.execute(()=>{db.changed=true}).then(()=>order.push('ack'));
  const read=g.execute(()=>order.push('read'),true);
  await new Promise(r=>setImmediate(r));
  assert.deepEqual(order,[]);release();await Promise.all([write,read]);
  assert.deepEqual(order.sort(),['ack','read']);assert.equal(g.state.pending,0);
});
test('unknown commit: rollback memory, block writes, validate SQL readback without replay',async()=>{
  const db=fake(),g=new CommitGate(db);
  db.data.tickets.push({id:1,no:'old'});
  let sql,n=0;
  db._mysql.syncAll=async data=>{sql=data;n++;throw Error('lost')};
  const mutate=()=>{db.data.tickets.push({id:2,no:'new'});db.changed=true};
  await assert.rejects(g.execute(mutate),/lost/);
  assert.equal(db.data.tickets.length,1);
  await assert.rejects(g.execute(mutate),/unavailable/);
  db._mysql.loadAll=async()=>fixture();
  await assert.rejects(g.recover(),/incomplete/);assert.ok(g.state.blocked);
  db._mysql.loadAll=async()=>sql;
  await g.recover();assert.equal(n,1);assert.equal(db.data.tickets.length,2);assert.ok(!g.state.blocked);
});
test('JSON disk failure does not return success',async()=>{
  const db=fake(),g=new CommitGate(db);db._mysql=null;db.saveNow=()=>{throw Error('disk')};
  await assert.rejects(g.execute(()=>{db.changed=true;db.data.meta.foo=1}),/disk/);
  assert.equal(db.data.meta.foo,undefined);
});
test('SQL error rolls back and releases connection',async()=>{
  const order=[];
  const conn={async beginTransaction(){order.push('begin')},async query(){throw Error('query')},async rollback(){order.push('rollback')},release(){order.push('release')}};
  const store={connected:true,pool:{async getConnection(){return conn}}};
  await assert.rejects(MysqlStore.prototype.syncAll.call(store,{tickets:[{}]}),/query/);
  assert.deepEqual(order,['begin','rollback','release']);
});
