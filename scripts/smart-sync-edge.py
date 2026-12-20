import mimetypes
mimetypes.init()
mimetypes.add_type('text/javascript', '.js')
import asyncio, os, json, struct, subprocess, sys
import soundfile as sf
import numpy as np
import aiohttp
from aiohttp import web
from playwright.async_api import async_playwright

os.makedirs('docs/screenshots', exist_ok=True)
UI_PORT = int(os.environ.get('SYNCBEAT_UI_PORT', '3000'))
NATIVE_PORT = int(os.environ.get('SYNCBEAT_NATIVE_PORT', '48731'))
RELAY_PORT = int(os.environ.get('SYNCBEAT_RELAY_PORT', '18787'))
DIST_DIR = os.environ.get('SYNCBEAT_DIST_DIR', 'dist')
FLAC_PATH = os.environ.get('SYNCBEAT_FLAC_PATH', 'song.flac')

sf.write(FLAC_PATH, 0.15 * np.sin(2 * np.pi * 523 * np.arange(44100 * 18) / 44100), 44100)

BANDS = [50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500]
FLAT = [-20.0] * len(BANDS)
SNR = [36.0] * len(BANDS)

def make_report(delta=0, rel_level=0.0, peak80=-20.0):
  mag_a = list(FLAT)
  mag_a[BANDS.index(80)] = peak80
  return dict(
    mode='v3-room',
    planVersion='syncbeat-plan-v3',
    positionIndex=0,
    sampleRateHz=48000,
    durationSec=19.8,
    clockDriftPpm=4,
    clipSamples=0,
    noiseFloorDbfs=-62.0,
    delta=delta,
    delays=[delta, delta, delta, delta, delta],
    quality=90,
    relativeLevelDb=rel_level,
    levelReliable=True,
    agcWarning=False,
    aRepeatDiffDb=0.2,
    bRepeatDiffDb=0.2,
    bandsHz=BANDS,
    magA=mag_a,
    magB=list(FLAT),
    magSum=mag_a,
    snrA=list(SNR),
    snrB=list(SNR),
    snrSum=list(SNR),
  )

