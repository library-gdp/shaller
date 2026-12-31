FROM node:24.20.0-bookworm-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY . .
RUN npm ci && npm run build && npm prune --omit=dev

FROM node:24.20.0-bookworm-slim
WORKDIR /app
ARG APP_VERSION
LABEL org.opencontainers.image.version=$APP_VERSION
LABEL cloud.mypersonalagent.shaller.migration-cli="1"
LABEL cloud.mypersonalagent.shaller.audit-volume="1"
ENV APP_VERSION=$APP_VERSION NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
ENV SHALLER_AUDIT_DIR=/var/lib/shaller/audit
RUN install -d -o node -g node -m 0700 "$SHALLER_AUDIT_DIR"
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages ./packages
COPY --from=build --chown=node:node /app/apps/web ./apps/web
USER node
EXPOSE 31765
CMD ["node", "apps/web/server.mjs"]
