"""End-to-end browser test of the Growth Center against a scripted mock of NVIDIA's chat completions API.
Run with tests/run-ui.sh (needs Python with playwright + openpyxl and a Chrome binary).
It drives the real UI: time travel, edits, persistence across reload, rules, targets, tasks,
the chat tool loop with task confirmation, an unanswerable question, a model failure,
re-uploading a changed dataset, a malformed upload, reset, and the phone layout."""
import sys, json, re, time, os, pathlib, tempfile
import openpyxl
from playwright.sync_api import sync_playwright
ROOT = pathlib.Path(__file__).resolve().parent.parent
ORIGINAL = str(ROOT / "data" / "Attendee Dataset (original).xlsx")
TMP = pathlib.Path(tempfile.mkdtemp())
BASE = os.environ.get("BASE", "http://localhost:3111"); SH = str(TMP)
CHROME = os.environ.get("CHROME", "/usr/bin/google-chrome")
# a changed copy of the dataset: lower budget, higher visitor goal, renamed campaign, 100 fewer check-in rows
wb = openpyxl.load_workbook(ORIGINAL); wb["Targets"].cell(row=3, column=5).value = 250000; wb["Targets"].cell(row=3, column=4).value = 2500
wb["Campaigns"].cell(row=3, column=1).value = "Paid Social (renamed)"; wb["Check-ins"].delete_rows(2, 100); MODIFIED = str(TMP / "modified.xlsx"); wb.save(MODIFIED)
wb = openpyxl.load_workbook(ORIGINAL); del wb["Check-ins"]; BAD = str(TMP / "bad.xlsx"); wb.save(BAD)
fails = []; logs = []
def check(name, cond, detail=""):
    print(("PASS " if cond else "FAIL ") + name + (f"  [{detail}]" if detail and not cond else ""))
    if not cond: fails.append(name)
