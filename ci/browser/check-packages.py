"""Verify the release archives contain compatible manifests and required files."""
import json
import struct
from pathlib import Path
from zipfile import ZipFile

version = json.loads(Path("package.json").read_text())["version"]
icon_paths = {str(size): f"icon/icon-{size}.png" for size in (16, 32, 48, 128)}
canonical = Path("public/icon/icon-128.png").read_bytes()
assert Path("docs/icon.png").read_bytes() == canonical, "website icon differs from extension"
assert Path("assets/icon.png").read_bytes() == canonical, "repository icon differs from extension"
assert Path("src/assets/icon.png").read_bytes() == canonical, "source icon differs from extension"

def check_png(archive, path, size):
    data = archive.read(path)
    assert data == (Path("public") / path).read_bytes(), f"{path}: differs from source icon"
    assert data[:8] == b"\x89PNG\r\n\x1a\n", f"{path}: not PNG"
    assert struct.unpack(">II", data[16:24]) == (size, size), f"{path}: incorrect dimensions"
    assert data[25] in (4, 6), f"{path}: missing alpha channel"

for browser in ("chrome", "edge", "firefox"):
    path = Path(f"bb-plus-{browser}-{version}.zip")
    with ZipFile(path) as archive:
        assert archive.testzip() is None, f"{path}: corrupt archive"
        names = set(archive.namelist())
        manifest = json.loads(archive.read("manifest.json"))
        assert manifest["version"] == version
        assert manifest["name"] == "BB-Plus"
        assert manifest["short_name"] == "BB-Plus"
        assert manifest["icons"] == icon_paths
        action = manifest["browser_action" if browser == "firefox" else "action"]
        assert action["default_title"] == "BB-Plus"
        assert action["default_icon"] == icon_paths
        for size, icon in icon_paths.items():
            check_png(archive, icon, int(size))
        check_png(archive, "icon/icon-128-greyscale.png", 128)
        assert "storage" in manifest["permissions"]
        assert "alarms" in manifest["permissions"]
        assert manifest["incognito"] == "not_allowed"
        if browser == "firefox":
            assert manifest["manifest_version"] == 2
            assert manifest["browser_specific_settings"]["gecko"]["id"] == "bb-plus@nuochen.xyz"
            declared = manifest["browser_specific_settings"]["gecko"]["data_collection_permissions"]
            assert set(declared["required"]) == {"websiteContent", "authenticationInfo", "personallyIdentifyingInfo"}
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
        for page in [popup, "src/pages/consent/index.html", "src/pages/history/index.html",
                     "src/pages/queue/index.html", "src/pages/safelist/index.html",
                     "src/pages/import/index.html", "src/pages/integrations/index.html"]:
            html = archive.read(page.lstrip("/")).decode("utf-8")
            assert "<title>BB-Plus" in html, f"{page}: incorrect page branding"
        assert not any("node_modules" in Path(n).parts for n in names)
    print(f"{browser}: package structure verified")

chrome = Path(f"bb-plus-chrome-{version}.zip").read_bytes()
edge = Path(f"bb-plus-edge-{version}.zip").read_bytes()
assert chrome == edge, "Edge and Chrome must use the same MV3 package"
