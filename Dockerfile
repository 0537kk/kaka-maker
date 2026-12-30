# API + compiled management web. The student/teacher Electron app and local
# Hermes runtime are NOT server dependencies; publish their matching runtime
# archive separately through the read-only mirror mount.
ARG NODE_IMAGE=node:22-bookworm-slim
FROM ${NODE_IMAGE} AS admin-build
WORKDIR /build/admin-web
COPY admin-web/package.json admin-web/package-lock.json ./
RUN npm ci --include=dev --no-audit --no-fund
COPY admin-web/index.html admin-web/vite.config.js ./
COPY admin-web/src/ ./src/
RUN npm run build

FROM ${NODE_IMAGE} AS api-deps
WORKDIR /build/cloud-api
COPY cloud-api/package.json cloud-api/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production
WORKDIR /opt/kaka/cloud-api
RUN node -e "const [a,b]=process.versions.node.split('.').map(Number); if(a!==22||b<17) process.exit(1); require('node:sqlite')" \
 && install -d -m 0700 -o node -g node /var/lib/kaka-cloud /var/lib/kaka-backups \
 && install -d -m 0755 /srv/kaka-runtime /opt/kaka/deploy/docker \
 && touch /var/lib/kaka-cloud/.docker-volume-owner /var/lib/kaka-backups/.docker-volume-owner \
 && chown node:node /var/lib/kaka-cloud/.docker-volume-owner /var/lib/kaka-backups/.docker-volume-owner \
 && chmod 0600 /var/lib/kaka-cloud/.docker-volume-owner /var/lib/kaka-backups/.docker-volume-owner
COPY --from=api-deps /build/cloud-api/node_modules ./node_modules
COPY cloud-api/package.json cloud-api/package-lock.json ./
COPY cloud-api/src/ ./src/
COPY cloud-api/scripts/production-check.mjs cloud-api/scripts/backup.mjs cloud-api/scripts/maintenance.mjs ./scripts/
COPY --from=admin-build /build/admin-web/dist /opt/kaka/admin-web/dist
COPY deploy/docker/entrypoint.sh /opt/kaka/deploy/docker/entrypoint.sh
COPY deploy/docker/bootstrap.mjs /opt/kaka/deploy/docker/bootstrap.mjs
# Source checkouts may use umask 077. Make only image application code and
# compiled assets readable/executable to the non-root runtime; not mounted data.
RUN chmod -R a=rX /opt/kaka \
 && chmod 0755 /opt/kaka/deploy/docker/entrypoint.sh
USER node
EXPOSE 8787
ENTRYPOINT ["/opt/kaka/deploy/docker/entrypoint.sh"]
CMD ["serve"]
