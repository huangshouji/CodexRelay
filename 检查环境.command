#!/bin/zsh
set -e
cd -- "${0:A:h}"
. ./scripts/node.sh
relay_node install.mjs --check
