import mimetypes; mimetypes.init(); mimetypes.add_type('text/javascript','.js')
import asyncio,os,json,struct
import soundfile as sf
import numpy as np
sf.write('song.flac', .15*np.sin(2*np.pi*523*np.arange(44100*18)/44100),44100)
from aiohttp import web
from playwright.async_api import async_playwright
async def main():
 outputs={};calls=[];packets=[];ws_count=[]
 async def api(req):
  path=req.path
  if path=='/api/pcm':
   ws=web.WebSocketResponse();await ws.prepare(req);await ws.receive_str();await ws.send_str('ready');ws_count.append(1)
   async for msg in ws:
    if isinstance(msg.data,bytes):packets.append(max(struct.unpack('<2048f',msg.data)))
   return ws
  data={'ok':True};headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'GET,POST,OPTIONS'}
  if req.method=='POST':
   body=await req.json();calls.append((path,body))
   if 'outputs/' in path:outputs[body['endpointId']]=body
  if path.endswith('events'):
   event=web.StreamResponse(headers={**headers,'Content-Type':'text/event-stream'});await event.prepare(req);await event.write(b': connected\n\n');await asyncio.sleep(60);return event
  if path.endswith('bootstrap'):data['token']='mock-session-token-1234'
  if path.endswith('health'):data.update(engine='syncbeat-native',version='2.3.0',tokenRequired=True)
  if path.endswith('diagnostics'):data.update(branches=[dict(endpointId=x,rendererReady=True,state='READY') for x in outputs])
  response=web.json_response(data,headers=headers);response.force_close();return response
 app=web.Application();app.router.add_route('*','/{tail:.*}',api)
 async def phone(req):
  action=req.match_info['action']
  if action=='open':return web.json_response(dict(token='token',urls=['http://192.168.1.9:48732/test/']))
  return web.json_response(dict(seen=True,round=1,report=dict(delta=-72,quality=77,delays=[-72,-72,-72])))
 ui=web.Application();ui.router.add_post('/phone/{action}',phone);ui.router.add_get('/',lambda req:web.FileResponse('dist/index.html'));ui.router.add_static('/','dist')
 for a,port in [(ui,3000),(app,48731)]:
  runner=web.AppRunner(a);await runner.setup();await web.TCPSite(runner,'127.0.0.1',port).start()
 async with async_playwright() as pw:
  b=await pw.chromium.launch(channel='msedge',args=['--no-sandbox','--mute-audio','--disable-features=AudioServiceOutOfProcess','--enable-unsafe-swiftshader','--autoplay-policy=no-user-gesture-required'])
  context=await b.new_context(viewport=dict(width=900,height=660));p=await context.new_page();p.on('pageerror',lambda e:print('ERROR',e));p.set_default_timeout(13000)
  p.on('console',lambda m:print('console',m.text[:220]));p.on('requestfailed',lambda r:print('failed',r.url))
  sp=[dict(id=x,endpointId=x,name=x,sourceNamespace='win',volume=.5,muted=False,channelRole='stereo',manualDelayMs=0,compensationDelayMs=0,connectionType='bluetooth',assetId='sony-ult',brand=x,model=x,stagePosition=dict(x=0,z=0,rotationY=0)) for x in ['Sony','Bose']]
  await p.add_init_script('if(!localStorage.syncbeat_3d_state_v1)localStorage.syncbeat_3d_state_v1='+json.dumps(json.dumps(dict(speakers=sp)))+';')
  await p.goto('http://127.0.0.1:3000/?native=1');await p.wait_for_timeout(1400)
  print((await p.locator('body').inner_text())[:600])
  await p.get_by_text('Cân loa A/B',exact=True).first.click();await p.get_by_text('Nghe A · -100 ms',exact=True).click()
  await p.get_by_text('Chọn A',exact=True).click()
  assert outputs['Bose']['manualDelayMs']==100 and outputs['Sony']['manualDelayMs']==0,outputs
  assert any(x.endswith('sources/select') and y['frequencyHz']==0 for x,y in calls)
  await p.get_by_text('Lưu cho cặp loa',exact=True).click();await p.wait_for_timeout(500)
  print('saved',await p.evaluate('Object.keys(localStorage).filter(k=>k.includes("ear:")).map(k=>localStorage[k])'))
  await p.locator('input[type=file]').first.set_input_files('song.flac');await p.wait_for_timeout(3200)
  print('UI',await p.locator('body').inner_text(),len(ws_count),[x for x,y in calls][-10])
  for i in range(40):
   if max(packets,default=0)>0.01:break
   await p.wait_for_timeout(250)
  print('FLAC packets',len(packets),max(packets,default=0),outputs)
  assert max(packets,default=0)>0.01 and outputs['Bose']['manualDelayMs']==100
  await p.get_by_text('Dừng',exact=True).first.click();await p.wait_for_timeout(500)
  await p.get_by_text('Phát',exact=True).first.click();await p.wait_for_timeout(900)
  assert len(ws_count)==1 and max(packets[-20:])>0.01
  print('PASS pause/resume, one socket')
  await p.get_by_text('YouTube',exact=True).first.click()
  await p.evaluate("""() => {
    navigator.mediaDevices.getDisplayMedia=async()=>{
      const c=new AudioContext(), osc=c.createOscillator(), d=c.createMediaStreamDestination();
      osc.connect(d); osc.start(); await c.resume();
      window.mockTab=[c,osc,d]; return d.stream;
    }
  }""")
  await p.get_by_text('Thu âm trình duyệt',exact=True).first.click()
  await p.wait_for_timeout(1800)
  assert len(ws_count)==1 and max(packets[-20:])>0.1
  print('PASS synthetic shared tab after FLAC; one socket')
  context=p.context;other=await context.new_page();await p.close();p=other
  await p.goto('http://127.0.0.1:3000/?native=1&restart=1');await p.get_by_text('WINDOWS NATIVE',exact=False).first.wait_for(timeout=15000)
  assert await p.evaluate('Object.keys(localStorage).some(k=>k.includes("ear:") && JSON.parse(localStorage[k]).Bose===100)')
  print('PASS persisted pair after relaunch')
  await p.get_by_text('QR iPhone',exact=True).click()
  await p.get_by_text('Đã kết nối iPhone',exact=True).wait_for()
  await p.get_by_text('Phát nhịp đo',exact=True).click()
  await p.get_by_text('Đo lại',exact=True).wait_for()
  assert outputs['Bose']['manualDelayMs']==172,outputs
  assert any(x.endswith('sources/select') and y['frequencyHz']==1 and y['endpointId']=='Sony' for x,y in calls)
  await p.get_by_text('Lưu cho cặp loa',exact=True).click()
  print('PASS QR session, measured correction sign and saved delay')
  phone=await context.new_page()
  await phone.route('**/state',lambda r:r.fulfill(json={'round':1,'done':False}))
  readings=[]
  async def record(route):
   readings.append(route.request.post_data_json)
   await route.fulfill(json={'ok':True})
  await phone.route('**/report/1',record)
  await phone.goto('http://127.0.0.1:3000/phone.html')
  await phone.get_by_text('Lượt 1',exact=False).wait_for()
  x=np.zeros(48000*9)
  t=np.arange(1920)/48000
  for i in range(7):
   for second in (0,1):
    j=4800+i*57600+second*(28800+48*65)
    x[j:j+1920]=.15*np.sin(np.pi*t/.04)**2*np.sin(2*np.pi*((3000 if second else 800)*t+(-27500 if second else 27500)*t*t))
  sf.write('calibrate.wav',x,48000)
  await phone.locator('input[type=file]').last.set_input_files('calibrate.wav')
  await phone.get_by_text('Lệch 65 ms',exact=False).wait_for()
  assert readings[0]['delta']==65 and set(readings[0])=={'delta','quality','delays'}
  print('PASS phone file selection, audio decode, timing and measurement-only POST')
  await b.close()
asyncio.run(main())