async def main():
  outputs = {}
  calls = []
  packets = []
  ws_count = []
  v3_state = {'revision': 0}
  shutting_down = {'flag': False}
  ckey_state = {
    'configured': True,
    'source': 'dpapi',
    'model': 'deepseek-v4.1-flash',
    'autoAdviseEnabled': False,
    'callsToday': 0,
    'dailyLimit': 30,
    'baseUrl': 'https://api.xah.io/v1',
    'lastError': None,
  }

  # Launch real SYNCBEAT v3.1 Relay server on ephemeral localhost port
  relay_env = dict(os.environ, PORT=str(RELAY_PORT), HOST='127.0.0.1')
  relay_proc = subprocess.Popen(
    ['node', 'relay/server.mjs'],
    env=relay_env,
    stdout=subprocess.PIPE,
    stderr=subprocess.PIPE,
  )

  # Wait until relay /health responds
  async with aiohttp.ClientSession() as http_check:
    for _ in range(40):
      try:
        async with http_check.get(f'http://127.0.0.1:{RELAY_PORT}/health') as r:
          if r.status == 200:
            break
      except Exception:
        await asyncio.sleep(0.15)

  async def api(req):
    path = req.path
    if path == '/api/pcm':
      ws = web.WebSocketResponse()
      await ws.prepare(req)
      await ws.receive_str()
      await ws.send_str('ready')
      ws_count.append(1)
      async for msg in ws:
        if isinstance(msg.data, bytes):
          packets.append(max(struct.unpack('<2048f', msg.data)))
      return ws
    data = {'ok': True}
    headers = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    }
    if req.method == 'OPTIONS':
      return web.Response(status=204, headers=headers)
    if req.method == 'POST':
      body = {}
      try:
        body = await req.json()
      except Exception:
        pass
      calls.append((path, body))
      if 'outputs/' in path and 'endpointId' in body:
        outputs[body['endpointId']] = body
      if path == '/api/dsp/v3':
        v3_state['revision'] = body.get('master', {}).get('revision', 1)
      if path == '/api/ckey/config':
        if body.get('clearKey'):
          ckey_state['configured'] = False
          ckey_state['source'] = 'none'
        elif body.get('apiKey'):
          ckey_state['configured'] = True
          ckey_state['source'] = 'dpapi'
        if 'model' in body and body['model']:
          ckey_state['model'] = body['model']
        if 'autoAdviseEnabled' in body:
          ckey_state['autoAdviseEnabled'] = bool(body['autoAdviseEnabled'])
        data['status'] = dict(ckey_state)
      if path == '/api/ckey/advise':
        ckey_state['callsToday'] += 1
        data['advice'] = dict(
          action='try_move',
          speaker='sony',
          direction='away_from_corner',
          trialCm=[20, 30],
          evidence=['bass_peak_80hz', 'sony_near_corner'],
          reasonVi='Vùng 80 Hz nổi lên +6 dB khi Sony đặt sát góc tường.',
          instructionVi='Thử dịch Sony ra khỏi góc 20–30 cm, giữ nguyên Bose và ghế ngồi.',
          verifyVi='Đặt iPhone tại chỗ ngồi cũ rồi bấm Đo lại.',
          confidence='medium',
          source='ckey',
          fallbackReason=None,
        )
    if path.endswith('events'):
      event = web.StreamResponse(headers={**headers, 'Content-Type': 'text/event-stream'})
      await event.prepare(req)
      await event.write(b': connected\n\n')
      try:
        for _ in range(120):
          if shutting_down['flag']:
            break
          await asyncio.sleep(0.5)
      except asyncio.CancelledError:
        pass
      return event
    if path.endswith('bootstrap'):
      data['token'] = 'mock-session-token-1234'
    if path.endswith('health'):
      data.update(engine='syncbeat-native', version='3.1.0', tokenRequired=True)
    if path == '/api/ckey/status':
      data = dict(ckey_state)
    if path == '/api/ckey/models':
      data = dict(
        ok=True,
        models=[
          dict(id='deepseek-v4.1-flash', supportsVision=False),
          dict(id='gpt-4o-mini', supportsVision=True),
        ],
      )
    if path.endswith('diagnostics'):
      data.update(
        version='3.1.0',
        v3Revision=v3_state['revision'],
        bassFallbackActive=False,
        activeRoomEqBands=1 if v3_state['revision'] > 0 else 0,
        masterLimiterHitCount=0,
        branches=[
          dict(
            endpointId=x,
            friendlyName=x,
            rendererReady=True,
            state='READY',
            sampleRateHz=48000 if 'Sony' in x else 44100,
            bufferFillMs=100,
            appliedDelayMs=outputs[x].get('manualDelayMs', 0),
            driftPpm=0,
            trimDb=-3.5 if ('Sony' in x and v3_state['revision'] > 0) else 0,
            bassRole=('owner' if 'Sony' in x else 'cut') if v3_state['revision'] > 0 else 'full-range',
            samplePeakDbfs=-18.0,
            limiterHitCount=0,
          )
          for x in outputs
        ],
      )
    response = web.json_response(data, headers=headers)
    response.force_close()
    return response

  app = web.Application()
  app.router.add_route('*', '/{tail:.*}', api)

  relay_enabled = {'url': f'http://127.0.0.1:{RELAY_PORT}'}

  async def phone_config(req):
    return web.json_response(dict(relayUrl=relay_enabled['url']))

  lan_round={'id':0, 'reading':None}
  async def phone_lan(req):
    action = req.match_info['action']
    if action == 'open':
      return web.json_response(dict(
        token='lan-token',
        expiresAtMs=9999999999999,
        urls=['http://192.168.1.9:48732/test/'],
        adapters=[dict(ip='192.168.1.9', name='Wi-Fi')],
      ))
    if action == 'close':
      return web.json_response(dict(ok=True))
    if action=='arm':
      data=await req.json()
      assert data['mode']=='v3-room' and data['recordSec']>=20
      lan_round['id']+=1
      lan_round['reading']=None
    return web.json_response(dict(seen=True, round=lan_round['id'], mode='v3-room', report=None, reportV3=lan_round['reading']))

  ui = web.Application()
  ui.router.add_get('/phone/config', phone_config)
  ui.router.add_post('/phone/{action}', phone_lan)
  ui.router.add_get('/', lambda req: web.FileResponse(os.path.join(DIST_DIR, 'index.html')))
  ui.router.add_static('/', DIST_DIR)

  runners = []
  try:
    for a, port in [(ui, UI_PORT), (app, NATIVE_PORT)]:
      runner = web.AppRunner(a)
      await runner.setup()
      await web.TCPSite(runner, '127.0.0.1', port).start()
      runners.append(runner)

    async with async_playwright() as pw:
      launch_args = [
        '--no-sandbox',
        '--mute-audio',
        '--disable-features=AudioServiceOutOfProcess',
        '--enable-unsafe-swiftshader',
        '--autoplay-policy=no-user-gesture-required',
      ]
      if os.environ.get('SYNCBEAT_FORCE_SWIFTSHADER') == '1':
        launch_args.extend(['--disable-gpu', '--use-gl=angle', '--use-angle=swiftshader'])
      b = await pw.chromium.launch(
        channel='msedge',
        args=launch_args,
      )
      context = await b.new_context(viewport=dict(width=1280, height=720))
      p = await context.new_page()
      p.on('pageerror', lambda e: print('PAGEERROR:', e))
      p.set_default_timeout(25000)

      sp = [
        dict(
          id=x, endpointId=x, name=x, sourceNamespace='win', volume=0.75, muted=False,
          channelRole='stereo', manualDelayMs=0, compensationDelayMs=0, connectionType='bluetooth',
          assetId='sony-tower' if 'Sony' in x else 'bose-compact',
          brand='Sony' if 'Sony' in x else 'Bose', model=x,
          stagePosition=dict(x=0, z=0, rotationY=0),
        )
        for x in ['Sony SRS-XP500', 'Bose Flex SE']
      ]
      await p.add_init_script(
        'if(!localStorage.syncbeat_3d_state_v1)localStorage.syncbeat_3d_state_v1=' + json.dumps(json.dumps(dict(speakers=sp))) + ';'
      )
      nav_qs = '?native=1' if NATIVE_PORT == 48731 else f'?native=1&nativePort={NATIVE_PORT}'
      await p.goto(f'http://127.0.0.1:{UI_PORT}/{nav_qs}')
      await p.locator('[data-native-connected="1"]').wait_for(timeout=20000)
      await p.get_by_test_id('primary-calibrate-btn').wait_for(timeout=15000)
      await p.wait_for_timeout(900)
      await p.screenshot(path='docs/screenshots/desktop-1280x720.png')

      # 1. Verify legacy Ear Calibration A/B still works
      await p.get_by_text('Cân loa A/B', exact=True).first.click()
      await p.get_by_text('Nghe A · -100 ms', exact=True).click()
      await p.get_by_text('Chọn A', exact=True).click()
      assert outputs['Bose Flex SE']['manualDelayMs'] == 100 and outputs['Sony SRS-XP500']['manualDelayMs'] == 0, outputs
      await p.get_by_text('Lưu cho cặp loa', exact=True).click()
      await p.wait_for_timeout(400)
      print('PASS legacy Ear A/B calibration preserved', flush=True)

      # 2. FLAC playback + Pause/Resume + single WebSocket
      await p.locator('input[type=file]').first.set_input_files(FLAC_PATH)
      for _ in range(40):
        if max(packets, default=0) > 0.01:
          break
        await p.wait_for_timeout(250)
      assert max(packets, default=0) > 0.01 and outputs['Bose Flex SE']['manualDelayMs'] == 100
      await p.get_by_text('Dừng', exact=True).first.click()
      await p.wait_for_timeout(450)
      prev_pkt_len = len(packets)
      await p.get_by_text('Phát', exact=True).first.click()
      for _ in range(25):
        if len(packets) > prev_pkt_len + 4 and max(packets[-15:], default=0) > 0.01:
          break
        await p.wait_for_timeout(150)
      assert len(ws_count) == 1 and max(packets[-20:], default=0) > 0.01, (len(ws_count), len(packets), prev_pkt_len)
      print('PASS FLAC pause/resume, single WebSocket', flush=True)

      # 3. Synthetic YouTube shared tab (no fake seek bar!)
      await p.get_by_text('YouTube', exact=True).first.click()
      await p.evaluate("""() => {
        navigator.mediaDevices.getDisplayMedia = async () => {
          const c = new AudioContext(), osc = c.createOscillator(), d = c.createMediaStreamDestination();
          osc.connect(d); osc.start(); await c.resume();
          window.mockTab = [c, osc, d]; return d.stream;
        }
      }""")
      prev_tab_len = len(packets)
      await p.get_by_text('Chia sẻ tab', exact=True).first.click()
      for _ in range(25):
        if len(packets) > prev_tab_len + 4 and max(packets[-15:], default=0) > 0.1:
          break
        await p.wait_for_timeout(150)
      assert len(ws_count) == 1 and max(packets[-20:], default=0) > 0.1, (len(ws_count), len(packets), prev_tab_len)
      print('PASS YouTube tab capture after FLAC, single WebSocket', flush=True)

      # 4. V3.1 One-Scan Hands-Free Calibration via REAL Relay + Simulated Live Mic!
      captured_session = {}
      async def on_response(resp):
        if '/api/sessions' in resp.url and resp.request.method == 'POST':
          try:
            captured_session.update(await resp.json())
          except Exception:
            pass
      p.on('response', on_response)

      await p.get_by_test_id('primary-calibrate-btn').click()
      await p.get_by_test_id('onescan-qr-box').wait_for(timeout=15000)
      for _ in range(30):
        if captured_session.get('sessionId'):
          break
        await p.wait_for_timeout(100)
      await p.wait_for_timeout(350)
      await p.screenshot(path='docs/screenshots/v31-pairing-qr.png')
      assert captured_session.get('sessionId'), 'Relay session was not created'
      phone_secret = captured_session['phoneUrl'].split('#s=')[1]
      sid = captured_session['sessionId']

      # Connect simulated iPhone over real WebSocket to real relay/server.mjs!
      async with aiohttp.ClientSession() as ws_http:
        async with ws_http.ws_connect(f'http://127.0.0.1:{RELAY_PORT}/ws?session={sid}') as pws:
          await pws.send_json(dict(type='auth', sessionId=sid, role='phone', secret=phone_secret, clientId='edge-sim-phone'))
          auth_ok = await pws.receive_json()
          assert auth_ok['type'] == 'auth_ok'

          pseq = 0
          async def psend(t, rid, extra=None):
            nonlocal pseq
            pseq += 1
            payload = dict(type=t, sessionId=sid, roundId=rid, revision=1, planVersion='syncbeat-plan-v3', sequence=pseq)
            if extra:
              payload.update(extra)
            await pws.send_json(payload)

          # iPhone taps "Bắt đầu cân loa" -> mic_ready + live meter!
          await psend('mic_ready', 0, dict(sampleRate=48000, agc='false', bluetoothHint=False))
          await psend('mic_level', 0, dict(rms=0.14, peak=0.28))

          # Wait for PC's automatic countdown -> probe_start (Round 1 Baseline)
          while True:
            msg = await pws.receive_json(timeout=10)
            if msg.get('type') == 'probe_start':
              assert msg['phase'] == 'baseline'
              r1_id = msg['roundId']
              break

          await psend('recording_started', r1_id, dict(phase='baseline'))
          await psend('mic_level', r1_id, dict(rms=0.22, peak=0.45))
          await p.wait_for_timeout(900)
          await p.screenshot(path='docs/screenshots/v31-measuring.png')

          # Send Round 1 Baseline acoustic report (+6 dB @ 80Hz, delta -64 ms, level +4.0 dB)
          await psend('report_v3', r1_id, dict(report=make_report(delta=-64, rel_level=4.0, peak80=-14.0)))

          # Wait for PC to automatically compute -> apply -> trigger Round 2 Verify on SAME open mic!
          while True:
            msg = await pws.receive_json(timeout=10)
            if msg.get('type') == 'probe_start':
              assert msg['phase'] == 'verify', f'Expected verify round, got {msg}'
              r2_id = msg['roundId']
              break

          await psend('recording_started', r2_id, dict(phase='verify'))
          await p.wait_for_timeout(600)
          # Send Round 2 Verified report (residual delay 1 ms, level 0.3 dB, peak reduced to -18.5 dB)
          await psend('report_v3', r2_id, dict(report=make_report(delta=1, rel_level=0.3, peak80=-18.5)))

          # Wait for PC's result_summary (which stops mic automatically on real iPhone!)
          while True:
            msg = await pws.receive_json(timeout=10)
            if msg.get('type') == 'result_summary':
              assert msg['verified'] is True, msg
              break

      # Verify BOTH baseline & verify filterMode probes hit Native Engine!
      probe_calls = [y for x, y in calls if x.endswith('sources/select') and y.get('signalKind') == 'phone-room-v3']
      assert any(c.get('filterMode') == 'baseline' for c in probe_calls), probe_calls
      assert any(c.get('filterMode') == 'verify' for c in probe_calls), probe_calls

      # Verify Result Screen ("Đã cân tại chỗ ngồi") + 3D Cutaway Room Designer immediately visible!
      await p.get_by_text('Đã cân tại chỗ ngồi', exact=False).first.wait_for(timeout=8000)
      await p.get_by_test_id('placement-advice-panel').wait_for(timeout=5000)
      await p.get_by_test_id('room-designer-3d').wait_for(timeout=5000)
      await p.wait_for_timeout(800)
      await p.screenshot(path='docs/screenshots/v31-result-placement.png')

      # Enable room dimensions + Sony near corner + trigger CKEY AI placement advice -> screenshot 3D + Ghost Arrow + Top-Down!
      await p.get_by_text('Sony sát góc', exact=True).click()
      await p.get_by_text('Nhập kích thước phòng', exact=True).click()
      await p.get_by_text('Hỏi AI CKEY', exact=True).click()
      await p.get_by_test_id('placement-ghost-arrow').wait_for(timeout=6000)
      await p.wait_for_timeout(500)
      await p.screenshot(path='docs/screenshots/v31-placement-map.png')

      # Toggle Room Designer to "Mặt bằng" (overhead view) and capture
      await p.get_by_text('Mặt bằng', exact=True).click()
      await p.wait_for_timeout(700)
      await p.screenshot(path='docs/screenshots/v31-room-topdown.png')
      await p.get_by_text('Góc nhìn 3D', exact=True).click()
      await p.wait_for_timeout(400)

      # Return to music -> verify "Chia sẻ lại tab" button AND Status Pill above dock!
      await p.get_by_text('Xong — Về nghe nhạc', exact=True).click()
      await p.get_by_test_id('room-status-pill').wait_for(timeout=5000)
      await p.get_by_text('Chia sẻ lại tab', exact=True).wait_for(timeout=5000)
      await p.get_by_test_id('room-status-pill').click()
      await p.get_by_test_id('room-preset-popover').wait_for(timeout=3000)
      await p.get_by_text('Bass sâu', exact=True).click()
      await p.wait_for_timeout(300)
      await p.screenshot(path='docs/screenshots/v31-main-calibrated.png')
      print('PASS v3.1 One-Scan Live Mic Baseline->Verify, Placement AI + Ghost Arrow, Status Pill, and YouTube Reshare', flush=True)

      # 5. Settings -> AI & Kết nối screenshot (DPAPI CKEY + HTTPS Relay)
      await p.get_by_label('Mở cài đặt').click()
      await p.get_by_text('AI & Kết nối', exact=True).click()
      await p.get_by_test_id('settings-ckey-panel').wait_for(timeout=4000)
      await p.wait_for_timeout(250)
      await p.screenshot(path='docs/screenshots/v31-settings-ai-relay.png')
      await p.get_by_label('Đóng cài đặt').click()

      # 6. Error state screenshot (MIC_DENIED)
      captured_session.clear()
      await p.get_by_test_id('primary-calibrate-btn').click()
      await p.get_by_test_id('onescan-qr-box').wait_for(timeout=15000)
      for _ in range(30):
        if captured_session.get('sessionId'):
          break
        await p.wait_for_timeout(100)
      sid2 = captured_session['sessionId']
      sec2 = captured_session['phoneUrl'].split('#s=')[1]
      async with aiohttp.ClientSession() as ws_http:
        async with ws_http.ws_connect(f'http://127.0.0.1:{RELAY_PORT}/ws?session={sid2}') as pws2:
          await pws2.send_json(dict(type='auth', sessionId=sid2, role='phone', secret=sec2, clientId='edge-sim-err'))
          await pws2.receive_json()
          await pws2.send_json(dict(
            type='error', sessionId=sid2, roundId=0, revision=1, planVersion='syncbeat-plan-v3', sequence=1,
            code='MIC_DENIED', message='Bạn chưa cấp quyền micro trên Safari.'
          ))
      await p.get_by_text('Bạn chưa cấp quyền micro', exact=False).first.wait_for(timeout=6000)
      await p.screenshot(path='docs/screenshots/v31-error-state.png')
      await p.get_by_label('Đóng cửa sổ cân loa').click()

      # 7. Responsive desktop viewports (1920x1080, 1366x768, 900x660) + DPI 150%
      for w, h in [(1920, 1080), (1366, 768), (900, 660)]:
        await p.set_viewport_size(dict(width=w, height=h))
        await p.wait_for_timeout(350)
        await p.screenshot(path=f'docs/screenshots/desktop-{w}x{h}.png')

      dpi_ctx = await b.new_context(viewport=dict(width=1280, height=720), device_scale_factor=1.5)
      dpi_page = await dpi_ctx.new_page()
      await dpi_page.add_init_script(
        'localStorage.syncbeat_3d_state_v1=' + json.dumps(json.dumps(dict(speakers=sp))) + ';'
      )
      await dpi_page.goto(f'http://127.0.0.1:{UI_PORT}/?native=1')
      await dpi_page.get_by_test_id('primary-calibrate-btn').wait_for(timeout=12000)
      await dpi_page.wait_for_timeout(500)
      await dpi_page.screenshot(path='docs/screenshots/desktop-1280x720-dpi150.png')
      await dpi_ctx.close()

      # 8. Real iPhone Live-Mic & LAN Fallback UI screenshots (390x844 & 375x667)
      async with aiohttp.ClientSession() as http_c:
        async with http_c.post(
          f'http://127.0.0.1:{RELAY_PORT}/api/sessions',
          json=dict(speakerA='Sony SRS-XP500', speakerB='Bose Flex SE'),
        ) as r:
          live_sess = await r.json()

      phone_live = await context.new_page()
      await phone_live.set_viewport_size(dict(width=390, height=844))
      await phone_live.goto(live_sess['phoneUrl'])
      await phone_live.get_by_role('button', name='Bắt đầu cân loa').wait_for(timeout=6000)
      await phone_live.wait_for_timeout(400)
      await phone_live.screenshot(path='docs/screenshots/iphone-live-390x844.png')
      await phone_live.set_viewport_size(dict(width=375, height=667))
      await phone_live.wait_for_timeout(250)
      await phone_live.screenshot(path='docs/screenshots/iphone-live-375x667.png')

      phone_lan = await context.new_page()
      await phone_lan.set_viewport_size(dict(width=390, height=844))
      await phone_lan.route('**/state', lambda r: r.fulfill(json={'round': lan_round['id'], 'done': False, 'mode': 'v3-room', 'positionIndex': 0, 'totalPositions': 1, 'speakerA': 'Sony SRS-XP500', 'speakerB': 'Bose Flex SE', 'recordSec': 20}))
      await phone_lan.goto(f'http://127.0.0.1:{UI_PORT}/phone.html')
      await phone_lan.get_by_role('heading', name='Chế độ nhập bản thu').wait_for(timeout=6000)
      await phone_lan.screenshot(path='docs/screenshots/iphone-lan-390x844.png')

      relay_enabled['url']=''
      lan_ctx=await b.new_context(viewport=dict(width=1280,height=720))
      # Simulate offline / unreachable public HTTPS Relay so Priority #4 (LAN HTTP fallback) is exercised cleanly
      await lan_ctx.route(lambda url: 'workers.dev' in url, lambda r: r.abort())
      pc=await lan_ctx.new_page()
      await pc.add_init_script('localStorage.syncbeat_3d_state_v1='+json.dumps(json.dumps(dict(speakers=sp)))+';')
      await pc.goto(f'http://127.0.0.1:{UI_PORT}/{nav_qs}')
      await pc.get_by_test_id('primary-calibrate-btn').wait_for(timeout=15000)
      await pc.wait_for_timeout(1500)
      await pc.get_by_test_id('primary-calibrate-btn').click()
      await pc.get_by_test_id('onescan-qr-box').wait_for(timeout=12000)
      assert lan_round['id']==0
      assert await phone_lan.locator('#file-fields').evaluate('(el)=>el.disabled')
      await pc.get_by_text('Phát chuỗi đo gốc',exact=False).first.click()
      await phone_lan.wait_for_function("!document.querySelector('#file-fields').disabled",timeout=8000)
      assert lan_round['id']==1
      await pc.get_by_text('Đang phát chuỗi đo',exact=False).first.wait_for(timeout=15000)
      await pc.get_by_text('Phát chuỗi đo gốc',exact=False).first.wait_for(timeout=30000)
      lan_round['reading']=make_report(-64,3.8,-14.0)
      await pc.get_by_text('Đo kiểm chứng (Lượt 2)',exact=True).first.wait_for(timeout=13000)
      print('PASS LAN starts at round zero, enables phone controls, ingests reportV3',flush=True)
      await lan_ctx.close()
      await b.close()
      print('ALL EDGE V3.1 E2E & SCREENSHOTS PASSED!', flush=True)
  finally:
    shutting_down['flag'] = True
    relay_proc.terminate()
    try:
      relay_proc.wait(timeout=3)
    except Exception:
      relay_proc.kill()
    for r in runners:
      await r.cleanup()
    if os.path.exists(FLAC_PATH) and FLAC_PATH == 'song.flac':
      try:
        os.remove(FLAC_PATH)
      except Exception:
        pass

asyncio.run(main())
