FROM node:22-slim AS web
WORKDIR /app
COPY web/package.json web/package-lock.json ./web/
RUN npm --prefix web ci
COPY web ./web
RUN npm --prefix web run build

FROM rust:1.98-bookworm AS builder
WORKDIR /app
COPY Cargo.toml Cargo.lock build.rs ./
COPY src ./src
COPY .agents/skills/scena ./.agents/skills/scena
COPY deploy/authenticated/compose.yaml deploy/authenticated/compose.external.yaml deploy/authenticated/Caddyfile ./deploy/authenticated/
COPY deploy/fly/*.toml ./deploy/fly/
COPY deploy/portainer/compose.yaml ./deploy/portainer/
COPY deploy/private/compose.yaml ./deploy/private/
COPY --from=web /app/web/dist ./web/dist
COPY --from=web /app/web/src/assets ./web/src/assets
COPY --from=web /app/web/src/palette.css ./web/src/
COPY --from=web /app/web/src/access/gate* ./web/src/access/
ARG CARGO_BUILD_JOBS=2
RUN cargo build --release --locked --jobs "$CARGO_BUILD_JOBS"

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
 && rm -rf /var/lib/apt/lists/*

RUN groupadd --system --gid 568 scena \
 && useradd --system --uid 568 --gid scena --no-create-home --no-log-init scena \
 && install -d -o scena -g scena -m 700 /data

COPY --from=builder /app/target/release/scena /usr/local/bin/scena

USER scena:scena

ENV SCENA_LISTEN=0.0.0.0:8787
ENV SCENA_DATA_DIR=/data

EXPOSE 8787

ENTRYPOINT ["scena", "serve"]
