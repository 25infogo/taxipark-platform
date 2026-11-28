# Админ-панель: сборка React → раздача через nginx, /api и /socket.io проксируются на backend
FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
ARG VITE_YANDEX_JS_KEY=
ENV VITE_YANDEX_JS_KEY=$VITE_YANDEX_JS_KEY
RUN npm run build

FROM nginx:1.27-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
