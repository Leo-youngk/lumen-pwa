"""Real compiled UI → real Lumen Worker/router → real Node/SQLite → real ACP adapter;
only ACP peer, auth account and Crossref response are fixtures. No internet or model charge.
Start with python transport.py /tmp/lumen-main chromium|webkit 440.
"""
import json,subprocess,sys,os,re,time
from urllib.request import urlopen
from urllib.parse import urlsplit,parse_qs
from pathlib import Path
from playwright.sync_api import sync_playwright
root=sys.argv[1]; eng=sys.argv[2]; w=int(sys.argv[3]); here=Path(__file__).parent
proc=subprocess.Popen(["node",str(here/"bridge-fixture.mjs"),root],stdout=subprocess.PIPE,text=True)
host=proc.stdout.readline().strip(); assert host.startswith("http://127.0.0.1:")
def stat():return json.load(urlopen(host+"/qa-stats"))
checks={};notes={};errs=[];cross=[];other=[]
try:
 with sync_playwright() as p:
  opt={"executable_path":os.environ.get("CHROMIUM_BIN"),"args":["--no-sandbox","--disable-gpu","--disable-dev-shm-usage"]} if eng=='chromium' else {"executable_path":os.environ.get("WEBKIT_BIN")}
  browser=getattr(p,eng).launch(headless=True,**opt)
  ctx=browser.new_context(viewport={"width":w,"height":870},is_mobile=True,has_touch=True,service_workers="block")
  def net(r):
   x=urlsplit(r.request.url)
   if x.hostname=="api.crossref.org":
    cross.append([r.request.method,x.hostname,x.path,parse_qs(x.query),r.request.headers.get("referer"),r.request.headers.get("cookie")]); return r.fulfill(status=200,content_type="application/json",headers={"access-control-allow-origin":"*"},body=json.dumps({"message":{"items":[{"title":["An isolated evidence fixture"],"DOI":"10.5555/review-fixture","author":[{"family":"Test","given":"A"}],"published":{"date-parts":[[2026]]},"container-title":["Review"]}]}}))
   if x.hostname!="127.0.0.1":other.append(x.hostname);return r.abort()
   return r.continue_()
  ctx.route("**/*",net)
  page=ctx.new_page();page.set_default_timeout(10000);page.on("pageerror",lambda e:errs.append(str(e)[:260]))
  try:
   page.goto(host);page.locator("input[type=password]").fill("isolated-review");page.get_by_role("button",name="进入",exact=True).click()
   page.get_by_role("button",name="选择模型").click()
   page.get_by_role("dialog").get_by_role("button",name=re.compile("review.fixture|Local QA Model",re.I)).first.click()
   page.get_by_role("dialog").wait_for(state="hidden"); composer=page.get_by_role("textbox",name="输入消息")
   composer.fill("这是仅供验收的私人合成草稿，不能发到检索服务")
   composer.evaluate("(el) => el.setSelectionRange(3,8)"); notes["preLookupDraft"]=composer.input_value(); notes["preLookupSendReady"]=page.get_by_role("button",name="发送",exact=True).is_enabled(); page.get_by_role("button",name="资料与引用").click()
   page.get_by_role("button",name="查找论文出处").click()
   checks["no_speculative_search"]=len(cross)==0
   page.get_by_role("textbox",name="公开检索词").fill("retrieval practice")
   page.get_by_role("button",name="查询",exact=True).click()
   page.get_by_role("button",name="把出处加到草稿").click()
   page.wait_for_timeout(300); draft=composer.input_value(); notes['citationDraft']=draft; notes['selectionAfterAppend']=composer.evaluate('el=>[el.selectionStart,el.selectionEnd]'); checks['selected_phrase_preserved_after_append']=notes['selectionAfterAppend']==[3,8]; notes['numPromptsAfterCitation']=len(stat()['prompts'])
   checks["citation_stays_draft_and_distinguishes_metadata"]=all(x in draft for x in ["私人合成草稿","10.5555/review-fixture","未读取或核验全文"]) and not stat()["prompts"]
   checks["crossref_keyword_only"]= len(cross)==1 and cross[0][3].get("query.bibliographic")==["retrieval practice"] and "私人" not in str(cross) and cross[0][4:]==[None,None]
   question="让 Lumen 实际测试地铁断网后的回到对话"
   composer.fill(question); page.get_by_role("button",name="发送",exact=True).click()
   page.get_by_text("起点REJOIN",exact=False).first.wait_for()
   # Operate like a user: close tab (browser callbacks may not fire); leave upstream alone.
   page.close();time.sleep(5.4)
   notes['while_closed']=stat()
   page=ctx.new_page();page.set_default_timeout(12000);page.on("pageerror",lambda e:errs.append(str(e)[:260]));page.goto(host)
   if not page.get_by_text("终点REJOIN",exact=False).count():
    page.get_by_role("button",name="打开对话列表").click();dlg=page.get_by_role("dialog");dlg.get_by_text(re.compile("让 Lumen 实际测试")).first.click()
   page.get_by_text("终点REJOIN",exact=False).first.wait_for()
   text=page.locator("body").inner_text()
   checks["cold_return_no_duplicate_output"]=text.count("起点REJOIN")==1 and text.count("终点REJOIN")==1
   checks["no_second_submit_or_cancel_on_tab_close"]=stat()["prompts"]==["REJOIN"] and stat()["canceled"]==0 and stat()["completed"]==1
   composer=page.locator("textarea:visible").first;composer.fill('第二次自主停止');page.get_by_role("button",name="发送",exact=True).click();page.get_by_text("起点STOP",exact=False).first.wait_for()
   page.get_by_role("button",name="停止生成",exact=True).click();time.sleep(1.2)
   s=stat();checks["click_stop_reaches_acp_notification"]=s["canceled"]==1 and s["completed"]==1 and s["prompts"]==["REJOIN","STOP"]
   checks["no_external_provider_route"]=s["untrusted"]==0 and not other
   notes['result_sample']=page.locator('body').inner_text()[-230:]
  except Exception as e:
   notes["error"]=str(e)[:550]
   if not page.is_closed():notes["visible"]=page.locator("body").inner_text()[:950]
  checks["no_uncaught_js_errors"]=not bool(errs);notes["errors"]=errs;notes["stats"]=stat();notes["crossref"]=cross;notes["other"]=other
  ctx.close();browser.close()
finally:
 proc.terminate();proc.wait(timeout=6)
print(json.dumps({"kind":"local-compiled-ui+worker+sidecar+SQLite+adapter, fixture ACP peer, no live model","engine":eng,"width":w,"checks":checks,"evidence":notes},ensure_ascii=False,indent=2))
sys.exit(1 if "error" in notes or not all(checks.values()) else 0)
