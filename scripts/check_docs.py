"""Documentation link checker.

Verifies, for every Markdown file under docs/ plus the root *.md files:
  * relative links point at files or folders that exist, and
  * `#anchor` fragments match a heading in the target file (GitHub slug rules).

External (http/https/mailto) links are not fetched. Exit status is 1 when any
problem is found, so this can run in CI or a pre-push hook:

    python scripts/check_docs.py
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LINK_RE = re.compile(r"(?<!\!)\[[^\]]*\]\(((?:[^()\s]|\([^()\s]*\))+)(?:\s+\"[^\"]*\")?\)")
HEADING_RE = re.compile(r"^(#{1,6})\s+(.*?)\s*#*\s*$")


def slug(heading: str) -> str:
    text = re.sub(r"`([^`]*)`", r"\1", heading).strip().lower()
    text = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"[^\w\- ]", "", text, flags=re.UNICODE)
    return text.replace(" ", "-")


def anchors(path: Path) -> set[str]:
    seen: dict[str, int] = {}
    found: set[str] = set()
    in_code = False
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.strip().startswith("```"):
            in_code = not in_code
            continue
        if in_code:
            continue
        m = HEADING_RE.match(line)
        if not m:
            continue
        base = slug(m.group(2))
        n = seen.get(base, 0)
        seen[base] = n + 1
        found.add(base if n == 0 else f"{base}-{n}")
    return found


def main() -> int:
    files = sorted((ROOT / "docs").glob("**/*.md")) + sorted(ROOT.glob("*.md"))
    problems: list[str] = []
    cache: dict[Path, set[str]] = {}
    checked = 0
    for md in files:
        in_code = False
        for lineno, line in enumerate(md.read_text(encoding="utf-8").splitlines(), 1):
            if line.strip().startswith("```"):
                in_code = not in_code
                continue
            if in_code:
                continue
            for target in LINK_RE.findall(line):
                if re.match(r"^(https?:|mailto:|tel:|data:)", target):
                    continue
                checked += 1
                path_part, _, fragment = target.partition("#")
                dest = md if not path_part else (md.parent / path_part).resolve()
                rel = md.relative_to(ROOT)
                if not dest.exists():
                    problems.append(f"{rel}:{lineno}: missing target {target}")
                    continue
                if fragment and dest.suffix == ".md":
                    if dest not in cache:
                        cache[dest] = anchors(dest)
                    if fragment.lower() not in cache[dest]:
                        problems.append(f"{rel}:{lineno}: no heading '#{fragment}' in {dest.relative_to(ROOT)}")
    print(f"checked {checked} relative links in {len(files)} files")
    for p in problems:
        print("  PROBLEM", p)
    print("OK" if not problems else f"{len(problems)} problem(s)")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
