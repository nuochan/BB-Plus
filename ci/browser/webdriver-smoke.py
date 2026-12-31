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


def reset_cooldown(driver):
    return async_call(driver, """
        return await Promise.all(["blue-blocker-db", "blue-blocker-db:fixture"].map(name => new Promise((resolve, reject) => {
            const open = indexedDB.open(name);
            open.onerror = () => reject(open.error);
            open.onsuccess = () => {
                const db = open.result;
                const tx = db.transaction('block_queue', 'readwrite');
                const store = tx.objectStore('block_queue');
                const req = store.get(['bb-plus', 'delivery']);
                req.onsuccess = () => {
                    const control = req.result || { user_id: ['bb-plus', 'delivery'] };
                    control.notBefore = 0;
                    store.put(control);
                };
                tx.oncomplete = () => { db.close(); resolve(true); };
                tx.onabort = () => { db.close(); reject(tx.error); };
            };
        })));
    """)


def db_counts(driver):
    return async_call(driver, """
        if (typeof indexedDB.databases === 'function') {
            const databases = await indexedDB.databases();
            if (!databases.some(entry => entry.name === 'blue-blocker-db:fixture')) return [0, 0];
        }
        return await new Promise((resolve, reject) => {
            const open = indexedDB.open('blue-blocker-db:fixture');
            open.onerror = () => reject(open.error);
            open.onsuccess = () => {
                const db = open.result;
                try {
                    if (!db.objectStoreNames.contains('block_queue') || !db.objectStoreNames.contains('blocked_users')) {
                        db.close();
                        resolve([0, 0]);
                        return;
                    }
                    const tx = db.transaction(['block_queue', 'blocked_users'], 'readonly');
                    const queue = tx.objectStore('block_queue').index('queue').count();
                    const history = tx.objectStore('blocked_users').count();
                    tx.oncomplete = () => { db.close(); resolve([queue.result, history.result]); };
                    tx.onabort = () => { db.close(); reject(tx.error); };
                } catch (error) {
                    db.close();
                    reject(error);
                }
            };
        });
    """)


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
    # path with synthetic accounts. No X pages are open, so nothing is sent to X.
    claim = "return await api.runtime.sendMessage({binding:{actor:'11',key:'fixture',session:'accepted'}, action: 'claim_user_from_queue'});"
    empty = {"status": "SUCCESS", "result": {"status": "empty"}}
    assert async_call(driver, claim)["status"] == "ERROR", "claim requires startup consent"

    # Seed legacy BlockQueue (one numeric ID + one malformed row) before consent and
    # open the Queue page so a fresh ConnectDb() runs MigrateLegacyQueue() into IndexedDB.
    async_call(driver, """
        await api.storage.local.set({
            BlockQueue: [
                { user_id: 900001, user: { name: 'Legacy numeric', screen_name: 'legacy_numeric' }, reason: 1 },
                { user_id: null, user: { name: 'Malformed legacy', screen_name: 'malformed_legacy' }, reason: 1 },
            ],
        });
    """)

    control_handle = driver.current_window_handle
    if not firefox:
        driver.switch_to.new_window("tab")
    open_page(driver, origin + "/" + popup, firefox)
    assert wait.until(EC.visibility_of_element_located((By.ID, "consent-required-heading"))).text == "Consent required"
    assert not driver.find_element(By.CLASS_NAME, "tabs").is_displayed()
    assert not driver.find_element(By.CLASS_NAME, "blocked-users-count").is_displayed()
    driver.close()
    driver.switch_to.window(control_handle)

    if not firefox:
        driver.switch_to.new_window("tab")
    open_page(driver, origin + "/src/pages/queue/index.html", firefox)
    wait.until(lambda d: async_call(d, """
        const q = (await api.storage.local.get('BlockQueue')).BlockQueue;
        return Array.isArray(q) && q.length === 1 && q[0].user_id === null;
    """))
    driver.switch_to.window(control_handle)

    if not firefox:
        driver.switch_to.new_window("tab")
    open_page(driver, origin + "/src/pages/consent/index.html", firefox)
    assert wait.until(EC.visibility_of_element_located((By.ID, "refuse")))
    wait.until(EC.element_to_be_clickable((By.ID, "accept"))).click()
    driver.switch_to.window(control_handle)
    wait.until(lambda d: async_call(d, "return (await api.storage.local.get('startupConsentVersion')).startupConsentVersion;") == 1)

    if not firefox:
        driver.switch_to.new_window("tab")
    open_page(driver, origin + "/" + popup, firefox)
    wait.until(EC.visibility_of_element_located((By.ID, "button-general")))
    assert len(driver.find_elements(By.CSS_SELECTOR, "a.header-pill")) == 2
    assert all(el.is_displayed() for el in driver.find_elements(By.CSS_SELECTOR, "a.header-pill"))
    driver.close()
    driver.switch_to.window(control_handle)

    assert async_call(driver, claim)["status"] == "ERROR", "ownerless claims require approval"
    approve_fixture = "await api.storage.local.set({accountStores: {'11': 'fixture'}, activeAccount: {actor:'11',key:'fixture',session:'accepted'}});"
    async_call(driver, approve_fixture)
    assert async_call(driver, claim) == empty, "legacy rows must stay separate"
    remaining_legacy = async_call(driver, "return (await api.storage.local.get('BlockQueue')).BlockQueue;")
    assert isinstance(remaining_legacy, list) and len(remaining_legacy) == 1 and remaining_legacy[0]["user_id"] is None, remaining_legacy
    async_call(driver, "await api.storage.local.set({ BlockQueue: null });")
    assert async_call(driver, claim) == empty

    # Protection check: manual and MXGA safelists persist, MXGA removes queued rows,
    # and queue import excludes both safelists.
    manual_user = {"user_id": "900003", "user": {"name": "Manual safe", "screen_name": "manual_safe"}, "reason": 1}
    mxga_user = {"user_id": "900002", "user": {"name": "MXGA safe", "screen_name": "mxga_safe"}, "reason": 1}
    safelist_check = async_call(driver, """
        const added = await api.runtime.sendMessage({binding:{actor:'11',key:'fixture',session:'accepted'},  action: 'add_user_to_queue', data: args[0] });
        if (added.status !== 'SUCCESS') throw new Error('Could not enqueue MXGA safelist fixture');
        const manual = await api.runtime.sendMessage({binding:{actor:'11',key:'fixture',session:'accepted'},
            action: 'change_safelist',
            data: { kind: 'manual-add', entries: [['900003', 'manual_safe']] },
        });
        const mxga = await api.runtime.sendMessage({binding:{actor:'11',key:'fixture',session:'accepted'},
            action: 'change_safelist',
            data: { kind: 'mxga-add', ids: ['900002'] },
        });
        const unblocked = (await api.storage.sync.get('unblocked')).unblocked;
        return { manual, mxga, unblocked };
    """, mxga_user)
    assert safelist_check["manual"]["status"] == "SUCCESS", safelist_check
    assert safelist_check["unblocked"].get("900003") == "manual_safe", safelist_check
    assert safelist_check["mxga"]["status"] == "SUCCESS" and safelist_check["mxga"]["result"]["queueUpdate"] == "complete", safelist_check
    assert async_call(driver, claim) == empty, "MXGA safelisted row must be removed from the queue"

    if not firefox:
        driver.switch_to.new_window("tab")
    open_page(driver, origin + "/src/pages/queue/index.html", firefox)
    import_check = async_call(driver, """
        return await api.runtime.sendMessage({binding:{actor:'11',key:'fixture',session:'accepted'},  action: 'import_queue', data: { users: args[0] } });
    """, [manual_user, mxga_user])
    assert import_check["status"] == "SUCCESS", import_check
    assert import_check["result"]["added"] == 0 and import_check["result"]["safelisted"] == 2, import_check
    driver.switch_to.window(control_handle)

    # Concurrent delivery (single reservation) + ambiguous hold -> Queue UI review & retry.
    held_fixture = {
        "user_id": "900004",
        "user": {"name": "Held fixture", "screen_name": "held_fixture"},
        "reason": 1,
    }
    response = async_call(driver, "return await api.runtime.sendMessage({binding:{actor:'11',key:'fixture',session:'accepted'}, action: 'add_user_to_queue', data: args[0]});", held_fixture)
    assert response["status"] == "SUCCESS", response
    competing = async_call(driver, """
        return await Promise.all([
            api.runtime.sendMessage({binding:{actor:'11',key:'fixture',session:'accepted'},  action: 'claim_user_from_queue' }),
            api.runtime.sendMessage({binding:{actor:'11',key:'fixture',session:'accepted'},  action: 'claim_user_from_queue' }),
        ]);
    """)
    assert sorted(item["result"]["status"] for item in competing) == ["claimed", "waiting"], competing
    claimed_row = next(item["result"] for item in competing if item["result"]["status"] == "claimed")
    assert claimed_row["user"] == held_fixture, claimed_row
    began = async_call(driver, "return await api.runtime.sendMessage({binding:{actor:'11',key:'fixture',session:'accepted'}, action: 'begin_queued_action', data: {token: args[0]}});", claimed_row["token"])
    assert began["status"] == "SUCCESS" and isinstance(began["result"], (int, float)), began
    held_done = async_call(driver, """
        return await api.runtime.sendMessage({binding:{actor:'11',key:'fixture',session:'accepted'},
            action: 'finish_queued_action',
            data: { token: args[0], outcome: { kind: 'hold' } },
        });
    """, claimed_row["token"])
    assert held_done == {"status": "SUCCESS", "result": True}, held_done
    reset_cooldown(driver)
    assert async_call(driver, claim) == empty, "held actions must not be auto-dispatched"

    if not firefox:
        driver.switch_to.new_window("tab")
    open_page(driver, origin + "/src/pages/queue/index.html", firefox)
    wait.until(lambda d: "Outcome unknown." in d.find_element(By.ID, "block-queue").text)
    if not firefox:
        driver.execute_script("window.confirm = () => { window.retryConfirmed = true; return true; };")
    retry_btn = wait.until(EC.element_to_be_clickable((By.CSS_SELECTOR, "button.queue-retry")))
    retry_btn.click()
    if firefox:
        wait.until(EC.alert_is_present()).accept()
    else:
        assert driver.execute_script("return window.retryConfirmed"), "retrying a held row must request confirmation"
    wait.until(lambda d: "Outcome unknown." not in d.find_element(By.ID, "block-queue").text)
    driver.switch_to.window(control_handle)
    reclaimed = async_call(driver, claim)
    assert reclaimed["status"] == "SUCCESS" and reclaimed["result"]["status"] == "claimed" and reclaimed["result"]["user"]["user_id"] == "900004", reclaimed
    discarded = async_call(driver, """
        return await api.runtime.sendMessage({binding:{actor:'11',key:'fixture',session:'accepted'},
            action: 'finish_queued_action',
            data: { token: args[0], outcome: { kind: 'discard' } },
        });
    """, reclaimed["result"]["token"])
    assert discarded == {"status": "SUCCESS", "result": True}, discarded

    # Atomic confirmed mute & block delivery, History display, wrong-action Undo rejection, and matching Undo.
    for user_id, handle, action in [("900011", "mute_wd", "mute"), ("900012", "block_wd", "block")]:
        reset_cooldown(driver)
        delivery = async_call(driver, """
            const [userId, handle, action] = args;
            const user = { user_id: userId, user: { name: action + ' wd', screen_name: handle }, reason: 1 };
            const send = (a, d) => api.runtime.sendMessage({binding:{actor:'11',key:'fixture',session:'accepted'},  action: a, data: d });
            await send('add_user_to_queue', user);
            const c = await send('claim_user_from_queue');
            if (c.result?.user?.user_id !== userId) throw new Error('Could not claim ' + userId);
            const b = await send('begin_queued_action', { token: c.result.token });
            if (!Number.isFinite(b.result)) throw new Error('Could not begin ' + userId);
            const payload = { token: c.result.token, userId, outcome: { kind: 'record', state: 0, action } };
            return [await send('finish_queued_action', payload), await send('finish_queued_action', payload)];
        """, user_id, handle, action)
        assert delivery == [{"status": "SUCCESS", "result": True}, {"status": "SUCCESS", "result": False}], delivery

    if not firefox:
        driver.switch_to.new_window("tab")
    open_page(driver, origin + "/src/pages/history/index.html", firefox)
    wait.until(lambda d: "current state: muted" in d.find_element(By.ID, "block-history").text
               and "current state: blocked" in d.find_element(By.ID, "block-history").text)
    wrong_undo = async_call(driver, "return await api.runtime.sendMessage({binding:{actor:'11',key:'fixture',session:'accepted'}, action: 'remove_user_from_history', data: {user_id: '900011', action: 'block'}});")
    assert wrong_undo["status"] == "SUCCESS", wrong_undo
    driver.refresh()
    wait.until(lambda d: "current state: muted" in d.find_element(By.ID, "block-history").text)
    undo_results = async_call(driver, """
        return await Promise.all([
            api.runtime.sendMessage({binding:{actor:'11',key:'fixture',session:'accepted'},  action: 'remove_user_from_history', data: { user_id: '900011', action: 'mute' } }),
            api.runtime.sendMessage({binding:{actor:'11',key:'fixture',session:'accepted'},  action: 'remove_user_from_history', data: { user_id: '900012', action: 'block' } }),
        ]);
    """)
    assert all(r["status"] == "SUCCESS" for r in undo_results), undo_results
    driver.refresh()
    wait.until(lambda d: "current state: unmuted" in d.find_element(By.ID, "block-history").text
               and "current state: unblocked" in d.find_element(By.ID, "block-history").text)
    driver.switch_to.window(control_handle)

    # Shared 429 cooldown + consent withdrawal Cancel vs Confirm + local reset +
    # synced safelist and anonymous cooldown survival across reconsent.
    reset_cooldown(driver)
    cooldown_info = async_call(driver, """
        const user = { user_id: '900013', user: { name: 'Cooldown wd', screen_name: 'cooldown_wd' }, reason: 1 };
        const send = (a, d) => api.runtime.sendMessage({binding:{actor:'11',key:'fixture',session:'accepted'},  action: a, data: d });
        await send('add_user_to_queue', user);
        const c = await send('claim_user_from_queue');
        if (c.result?.user?.user_id !== '900013') throw new Error('Could not claim cooldown fixture');
        const b = await send('begin_queued_action', { token: c.result.token });
        if (!Number.isFinite(b.result)) throw new Error('Could not begin cooldown fixture');
        const retryAt = Date.now() + 120_000;
        const done = await send('finish_queued_action', {
            token: c.result.token,
            userId: '900013',
            outcome: { kind: 'release', retryAt },
        });
        const waiting = await send('claim_user_from_queue');
        await api.storage.local.set({ BlockCounter: 2 });
        return { retryAt, done, waiting };
    """)
    assert cooldown_info["done"] == {"status": "SUCCESS", "result": True}, cooldown_info
    assert cooldown_info["waiting"]["status"] == "SUCCESS" and cooldown_info["waiting"]["result"]["status"] == "waiting", cooldown_info
    assert cooldown_info["waiting"]["result"]["retryAt"] >= cooldown_info["retryAt"], cooldown_info

    if not firefox:
        driver.switch_to.new_window("tab")
    open_page(driver, origin + "/src/pages/consent/index.html", firefox)
    if not firefox:
        # Edge's headless WebDriver does not expose this extension-page dialog.
        # The Chromium Playwright smoke handles the native dialog separately.
        driver.execute_script("""
            window.confirm = () => { window.withdrawalCancelled = true; return false; };
        """)
    wait.until(EC.element_to_be_clickable((By.ID, "withdraw"))).click()
    if firefox:
        wait.until(EC.alert_is_present()).dismiss()
    else:
        assert driver.execute_script("return window.withdrawalCancelled"), "dismissing withdrawal must cancel reset"
    assert async_call(driver, "return (await api.storage.local.get(['startupConsentVersion', 'BlockCounter']));") == {
        "startupConsentVersion": 1,
        "BlockCounter": 2,
    }, "cancelling withdrawal must preserve consent and local state"
    assert db_counts(driver) == [1, 2], "cancelling withdrawal must preserve Queue and History"

    if not firefox:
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
    assert async_call(driver, "return await api.storage.local.get(['BlockCounter', 'mxgaWhitelist']);") == {}, "withdrawal must clear local data"
    assert db_counts(driver) == [0, 0], "withdrawal must clear IndexedDB Queue and History"
    assert async_call(driver, "return (await api.storage.sync.get('unblocked')).unblocked;").get("900003") == "manual_safe", "withdrawal must retain synced manual safelist"

    # After withdrawal, opening the popup must mask settings and link back to the disclosure page.
    driver.close()
    driver.switch_to.window(control_handle)
    if not firefox:
        driver.switch_to.new_window("tab")
    open_page(driver, origin + "/" + popup, firefox)
    assert wait.until(EC.visibility_of_element_located((By.ID, "consent-required-heading"))).text == "Consent required"
    assert not driver.find_element(By.CLASS_NAME, "tabs").is_displayed()
    assert not driver.find_element(By.CLASS_NAME, "blocked-users-count").is_displayed()
    popup_handle = driver.current_window_handle
    previous = set(driver.window_handles)
    driver.find_element(By.LINK_TEXT, "Review disclosure").click()
    wait.until(EC.new_window_is_opened(previous))
    driver.switch_to.window((set(driver.window_handles) - previous).pop())
    wait.until(EC.url_to_be(origin + "/src/pages/consent/index.html"))
    wait.until(EC.visibility_of_element_located((By.ID, "accept")))

    # Reconsent must resume Queue operations while preserving the active anonymous 429 cooldown.
    wait.until(EC.element_to_be_clickable((By.ID, "accept"))).click()
    driver.switch_to.window(popup_handle)
    wait.until(EC.visibility_of_element_located((By.ID, "button-general")))
    driver.close()
    driver.switch_to.window(control_handle)
    wait.until(lambda d: async_call(d, "return (await api.storage.local.get('startupConsentVersion')).startupConsentVersion;") == 1)
    async_call(driver, approve_fixture)
    reconsent_check = async_call(driver, """
        const user = { user_id: '900014', user: { name: 'Reconsent wd', screen_name: 'reconsent_wd' }, reason: 1 };
        await api.runtime.sendMessage({binding:{actor:'11',key:'fixture',session:'accepted'},  action: 'add_user_to_queue', data: user });
        return await api.runtime.sendMessage({binding:{actor:'11',key:'fixture',session:'accepted'},  action: 'claim_user_from_queue' });
    """)
    assert reconsent_check["status"] == "SUCCESS" and reconsent_check["result"]["status"] == "waiting", reconsent_check
    assert reconsent_check["result"]["retryAt"] >= cooldown_info["retryAt"], "active 429 cooldown must survive withdrawal and reconsent"
    reset_cooldown(driver)
    resumed = async_call(driver, claim)
    assert resumed["status"] == "SUCCESS" and resumed["result"]["status"] == "claimed" and resumed["result"]["user"]["user_id"] == "900014", resumed
    assert async_call(driver, """
        return await api.runtime.sendMessage({binding:{actor:'11',key:'fixture',session:'accepted'},
            action: 'finish_queued_action',
            data: { token: args[0], outcome: { kind: 'discard' } },
        });
    """, resumed["result"]["token"]) == {"status": "SUCCESS", "result": True}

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
    print("PASS: extension identity, popup, sync storage, legacy migration, safelist protection, concurrent claim, held review/retry, History/Undo, shared 429 cooldown, consent withdrawal/reconsent, and integration consent")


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
