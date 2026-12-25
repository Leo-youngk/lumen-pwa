from playwright.sync_api import sync_playwright
# Optional UI regression. Build first, then: pip install playwright
# playwright install chromium webkit; python tools/memory-ui.py
# Synthetic upstream only; no credentials, network requests or real profile.
import json, http.server, threading, functools, os
from pathlib import Path
class Quiet(http.server.SimpleHTTPRequestHandler):
 def log_message(self,*args):pass
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(Quiet,directory=os.getenv('LUMEN_DIST', str(Path(__file__).resolve().parents[1]/'dist'))))
threading.Thread(target=server.serve_forever,daemon=True).start()
def test(browser,tag):
 ctx=browser.new_context(viewport={'width':390,'height':844},is_mobile=True,has_touch=True,service_workers='block')
 ctx.add_init_script("""if(!sessionStorage.init){localStorage.setItem('lumen.providers.v1',JSON.stringify([{id:'test-provider',name:'隔离测试',baseUrl:'',apiKey:'',enabled:true,kind:'opencode-go',updatedAt:Date.now()}]));localStorage.setItem('lumen.provider.active.v1','test-provider');localStorage.setItem('lumen.model.choices.v1',JSON.stringify({'test-provider':'m'}));sessionStorage.init='1'}""")
 actual=[]
 target={'origin':'https://models.example.org','fingerprint':'c'*64}
 question='我还不能解释背压和轴向摩擦的关系。'
 def mock(route):
  path=route.request.url.split('/api/')[-1]
  if path=='chat':
   data=route.request.post_data_json; actual.append(data)
   text='这里是明确标注的合成回答，不代表真实模型。'
   if data.get('memory_cue'):
    text+='\n```lumen-note\n'+json.dumps({'turn':data['memory_cue'],'kind':'question','topic':'背压','quote':question},ensure_ascii=False)+'\n```'
   route.fulfill(content_type='text/event-stream',body='data: '+json.dumps({'type':'text','text':text},ensure_ascii=False)+'\n\ndata: {"type":"done"}\n\n')
  else:route.fulfill(json={'auth':{'authenticated':True},'models':{'data':[{'id':'m','name':'M'}]},'memory-target':target}.get(path,{}))
 ctx.route('**/api/**',mock)
 p=ctx.new_page();p.set_default_timeout(6000);errors=[];p.on('pageerror',lambda e:errors.append(str(e)))
 p.goto('http://127.0.0.1:'+str(server.server_port))
 btn=lambda n:p.get_by_role('button',name=n,exact=True).last
 def settings():
  btn('打开对话列表').click();p.get_by_role('dialog',name='对话列表').get_by_role('button',name='设置').click()
  p.get_by_role('button',name='记忆与学习线索',exact=False).click()
 def closeMemory():
  p.get_by_role('dialog',name='记忆与学习线索').get_by_label('关闭').last.click()
 def send(q):
  p.get_by_label('输入消息').fill(q);btn('发送').click();p.wait_for_timeout(700)
 settings(); d=p.get_by_role('dialog',name='记忆与学习线索')
 d.get_by_label('让模型顺带提议学习线索').click();p.wait_for_timeout(350);assert d.get_by_label('让模型顺带提议学习线索').is_checked(),d.inner_text()
 d.get_by_role('button',name='允许将相关记忆发给',exact=False).click()
 closeMemory();btn('完成').click();send(question)
 p.get_by_role('button',name='留下这条线索：背压').click()
 assert p.get_by_label('记忆内容').input_value()==question
 btn('保存到本机').click();p.wait_for_timeout(150)
 assert len(actual)==1 and 'personal_context' not in actual[0]
 send('背压调高后，轴向接触如何变化？')
 assert actual[-1]['personal_context']['items'][0]['note']==question
 p.reload();settings();d.get_by_role('button',name='修改').click()
 p.get_by_label('记忆内容').fill('我已经能区分背压和摩擦了。');btn('保存到本机').click()
 d.get_by_text('我已经能区分背压和摩擦了。',exact=True).wait_for(state='visible')
 d.get_by_role('button',name='停止使用记忆').click();d.get_by_role('button',name='删除',exact=True).click();d.get_by_role('button',name='确认删除').click()
 d.get_by_text('我已经能区分背压和摩擦了。',exact=True).wait_for(state='detached')
 closeMemory();btn('完成').click();send('背压？')
 assert 'personal_context' not in actual[-1];assert len(actual)==3
 assert not errors,errors
 print(json.dumps({'engine':tag,'viewport':'390x844','answers':len(actual),'evidence':'original user quote + explicitly confirmed','consent':True,'editing':True,'reload':True,'revoke':True,'delete':True,'unexpectedModelCalls':0,'clientExceptions':errors,'upstream':'controlled synthetic SSE'},ensure_ascii=False),flush=True)
 ctx.close()
with sync_playwright() as p:
 for tag,f,opts in [('chromium',p.chromium,{'executable_path':os.getenv('LUMEN_CHROME'),'args':['--no-sandbox','--disable-dev-shm-usage']}),('webkit',p.webkit,{'executable_path':os.getenv('LUMEN_WEBKIT')})]:
  b=f.launch(**opts);test(b,tag);b.close()
