FROM node:24-alpine AS builder
WORKDIR /workspace
RUN npm install -g pnpm@11.25.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/web/package.json ./apps/web/
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY apps/web/ ./apps/web/
WORKDIR /workspace/apps/web
RUN pnpm exec svelte-kit sync && pnpm check && pnpm build

FROM nginx:1.31-alpine
COPY apps/web/nginx/ /etc/nginx/
COPY --from=builder /workspace/apps/web/build/ /usr/share/nginx/html/
EXPOSE 80
