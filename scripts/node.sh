# Invoked from the .command files after they switch to the project directory.
relay_node() {
  for runtime in "${RELAY_NODE:-}" "$(command -v node || true)" /opt/homebrew/bin/node /usr/local/bin/node; do
    if [ -n "$runtime" ] && [ -x "$runtime" ] && "$runtime" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)'; then
      exec "$runtime" "$@"
    fi
  done
  echo "请安装 Node.js 22 或更高版本，或运行 node install.mjs。" >&2
  exit 1
}
