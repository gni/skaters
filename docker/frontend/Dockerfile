FROM node:26.13.1-alpine3.24 AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --include=dev

FROM dependencies AS development
COPY . .
EXPOSE 443
CMD ["npm", "run", "dev", "--", "--port", "443"]

FROM dependencies AS builder
ARG VITE_MAP_TILE_URL
ARG VITE_GEOCODER_BASE
ARG VITE_OPEN_METEO_ENABLED=false
ARG VITE_OPEN_METEO_AIR_QUALITY_ENABLED=true
ENV VITE_MAP_TILE_URL=${VITE_MAP_TILE_URL}
ENV VITE_GEOCODER_BASE=${VITE_GEOCODER_BASE}
ENV VITE_OPEN_METEO_ENABLED=${VITE_OPEN_METEO_ENABLED}
ENV VITE_OPEN_METEO_AIR_QUALITY_ENABLED=${VITE_OPEN_METEO_AIR_QUALITY_ENABLED}
COPY . .
RUN npm run build

FROM alpine:3.24
RUN apk add --no-cache nginx nginx-mod-http-headers-more \
    && test -f /usr/lib/nginx/modules/ngx_http_headers_more_filter_module.so \
    && mkdir -p /etc/nginx/conf.d
COPY --from=nginx_config nginx.conf /etc/nginx/nginx.conf
COPY --from=nginx_config default.conf /etc/nginx/conf.d/default.conf
COPY --from=nginx_config maps.conf /etc/nginx/skaters-maps.conf
COPY --from=builder /app/dist /usr/share/nginx/html
EXPOSE 443
CMD ["nginx", "-g", "daemon off;"]
