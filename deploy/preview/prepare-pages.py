"""Prepare a disposable upload tree, without deploying or copying site credentials."""

import argparse
import hashlib
import json
import re
import shutil
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def prepare(target: Path):
    if target.exists() or target.is_relative_to(ROOT):
        raise SystemExit("Use a new directory outside the checkout")
    site = ROOT / "site"
    if not (site / "out/index.html").is_file():
        raise SystemExit("Run npm run build in the site directory first")
    # Copy tracked source only. Never copy the production Wrangler configuration.
    files = (
        subprocess.check_output(
            [
                "git",
                "ls-files",
                "-z",
                "--",
                "site/functions",
                "site/lib",
                "site/tsconfig.json",
                "site/package.json",
                "contracts/coach",
            ],
            cwd=ROOT,
        )
        .decode()
        .split("\0")
    )
    for name in files:
        if not name:
            continue
        source = ROOT / name
        if not source.is_file() or source.is_symlink():
            raise SystemExit("Invalid source " + name)
        (target / name).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target / name)
    out = target / "site/out"
    public = {
        Path(name).relative_to("site/public")
        for name in subprocess.check_output(["git", "ls-files", "-z", "--", "site/public"], cwd=ROOT)
        .decode()
        .split("\0")
        if name
    }
    for source in (site / "out").rglob("*"):
        if not source.is_file() or source.is_symlink():
            continue
        rel = source.relative_to(site / "out")
        if rel.parts[0] in {"_r2", ".wrangler", "_worker.js", "_routes.json"}:
            continue
        if (
            (site / "public" / rel).is_file()
            and rel not in public
            and not rel.as_posix().startswith("practice-runtime/vendor/")
        ):
            continue
        if any(part.startswith((".env", ".dev.vars")) for part in rel.parts):
            continue
        (out / rel).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, out / rel)
    subprocess.run(["go", "run", "./cmd/cd-build", "bundle", "-out", str(out / "_r2")], cwd=ROOT, check=True)
    shutil.copyfile(ROOT / "deploy/preview/pages-entry.ts", target / "site/functions/api/_middleware.ts")
    # Build a closed catalog of public source files. Do not rely on a GitHub
    # API quota or on untracked files in site/public for a signed-in preview.
    catalog = {}
    files = (
        subprocess.check_output(
            ["git", "ls-files", "-z", "--", "problems", "illustrations", "studyplan"], cwd=ROOT
        )
        .decode()
        .split("\0")
    )
    for name in files:
        if not re.fullmatch(
            r"(?:problems/[0-9]{4}\.[^/]+\.md|studyplan/(?:优先级清单|热题100)\.md|illustrations/[0-9]{4}\.[^/]+\.html|problems/images/(?:[0-9]{4}/)?[^/]+\.(?:svg|png|jpe?g|webp|gif|avif))",
            name,
            re.IGNORECASE,
        ):
            continue
        source = ROOT / name
        if not source.is_file() or source.is_symlink():
            raise RuntimeError("Unexpected public resource " + name)
        digest = hashlib.sha256(source.read_bytes()).hexdigest()
        endpoint = "_preview-catalog/" + digest + ".bin"
        (out / endpoint).parent.mkdir(exist_ok=True)
        shutil.copyfile(source, out / endpoint)
        catalog[name] = "/" + endpoint
    if sum(name.startswith("problems/") and name.endswith(".md") for name in catalog) != 100:
        raise RuntimeError("Incomplete problem catalog")
    lib = target / "site/functions/_lib"
    (lib / "github.ts").rename(lib / "github-source.ts")
    (lib / "preview-catalog.json").write_text(json.dumps(catalog, ensure_ascii=False, sort_keys=True))
    shutil.copyfile(ROOT / "deploy/preview/catalog-entry.ts", lib / "github.ts")
    print(len(catalog), "public resources in offline Preview catalog")
    print("Preview upload tree ready at", target / "site")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    prepare(parser.parse_args().output.resolve())
