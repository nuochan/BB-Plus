"""Verify the release archives contain compatible manifests and required files."""
import json
from pathlib import Path
from zipfile import ZipFile

version = json.loads(Path("package.json").read_text())["version"]
for browser in ("chrome", "edge", "firefox"):
    path = Path(f"blue-blocker-{browser}-{version}.zip")
    with ZipFile(path) as archive:
        assert archive.testzip() is None, f"{path}: corrupt archive"
        names = set(archive.namelist())
        manifest = json.loads(archive.read("manifest.json"))
        assert manifest["version"] == version
        assert manifest["name"] == "BB-Plus"
        assert "storage" in manifest["permissions"]
        if browser == "firefox":
            assert manifest["manifest_version"] == 2
            assert manifest["browser_specific_settings"]["gecko"]["id"]
            scripts = manifest["background"]["scripts"]
            popup = manifest["browser_action"]["default_popup"]
        else:
            assert manifest["manifest_version"] == 3
            scripts = [manifest["background"]["service_worker"]]
            popup = manifest["action"]["default_popup"]
            for content in manifest["content_scripts"]:
                scripts.extend(content["js"])
        for member in [*scripts, popup, "src/pages/consent/index.html",
                       "src/pages/integrations/index.html"]:
            assert member.lstrip("/") in names, f"{path}: missing {member}"
        assert not any("node_modules" in Path(n).parts for n in names)
    print(f"{browser}: package structure verified")

chrome = Path(f"blue-blocker-chrome-{version}.zip").read_bytes()
edge = Path(f"blue-blocker-edge-{version}.zip").read_bytes()
assert chrome == edge, "Edge and Chrome must use the same MV3 package"
