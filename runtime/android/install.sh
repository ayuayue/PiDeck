#!/bin/bash
# Runs inside the Ubuntu guest as PRoot's fake root. Never run on the Android host.
set -Eeuo pipefail
umask 077

readonly PI_VERSION=1.6.1
readonly NODE_PREFIX=/opt/pideck/node
readonly MARKER=/opt/pideck/.pi-installed
readonly MARKER_VALUE="pideck-bootstrap-v1:pi=${PI_VERSION}"
export HOME=/home/pideck
export PI_CODING_AGENT_DIR=/home/pideck/.local/share/pideck/agent
export PATH="${NODE_PREFIX}/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
export npm_config_cache="${HOME}/.cache/npm"
export DEBIAN_FRONTEND=noninteractive

# The runner separately binds its persistent agent/session data and workspace.
mkdir -p -- "$PI_CODING_AGENT_DIR" "$HOME/workspace" "$npm_config_cache" /tmp
chmod 700 -- "$PI_CODING_AGENT_DIR"
chmod 1777 -- /tmp

if [[ -f "$MARKER" && "$(<"$MARKER")" == "$MARKER_VALUE" && -x "$NODE_PREFIX/bin/pi" ]]; then
    "$NODE_PREFIX/bin/node" -e '
      const p = require("/opt/pideck/node/lib/node_modules/@earendil-works/pi-coding-agent/package.json");
      if (p.version !== "1.6.1") throw new Error("installed pi version differs from the bootstrap marker");
    '
    printf '%s\n' "$NODE_PREFIX/bin/pi"
    exit 0
fi

# Ubuntu Base contains the Ubuntu archive keyring. APT validates signed repository
# metadata and package hashes even if the image's initial mirror uses HTTP.
# Obtain CA roots before npm HTTPS; do not disable TLS verification anywhere.
apt-get -o APT::Update::Error-Mode=any update
apt-get -o Dpkg::Use-Pty=0 install -y --no-install-recommends \
    ca-certificates git curl bash coreutils findutils grep sed tar gzip xz-utils \
    unzip openssh-client libstdc++6 libatomic1 procps less
update-ca-certificates

"$NODE_PREFIX/bin/npm" --prefix "$NODE_PREFIX" install --global --no-audit --no-fund \
    "@earendil-works/pi-coding-agent@${PI_VERSION}"
"$NODE_PREFIX/bin/node" -e '
  const p = require("/opt/pideck/node/lib/node_modules/@earendil-works/pi-coding-agent/package.json");
  if (p.version !== "1.6.1") throw new Error("npm installed an unexpected pi version");
'
"$NODE_PREFIX/bin/pi" --version
command -v git
command -v curl
test -s /etc/ssl/certs/ca-certificates.crt

# A failed APT/npm/version check exits above with its original stderr and status.
# Runtime replacement removes this marker; separately bound data/workspace survive.
marker_tmp=$(mktemp "${MARKER}.tmp.XXXXXX")
trap 'status=$?; rm -f -- "$marker_tmp"; exit "$status"' EXIT
printf '%s\n' "$MARKER_VALUE" > "$marker_tmp"
mv -f -- "$marker_tmp" "$MARKER"
printf '%s\n' "$NODE_PREFIX/bin/pi"
