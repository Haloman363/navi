#!/bin/bash
# Publishes the Rust version, from what GitHub built and tested for the commit that is checked out.
# Installed copies of Navi take their update from the newest tag, whatever it is called, and find nothing if its files
# are not there yet. So there is no tag until all files are: gh uploads to a draft first. The files of the newest
# ordinary release come along, for those copies to find.
set -euo pipefail
cd "$(dirname "$0")/.."
commit=$(git rev-parse HEAD)
version=$(sed -n 's/^version = "\(.*\)"/\1/p' native/Cargo.toml | head -1)
run=$(gh run list --workflow build.yml --commit "$commit" --json databaseId,conclusion --jq '[.[] | select(.conclusion == "success")][0].databaseId // empty')
[ -n "$run" ] || { echo "GitHub has not finished building and testing $commit"; exit 1; }
files=$(mktemp -d)
trap 'rm -rf "$files"' EXIT
gh run download "$run" --pattern 'rust-*' --dir "$files/rust"
stable=$(gh release list --limit 50 --json tagName --jq '[.[].tagName | select(test("^v[0-9]"))][0]')
gh release download "$stable" --dir "$files/stable"
ls "$files"/rust/*/Navi-Rust-"$version".exe "$files"/rust/*/Navi-Rust-"$version".AppImage "$files"/stable/latest.yml "$files"/stable/latest-linux.yml
kind=--latest
[[ $version == *-* ]] && kind=--prerelease # such as 0.13.0-preview.1
gh release create "rust-v$version" --target "$commit" "$kind" --title "Navi $version (Rust)" --notes-file native/RELEASE.md "$files"/rust/*/* "$files"/stable/*
