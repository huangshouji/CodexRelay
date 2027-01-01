#!/bin/zsh
set -e
cd -- "${0:A:h}"
. ./scripts/node.sh
relay_node control.mjs autostart off
