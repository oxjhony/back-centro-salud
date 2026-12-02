# syntax=docker/dockerfile:1
# --- Compilación: con todas las dependencias -------------------------------------------------------
FROM node:22-alpine AS compilar
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

# --- Dependencias que sí viajan a la imagen final --------------------------------------------------
FROM node:22-alpine AS dependencias
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

# --- Imagen final: sin compilador, sin fuentes y sin privilegios de root ----------------------------
FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=dependencias /app/node_modules ./node_modules
COPY --from=compilar /app/dist ./dist
COPY package.json ./
# El volumen de archivos hereda este dueño la primera vez que se crea.
RUN mkdir -p /app/storage && chown node:node /app/storage
USER node
EXPOSE 3001
HEALTHCHECK --interval=15s --timeout=5s --start-period=40s --retries=5 \
  CMD wget -qO- http://127.0.0.1:${PORT:-3001}/health/ready >/dev/null || exit 1
CMD ["node", "dist/main.js"]
