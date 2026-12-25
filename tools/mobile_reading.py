"""Local UI regression. Requires npm run build, Python Playwright and its browsers.

python tools/mobile_reading.py [artifacts-directory]
Optional: LUMEN_DIST, LUMEN_CHROME, LUMEN_WEBKIT executable paths.
Uses synthetic history and local stub API only. No live inference, Apple keyboard,
physical iPhone, or installed-PWA claims can be inferred from this test.
"""
import functools
import http.server
import json
import os
import sys
import tempfile
import threading
from pathlib import Path
from playwright.sync_api import sync_playwright


HISTORY = """
if (!sessionStorage.seeded) {
  const now = Date.now();
  const chat = (id,title,n) => ({id,title,createdAt:now,updatedAt:now,model:'',
    messages:Array.from({length:n}, (_,i)=>({id:id+'msg'+i,role:i%2?'assistant':'user',
      content:i===8?'确认旧提问坐标':i===207?'确认旧答复坐标':
        ((i%2?'这是浏览器回归用的合成回答，不是模型生成。':'这是检验定位的合成问题。')+i+'。').repeat(i%2?3:1)}))});
  localStorage.setItem('lumen.conversations.v1', JSON.stringify([
    chat('a','合成历史长对话',420),chat('b','另一份合成对话',12)]));
  sessionStorage.seeded='1';
}
"""
IS_IN_FEED = """el=>{const r=el.getBoundingClientRect(), b=el.closest('.scroll-pane').getBoundingClientRect();
return r.bottom>b.top && r.top<b.bottom}"""


def run_page(browser, engine, width, base, out):
    context = browser.new_context(viewport={"width": width, "height": 874},
                                  device_scale_factor=1, is_mobile=True, has_touch=True,
                                  service_workers="block")
    context.add_init_script(HISTORY)
    model_requests = []

    def api(route):
        path = route.request.url.split("/api/")[-1].split("?")[0]
        if path == "chat" or path.startswith("runs"):
            model_requests.append((route.request.method, path))
        data = {"ok": True, "authenticated": True} if path in ("session", "auth") else {}
        route.fulfill(json=data)
    context.route("**/api/**", api)
    page = context.new_page()
    page.set_default_timeout(10_000)

    try:
        page.goto(base)
        drawer = page.get_by_role("dialog", name="对话列表")
        menu = page.get_by_role("button", name="打开对话列表", exact=True)

        def find(term, index):
            menu.click()
            drawer.get_by_role("button", name="搜索全部对话", exact=True).click()
            page.get_by_role("searchbox", name="搜索对话").fill(term)
            page.get_by_role("button", name="合成历史长对话 正文 " + term).click()
            target = page.locator(f"[data-message-id=amsg{index}]")
            target.wait_for()
            page.wait_for_function(f"""()=>({IS_IN_FEED})(document.querySelector('[data-message-id=amsg{index}]'))""")
            assert page.locator("[data-message-id]").count() <= 60
            return target

        menu.wait_for()
        assert page.evaluate("!document.querySelector('meta[name=viewport]').content.includes('user-scalable=no')")
        assert page.evaluate("getComputedStyle(document.documentElement).touchAction") in ("auto", "manipulation")
        find("确认旧提问坐标", 8)
        feed = page.locator("[data-conversation=a]")
        # A real scroll, not a synthetic backend response.
        # Simulate a wheel gesture before setting its scroll distance.
        feed.dispatch_event("wheel", {"deltaY":340})
        feed.evaluate("el=>{el.scrollTop=900}")
        page.wait_for_timeout(120)
        anchor = feed.evaluate("""el=>{const top=el.getBoundingClientRect().top;
            const n=[...el.querySelectorAll('[data-message-id]')].find(n=>n.getBoundingClientRect().bottom>top);
            return [n.dataset.messageId, n.getBoundingClientRect().top-top]}""")
        menu.click()
        drawer.get_by_role("button", name="另一份合成对话", exact=True).click()
        menu.click()
        drawer.get_by_role("button", name="合成历史长对话", exact=True).click()
        page.wait_for_timeout(160)
        delta = abs(feed.evaluate("""(el,id)=>el.querySelector('[data-message-id="'+id+'"]').getBoundingClientRect().top
             -el.getBoundingClientRect().top""", anchor[0]) - anchor[1])
        assert delta < 8, delta
        target = find("确认旧答复坐标", 207)
        if width in (390, 440):
            page.screenshot(path=str(out / f"{engine}-{width}-history.png"))
        target.evaluate("""el=>{const range=document.createRange();range.selectNodeContents(el.querySelector('p')||el);
               const sel=window.getSelection();sel.removeAllRanges();sel.addRange(range);}""")
        page.get_by_role("button", name="引用追问", exact=True).click()
        assert "确认旧答复坐标" in page.get_by_label("已引用的回答片段").inner_text()
        page.get_by_role("button", name="移除引用").click()
        page.get_by_role("button", name="滚动到最新消息").click()
        page.locator("[data-message-id=amsg419]").wait_for()
        assert page.locator("[data-message-id]").count() <= 60
        assert page.evaluate("document.documentElement.scrollWidth-innerWidth") == 0

        # Exercise the viewport resize events in-browser. This is not an iOS keyboard.
        field = page.get_by_role("textbox", name="输入消息")
        field.focus()
        page.evaluate("""()=>{const vv=visualViewport;Object.defineProperty(vv,'height',{configurable:true,value:innerHeight-310});
            vv.dispatchEvent(new Event('resize'));}""")
        page.wait_for_function("()=>document.documentElement.hasAttribute('data-keyboard')")
        assert abs(field.bounding_box()["y"] + field.bounding_box()["height"] - (874-310)) < 100
        page.evaluate("""()=>{delete visualViewport.height;visualViewport.dispatchEvent(new Event('resize'));}""")
        page.wait_for_function("()=>!document.documentElement.hasAttribute('data-keyboard')")
        assert page.evaluate("document.documentElement.style.getPropertyValue('--app-height')") == ""
        assert not model_requests, model_requests
        return {"engine": engine, "width": width, "items":420, "mountedMax":60,
                "status":"passed", "visibleAnchorDeltaPx":delta}
    finally:
        context.close()


def main():
    root = Path(__file__).resolve().parents[1]
    dist = Path(os.getenv("LUMEN_DIST", str(root / "dist")))
    if not (dist / "index.html").is_file():
        raise SystemExit("Build first (npm run build).")
    out = Path(sys.argv[1] if len(sys.argv)>1 else tempfile.mkdtemp(prefix="lumen-mobile-"))
    out.mkdir(parents=True, exist_ok=True)
    server = http.server.ThreadingHTTPServer(("127.0.0.1",0), functools.partial(
        http.server.SimpleHTTPRequestHandler, directory=str(dist)))
    threading.Thread(target=server.serve_forever,daemon=True).start()
    results = []
    try:
        with sync_playwright() as p:
            for name, var in [("chromium","LUMEN_CHROME"),("webkit","LUMEN_WEBKIT")]:
                opts = {"executable_path": os.environ[var]} if os.getenv(var) else {}
                browser = getattr(p,name).launch(**opts)
                try:
                    for width in (375,390,430,440):
                        results.append(run_page(browser, name, width,
                                                f"http://127.0.0.1:{server.server_port}", out))
                finally:
                    browser.close()
    finally:
        server.shutdown()
        server.server_close()
        (out/"mobile-reading.json").write_text(json.dumps(results,ensure_ascii=False,indent=2))
    print(f"{len(results)} browser/width runs passed; artifacts: {out}")


if __name__ == "__main__":
    main()
