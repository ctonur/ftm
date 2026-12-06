# Storage gateway image: the official unprivileged nginx plus the OS security updates published since that image was built
# (an image scan found fixable CRITICAL/HIGH issues in libxml2, libexpat, openssl, curl, musl … in the tag as published).
# Still runs as uid 101; config comes from read-only mounts (see docker-compose.yml). Rebuild regularly: docs/devops/container-security.md
ARG NGINX_IMAGE=docker.io/nginxinc/nginx-unprivileged:1.31.7-alpine
FROM ${NGINX_IMAGE}
USER root
RUN apk upgrade --no-cache
USER 101
