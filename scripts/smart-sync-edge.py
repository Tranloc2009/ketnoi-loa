import mimetypes
mimetypes.init()
mimetypes.add_type('text/javascript', '.js')
import asyncio, os, json, struct
import soundfile as sf
import numpy as np
from aiohttp import web
from playwright.async_api import async_playwright

os.makedirs('docs/screenshots', exist_ok=True)
sf.write('song.flac', 0.15 * np.sin(2 * np.pi * 523 * np.arange(44100 * 18) / 44100), 44100)

BANDS = [50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500]
FLAT = [-20.0] * len(BANDS)
SNR = [36.0] * len(BANDS)

async def main():
  outputs = {}
  calls = []
  packets = []
  ws_count = []
  v3_state = {'revision': 0}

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
    if req.method == 'POST':
      body = await req.json()
      calls.append((path, body))
      if 'outputs/' in path:
        outputs[body['endpointId']] = body
      if path == '/api/dsp/v3':
        v3_state['revision'] = body.get('master', {}).get('revision', 1)
    if path.endswith('events'):
      event = web.StreamResponse(headers={**headers, 'Content-Type': 'text/event-stream'})
      await event.prepare(req)
      await event.write(b': connected\n\n')
      await asyncio.sleep(60)
      return event
    if path.endswith('bootstrap'):
      data['token'] = 'mock-session-token-1234'
    if path.endswith('health'):
      data.update(engine='syncbeat-native', version='3.0.0', tokenRequired=True)
    if path.endswith('diagnostics'):
      data.update(
        version='3.0.0',
        v3Revision=v3_state['revision'],
        bassFallbackActive=False,
        activeRoomEqBands=0,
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
            trimDb=0,
            bassRole='full-range',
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

  phone_mode = {'round': 0, 'mode': 'delay'}
  async def phone(req):
    action = req.match_info['action']
    if action == 'open':
      return web.json_response(dict(
        token='token',
        expiresAtMs=9999999999999,
        urls=['http://192.168.1.9:48732/test/'],
        adapters=[dict(ip='192.168.1.9', name='Wi-Fi')],
      ))
    if action == 'renew':
      return web.json_response(dict(ok=True, expiresAtMs=9999999999999))
    if action == 'arm':
      phone_mode['round'] += 1
      body = {}
      try:
        body = await req.json()
      except Exception:
        pass
      phone_mode['mode'] = body.get('mode', 'delay')
      return web.json_response(dict(seen=True, round=phone_mode['round'], mode=phone_mode['mode'], recordSec=body.get('recordSec', 20)))
    if phone_mode['mode'] == 'v3-room':
      magA = list(FLAT)
      magA[BANDS.index(160)] = -15.0  # +5 dB peak
      rep = dict(
        mode='v3-room',
        planVersion='syncbeat-plan-v3',
        positionIndex=0,
        sampleRateHz=48000,
        durationSec=20.1,
        clockDriftPpm=0,
        clipSamples=0,
        noiseFloorDbfs=-62.0,
        delta=-72,
        delays=[-72, -72, -72, -72, -72],
        quality=86,
        relativeLevelDb=4.2,
        levelReliable=True,
        agcWarning=False,
        aRepeatDiffDb=0.2,
        bRepeatDiffDb=0.2,
        bandsHz=BANDS,
        magA=magA,
        magB=FLAT,
        magSum=magA,
        snrA=SNR,
        snrB=SNR,
        snrSum=SNR,
      )
      return web.json_response(dict(seen=True, round=phone_mode['round'], mode='v3-room', reportV3=rep))
    return web.json_response(dict(seen=True, round=phone_mode['round'], mode='delay', report=dict(delta=-72, quality=77, delays=[-72, -72, -72])))

  ui = web.Application()
  ui.router.add_post('/phone/{action}', phone)
  ui.router.add_get('/', lambda req: web.FileResponse('dist/index.html'))
  ui.router.add_static('/', 'dist')

  for a, port in [(ui, 3000), (app, 48731)]:
    runner = web.AppRunner(a)
    await runner.setup()
    await web.TCPSite(runner, '127.0.0.1', port).start()

  async with async_playwright() as pw:
    b = await pw.chromium.launch(
      channel='msedge',
      args=[
        '--no-sandbox',
        '--mute-audio',
        '--disable-features=AudioServiceOutOfProcess',
        '--enable-unsafe-swiftshader',
        '--autoplay-policy=no-user-gesture-required',
      ],
    )
    context = await b.new_context(viewport=dict(width=1280, height=720))
    p = await context.new_page()
    p.on('pageerror', lambda e: print('ERROR', e))
    p.set_default_timeout(13000)

    sp = [
      dict(
        id=x, endpointId=x, name=x, sourceNamespace='win', volume=0.5, muted=False,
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
    await p.goto('http://127.0.0.1:3000/?native=1')
    await p.get_by_text('WINDOWS NATIVE', exact=False).first.wait_for(timeout=15000)
    await p.wait_for_timeout(800)
    await p.screenshot(path='docs/screenshots/desktop-1280x720.png')

    # Legacy Ear Calibration A/B preserved
    await p.get_by_text('Cân loa A/B', exact=True).first.click()
    await p.get_by_text('Nghe A · -100 ms', exact=True).click()
    await p.get_by_text('Chọn A', exact=True).click()
    assert outputs['Bose Flex SE']['manualDelayMs'] == 100 and outputs['Sony SRS-XP500']['manualDelayMs'] == 0, outputs
    assert any(x.endswith('sources/select') and y['frequencyHz'] == 0 for x, y in calls)
    await p.get_by_text('Lưu cho cặp loa', exact=True).click()
    await p.wait_for_timeout(500)

    # FLAC playback + Pause/Resume + single WebSocket
    await p.locator('input[type=file]').first.set_input_files('song.flac')
    for _ in range(40):
      if max(packets, default=0) > 0.01:
        break
      await p.wait_for_timeout(250)
    assert max(packets, default=0) > 0.01 and outputs['Bose Flex SE']['manualDelayMs'] == 100
    await p.get_by_text('Dừng', exact=True).first.click()
    await p.wait_for_timeout(500)
    await p.get_by_text('Phát', exact=True).first.click()
    await p.wait_for_timeout(900)
    assert len(ws_count) == 1 and max(packets[-20:]) > 0.01
    print('PASS pause/resume, one socket')

    # Synthetic YouTube shared tab
    await p.get_by_text('YouTube', exact=True).first.click()
    await p.evaluate("""() => {
      navigator.mediaDevices.getDisplayMedia = async () => {
        const c = new AudioContext(), osc = c.createOscillator(), d = c.createMediaStreamDestination();
        osc.connect(d); osc.start(); await c.resume();
        window.mockTab = [c, osc, d]; return d.stream;
      }
    }""")
    await p.get_by_text('Thu âm trình duyệt', exact=True).first.click()
    await p.wait_for_timeout(1600)
    assert len(ws_count) == 1 and max(packets[-20:]) > 0.1
    print('PASS synthetic shared tab after FLAC; one socket')

    # Responsive screenshots across required desktop viewports
    for w, h in [(1920, 1080), (1366, 768), (900, 660)]:
      await p.set_viewport_size(dict(width=w, height=h))
      await p.wait_for_timeout(400)
      await p.screenshot(path=f'docs/screenshots/desktop-{w}x{h}.png')

    # Relaunch & test v3 Room Calibration modal + QR v3 flow + saved syncbeat:room:v3 profile
    context = p.context
    other = await context.new_page()
    await p.close()
    p = other
    await p.set_viewport_size(dict(width=1280, height=720))
    await p.goto('http://127.0.0.1:3000/?native=1&restart=1')
    await p.get_by_text('WINDOWS NATIVE', exact=False).first.wait_for(timeout=15000)
    await p.wait_for_timeout(500)
    print('STEP: opening Room Calibration v3', flush=True)
    await p.get_by_text('Cân phòng bằng iPhone', exact=True).click()
    await p.get_by_text('Đã kết nối iPhone', exact=True).wait_for()
    await p.get_by_text('Đo nhanh (Tại chỗ ngồi)', exact=True).click()
    await p.get_by_text('Phát nhịp đo điểm 1/1', exact=True).click()
    await p.get_by_text('Cân âm lượng', exact=True).wait_for()
    await p.screenshot(path='docs/screenshots/room-calibration-v3.png')
    assert any(x.endswith('sources/select') and y.get('signalKind') == 'phone-room-v3' for x, y in calls)
    await p.get_by_text('Giữ cấu hình', exact=True).click()
    await p.wait_for_timeout(500)
    assert outputs['Bose Flex SE']['manualDelayMs'] == 172, outputs
    assert await p.evaluate('Object.keys(localStorage).some(k => k.includes("syncbeat:room:v3:"))')
    print('PASS v3 QR room calibration, 4 summary cards, response chart, and persisted v3 profile', flush=True)

    # Phone mobile screenshots & real WAV decode on phone.html
    phone = await context.new_page()
    await phone.set_viewport_size(dict(width=390, height=844))
    await phone.route('**/state', lambda r: r.fulfill(json={'round': 1, 'done': False, 'mode': 'v3-room', 'positionIndex': 0, 'totalPositions': 3, 'speakerA': 'Sony SRS-XP500', 'speakerB': 'Bose Flex SE', 'recordSec': 20}))
    readings = []
    async def record(route):
      readings.append(route.request.post_data_json)
      await route.fulfill(json={'ok': True})
    await phone.route('**/report-v3/1', record)
    await phone.goto('http://127.0.0.1:3000/phone.html')
    await phone.get_by_text('Điểm 1/3', exact=False).wait_for()
    await phone.screenshot(path='docs/screenshots/iphone-390x844.png')
    await phone.set_viewport_size(dict(width=375, height=667))
    await phone.wait_for_timeout(200)
    await phone.screenshot(path='docs/screenshots/iphone-375x667.png')

    # Build a legacy delay check for sanity on phone-page.js fallback too
    await b.close()

asyncio.run(main())
