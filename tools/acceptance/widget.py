"""Independent legacy-history/browser acceptance (fixture, NOT model E2E).
Usage: python qa.py /absolute/path/to/dist [chromium|webkit] [width]; all network local.
"""
import json,sys,time,threading,contextlib,os
from functools import partial
from pathlib import Path
from http.server import SimpleHTTPRequestHandler,ThreadingHTTPServer
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright
dist=Path(sys.argv[1]).resolve(); engine=sys.argv[2] if len(sys.argv)>2 else "chromium"
width=int(sys.argv[3]) if len(sys.argv)>3 else 440
assert (dist/"index.html").is_file()
class Quiet(SimpleHTTPRequestHandler):
 def log_message(self,*a): pass
server=ThreadingHTTPServer(("127.0.0.1",0),partial(Quiet,directory=str(dist)))
threading.Thread(target=server.serve_forever,daemon=True).start()
base="http://127.0.0.1:"+str(server.server_address[1]); title="验收用临时课题"
block="""<state n={2} persist />
<derive r={round(10000 * (1.03 / (1 + n/100) - 1)) / 100} />
<card><text>教学输入：{n}，实际回报：{r}%</text><Button on:click={n = n + 1}>调高通胀</Button></card>"""
prefix="原文开始。以下为隔离验收的教学输入，不是实际模型生成。"
suffix="原文结束。普通程序代码不能渲染成交互。"
fence=chr(96)*3
body=prefix+"\n\n"+fence+"iui\n"+block+"\n"+fence+"\n\n对照实验，各自独立。\n\n"+fence+"iui\n"+block+"\n"+fence+"\n\n"+suffix+"\n\n"+fence+"json\n"+'{"op":"add","path":"/root","value":"safe plain code"}'+"\n"+fence
now=1777777777000
conv={"id":"qa.synthetic.c","title":title,"model":"review-fixture","messages":[{"id":"q","role":"user","content":"比较这两个假想账户","createdAt":now},{"id":"a","role":"assistant","content":body,"createdAt":now}],"createdAt":now,"updatedAt":now}
result={"kind":"compiled-frontend-with-local-fixture-only","engine":engine,"width":width,"tests":{}}
with sync_playwright() as p:
 opt={"executable_path":os.environ.get("CHROMIUM_BIN","/usr/bin/chromium"),"args":["--no-sandbox","--disable-dev-shm-usage","--disable-gpu"]} if engine=="chromium" else {}
 if engine=="webkit" and os.environ.get("WEBKIT_BIN"): opt["executable_path"]=os.environ["WEBKIT_BIN"]
 browser=getattr(p,engine).launch(headless=True,**opt)
 ctx=browser.new_context(viewport={"width":width,"height":880},is_mobile=True,has_touch=True,service_workers="block")
 page=ctx.new_page(); page.set_default_timeout(6500); api=[]; outbound=[]; errs=[]
 page.on("pageerror",lambda e:errs.append(str(e)[:250]))
 def route(r):
  u=urlsplit(r.request.url)
  if u.hostname!="127.0.0.1": outbound.append(u.hostname); return r.abort()
  if not u.path.startswith("/api/"): return r.continue_()
  api.append([r.request.method,u.path])
  value={"/api/auth":{"authenticated":True},"/api/health":{"ok":True},"/api/models":{"data":[{"id":"review-fixture","name":"review-fixture","type":"chat"}]},"/api/conversations":{"conversations":[],"deleted":[]}}.get(u.path,{"error":"No model connection in isolated fixture"})
  return r.fulfill(status=200 if "error" not in value else 503,content_type="application/json",body=json.dumps(value))
 ctx.route("**/*",route)
 page.add_init_script(script="if(location.protocol==='http:'&&!localStorage.getItem('qa.seed.once')){localStorage.setItem('qa.seed.once','1');localStorage.setItem('lumen.conversations.v1',"+json.dumps(json.dumps([conv],ensure_ascii=False))+");}")
 try:
  def openchat(navigate=True):
   if navigate: page.goto(base)
   page.get_by_role("button",name="打开对话列表").click(); page.get_by_role("dialog").get_by_text(title,exact=True).click(); page.get_by_text("原文结束。",exact=False).first.wait_for()
  openchat()
  buttons=page.get_by_role("button",name="调高通胀",exact=True)
  buttons.nth(1).wait_for(); hosts=page.locator(".lumen-iui-host")
  def vals(): return [" ".join(x.inner_text().split()) for x in hosts.all()]
  a=vals(); result["tests"]["ordinary_code_stays_code"]=(page.locator("code").filter(has_text="safe plain code").count()>0)
  result["tests"]["two_real_blocks"]=(buttons.count()==2 and hosts.count()==2)
  buttons.nth(1).click(); buttons.nth(1).click(); page.wait_for_timeout(550); b=vals()
  result["tests"]["second_only_interactive"]=(a[0]==b[0] and "0.98%" in b[0] and "-0.96%" in b[1])
  page.goto("about:blank"); openchat()
  buttons.nth(1).wait_for(); c=vals(); page.wait_for_timeout(350); page.screenshot(path=str(Path(__file__).parent/f"economics-history-{engine}-{width}.png"))
  result["tests"]["independent_state_survives_reload"]=(c==b)
  result["tests"]["no_horizontal_overflow"]=page.evaluate("document.documentElement.scrollWidth <= innerWidth+1")
  result["evidence"]={"before":a,"after":b,"reopened":c}
 except Exception as e:
  result["error"]=str(e)[:800];result["currentText"]=page.locator("body").inner_text()[:380]
 result["tests"]["no_implicit_inference_or_write"]=not any(m=="POST" and path not in ["/api/log"] for m,path in api)
 result["tests"]["no_external_host_requested"]=not bool(outbound)
 result["tests"]["no_runtime_exceptions"]=not bool(errs)
 result["exceptions"]=errs;result["requests"]=api;result["attemptedExternalDomains"]=outbound
 ctx.close();browser.close()
server.shutdown()
print(json.dumps(result,ensure_ascii=False,indent=2));sys.exit(1 if "error" in result or not all(result["tests"].values()) else 0)
