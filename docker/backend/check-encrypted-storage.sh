#!/usr/bin/env bash
# Read-only host-side preflight. Never formats, opens or modifies a disk.
set -euo pipefail
[[ $# -ge 1 ]] || { echo 'Usage: check-encrypted-storage.sh ABSOLUTE_DATA_DIRECTORY ...' >&2; exit 2; }
for executable in findmnt cryptsetup realpath; do command -v "$executable" >/dev/null || { echo "Missing host utility: $executable" >&2; exit 127; }; done
for directory in "$@"; do
    [[ "$directory" == /* && -d "$directory" && ! -L "$directory" ]] || { echo 'Expected an existing absolute data directory' >&2; exit 1; }
    canonical=$(realpath -e -- "$directory")
    [[ "$canonical" == "$directory" ]] || { echo 'Data directory must be canonical, without symlink traversal' >&2; exit 1; }
    source=$(findmnt -n -o SOURCE --target "$canonical")
    [[ "$source" == /dev/mapper/* && "$source" != *'['* ]] || { echo 'Data directory is not directly mounted on an identifiable encrypted mapper' >&2; exit 1; }
    status=$(cryptsetup status "$source")
    grep -Eq '^[[:space:]]*type:[[:space:]]*LUKS2$' <<< "$status"
    grep -Eq '^[[:space:]]*cipher:[[:space:]]*aes-xts-plain64$' <<< "$status"
    grep -Eq '^[[:space:]]*keysize:[[:space:]]*512 bits$' <<< "$status"
    printf 'Verified AES-XTS-256 LUKS2 mapping for %s\n' "$canonical"
done
