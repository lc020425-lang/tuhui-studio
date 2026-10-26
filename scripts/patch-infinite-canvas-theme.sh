#!/usr/bin/env bash
set -euo pipefail
CONTAINER="${INFINITE_CANVAS_CONTAINER:-infinite-canvas}"
TARGET="/usr/share/nginx/html/index.html"
TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT
command -v docker >/dev/null 2>&1 || exit 0
docker inspect "$CONTAINER" >/dev/null 2>&1 || exit 0
docker cp "$CONTAINER:$TARGET" "$TMP"
if grep -q 'embedPrimary' "$TMP"; then exit 0; fi
python3 - "$TMP" <<'PY'
from pathlib import Path
import sys
p=Path(sys.argv[1]); s=p.read_text()
needle='''        <script>
            try {
                var s = JSON.parse(localStorage.getItem("infinite-canvas:theme_store") || "{}");'''
replacement='''        <script>
            try {
                var q = new URLSearchParams(location.search);
                var requestedMode = q.get("embedTheme");
                if (requestedMode === "light" || requestedMode === "dark") localStorage.setItem("infinite-canvas:theme_store", JSON.stringify({ state: { theme: requestedMode }, version: 0 }));
                var primary=q.get("embedPrimary"), background=q.get("embedBackground"), panel=q.get("embedPanel"), border=q.get("embedBorder");
                if (primary || background || panel || border) {
                    var style=document.createElement("style");
                    style.textContent=":root{"+(primary?"--primary:"+primary+"!important;--ring:"+primary+"!important;":"")+(background?"--background:"+background+"!important;":"")+(panel?"--card:"+panel+"!important;--popover:"+panel+"!important;":"")+(border?"--border:"+border+"!important;--input:"+border+"!important;":"")+"}";
                    document.head.appendChild(style);
                }
                document.documentElement.dataset.embedded="ai-drawing-platform";
                var s = JSON.parse(localStorage.getItem("infinite-canvas:theme_store") || "{}");'''
if needle not in s: raise SystemExit('infinite-canvas index format changed; theme bridge not applied')
p.write_text(s.replace(needle,replacement,1))
PY
docker cp "$TMP" "$CONTAINER:$TARGET"