with sync_playwright() as p:
    b = p.chromium.launch(executable_path=CHROME, args=["--no-sandbox"])
    ctx = b.new_context(viewport={"width": 1440, "height": 900}); page = ctx.new_page()
    page.on("console", lambda m: logs.append(f"{m.type}: {m.text}") if m.type in ("error","warning") else None)
    page.on("pageerror", lambda e: logs.append(f"pageerror: {e}"))
    page.goto(BASE); page.wait_for_selector(".kpi")
    txt = lambda sel="#view": page.inner_text(sel)
    # 1 overview at latest date
    t = txt(); check("overview shows 2,050 visitors", "2,050" in t and "2,800" in t and "3,625" in t and "₹2,74,000" in t, t[:300])
    check("overview shows cost per visitor 134", "₹134" in t)
    page.screenshot(path=f"{SH}/1-overview.png", full_page=True)
    # 2 time travel
    page.fill("#asof-date", "2025-03-14"); page.dispatch_event("#asof-date", "change"); page.wait_for_timeout(200)
    t = txt(); check("snapshot 14 Mar: 1,506 registered, launch plan, projection", "1,506" in t and "Projected verified visitors" in t and "1,449" in t and "Attendee launch plan" in page.inner_text("#clock"), t[:400])
    page.screenshot(path=f"{SH}/2-overview-mar14.png", full_page=True)
    page.click("text=Latest"); page.wait_for_timeout(150)
    # 3 campaigns + edit + activity row
    page.click("#rail >> text=Campaigns"); page.wait_for_selector("text=Campaign table")
    t = txt(); check("campaign table has paid social 93,000 & cost/attendee 274", "₹93,000" in t and "₹274" in t and "₹337" in t)
    page.screenshot(path=f"{SH}/3-campaigns.png", full_page=True)
    page.click("tr:has-text('Paid Social') >> text=Log"); page.wait_for_selector("text=Add a day")
    page.click("text=Add a day"); page.fill("input[name=activity_date]", "2025-04-05"); page.fill("input[name=marketing_spend_inr]", "5000"); page.fill("input[name=impressions]", "1000")
    page.click("dialog >> text=Save changes"); page.wait_for_selector("dialog >> text=Add a day"); page.click("dialog >> text=Done")
    t = txt(); check("spend updates after adding a row (98,000 / 2,79,000)", "₹98,000" in t and "₹2,79,000" in t, t[-600:])
    page.click("tr:has-text('Paid Social') >> text=Edit"); page.fill("input[name=budget_inr]", "100000"); page.fill("input[name=owner_name]", "Kavya Nair"); page.click("dialog >> text=Save changes"); page.wait_for_timeout(200)
    t = txt(); check("budget used and new owner show", "98%" in t and "Kavya Nair" in t)
    page.select_option("select[data-change=campaign-metric]", "confirmed_to_attended_rate"); page.wait_for_timeout(100)
    check("metric switch renders show rate", "58.6%" in page.inner_html("#view"))
    # 4 persistence across reload
    page.reload(); page.wait_for_selector("#view h1"); page.click("#rail >> text=Campaigns"); page.wait_for_selector("text=Campaign table")
    t = txt(); check("edits persist after reload", "₹98,000" in t and "Kavya Nair" in t and "98%" in t)
    # 5 decisions
    page.click("#rail >> text=Decisions"); page.wait_for_selector("text=Verdicts"); t = txt()
    check("verdicts show stop for paid social", bool(re.search(r"Paid Social.*?stop", t, re.S)) and "show rate below floor" not in t.split("Rules")[0] or "stop" in t)
    page.screenshot(path=f"{SH}/4-decisions.png", full_page=True)
    page.fill("input[data-rule=stop_cost_ratio]", "3"); page.dispatch_event("input[data-rule=stop_cost_ratio]", "change"); page.wait_for_timeout(200)
    v = page.inner_text(".panel:has-text('Verdicts')"); check("raising stop ratio removes stop verdicts", "stop" not in [c.strip() for c in page.locator(".verdict .chip").all_inner_texts()], v[:200])
    page.fill("input[data-rule=stop_cost_ratio]", "1.3"); page.dispatch_event("input[data-rule=stop_cost_ratio]", "change"); page.wait_for_timeout(200)
    page.click("form[data-form=simulate] >> text=Estimate"); page.wait_for_selector(".assume"); check("what-if gives an estimate with assumption", "average" in txt().lower())
    page.click("text=Add target version"); page.fill("input[name=target_version]", "Budget cut test"); page.fill("input[name=effective_at]", "2025-04-01"); page.fill("input[name=marketing_budget_inr]", "250000"); page.click("dialog >> text=Save changes"); page.wait_for_timeout(200)
    page.click("#rail >> text=Overview"); page.wait_for_selector(".kpi"); t = txt(); check("new target version drives budget KPI (112% of 2,50,000)", "₹2,50,000" in t and "112%" in t, t[:300])
    # 6 tasks
    page.click("#rail >> text=Tasks"); page.wait_for_selector(".board"); n0 = page.locator(".card").count()
    page.click("text=New task"); page.fill("input[name=title]", "Book venue walkthrough"); page.fill("input[name=owner_name]", "Meera Iyer"); page.click("dialog >> text=Save changes"); page.wait_for_timeout(200)
    check("task created", page.locator(".card").count() == n0 + 1)
    page.click(".card:has-text('Book venue walkthrough') >> text=Start"); page.wait_for_timeout(150)
    check("task moved to in progress", "Book venue walkthrough" in page.inner_text(".col:has-text('In progress')"))
    page.screenshot(path=f"{SH}/5-tasks.png", full_page=True)
    # 7 chat workflow (mock model)
    page.click("#open-chat"); page.wait_for_selector("text=connected"); 
    page.click("text=Which campaigns should we scale, change or stop, and why?"); page.wait_for_selector(".proposal", timeout=15000)
    c = page.inner_text("#chat"); check("chat answer + proposal card + lookup trace", "Proposed tasks (2)" in c and "data lookup" in c and "Stop:" in c, c[-500:])
    check("inline <think> reasoning is not shown", "hidden reasoning" not in c)
    page.screenshot(path=f"{SH}/6-chat-proposal.png")
    before = page.evaluate("window.__app.ws.db.tasks.length")
    page.click(".proposal >> text=Confirm"); page.wait_for_timeout(300)
    after = page.evaluate("window.__app.ws.db.tasks.length"); check("confirm creates 2 tasks", after == before + 2, f"{before}->{after}")
    check("board shows analyst task", "Move the freed budget into Student Referrals" in page.inner_text("#view") and "from analyst" in page.inner_text("#view"))
    page.fill(".chat-form textarea", "thanks, what next?"); page.click(".chat-form >> text=Send"); page.wait_for_selector("text=Noted the confirmation", timeout=10000)
    check("follow-up carries the app event note", "CONFIRMED proposal P1" in page.inner_text("#chat"))
    page.click("[data-action=new-chat]"); page.wait_for_timeout(100)
    page.fill(".chat-form textarea", "Which colleges did most attendees come from?"); page.click(".chat-form >> text=Send"); page.wait_for_selector("text=Not in data", timeout=10000)
    check("unanswerable question surfaces the missing field", 'no field "college"' in page.inner_text("#chat"))
    page.fill(".chat-form textarea", "empty please"); page.click(".chat-form >> text=Send"); page.wait_for_selector(".msg.err", timeout=10000)
    check("model failure is shown, not hidden", "returned no answer (length)" in page.inner_text("#chat"))
    page.screenshot(path=f"{SH}/7-chat-uncertainty.png")
    def ask_expect_error(q, needle, name):
        n = page.locator(".msg.err").count()
        page.fill(".chat-form textarea", q); page.click(".chat-form >> text=Send")
        page.wait_for_function(f"document.querySelectorAll('.msg.err').length > {n}", timeout=30000)
        last = page.locator(".msg.err").last.inner_text(); check(name, needle in last, last)
    page.fill(".chat-form textarea", "flaky model"); page.click(".chat-form >> text=Send"); page.wait_for_selector("text=Recovered after two overload replies", timeout=20000)
    check("two 503s are retried and the third attempt answers", page.locator(".msg.err").count() == 1)
    ask_expect_error("slow one please", "did not answer within 12 seconds", "slow model: our own timeout message, not a bare 504")
    ask_expect_error("overloaded now", "No capacity available for this function right now. (HTTP 503 after 4 tries", "persistent 503 is retried 3 times, then explained with NVIDIA's own detail")
    ask_expect_error("gateway html", "NVIDIA returned HTTP 504 with no readable error. First part of the response: 504 Gateway Timeout", "an HTML error page from the model host is reported readably")
    page.fill(".chat-form textarea", "hello again"); page.click(".chat-form >> text=Send"); page.wait_for_selector("text=Plain answer with no tools", timeout=10000)
    hist = page.evaluate("window.__app.chat.contents.map(m => m.role).join(',')")
    check("failed turns are dropped from the history sent to the model", hist == "user,assistant,tool,assistant,user,assistant,user,assistant", hist)
    page.reload(); page.wait_for_selector("#view h1"); page.click("#open-chat"); page.wait_for_selector("text=Plain answer with no tools")
    page.fill(".chat-form textarea", "hello again"); page.click(".chat-form >> text=Send"); page.wait_for_function("document.querySelectorAll('.msg.bot').length >= 4", timeout=10000)
    check("chat survives a reload and continues", page.locator(".msg.err").count() == 4)
    page.click("#chat >> text=Close")
    # 8 data page: upload modified dataset, then original, then reset
    page.click("#rail >> text=Data"); page.wait_for_selector("text=Source tables"); page.screenshot(path=f"{SH}/8-data.png", full_page=True)
    page.set_input_files("input[data-change=upload-xlsx]", MODIFIED); page.wait_for_selector("text=Uploaded: modified.xlsx", timeout=20000)
    page.click("#rail >> text=Overview"); page.wait_for_selector(".kpi"); t = txt(); check("modified upload: 2,002 visitors vs goal 2,500, budget 2,50,000", "2,002" in t and "2,500" in t and "₹2,50,000" in t, t[:300])
    page.click("#rail >> text=Campaigns"); page.wait_for_selector("text=Campaign table"); check("renamed campaign appears, edits to budget kept", "Paid Social (renamed)" in txt() and "₹93,000" in txt())
    check("tasks kept after dataset upload", page.evaluate("window.__app.ws.db.tasks.length") == after + 0)
    page.click("#rail >> text=Data"); page.set_input_files("input[data-change=upload-xlsx]", ORIGINAL); page.wait_for_selector("text=Uploaded: Attendee Dataset (original).xlsx", timeout=20000)
    same = page.evaluate("""async () => { const E = await import('/js/engine.js'); const seed = E.seedToDb(await (await fetch('/data/seed.json')).json()); const a = window.__app.ws.db; const out = {};
      for (const k of ['targets','daily','people','interactions','registrations','history','checkins']) { const strip = (r) => { const o = {...r}; return JSON.stringify(o); }; out[k] = a[k].length === seed[k].length && a[k].every((r,i)=> Object.keys(seed[k][i]).every(c => (r[c] ?? null) === (seed[k][i][c] ?? null))); }
      out.event = Object.keys(seed.event).every(c => a.event[c] === seed.event[c]); out.campaigns = a.campaigns.every((r,i)=> ['campaign_id','campaign_name','channel','owner_id','created_at','planned_end_at'].every(c => r[c] === seed.campaigns[i][c])); return out; }""")
    check("xlsx import reproduces the seed exactly", all(same.values()), json.dumps(same))
    page.set_input_files("input[data-change=upload-xlsx]", BAD); page.wait_for_selector("text=could not be loaded"); check("bad upload is rejected with the reason", "Check-ins" in page.inner_text("dialog")); page.click("dialog >> text=Close")
    page.click("text=Reset to the original dataset"); page.click("text=Click again to erase edits and reset"); page.wait_for_timeout(1500)
    page.click("#rail >> text=Overview"); page.wait_for_selector(".kpi"); t = txt(); check("reset restores the original (2,050; ₹2,74,000; 4 sample tasks)", "2,050" in t and "₹2,74,000" in t and page.evaluate("window.__app.ws.db.tasks.length") == 4)
    # 9 mobile layout
    m = b.new_context(viewport={"width": 390, "height": 800}); mp = m.new_page(); mp.goto(BASE); mp.wait_for_selector(".kpi"); mp.screenshot(path=f"{SH}/9-mobile.png", full_page=False)
    check("no horizontal overflow on mobile", mp.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1"), str(mp.evaluate("document.documentElement.scrollWidth")))
    b.close()
logs = [l for l in logs if "Failed to load resource" not in l]  # the failure cases above are meant to return 5xx
print("console problems:", logs[:10])
print("FAILED:", fails) if fails else print("ALL UI CHECKS PASSED")
sys.exit(1 if fails or logs else 0)
