"""Run BB-Plus in real Edge or Firefox without an X account.

Only isolated CI profiles receive temporary extensions. No production browser
settings or credentials are used. Fail closed if the extension cannot load.
"""
import argparse
import json
import os
import shutil
import tempfile
from pathlib import Path
from zipfile import ZipFile

from selenium import webdriver
from selenium.common.exceptions import TimeoutException, WebDriverException
from selenium.webdriver.common.by import By
from selenium.webdriver.edge.service import Service as EdgeService
from selenium.webdriver.firefox.service import Service as FirefoxService
from selenium.webdriver.support import expected_conditions as EC
from selenium.webdriver.support.ui import WebDriverWait


ROOT = Path(__file__).resolve().parents[2]
BUILD = ROOT / "build"


def driver_path(env, name):
    value = os.environ.get(env)
    if value:
        p = Path(value)
        if p.is_dir():
            p = p / (name + (".exe" if os.name == "nt" else ""))
        if p.is_file():
            return str(p)
    return shutil.which(name)


def open_page(driver, url, firefox=False):
    wait = WebDriverWait(driver, 30)
    try:
        if firefox:
            # Use a new trusted browser tab, then explicitly attach WebDriver
            # to that tab. The add-on can open its own disclosure tab on
            # installation, so the selected browser is not necessarily the
            # browsing context controlled by WebDriver.
            assert url.startswith("moz-extension://")
            previous = set(driver.window_handles)
            with driver.context(driver.CONTEXT_CHROME):
                driver.execute_script("""
                    gBrowser.selectedTab = gBrowser.addTrustedTab(arguments[0]);
                """, url)

            def find_extension_tab(d):
                for handle in set(d.window_handles) - previous:
                    try:
                        d.switch_to.window(handle)
                        if d.execute_script("return location.href") == url:
                            return handle
                    except WebDriverException:
                        continue
                return False

            handle = wait.until(find_extension_tab)
            driver.switch_to.window(handle)
        else:
            driver.get(url)
        wait.until(lambda d: d.execute_script(
            "return location.href === arguments[0] && document.readyState === 'complete'", url
        ))
    except TimeoutException:
        # Preserve a useful failure instead of a context-free timeout.
        print(f"Navigation timed out: {url}", flush=True)
        for handle in driver.window_handles:
            try:
                driver.switch_to.window(handle)
                print(f"  tab {handle}: {driver.current_url}; title={driver.title!r}", flush=True)
            except WebDriverException as error:
                print(f"  tab {handle}: {error}", flush=True)
        raise


def async_call(driver, source, *args):
    result = driver.execute_async_script("""
        const args = Array.from(arguments);
        const done = args.pop();
        const api = globalThis.browser?.runtime?.getBrowserInfo ? browser : chrome;
        Promise.resolve().then(async () => {
            return await (async (api, ...args) => {
    """ + source + """
            })(api, ...args);
        }).then(value => done({ok: true, value}), error => done({ok: false, error: String(error)}));
    """, *args)
    assert result["ok"], result.get("error")
    return result.get("value")


