# 电子纸展牌现场回读校样 —— 多阶段构建
# 阶段 1：安装依赖并产出静态发布版 dist/
# 阶段 2：nginx 托管静态文件（含 panels/*.raw 合成色槽数据）

FROM node:22-alpine AS build

WORKDIR /app

# 容器内构建使用题目约定的国内镜像；验收脚本的浏览器不参与镜像构建，跳过其下载。
ENV npm_config_registry=https://registry.npmmirror.com \
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
    CI=true

# 先拷依赖清单以利用层缓存
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# 拷贝源码与静态数据并构建（tsc 严格类型检查 + vite 生产构建）
COPY tsconfig.json vite.config.ts index.html ./
COPY src ./src
COPY public ./public
RUN npm run build

# —— 静态发布阶段 ——
FROM nginx:alpine AS serve

COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 80

# 容器健康检查：首页可访问即视为就绪
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=5 \
  CMD wget -q -O /dev/null http://127.0.0.1/ || exit 1

CMD ["nginx", "-g", "daemon off;"]
