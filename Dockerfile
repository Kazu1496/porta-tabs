# Run the local test suites on Linux arm64 and x64.
FROM node:24.22.3-bookworm AS unit
USER node
WORKDIR /home/node
COPY --chown=node:node package*.json ./
COPY --chown=node:node tests/passkey-lab/package*.json tests/passkey-lab/
RUN npm ci --ignore-scripts --no-audit --no-fund \
    && npm ci --prefix tests/passkey-lab --ignore-scripts --no-audit --no-fund
COPY --chown=node:node . .

CMD ["python3", "-B", "tools/check_local.py"]