def smoke(driver, origin, manifest, extension_id, firefox=False):
    wait = WebDriverWait(driver, 30)
    assert manifest["incognito"] == "not_allowed", "the package must disable private-window access"
    popup = manifest["browser_action" if firefox else "action"]["default_popup"]
    integrations_url = origin + "/src/pages/integrations/index.html"
    open_page(driver, integrations_url, firefox)
    assert driver.execute_script("return (globalThis.browser || chrome).runtime.id") == extension_id
    assert async_call(driver, """
        await api.storage.sync.set({ suspendedBlockCollection: true, skipVerified: false });
        return (await api.storage.sync.get('suspendedBlockCollection')).suspendedBlockCollection;
    """) is True

    # Verify the installed background worker/page and its IndexedDB messaging
    # path with a synthetic account. No X pages are open, so nothing is sent to X.
    claim = "return await api.runtime.sendMessage({action: 'claim_user_from_queue'});"
    empty = {"status": "SUCCESS", "result": {"status": "empty"}}
    assert async_call(driver, claim)["status"] == "ERROR", "claim requires startup consent"

    control_handle = driver.current_window_handle
    if not firefox:
        driver.switch_to.new_window("tab")
    open_page(driver, origin + "/src/pages/consent/index.html", firefox)
    assert wait.until(EC.visibility_of_element_located((By.ID, "refuse")))
    wait.until(EC.element_to_be_clickable((By.ID, "accept"))).click()
    driver.switch_to.window(control_handle)
    wait.until(lambda d: async_call(d, "return (await api.storage.local.get('startupConsentVersion')).startupConsentVersion;") == 1)
    open_page(driver, origin + "/" + popup, firefox)
    wait.until(EC.visibility_of_element_located((By.ID, "button-general")))
    assert async_call(driver, claim) == empty
    fixture = {
        "user_id": "999999999999999999",
        "user": {"name": "CI fixture", "screen_name": "ci_fixture"},
        "reason": 0,
    }
    response = async_call(driver, "return await api.runtime.sendMessage({action: 'add_user_to_queue', data: args[0]});", fixture)
    assert response["status"] == "SUCCESS", response
    response = async_call(driver, claim)
    assert response["status"] == "SUCCESS", response
    result = response["result"]
    assert result["status"] == "claimed" and result["user"] == fixture, response
    finished = async_call(driver, """
        return await api.runtime.sendMessage({
            action: 'finish_queued_action',
            data: {token: args[0], outcome: {kind: 'discard'}},
        });
    """, result["token"])
    assert finished == {"status": "SUCCESS", "result": True}, finished
    assert async_call(driver, claim) == empty

    if not firefox:
        driver.switch_to.new_window("tab")
    open_page(driver, origin + "/src/pages/consent/index.html", firefox)
    if not firefox:
        # Edge's headless WebDriver does not expose this extension-page dialog.
        # The Chromium Playwright smoke handles the native dialog separately.
        driver.execute_script("""
            window.confirm = () => { window.withdrawalConfirmed = true; return true; };
        """)
    wait.until(EC.element_to_be_clickable((By.ID, "withdraw"))).click()
    if firefox:
        wait.until(EC.alert_is_present()).accept()
    else:
        assert driver.execute_script("return window.withdrawalConfirmed"), "withdrawal must request confirmation"
    assert wait.until(EC.element_to_be_clickable((By.ID, "accept")))
    assert driver.find_element(By.ID, "consent-status").text == "Consent withdrawn. Local BB-Plus data cleared."
    assert async_call(driver, claim)["status"] == "ERROR", "withdrawal must pause the queue"
    driver.close()
    driver.switch_to.window(control_handle)
    open_page(driver, origin + "/" + popup, firefox)
    assert wait.until(EC.visibility_of_element_located((By.ID, "consent-required-heading"))).text == "Consent required"
    assert not driver.find_element(By.CLASS_NAME, "tabs").is_displayed()
    popup_handle = driver.current_window_handle
    previous = set(driver.window_handles)
    driver.find_element(By.LINK_TEXT, "Review disclosure").click()
    wait.until(EC.new_window_is_opened(previous))
    driver.switch_to.window((set(driver.window_handles) - previous).pop())
    wait.until(EC.url_to_be(origin + "/src/pages/consent/index.html"))
    wait.until(EC.visibility_of_element_located((By.ID, "accept")))
    driver.close()
    driver.switch_to.window(popup_handle)

    open_page(driver, integrations_url, firefox)
    wait.until(EC.visibility_of_element_located((By.ID, "integrations-warning")))
    assert not driver.find_element(By.ID, "integrations-ui").is_displayed()
    assert not driver.find_element(By.ID, "consent-accept").is_enabled()
    driver.find_element(By.ID, "consent-check").click()
    driver.find_element(By.ID, "consent-accept").click()
    wait.until(EC.visibility_of_element_located((By.ID, "integrations-ui")))
    consent = async_call(driver, "return (await api.storage.local.get('integrationConsent')).integrationConsent;")
    assert consent["version"] >= 1 and consent["acceptedAt"] > 0
    driver.refresh()
    wait.until(EC.visibility_of_element_located((By.ID, "integrations-ui")))
    driver.find_element(By.ID, "revoke-button").click()
    wait.until(EC.visibility_of_element_located((By.ID, "integrations-warning")))
    assert async_call(driver, "return (await api.storage.local.get('integrationConsent')).integrationConsent;") is None
    print("PASS: extension identity, popup, sync storage, background/IndexedDB queue round-trip, disclosure controls, integration consent persistence and revocation")


def edge():
    options = webdriver.EdgeOptions()
    options.enable_webextensions = True
    options.enable_bidi = True
    options.add_argument("--headless=new")
    options.add_argument("--no-first-run")
    options.add_argument("--no-default-browser-check")
    path = driver_path("EDGEWEBDRIVER", "msedgedriver")
    service = EdgeService(executable_path=path) if path else EdgeService()
    with webdriver.Edge(options=options, service=service) as driver:
        driver.set_script_timeout(45)
        print("Edge:", driver.capabilities.get("browserVersion"))
        extension = driver.install_web_extension(str(BUILD))
        manifest = json.loads((BUILD / "manifest.json").read_text(encoding="utf-8"))
        smoke(driver, "chrome-extension://" + extension.id, manifest, extension.id)


def firefox():
    version = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
    archive = ROOT / f"bb-plus-firefox-{version}.zip"
    with ZipFile(archive) as z:
        manifest = json.loads(z.read("manifest.json"))
    addon_id = manifest["browser_specific_settings"]["gecko"]["id"]
    options = webdriver.FirefoxOptions()
    options.add_argument("-headless")
    path = driver_path("GECKOWEBDRIVER", "geckodriver")
    service = FirefoxService(executable_path=path, service_args=["--allow-system-access"]) if path else FirefoxService(service_args=["--allow-system-access"])
    with tempfile.TemporaryDirectory() as tmp:
        # Geckodriver expects the add-on archive in XPI form; contents are unchanged.
        xpi = Path(tmp) / "bb-plus.xpi"
        shutil.copyfile(archive, xpi)
        with webdriver.Firefox(options=options, service=service) as driver:
            driver.set_script_timeout(45)
            print("Firefox:", driver.capabilities.get("browserVersion"))
            assert driver.install_addon(str(xpi), temporary=True) == addon_id
            # Use the actual UUID assigned by Firefox rather than assuming the
            # profile preference survived add-on installation.
            with driver.context(driver.CONTEXT_CHROME):
                origin = driver.execute_script("""
                    const policy = WebExtensionPolicy.getByID(arguments[0]);
                    return policy ? 'moz-extension://' + policy.mozExtensionHostname : null;
                """, addon_id)
            assert origin and origin.startswith("moz-extension://"), origin
            print("Firefox extension origin:", origin)
            smoke(driver, origin, manifest, addon_id, firefox=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("browser", choices=["edge", "firefox"])
    args = parser.parse_args()
    {"edge": edge, "firefox": firefox}[args.browser]()
