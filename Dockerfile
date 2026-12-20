FROM node:22-bookworm-slim

WORKDIR /app

COPY package*.json ./
# onnxruntime-node 的 postinstall 默认从 GitHub 下载 CUDA EP（大且国内易超时）；
# 本地 OCR 只用 CPU EP，跳过 CUDA 下载即可，模型权重由用户一键下载到数据卷。
ENV ONNXRUNTIME_NODE_INSTALL_CUDA=skip
RUN npm ci

COPY . .
RUN npm run build && npm prune --omit=dev

# 平台会注入 PORT；CV_DATA_DIR 指向挂载卷，保证重启后数据不丢
ENV NODE_ENV=production
ENV CV_DATA_DIR=/data
VOLUME ["/data"]
EXPOSE 8787

CMD ["npm", "start"]
