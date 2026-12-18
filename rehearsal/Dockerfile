FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS published
WORKDIR /probe
RUN set -eux; for v in 1.19.2 2.1.0 2.1.1; do mkdir "$v"; npm install --prefix "$v" --ignore-scripts --no-audit --no-fund "@finos/git-proxy@$v"; done
COPY gitproxy-http.mjs /probe/gitproxy-http.mjs
USER node
CMD ["node", "/probe/gitproxy-http.mjs"]

FROM published AS candidate
USER root
COPY candidate.tgz /tmp/candidate.tgz
# Validation permits only the package.json files allowlist to change, so reuse the resolved 2.1.0 tree.
RUN --network=none package_dir=/probe/candidate/node_modules/@finos/git-proxy \
    && cp -a /probe/2.1.0 /probe/candidate \
    && rm -rf "$package_dir" \
    && mkdir "$package_dir" \
    && tar -xzf /tmp/candidate.tgz -C "$package_dir" --strip-components=1 --no-same-owner --no-same-permissions
USER node
CMD ["node", "/probe/gitproxy-http.mjs", "--candidate"]

# Preserve the direct published-only build when no target is specified (BuildKit).
FROM published AS baseline
