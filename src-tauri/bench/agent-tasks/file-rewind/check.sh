set -eu
test ! -e draft.txt
test ! -e obsolete.txt
cmp published.txt "$ORIG/draft.txt"
printf 'color=green\nsize=large\n' | cmp settings.txt -
printf 'ready\n' | cmp status.txt -
test "$(git ls-files --cached --others --exclude-standard | sort -u | grep -Ev '^(settings|draft|obsolete|published|status)\.txt$' || true)" = ""
