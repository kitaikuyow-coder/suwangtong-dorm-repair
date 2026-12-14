'use strict';
// 启动开关、演示数据标记、本机同源请求缺一不可。正式进程不注册这些路由。
function enabled(db) {
  return process.env.SWT_MODE==='demo' && process.env.SWT_PREVIEW==='1' &&
    process.env.SWT_SHOWCASE==='1' && db.engine==='json' && db.data.meta?.showcase===true;
}
function local(req) {
  const h=req.headers;
  const port=req.socket.localPort;
  return req.socket.remoteAddress==='127.0.0.1' &&
    ['localhost:'+port,'127.0.0.1:'+port].includes(h.host) &&
    h.origin==='http://'+h.host && !h.forwarded && !h['x-forwarded-for'] &&
    h['content-type']?.split(';')[0]==='application/json';
}
function register(router,ctx){
  const {db,json}=ctx;
  const guard=fn=>c=>{
    if (!enabled(db)||!local(c.req)) return json(c.res,403,{ok:false,error:'仅限本机答辩演示'});
    return fn(c);
  };
  router.post('/api/preview/replay',{auth:true,roles:['admin']},guard(c=>{
    const result=require('../lib/showcase').replay(db.data);
    if(result.added || result.renewed) db.save();
    return json(c.res,200,{ok:true,data:result});
  }));
}
module.exports={enabled,local,register};
