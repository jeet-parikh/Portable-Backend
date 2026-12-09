# The import service (src/service.mjs). Playwright's image carries Chromium and
# the system libraries it needs; keep its tag in step with package.json.
FROM mcr.microsoft.com/playwright:v1.65.2-noble

WORKDIR /app
ENV NODE_ENV=production \
    PORT=8080 \
    DATA_DIR=/data/imports

# The service runs as the container's first process, which must reap the
# browsers' finished child processes; node doesn't, so tini starts it.
RUN apt-get update && apt-get install -y --no-install-recommends tini && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY src ./src

# Imports are kept on the volume mounted at /data (see fly.toml). A fresh volume
# is owned by root, so the container starts as root only to hand /data to
# pwuser (once: later starts find it theirs), then runs the service (and every browser it starts) as pwuser.
RUN mkdir -p /data
EXPOSE 8080
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["sh", "-c", "[ \"$(stat -c %U /data)\" = pwuser ] || chown -R pwuser:pwuser /data; exec setpriv --reuid=pwuser --regid=pwuser --init-groups node src/service.mjs"]
