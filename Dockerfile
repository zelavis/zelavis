FROM debian:bookworm-slim AS base

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl gzip libatomic1 tar tini util-linux xz-utils \
    && rm -rf /var/lib/apt/lists/*

FROM base AS fetch-release

ARG ZELAVIS_VERSION

# Keep the Node pin in step with distribution/release.json.
RUN set -eu; \
    NODE_VERSION=24.12.0; \
    printf '%s\n' "${ZELAVIS_VERSION:-}" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z]+([.-][0-9A-Za-z]+)*)?(\+[0-9A-Za-z]+([.-][0-9A-Za-z]+)*)?$' \
        || { echo 'Pass an exact published version with --build-arg ZELAVIS_VERSION.' >&2; exit 1; }; \
    case "$(dpkg --print-architecture)" in \
        amd64) node_arch=x64 ;; \
        arm64) node_arch=arm64 ;; \
        *) echo 'Zelavis images support linux/amd64 and linux/arm64.' >&2; exit 1 ;; \
    esac; \
    cd /tmp; \
    archive="node-v${NODE_VERSION}-linux-${node_arch}.tar.xz"; \
    origin="https://nodejs.org/dist/v${NODE_VERSION}"; \
    curl --proto '=https' --proto-redir '=https' -fsSL --retry 4 --max-time 60 --max-filesize 1048576 "$origin/SHASUMS256.txt" -o SHASUMS256.txt; \
    curl --proto '=https' --proto-redir '=https' -fsSL --retry 4 --max-time 600 --max-filesize 268435456 "$origin/$archive" -o "$archive"; \
    digest="$(awk -v file="$archive" '$2 == file { print $1 }' SHASUMS256.txt)"; \
    printf '%s  %s\n' "$digest" "$archive" | sha256sum --check --strict; \
    mkdir /tmp/node /platform; \
    tar --no-same-owner --strip-components=1 -xJf "$archive" -C /tmp/node; \
    install -D -m 0755 /tmp/node/bin/node /node/bin/node; \
    install -m 0644 /tmp/node/LICENSE /node/LICENSE; \
    cd /platform; \
    printf '{"private":true}\n' > package.json; \
    /node/bin/node /tmp/node/lib/node_modules/npm/bin/npm-cli.js install \
        --registry=https://registry.npmjs.org --ignore-scripts --omit=dev --omit=optional \
        --install-strategy=hoisted --save-exact --no-audit --no-fund "zelavis@${ZELAVIS_VERSION}"; \
    /node/bin/node -e ' \
      const pkg = require("./node_modules/zelavis/package.json"); \
      const release = require("./node_modules/zelavis/dist/installation-assets/release.json"); \
      if (pkg.name !== "zelavis" || pkg.version !== process.argv[1]) { \
        throw new Error("Installed package identity does not match the requested Zelavis release."); \
      } \
      if (release.nodeVersion !== process.versions.node) { \
        throw new Error("Use the Dockerfile from the requested Zelavis release revision to match its Node pin."); \
      }' "$ZELAVIS_VERSION"

FROM base

COPY --from=fetch-release /node /usr/local/lib/zelavis-node
COPY --from=fetch-release /platform /usr/local/lib/zelavis
RUN groupadd --system --gid 945 zelavis \
    && useradd --system --uid 945 --gid 945 --home-dir /var/lib/zelavis --shell /usr/sbin/nologin zelavis \
    && install -d -m 0700 -o zelavis -g zelavis /var/lib/zelavis /etc/zelavis \
    && ln -s /usr/local/lib/zelavis-node/bin/node /usr/local/bin/node \
    && ln -s /usr/local/lib/zelavis/node_modules/zelavis/dist/cli.js /usr/local/bin/zelavis

ENV HOME=/var/lib/zelavis \
    ZELAVIS_DATA_DIR=/var/lib/zelavis \
    XDG_CONFIG_HOME=/etc/zelavis

WORKDIR /var/lib/zelavis
VOLUME ["/var/lib/zelavis", "/etc/zelavis"]
EXPOSE 3000
USER 945:945
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/zelavis"]
CMD ["serve", "--host", "0.0.0.0", "--port", "3000"]
