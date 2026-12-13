# Native on both Apple Silicon and x64. No Electron GUI or host credentials.
FROM node:24.22.3-bookworm AS dev
USER node
WORKDIR /home/node
COPY --chown=node:node package*.json ./
COPY --chown=node:node tests/passkey-lab/package*.json tests/passkey-lab/
RUN npm ci --ignore-scripts --no-audit --no-fund \
    && npm ci --prefix tests/passkey-lab --ignore-scripts --no-audit --no-fund
COPY --chown=node:node . .

FROM dev AS package-mac
RUN node desktop/package.mjs darwin \
    && test -x out/Porta-darwin-arm64/Porta.app/Contents/MacOS/Porta \
    && tar -C out/Porta-darwin-arm64 -czf /tmp/Porta-macOS-arm64.tar.gz Porta.app

# Export only the archive, preserving app bundle symlinks and executable bits.
FROM scratch AS mac
COPY --from=package-mac /tmp/Porta-macOS-arm64.tar.gz /

FROM dev AS unit
CMD ["sh", "-ec", "npm run test:unit && npm test --prefix tests/passkey-lab && python3 -B -m unittest discover -s tests/partitions -b"]
