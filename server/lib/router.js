'use strict';
/**
 * 宿网通 · 微型路由器（零依赖）
 * 支持 /api/tickets/:id 形式的路径参数与路由级鉴权/角色标记。
 */
class Router {
  constructor() {
    this.routes = [];
  }

  /** 兼容两种注册风格：
   *  add(method, pattern, handler, opts) 或 add(method, pattern, opts, handler) */
  add(method, pattern, a, b) {
    const handler = typeof a === 'function' ? a : b;
    const opts = typeof a === 'function' ? (b || {}) : (a || {});
    if (typeof handler !== 'function') {
      throw new Error(`路由注册错误：${method} ${pattern} 缺少处理函数`);
    }
    this.routes.push({
      method,
      parts: pattern.split('/').filter(Boolean),
      handler,
      auth: !!opts.auth,
      roles: Array.isArray(opts.roles) && opts.roles.length ? opts.roles : null,
    });
  }

  get(p, h, o) { this.add('GET', p, h, o); }
  post(p, h, o) { this.add('POST', p, h, o); }
  put(p, h, o) { this.add('PUT', p, h, o); }
  delete(p, h, o) { this.add('DELETE', p, h, o); }

  /** 匹配：返回 { route, params } 或 null */
  match(method, pathname) {
    const segs = pathname.split('/').filter(Boolean);
    for (const r of this.routes) {
      if (r.method !== method || r.parts.length !== segs.length) continue;
      const params = {};
      let ok = true;
      for (let i = 0; i < segs.length; i++) {
        const part = r.parts[i];
        if (part.startsWith(':')) {
          params[part.slice(1)] = decodeURIComponent(segs[i]);
        } else if (part !== segs[i]) {
          ok = false;
          break;
        }
      }
      if (ok) return { route: r, params };
    }
    return null;
  }
}

module.exports = Router;
