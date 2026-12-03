#!/usr/bin/env bash
# 宿网通 · Linux/macOS 一键启动脚本
# 用法：./start.sh   （自定义端口：PORT=9000 ./start.sh；端口被占会自动顺延）
cd "$(dirname "$0")" || exit 1

if ! command -v node >/dev/null 2>&1; then
  echo "[错误] 未检测到 Node.js，请先安装 Node.js 16+：https://nodejs.org"
  exit 1
fi

echo "============================================"
echo "  宿网通 · 校园宿舍网络故障报修工单系统"
echo "  默认端口 8080（被占用时自动顺延，浏览器按实际地址打开）"
echo "  学生门户 / 管理后台 /admin.html / 运维大屏 /noc.html"
echo "  演示账号：admin / admin123"
echo "============================================"
export OPEN_BROWSER=1
exec node server/server.js