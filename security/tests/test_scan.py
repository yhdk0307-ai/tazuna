"""security の試し: 規則が読め、何も無いフォルダは HIGH 無しで終わる。標準ライブラリだけ。"""
import json, subprocess, sys, tempfile
from pathlib import Path

SCAN = Path(__file__).resolve().parent.parent / "scan.py"


def run(*args):
    return subprocess.run([sys.executable, "-I", str(SCAN), *args], capture_output=True, text=True, encoding="utf-8", errors="replace", cwd=tempfile.gettempdir())


def main():
    r = run("--list-rules")
    assert r.returncode == 0, r.stderr
    n = sum(1 for line in r.stdout.splitlines() if line.strip())
    assert n >= 100, f"規則が少ない: {n}"
    with tempfile.TemporaryDirectory() as d:
        Path(d, "README.md").write_text("# 見本\n\nふつうの説明です。\n", encoding="utf-8")
        r = run("--format", "json", "--", d)
        assert r.returncode == 0, r.stderr
        out = json.loads(r.stdout)
        assert out["totals"]["HIGH"] == 0, out["totals"]
        assert out["incomplete"] is False
    print("ok security")


if __name__ == "__main__":
    main()
