#!/usr/bin/env python3
"""Recompute the read-only convergence spike statistics (2026-12-27).

Run from the repository root:
    python3 plugins/dsh-bots/audit-evidence-2026-12-27-convergence-spike/collect-stats.py
"""

from __future__ import annotations

import collections
import subprocess


def git(*args: str) -> str:
    return subprocess.check_output(["git", *args], text=True)


def tip(ref: str) -> dict[str, str]:
    out = git("ls-tree", "-r", ref)
    return {line.split("\t", 1)[1]: line.split("\t", 1)[0].split()[2] for line in out.splitlines()}


def is_audit(path: str) -> bool:
    return (
        "/audit-evidence-" in path
        or path.startswith("plugins/dsh-bots/audit-evidence-")
        or (path.startswith("plugins/dsh-bots/audit-") and path.endswith(".md"))
        or (path.startswith("plugins/dsh-code-explainer/audit-") and path.endswith(".md"))
    )


def dir_key(path: str) -> str:
    parts = path.split("/")
    if parts[0] in ("plugins", "packages"):
        return "/".join(parts[:2])
    if parts[0] in (".agents", "docs"):
        return "/".join(parts[:2])
    return parts[0] if len(parts) > 1 else "(root)"


def section(title: str) -> None:
    print(f"\n## {title}")


def main() -> None:
    base = git("merge-base", "main", "origin/main").strip()
    section("refs")
    print("main      :", git("log", "-1", "--format=%h %ad %s", "--date=short", "main").strip())
    print("origin/main:", git("log", "-1", "--format=%h %ad %s", "--date=short", "origin/main").strip())
    print("merge-base:", git("log", "-1", "--format=%h %ad %s", "--date=short", base).strip())
    print("main..origin/main:", git("rev-list", "--left-right", "--count", "main...origin/main").strip())

    section("tip diff main vs origin/main")
    print("all:", git("diff", "--shortstat", "main", "origin/main").strip())
    status = [row.split("\t") for row in git("diff", "--name-status", "--no-renames", "main", "origin/main").splitlines()]
    non_audit = [row for row in status if not is_audit(row[-1])]
    print("all status:", dict(collections.Counter(row[0][0] for row in status)))
    print("non-audit status:", dict(collections.Counter(row[0][0] for row in non_audit)))
    print("non-audit count:", len(non_audit), "audit paths in diff:", len(status) - len(non_audit))

    groups: dict[str, collections.Counter] = collections.defaultdict(collections.Counter)
    for row in non_audit:
        groups[dir_key(row[-1])][row[0][0]] += 1
    print("\n非审计路径按目录（源 main → origin；A=origin 独有，D=main 独有，M=两边不同）:")
    print("| 目录 | A | D | M | 合计 |")
    print("|---|---:|---:|---:|---:|")
    for key, counter in sorted(groups.items(), key=lambda item: -sum(item[1].values())):
        print(f"| {key} | {counter['A']} | {counter['D']} | {counter['M']} | {sum(counter.values())} |")

    section("three-way vs merge-base (non-audit)")
    merge_base_tree = tip(base)
    main_tree = tip("main")
    origin_tree = tip("origin/main")
    three = collections.Counter()
    for path in set(merge_base_tree) | set(main_tree) | set(origin_tree):
        if is_audit(path):
            continue
        b, m, o = merge_base_tree.get(path), main_tree.get(path), origin_tree.get(path)
        main_changed, origin_changed = m != b, o != b
        if not main_changed and not origin_changed:
            continue
        if main_changed and not origin_changed:
            three["local-only-change"] += 1
        elif origin_changed and not main_changed:
            three["origin-only-change"] += 1
        elif m == o:
            three["both-identical"] += 1
        else:
            three["both-different"] += 1
    print(dict(three))

    section("merge-tree main vs origin/main")
    proc = subprocess.run(
        ["git", "merge-tree", "--write-tree", "--name-only", "--messages", "main", "origin/main"],
        capture_output=True,
        text=True,
    )
    lines = proc.stdout.splitlines()
    conflict_paths: list[str] = []
    for line in lines[2:]:
        if not line.strip():
            break
        conflict_paths.append(line)
    messages = [line for line in lines if line.startswith("CONFLICT")]
    types = collections.Counter(message.split("(")[1].split(")")[0] for message in messages)
    print("conflict paths:", len(conflict_paths), "messages:", len(messages), "types:", dict(types))
    by_dir = collections.Counter(dir_key(path) for path in conflict_paths)
    print("by dir:", dict(by_dir))

    section("plugins/dsh-bots")
    dsh_main = {p: s for p, s in main_tree.items() if p.startswith("plugins/dsh-bots/") and not is_audit(p)}
    dsh_origin = {p: s for p, s in origin_tree.items() if p.startswith("plugins/dsh-bots/") and not is_audit(p)}
    print("main non-audit files:", len(dsh_main), "origin non-audit files:", len(dsh_origin))
    print(
        "only-main:", len(set(dsh_main) - set(dsh_origin)),
        "only-origin:", len(set(dsh_origin) - set(dsh_main)),
        "identical:", sum(1 for p in set(dsh_main) & set(dsh_origin) if dsh_main[p] == dsh_origin[p]),
        "different:", sum(1 for p in set(dsh_main) & set(dsh_origin) if dsh_main[p] != dsh_origin[p]),
    )

    section("origin commits after merge-base")
    for commit in reversed(git("rev-list", "--reverse", f"{base}..origin/main").split()):
        stat = git("show", "-s", "--format=%h %ad %s", "--date=short", commit).strip()
        short = git("show", "--shortstat", "--format=", commit).strip()
        print(f"{stat} | {short}")

    section("PR #195 current head")
    pr_head = git("rev-parse", "Ding1977/dsh-0-4-0-rc1-workspace").strip() if "Ding1977/dsh-0-4-0-rc1-workspace" in git("branch", "--list") else None
    if pr_head:
        files = git("diff", "--name-only", "origin/main", pr_head).splitlines()
        audit_files = [p for p in files if is_audit(p)]
        non_audit_files = [p for p in files if not is_audit(p)]
        numstat = git("diff", "--numstat", "--no-renames", "origin/main", pr_head).splitlines()
        added = removed = 0
        for line in numstat:
            x, y, path = line.split("\t")
            if is_audit(path):
                continue
            added += int(x) if x != "-" else 0
            removed += int(y) if y != "-" else 0
        print("head:", pr_head)
        print("files total:", len(files), "audit-evidence:", len(audit_files), "non-audit:", len(non_audit_files))
        print("non-audit numstat: +", added, "-", removed)
        dsh_code = [p for p in non_audit_files if p.startswith("plugins/dsh-bots/") and not p.endswith(".md")]
        print("non-audit dsh-bots code files in PR #195:", dsh_code)


if __name__ == "__main__":
    main()
