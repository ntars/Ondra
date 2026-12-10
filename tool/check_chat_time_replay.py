# Run with ONDRA_PROBE_RUNTIME pointing to the assembled runtime directory.
# Uses a localhost mock provider and an isolated, disposable session. No network API key needed.
# 没给运行时目录时跳过，让 `tool/check_*.py` 全量门禁在离线环境照常跑完。
import json, os, subprocess, sys, tempfile, shutil, threading, http.server, datetime
from pathlib import Path
from queue import Queue
if not os.environ.get('ONDRA_PROBE_RUNTIME'):
    print('SKIP check_chat_time_replay：未设置 ONDRA_PROBE_RUNTIME（需要装配好的运行时）')
    sys.exit(0)
scratch = tempfile.TemporaryDirectory(prefix='ondra-time-probe-')
tmp=Path(scratch.name)
prof=tmp/"dsh/profiles/ondra"
runtime = Path(os.environ['ONDRA_PROBE_RUNTIME']).resolve()
node = runtime / ('node.exe' if os.name == 'nt' else 'node')
assert node.is_file(), node
shutil.copytree(runtime / 'profile', prof, symlinks=True)
requests=[]
STORY_TEXT = '晚上八点，他在客厅打开了一封信。'
RECEIPT_HEADER = '的消息时间（按本批用户发言顺序）'
class Mock(http.server.BaseHTTPRequestHandler):
 def log_message(self,*a): pass
 def do_POST(self):
  data=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
  requests.append(data['messages'])
  self.send_response(200)
  self.send_header("Content-Type","text/event-stream; charset=utf-8")
  self.end_headers()
  for delta,reason in [({"role":"assistant","content":"我把书翻到那一页。"},None),({},"stop")]:
   frame={"id":"local","model":"group/ntars","object":"chat.completion.chunk","choices":[{"index":0,"delta":delta,"finish_reason":reason}]}
   self.wfile.write(("data: "+json.dumps(frame)+"\n\n").encode())
  self.wfile.write(b"data: [DONE]\n\n")
s=http.server.ThreadingHTTPServer(("127.0.0.1",0),Mock)
threading.Thread(target=s.serve_forever, daemon=True).start()
patch=prof/"cordis.patch.yml"
original=patch.read_text(encoding='utf8').replace('http://127.0.0.1:3425/v1','http://127.0.0.1:%d/v1'%s.server_port)

env={k:os.environ[k] for k in ("PATH", "TMPDIR", "TMP", "TEMP", "LANG", "SystemRoot", "SystemDrive", "ComSpec", "PATHEXT", "WINDIR", "ProgramFiles", "ProgramData") if k in os.environ}
env.update(HOME=str(tmp),USERPROFILE=str(tmp),DSH_HOME=str(tmp/'dsh'),ONDRA_HOME=str(tmp/'.ondra'),MAGPIE_API_KEY='test-local',NO_PROXY='127.0.0.1,localhost')
(tmp/'jump.cjs').write_text("const fs=require('node:fs'); const now=Date.now; Date.now=()=>now()+Number(fs.readFileSync(process.env.TEST_TIME_JUMP,'utf8'));",encoding='utf8')
clock=tmp/'offset';clock.write_text("0")
env['TEST_TIME_JUMP']=str(clock)
print(str(tmp),flush=True)
def run(mode, texts, resume=False):
 patch.write_text(original.replace("name: '@ondra/cordis-plugin-ondra-prompt-inject'","name: '@ondra/cordis-plugin-ondra-prompt-inject'\n      config:\n        time-mode: "+mode),encoding='utf8')
 err=open(tmp/('err-'+mode+str(resume)+'.txt'),'w',encoding='utf8')
 proc=subprocess.Popen([node,"--require",tmp/"jump.cjs",runtime/"dsh/lib/bin.js","--profile","ondra","--patch",runtime/"security.patch.yml"],cwd=tmp,env=env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=err,encoding='utf8',errors='replace')
 q=Queue()
 def pump():
  for line in proc.stdout:
   try:q.put(json.loads(line))
   except ValueError: pass
  q.put(None)
 threading.Thread(target=pump,daemon=True).start()
 count=0
 def rpc(method,params):
  nonlocal count
  count+=1
  proc.stdin.write(json.dumps(dict(jsonrpc='2.0',id=count,method=method,params=params))+'\n')
  proc.stdin.flush()
  while True:
   obj=q.get(timeout=45)
   if obj is None: raise RuntimeError('process exited')
   if obj.get('id')==count:
    if 'error' in obj: raise RuntimeError(obj['error'])
    return obj.get('result')
 try:
  rpc('initialize',dict(cwd=str(tmp),provider='magpie',model='group/ntars'))
  sid='time-probe'
  if resume: rpc('session/resume',dict(sessionId=sid))
  for msg in texts:
   if msg=='把这一页读下去': clock.write_text(str(86400000))
   prev=len(requests)
   rpc('session/prompt', dict(sessionId=sid,contentBlocks=[dict(type='text',text=msg)]))
   rpc('session/wait',dict(sessionId=sid))
   assert len(requests)>prev
   raw=requests[-1]
   (tmp/('request-'+msg+'.json')).write_text(json.dumps(raw,ensure_ascii=False,indent=2),encoding='utf8')
   print(mode,msg,'roles:',[m['role'] for m in raw],flush=True)
   assert ('对话采用'+('现实' if mode=='real' else '剧情')+'时间') in '\n'.join(m['content'] for m in raw if m['role']=='system')
   latest=raw[-1]['content']
   if mode=='real':
    assert '用户消息 1 收到于' in latest
    assert raw[-2]['content']==msg
    print(latest, flush=True)
    if msg=='把这一页读下去':
     import re
     dates=re.findall(r'(\d{4}-\d\d-\d\d) ',latest)
     assert (datetime.date.fromisoformat(dates[-1])-datetime.date.fromisoformat(dates[-2])).days==1
   else:
    for request in requests[prev:]:
     body = json.dumps(request, ensure_ascii=False)
     assert RECEIPT_HEADER not in body, '旧的插件时间标签仍出现在模型请求中'
     assert any(m['role']=='user' and m['content']==STORY_TEXT for m in request), '用户写进剧情的时间被误删'
 except Exception:
  err.flush()
  print(Path(err.name).read_text(errors='replace')[-3500:])
  raise
 finally:
  proc.stdin.close()
  try: proc.wait(timeout=4)
  except subprocess.TimeoutExpired: proc.terminate();proc.wait()
  err.close()
try:
 run('real',[STORY_TEXT,'把这一页读下去'])
 logs = list((tmp/'dsh').rglob('session.v4.jsonl'))
 assert any(RECEIPT_HEADER in file.read_text(encoding='utf8') for file in logs), '没有生成可用于回归的旧标签'
 run('story',['下一句呢'],True)
 assert any(RECEIPT_HEADER in file.read_text(encoding='utf8') for file in logs), '不应删除本地存档里的标签'
 run('real',['第二天早上我又翻开了书'],True)
finally:
 s.shutdown()
 s.server_close()
 scratch.cleanup()
