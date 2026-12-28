"""check <names>: these tools pass Hermes' own check (pm/install.py).
record <names>: store the digests of the changed folders, and forget tools whose folder is gone."""
import json
import sys
from pathlib import Path

sys.path.insert(0, "/opt/hermes")
from pm import install, paths  # noqa: E402
from pm.registry import get_package  # noqa: E402
from pm.store import Store, tree_digest  # noqa: E402

root = Path("/opt/hermes/tools")
facts = root / "facts.json"
assert paths.store_root() == root, paths.store_root()
data = json.loads(facts.read_text())
names = sys.argv[2:]
if sys.argv[1] == "record":
    for name in names:
        fact = data["packages"][name]
        fact["digest"] = tree_digest(root / fact["entry"])
    for name, fact in list(data["packages"].items()):
        if "entry" in fact and not (root / fact["entry"]).exists():
            print(name, "removed")
            del data["packages"][name]
    facts.write_text(json.dumps(data, indent=2) + "\n")
else:
    for name in names:
        fact = data["packages"][name]
        assert install._entry_verified(get_package(name), fact, Store(root), fact["target"]), name
        print(name, fact["version"], "verified")
