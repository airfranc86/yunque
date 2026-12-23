"""What Chrome asks for to install the page as an app."""

import json
import re

from PIL import Image

from yunque.run import SITE


def test_the_page_can_be_installed_and_its_icons_are_what_they_say():
    page = (SITE / "index.html").read_text("utf-8")
    assert '<link rel="manifest" href="manifest.webmanifest" />' in page
    policy = re.search(r'Content-Security-Policy" content="([^"]+)"', page).group(1)
    assert "manifest-src 'self'" in policy  # without it the browser refuses to read the manifest

    manifest = json.loads((SITE / "manifest.webmanifest").read_text("utf-8"))
    assert manifest["name"] and manifest["short_name"] and manifest["start_url"] == "./"
    assert manifest["display"] == "standalone"
    sizes = {(icon["sizes"], icon["purpose"]) for icon in manifest["icons"]}
    assert {("192x192", "any"), ("512x512", "any"), ("512x512", "maskable")} <= sizes
    for icon in manifest["icons"]:
        with Image.open(SITE / icon["src"]) as picture:
            assert "x".join(map(str, picture.size)) == icon["sizes"]
            assert picture.get_format_mimetype() == icon["type"]
