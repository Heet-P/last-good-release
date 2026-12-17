FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8
WORKDIR /probe
RUN set -eux; for v in 1.19.2 2.1.0 2.1.1; do mkdir "$v"; npm install --prefix "$v" --ignore-scripts --no-audit --no-fund "@finos/git-proxy@$v"; done
COPY gitproxy-http.mjs /probe/gitproxy-http.mjs
USER node
CMD ["node", "/probe/gitproxy-http.mjs"]
