#!/bin/sh
# Gegenprobe mit dem echten Produkt: baut licensectl und timerd aus dem Produkt-Repository und prüft
# das Werkzeug dagegen (tools/gegenprobe.mjs), danach den Browser-Test (tests/browser.mjs).
#
# Das Produkt wird nur gelesen: git archive des Commits in ein Arbeitsverzeichnis außerhalb beider
# Repositories, dort bauen. Netz nur für den Go-Modul-Proxy, falls die Toolchain aus go.mod (Zeile
# toolchain) noch nicht im Modul-Cache liegt. Keine Schlüssel, Lizenzen oder Passphrasen bleiben
# zurück: Das Arbeitsverzeichnis wird am Ende gelöscht (außer mit GEGENPROBE_DIR).
#
# Aufruf im Wurzelordner dieses Repositorys:
#   sh tools/gegenprobe.sh
# Umgebung:
#   PRODUKT_REPO   Produkt-Repository (Standard: ../virtual-timer-projektstruktur-v3 neben diesem)
#   PRODUKT_REF    Commit, Branch oder Tag (Standard: origin/main)
#   SATZ2_REF      Commit mit den Testvektoren Satz 2 (docs/formate/testvektoren-satz2); Standard:
#                  PRODUKT_REF. Satz 2 liegt erst im Produkt, wenn die Spezifikation (Aufgabe 460/464)
#                  gemergt ist; bis dahin dessen Branch angeben.
#   GEGENPROBE_DIR festes Arbeitsverzeichnis (bleibt erhalten); sonst ein neues unter ${TMPDIR:-/tmp}
#   OHNE_BROWSER=1 Browser-Test auslassen
set -eu
here="$(cd "$(dirname "$0")/.." && pwd)"
repo="${PRODUKT_REPO:-$here/../virtual-timer-projektstruktur-v3}"
ref="${PRODUKT_REF:-origin/main}"
commit="$(git -C "$repo" rev-parse --verify "$ref^{commit}")"

if [ -n "${GEGENPROBE_DIR:-}" ]; then
  work="$GEGENPROBE_DIR"
  mkdir -p "$work"
else
  work="$(mktemp -d "${TMPDIR:-/tmp}/gegenprobe.XXXXXX")"
  trap 'rm -rf "$work"' EXIT INT TERM
fi
echo "Produkt: $repo @ $commit ($ref)"
echo "Arbeitsverzeichnis: $work"

rm -rf "$work/src" "$work/bin" "$work/keys"
mkdir -p "$work/src" "$work/bin"
git -C "$repo" archive --format=tar "$commit" go.mod cmd/licensectl cmd/timerd internal web/noui.go web/ui.go \
  docs/formate/testvektoren | tar -x -C "$work/src"
satz2_ref="${SATZ2_REF:-$ref}"
if git -C "$repo" cat-file -e "$satz2_ref:docs/formate/testvektoren-satz2/index.json" 2>/dev/null; then
  git -C "$repo" archive --format=tar "$(git -C "$repo" rev-parse --verify "$satz2_ref^{commit}")" docs/formate/testvektoren-satz2 | tar -x -C "$work/src"
  echo "Testvektoren Satz 2: $satz2_ref"
else
  echo "Testvektoren Satz 2: fehlen in $satz2_ref (not_run)"
fi
toolchain="$(sed -n 's/^toolchain //p' "$work/src/go.mod")"
echo "Baue licensectl mit $toolchain"
(cd "$work/src" && GOTOOLCHAIN="$toolchain" CGO_ENABLED=0 go build -trimpath -o "$work/bin/licensectl" ./cmd/licensectl)
"$work/bin/licensectl" version

# Zweite Fassung nur für die Prüfung am Monatsende (Aufgabe 459): gleicher Code, aber die Uhr kommt aus
# der Umgebungsvariable LICENSECTL_JETZT (RFC 3339). Nur in diesem Arbeitsverzeichnis, nicht im Produkt.
cp -r "$work/src/cmd/licensectl" "$work/src/cmd/licensectl-zeit"
grep -q 'run(os.Args\[1:\], os.Stdout, time.Now)' "$work/src/cmd/licensectl-zeit/main.go" || { echo "licensectl-zeit: Aufruf von run nicht gefunden"; exit 1; }
sed -i 's/run(os.Args\[1:\], os.Stdout, time.Now)/run(os.Args[1:], os.Stdout, jetztAusUmgebung)/' "$work/src/cmd/licensectl-zeit/main.go"
cat > "$work/src/cmd/licensectl-zeit/jetzt.go" <<'GOEOF'
package main

import (
	"os"
	"time"
)

func jetztAusUmgebung() time.Time {
	if v := os.Getenv("LICENSECTL_JETZT"); v != "" {
		if t, err := time.Parse(time.RFC3339, v); err == nil {
			return t
		}
	}
	return time.Now()
}
GOEOF
(cd "$work/src" && GOTOOLCHAIN="$toolchain" CGO_ENABLED=0 go build -trimpath -o "$work/bin/licensectl-zeit" ./cmd/licensectl-zeit)

# Schlüssel A wie am Signierrechner (Datei mit Kennungszeile, AL-17)
"$work/bin/licensectl" keygen -kid test-gegenprobe-a -out "$work/keys" > "$work/keygen.txt"
entry_a="$(sed -n 's/^Oeffentlicher Schluessel: //p' "$work/keygen.txt")"

node "$here/tools/gegenprobe.mjs" "$work" "$toolchain" "$entry_a"

if [ "${OHNE_BROWSER:-}" = 1 ]; then
  echo "Browser-Test: not_run (OHNE_BROWSER=1)"
  exit 0
fi
# Kennt das Produkt hardware und anzeige schon (Aufgabe 465)? Dann prüft der Browser-Test die Anzeigen-Lizenz mit licensectl verify.
kennt="$(cat "$work/out/produkt-kennt-anzeige" 2>/dev/null || echo 0)"
PRODUKT_KENNT_ANZEIGE="$kennt" LICENSECTL="$work/bin/licensectl" TIMERD="$work/bin/timerd" SCHLUESSELDATEI="$work/keys/test-gegenprobe-a.key" \
  SCHLUESSEL_A="$entry_a" GEGENPROBE_DIR="$work" node "$here/tests/browser.mjs"
