// SYNCBEAT 3D v3.1 — Dual-mode iPhone client:
//   Mode A (Live Mic): HTTPS secure context + WSS Relay (/p/<sessionId>#s=<secret>)
//     -> One tap "Bắt đầu cân loa" -> getUserMedia + AudioWorklet -> hands-free Baseline + Verify -> stops mic!
//   Mode B (File Fallback): HTTP LAN (PhoneLink.cs) -> clearly labeled "Chế độ nhập bản thu" (M4A/WAV/video).

(function () {
  'use strict';

  const stepPill = document.querySelector('#step');
  const titleEl = document.querySelector('#title');
  const placementEl = document.querySelector('#placement');
  const speakersEl = document.querySelector('#speakers');

  // Detect Relay Live mode from URL path `/p/<sessionId>/` + fragment `#s=<secret>`
  const relayMatch = /^\/p\/([a-f0-9]{16,64})\//i.exec(location.pathname);
  const hashSecret = new URLSearchParams(location.hash.replace(/^#/, '')).get('s') || '';
  const isRelayUrl = Boolean(relayMatch && hashSecret);

  // Immediately scrub pairing secret from address bar history so it isn't leaked by screenshots/copying
  if (isRelayUrl && history.replaceState) {
    try { history.replaceState(null, '', location.pathname); } catch {}
  }

  function renderSpeakers(a, b) {
    if (!a && !b) return;
    speakersEl.innerHTML = '';
    for (const [tag, name] of [['A', a], ['B', b]]) {
      if (!name) continue;
      const chip = document.createElement('span');
      chip.className = 'chip';
      chip.textContent = `${tag}: ${name}`;
      speakersEl.appendChild(chip);
    }
  }

  function analyzeInWorker(samples, rate, targetMode, targetPos) {
    return new Promise((resolve, reject) => {
      const runMain = () => {
        try {
          resolve(
            targetMode === 'v3-room'
              ? syncbeatAnalyzeRoomV3(samples, rate, { positionIndex: targetPos })
              : syncbeatMeasure(samples, rate)
          );
        } catch (e) {
          reject(e);
        }
      };
      if (typeof Worker !== 'function') return runMain();
      let worker;
      try { worker = new Worker('phone-worker.js'); } catch { return runMain(); }
      const timer = setTimeout(() => {
        worker.terminate();
        reject(Error('Phân tích quá thời gian. Hãy thử đo lại.'));
      }, 25000);
      worker.onmessage = (ev) => {
        clearTimeout(timer);
        worker.terminate();
        const d = ev.data || {};
        if (d.ok) resolve(d.report);
        else reject(Error(d.error || 'Không phân tích được tín hiệu đo.'));
      };
      worker.onerror = () => {
        clearTimeout(timer);
        worker.terminate();
        runMain();
      };
      worker.postMessage({ samples, rate, mode: targetMode, positionIndex: targetPos });
    });
  }

  // =========================================================================
  // MODE A: HTTPS + WSS LIVE MICROPHONE (ONE-SCAN HANDS-FREE)
  // =========================================================================
  if (isRelayUrl) {
    const livePanel = document.querySelector('#live-panel');
    const stateEl = document.querySelector('#state');
    const infoEl = document.querySelector('#info');
    const meterBox = document.querySelector('#meter-box');
    const meterFill = document.querySelector('#meter-fill');
    const meterDb = document.querySelector('#meter-db');
    const heroReady = document.querySelector('#hero-ready');
    const verifiedCheck = document.querySelector('#verified-check');
    const progressBox = document.querySelector('#progress-box');
    const ringArc = document.querySelector('#ring-arc');
    const ringImg = document.querySelector('#ring-img');
    const progressPctEl = document.querySelector('#progress-pct');
    const phaseLabel = document.querySelector('#phase-label');
    const phaseEta = document.querySelector('#phase-eta');
    const resultBox = document.querySelector('#result-box');
    const curveBox = document.querySelector('#curve-box');
    const curveSvg = document.querySelector('#curve-svg');
    const statList = document.querySelector('#stat-list');
    const btnStart = document.querySelector('#btn-start-live');
    const btnStop = document.querySelector('#btn-stop-live');
    let lastBaselineReport = null;
    let lastVerifyReport = null;
    let ringTicker = null;

    livePanel.classList.remove('hidden');

    const sessionId = relayMatch[1];
    const clientId = 'ph-' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
    const wsProto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${wsProto}//${location.host}/ws?session=${sessionId}`;

    let ws = null;
    let wsAuthed = false;
    let seq = 0;
    let currentRoundId = 0;
    let currentRevision = 0;
    let currentPos = 0;
    let stopped = false;
    let reconnectTimer = null;
    let pingTimer = null;

    // Live audio capture handles (strictly bounded max 25 s buffer!)
    let mediaStream = null;
    let audioCtx = null;
    let micSource = null;
    let workletNode = null;
    let legacyNode = null;
    let recordingActive = false;
    let capturedChunks = [];
    let capturedSamples = 0;
    let maxCaptureSamples = 48000 * 25;
    let captureSampleRate = 48000;
    let lastMeterSentAt = 0;
    let micStableFrames = 0;
    let micReadySent = false;
    let micInfo = { sampleRate: 48000, agc: 'unknown', ns: 'unknown', aec: 'unknown', bluetoothHint: false };
    let recordStopTimer = null;
    let micFrameWatchdog = null;

    const setInfo = (msg, cls = '') => {
      infoEl.textContent = msg;
      infoEl.className = cls;
    };

    const setProgress = (pct, label, eta = '', speakerAsset = null) => {
      const clamped = Math.max(0, Math.min(100, Math.round(pct)));
      heroReady.classList.add('hidden');
      progressBox.classList.remove('hidden');
      if (ringArc) ringArc.style.strokeDashoffset = String(628.3 * (1 - clamped / 100));
      if (progressPctEl) progressPctEl.textContent = `${clamped}%`;
      if (speakerAsset && ringImg) ringImg.src = speakerAsset;
      phaseLabel.textContent = label;
      phaseEta.textContent = eta;
    };

    const renderResponseSvg = (beforeMag, afterMag) => {
      if (!curveSvg || !Array.isArray(beforeMag) || beforeMag.length < 4) return;
      const anchor = (arr) => {
        const slice = arr.slice(8, 17).filter((v) => typeof v === 'number' && v > -85).sort((a, b) => a - b);
        return slice.length ? slice[Math.floor(slice.length / 2)] : -20;
      };
      const toPath = (arr) => {
        const a = anchor(arr);
        return arr
          .map((v, i) => {
            const x = 10 + (i / (arr.length - 1)) * 300;
            const rel = Math.max(-12, Math.min(12, v - a));
            const y = 56 - (rel / 12) * 44;
            return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
          })
          .join(' ');
      };
      let grid = '';
      for (let y = 20; y <= 92; y += 18) {
        grid += `<line x1="8" y1="${y}" x2="312" y2="${y}" stroke="rgba(255,255,255,0.07)" stroke-width="1"/>`;
      }
      for (let x = 40; x <= 280; x += 48) {
        grid += `<line x1="${x}" y1="8" x2="${x}" y2="104" stroke="rgba(255,255,255,0.06)" stroke-width="1"/>`;
      }
      const pBefore = `<path d="${toPath(beforeMag)}" fill="none" stroke="rgba(245,242,235,0.42)" stroke-width="1.6"/>`;
      const pAfter = Array.isArray(afterMag) && afterMag.length === beforeMag.length
        ? `<path d="${toPath(afterMag)}" fill="none" stroke="#FFB55C" stroke-width="2.4"/>`
        : '';
      curveSvg.innerHTML = grid + pBefore + pAfter;
      curveBox.classList.remove('hidden');
    };

    function sendRelay(type, payload = {}) {
      if (!ws || ws.readyState !== WebSocket.OPEN) return false;
      seq += 1;
      ws.send(JSON.stringify({
        type,
        sessionId,
        roundId: currentRoundId,
        revision: currentRevision,
        planVersion: 'syncbeat-plan-v3',
        sequence: seq,
        ...payload,
      }));
      return true;
    }

    function stopMicrophoneTracks() {
      recordingActive = false;
      clearTimeout(recordStopTimer);
      recordStopTimer = null;
      clearTimeout(micFrameWatchdog);
      micFrameWatchdog = null;
      capturedChunks = [];
      capturedSamples = 0;
      micReadySent = false;
      try { workletNode?.port.postMessage({ type: 'stop_record' }); } catch {}
      try { workletNode?.disconnect(); } catch {}
      try { legacyNode?.disconnect(); } catch {}
      try { micSource?.disconnect(); } catch {}
      workletNode = null;
      legacyNode = null;
      micSource = null;
      if (mediaStream) {
        for (const t of mediaStream.getTracks()) {
          try { t.stop(); } catch {}
        }
        mediaStream = null;
      }
      if (audioCtx) {
        try { void audioCtx.close(); } catch {}
        audioCtx = null;
      }
      meterFill.style.width = '0%';
      meterDb.textContent = 'Đã tắt mic';
    }

    function mergeCapturedBuffer() {
      const out = new Float32Array(capturedSamples);
      let off = 0;
      for (const c of capturedChunks) {
        out.set(c, off);
        off += c.length;
      }
      capturedChunks = [];
      capturedSamples = 0;
      return out;
    }

    function pushPcmChunk(chunk) {
      if (!recordingActive) return;
      const room = maxCaptureSamples - capturedSamples;
      if (room <= 0) return;
      const slice = chunk.length <= room ? chunk : chunk.subarray(0, room);
      capturedChunks.push(slice);
      capturedSamples += slice.length;
    }

    function handleMeter(rms, peak) {
      const db = rms > 1e-6 ? Math.round(20 * Math.log10(rms)) : -96;
      const pct = Math.max(0, Math.min(100, Math.round(((db + 65) / 60) * 100)));
      meterFill.style.width = pct + '%';
      meterDb.textContent = db > -90 ? `${db} dBFS` : 'Yên tĩnh';

      if (!micReadySent) {
        micStableFrames++;
        if (micStableFrames >= 4 && wsAuthed && sendRelay('mic_ready', {
          sampleRate: micInfo.sampleRate,
          agc: micInfo.agc,
          ns: micInfo.ns,
          aec: micInfo.aec,
          bluetoothHint: micInfo.bluetoothHint,
        })) {
          clearTimeout(micFrameWatchdog);
          micFrameWatchdog = null;
          micReadySent = true;
          stateEl.textContent = 'Micro đã sẵn sàng';
          stepPill.textContent = 'Đang chờ PC…';
          setInfo('Đặt iPhone xuống ngang tai và giữ yên. Hệ thống sẽ tự đo 2 lượt.', 'ok');
        }
      }

      const now = Date.now();
      if (now - lastMeterSentAt >= 280) {
        lastMeterSentAt = now;
        sendRelay('mic_level', {
          rms: Math.round(rms * 10000) / 10000,
          peak: Math.round(peak * 10000) / 10000,
        });
      }
    }

    async function startLiveMic() {
      if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setInfo('Trình duyệt không ở chế độ HTTPS an toàn nên Safari không cho mở micro trực tiếp.', 'err');
        return;
      }
      btnStart.disabled = true;
      stateEl.textContent = 'Đang xin quyền micro…';
      setInfo('Bấm “Cho phép” nếu Safari hỏi quyền truy cập micro.');

      try {
        mediaStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: false,
            autoGainControl: false,
            noiseSuppression: false,
            channelCount: 1,
          },
          video: false,
        });
        const track = mediaStream.getAudioTracks()[0];
        if (!track) throw Error('Không tìm thấy luồng micro trên điện thoại.');

        const st = typeof track.getSettings === 'function' ? track.getSettings() : {};
        const label = (track.label || '').toLowerCase();
        const btHint = /airpods|bluetooth|hands-free|headset|earbuds/.test(label);
        micInfo = {
          sampleRate: st.sampleRate || 48000,
          agc: typeof st.autoGainControl === 'boolean' ? String(st.autoGainControl) : 'unknown',
          ns: typeof st.noiseSuppression === 'boolean' ? String(st.noiseSuppression) : 'unknown',
          aec: typeof st.echoCancellation === 'boolean' ? String(st.echoCancellation) : 'unknown',
          bluetoothHint: btHint,
        };
        if (btHint) {
          sendRelay('phone_warning', { code: 'BLUETOOTH_MIC', message: 'Phát hiện micro tai nghe Bluetooth/AirPods; nên tháo tai nghe để dùng micro trên iPhone.' });
        }

        track.addEventListener('ended', () => {
          if (stopped) return;
          stopMicrophoneTracks();
          stateEl.textContent = 'Micro bị gián đoạn';
          setInfo('Micro đã bị ngắt (cuộc gọi hoặc thiết bị khác chiếm quyền). Chạm Bắt đầu để đo lại.', 'err');
          btnStart.classList.remove('hidden');
          btnStart.disabled = false;
          btnStop.classList.add('hidden');
          sendRelay('error', { code: 'MIC_ENDED', message: 'Micro trên iPhone đã bị ngắt.' });
        });

        const Ctx = window.AudioContext || window.webkitAudioContext;
        audioCtx = new Ctx({ sampleRate: 48000 });
        if (audioCtx.state === 'suspended') await audioCtx.resume();
        captureSampleRate = audioCtx.sampleRate;
        micInfo.sampleRate = captureSampleRate;
        maxCaptureSamples = Math.round(captureSampleRate * 25);

        audioCtx.onstatechange = () => {
          if (audioCtx && audioCtx.state === 'suspended' && !stopped) {
            void audioCtx.resume().catch(() => {});
            sendRelay('phone_warning', { code: 'AUDIO_SUSPENDED', message: 'Safari tạm dừng thu âm — giữ màn hình sáng.' });
          }
        };

        micSource = audioCtx.createMediaStreamSource(mediaStream);
        let workletLoaded = false;
        if (audioCtx.audioWorklet) {
          try {
            await audioCtx.audioWorklet.addModule('phone-live-worklet.js');
            workletNode = new AudioWorkletNode(audioCtx, 'syncbeat-mic-capture', {
              numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1,
            });
            workletNode.port.onmessage = (ev) => {
              const d = ev.data || {};
              if (d.type === 'meter') handleMeter(d.rms, d.peak);
              else if (d.type === 'pcm') pushPcmChunk(d.samples);
            };
            micSource.connect(workletNode);
            workletNode.connect(audioCtx.destination); // worklet outputs silence
            workletLoaded = true;
          } catch {
            workletNode = null;
            workletLoaded = false;
          }
        }
        if (!workletLoaded) {
          // Graceful fallback if AudioWorklet is unavailable or blocked on an older Safari build
          legacyNode = audioCtx.createScriptProcessor(2048, 1, 1);
          legacyNode.onaudioprocess = (ev) => {
            const ch = ev.inputBuffer.getChannelData(0);
            let sum = 0, pk = 0;
            for (let i = 0; i < ch.length; i++) {
              const a = Math.abs(ch[i]);
              sum += ch[i] * ch[i];
              if (a > pk) pk = a;
            }
            handleMeter(Math.sqrt(sum / ch.length), pk);
            if (recordingActive) pushPcmChunk(Float32Array.from(ch));
          };
          micSource.connect(legacyNode);
          legacyNode.connect(audioCtx.destination);
        }

        micStableFrames = 0;
        micReadySent = false;
        clearTimeout(micFrameWatchdog);
        micFrameWatchdog = setTimeout(() => {
          if (stopped || micReadySent) return;
          if (audioCtx && audioCtx.state === 'suspended') {
            void audioCtx.resume().catch(() => {});
          }
          if (micStableFrames < 4) {
            stopMicrophoneTracks();
            btnStart.classList.remove('hidden');
            btnStart.disabled = false;
            btnStop.classList.add('hidden');
            const msg = 'Micro chưa trả tín hiệu âm thanh. Kiểm tra quyền Micro trên Safari hoặc tắt ứng dụng khác đang dùng mic rồi thử lại.';
            stateEl.textContent = 'Micro chưa có tín hiệu';
            setInfo(msg, 'err');
            sendRelay('error', { code: 'MIC_NO_SIGNAL', message: msg });
          }
        }, 4500);
        meterBox.classList.remove('hidden');
        btnStart.classList.add('hidden');
        btnStop.classList.remove('hidden');
        stateEl.textContent = 'Đang ổn định micro…';
      } catch (err) {
        stopMicrophoneTracks();
        btnStart.disabled = false;
        const denied = err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError');
        const msg = denied
          ? 'Bạn chưa cấp quyền micro. Vào biểu tượng aA trên Safari → Cài đặt trang web → Micro → Cho phép.'
          : (err && err.message ? err.message : 'Không mở được micro trên iPhone.');
        stateEl.textContent = 'Chưa mở được micro';
        setInfo(msg, 'err');
        sendRelay('error', { code: denied ? 'MIC_DENIED' : 'MIC_FAILED', message: msg });
      }
    }

    async function finishRecordingAndAnalyze(roundId, posIdx) {
      if (!recordingActive) return;
      recordingActive = false;
      clearTimeout(recordStopTimer);
      try { workletNode?.port.postMessage({ type: 'stop_record' }); } catch {}
      // Allow final AudioWorklet chunk (~60 ms) to flush
      await new Promise((r) => setTimeout(r, 80));
      const samples = mergeCapturedBuffer();
      setProgress(75, 'Đang phân tích tín hiệu trên iPhone…');
      setInfo('Không cần chạm — đang tách độ trễ, mức và đáp tuyến…');
      try {
        const report = await analyzeInWorker(samples, captureSampleRate, 'v3-room', posIdx);
        clearInterval(ringTicker);
        ringTicker = null;
        if (!lastBaselineReport) lastBaselineReport = report;
        else lastVerifyReport = report;
        currentRoundId = roundId;
        sendRelay('report_v3', { report });
        setProgress(lastVerifyReport ? 94 : 48, 'Đã gửi số đo về PC', `Lệch ${Math.abs(report.delta)} ms`);
      } catch (err) {
        const msg = err && err.message ? err.message : 'Bản thu chưa đủ rõ.';
        setInfo(msg, 'warn');
        sendRelay('error', { code: 'ANALYSIS_FAILED', message: msg });
      }
    }

    function handleRelayMessage(msg) {
      if (msg.type === 'auth_ok') {
        wsAuthed = true;
        renderSpeakers(msg.speakerA, msg.speakerB);
        stepPill.textContent = msg.peerConnected ? 'Đã ghép PC' : 'Chờ PC';
        if (msg.peerConnected) stepPill.classList.add('ok');
        stateEl.textContent = 'Sẵn sàng cân loa';
        return;
      }
      if (msg.type === 'peer_status') {
        if (msg.peer === 'pc' && !msg.connected && !stopped) {
          setInfo('Kết nối PC tạm gián đoạn — đang chờ nối lại…', 'warn');
        } else if (msg.peer === 'pc' && msg.connected) {
          stepPill.textContent = 'Đã ghép PC';
          stepPill.classList.add('ok');
        }
        return;
      }
      if (msg.type === 'countdown') {
        const sec = msg.seconds ?? 3;
        stepPill.textContent = 'Giữ yên…';
        stateEl.textContent = `Bắt đầu sau ${sec} giây`;
        setProgress(12, 'Giữ yên điện thoại, không nói chuyện', `${sec}s`);
        setInfo('Chuỗi đo hoàn toàn tự động. Không cần chạm máy.');
        return;
      }
      if (msg.type === 'probe_start') {
        currentRoundId = msg.roundId;
        currentRevision = msg.revision;
        currentPos = msg.positionIndex || 0;
        const durSec = Number(msg.durationSec) || 17.8;
        const isVerify = msg.phase === 'verify';
        capturedChunks = [];
        capturedSamples = 0;
        recordingActive = true;
        try { workletNode?.port.postMessage({ type: 'start_record' }); } catch {}
        sendRelay('recording_started', { phase: msg.phase || 'baseline' });
        stepPill.textContent = isVerify ? 'Lượt 2 · Kiểm chứng' : 'Lượt 1 · Đo gốc';
        titleEl.textContent = isVerify ? 'Đang kiểm chứng' : 'Đang đo Sony';
        stateEl.textContent = isVerify ? 'Đo lại sau khi áp cấu hình mới' : 'Chuỗi đo tự động hai loa';
        placementEl.classList.add('hidden');
        setProgress(isVerify ? 54 : 14, 'Giữ yên điện thoại', `~${Math.ceil(durSec)}s`, 'assets/iphone-sony.png');
        const roundStart = Date.now();
        clearInterval(ringTicker);
        ringTicker = setInterval(() => {
          const el = (Date.now() - roundStart) / 1000;
          const frac = Math.min(1, el / durSec);
          const pct = isVerify ? 54 + frac * 38 : 14 + frac * 34;
          const isBoseSeg = el >= 13.0 && el < 15.2;
          if (!isVerify) {
            titleEl.textContent = isBoseSeg ? 'Đang đo Bose' : el >= 15.2 ? 'Đang đo tổng hai loa' : 'Đang đo Sony';
          }
          setProgress(pct, 'Giữ yên điện thoại', `${Math.max(0, Math.ceil(durSec - el))}s`, isBoseSeg ? 'assets/iphone-bose.png' : 'assets/iphone-sony.png');
        }, 350);
        setInfo('Không cần chạm màn hình — tự động hoàn tất.');
        clearTimeout(recordStopTimer);
        recordStopTimer = setTimeout(() => {
          void finishRecordingAndAnalyze(msg.roundId, currentPos);
        }, Math.round((durSec + 1.8) * 1000));
        return;
      }
      if (msg.type === 'probe_done') {
        // Give acoustic room tail + Bluetooth latency ~0.85 s to finish arriving before closing capture
        clearTimeout(recordStopTimer);
        recordStopTimer = setTimeout(() => {
          void finishRecordingAndAnalyze(msg.roundId, currentPos);
        }, 850);
        return;
      }
      if (msg.type === 'session_state') {
        if (msg.state === 'COMPUTING' || msg.state === 'PREVIEW') {
          stepPill.textContent = 'Đang tối ưu';
          stateEl.textContent = 'PC đang tính cấu hình tối ưu…';
          setProgress(52, 'Chuẩn bị đo kiểm chứng lượt 2');
        } else if (msg.state === 'COMMITTED') {
          stopped = true;
          stopMicrophoneTracks();
          stepPill.textContent = 'Hoàn tất';
          stepPill.classList.add('ok');
          stateEl.textContent = msg.verified ? 'Đã cân tại chỗ ngồi' : 'Đã lưu cấu hình an toàn';
          setProgress(100, 'Micro đã tắt tự động');
          btnStop.classList.add('hidden');
          setInfo(msg.messageVi || 'Đã hoàn tất. Bạn có thể đặt máy xuống và thưởng thức nhạc trên PC.', 'ok');
        } else if (msg.state === 'ROLLBACK' || msg.state === 'CANCELLED') {
          stopped = true;
          stopMicrophoneTracks();
          stepPill.textContent = 'Đã dừng';
          stateEl.textContent = msg.state === 'ROLLBACK' ? 'Đã giữ cấu hình cũ an toàn' : 'Đã hủy phiên đo';
          btnStop.classList.add('hidden');
          setInfo(msg.messageVi || 'Micro đã tắt. Xem chi tiết trên PC.', 'warn');
        }
        return;
      }
      if (msg.type === 'result_summary') {
        stopped = true;
        clearInterval(ringTicker);
        ringTicker = null;
        stopMicrophoneTracks();
        stepPill.textContent = msg.verified ? 'Đã xác minh' : 'Hoàn tất';
        stepPill.classList.add('ok');
        heroReady.classList.add('hidden');
        progressBox.classList.add('hidden');
        meterBox.classList.add('hidden');
        btnStop.classList.add('hidden');
        placementEl.classList.add('hidden');
        if (msg.verified && verifiedCheck) verifiedCheck.classList.remove('hidden');
        titleEl.textContent = msg.verified ? 'Đã cân loa' : 'Hoàn tất cân loa';
        stateEl.textContent = msg.verified ? 'Đã xác minh tại chỗ ngồi · Micro đã tắt' : 'Đã lưu cấu hình an toàn · Micro đã tắt';
        resultBox.classList.remove('hidden');
        if (lastBaselineReport) {
          renderResponseSvg(lastBaselineReport.magSum, lastVerifyReport ? lastVerifyReport.magSum : null);
        }
        const levelVal = typeof msg.levelDiffDb === 'number' ? msg.levelDiffDb.toFixed(1).replace('.', ',') : '0,0';
        statList.innerHTML =
          `<div class="stat-row"><span>Độ lệch</span><strong>${msg.delayMs ?? 0} ms</strong></div>` +
          `<div class="stat-row"><span>Chênh mức</span><strong>${levelVal} dB</strong></div>` +
          `<div class="stat-row"><span>Phân bổ bass</span><strong>${msg.bassLabel || 'Sony giữ bass'}</strong></div>`;
        setInfo(msg.messageVi || 'Xem gợi ý Bố trí loa 3D ngay trên màn hình PC.', 'ok');
        return;
      }
      if (msg.type === 'cancel') {
        stopped = true;
        stopMicrophoneTracks();
        stepPill.textContent = 'Đã dừng';
        stateEl.textContent = 'Phiên đo đã dừng';
        btnStop.classList.add('hidden');
        setInfo('Micro đã tắt an toàn.', 'warn');
      }
    }

    function connectRelay() {
      if (stopped) return;
      ws = new WebSocket(wsUrl);
      ws.onopen = () => {
        ws.send(JSON.stringify({ type: 'auth', sessionId, role: 'phone', secret: hashSecret, clientId }));
        clearInterval(pingTimer);
        pingTimer = setInterval(() => {
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping', sessionId }));
          }
        }, 12000);
      };
      ws.onmessage = (ev) => {
        try { handleRelayMessage(JSON.parse(String(ev.data))); } catch {}
      };
      ws.onclose = (ev) => {
        wsAuthed = false;
        clearInterval(pingTimer);
        if (stopped || ev.code === 4003 || ev.code === 4004 || ev.code === 4009) {
          stopMicrophoneTracks();
          if (!stopped) {
            stepPill.textContent = 'Hết phiên';
            stateEl.textContent = ev.code === 4009 ? 'Đã có điện thoại khác kết nối' : 'Phiên đo đã hết hạn';
            setInfo('Hãy quét mã QR mới trên PC để bắt đầu lại.', 'err');
            btnStart.disabled = true;
            btnStop.classList.add('hidden');
          }
          return;
        }
        setInfo('Mạng chập chờn — đang tự nối lại phiên…', 'warn');
        clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(connectRelay, 1500);
      };
    }

    btnStart.addEventListener('click', () => { void startLiveMic(); });
    btnStop.addEventListener('click', () => {
      stopped = true;
      sendRelay('cancel', { reason: 'user_stopped_on_phone' });
      stopMicrophoneTracks();
      stepPill.textContent = 'Đã dừng';
      stateEl.textContent = 'Đã dừng theo yêu cầu';
      btnStop.classList.add('hidden');
      setInfo('Micro đã tắt. Cấu hình cũ trên PC vẫn an toàn.', 'warn');
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && mediaStream && !stopped) {
        sendRelay('phone_warning', { code: 'PAGE_HIDDEN', message: 'Màn hình iPhone bị khóa hoặc ẩn trong lúc đo.' });
        setInfo('Giữ Safari mở và sáng màn hình trong khi đo.', 'warn');
      } else if (document.visibilityState === 'visible' && audioCtx && audioCtx.state === 'suspended' && !stopped) {
        void audioCtx.resume().catch(() => {});
      }
    });

    window.addEventListener('pagehide', () => {
      stopMicrophoneTracks();
      try { ws?.close(); } catch {}
    });

    connectRelay();
    return;
  }

  // =========================================================================
  // MODE B: HTTP LAN FILE FALLBACK ("Chế độ nhập bản thu") — v2.3 & v3.0 COMPAT
  // =========================================================================
  const filePanel = document.querySelector('#file-panel');
  const fileHint = document.querySelector('#file-hint');
  const statusText = document.querySelector('#file-state');
  const info = document.querySelector('#file-info');
  const fields = document.querySelector('#file-fields');
  const videoLabel = document.querySelector('#btn-video');

  filePanel.classList.remove('hidden');
  fileHint.classList.remove('hidden');
  stepPill.classList.add('fallback');

  let round = 0;
  let mode = 'delay';
  let recordSec = 9;
  let posIndex = 0;
  let totalPos = 1;
  let busy = false;
  let chosenRound = 0;
  let chosenMode = 'delay';
  let chosenPos = 0;

  function setFileInfo(msg, kind = '') {
    info.textContent = msg;
    info.className = kind;
  }

  function updatePlacementHint(idx, total) {
    if (total <= 1) {
      placementEl.textContent = 'Chế độ nhập bản thu: đặt iPhone ngang tai ở chỗ ngồi chính giữa hai loa, giữ yên và không che micro.';
      return;
    }
    if (idx === 0) placementEl.textContent = 'Điểm chính (giữa): đặt iPhone ngang tai tại chỗ bạn hay ngồi nghe nhất.';
    else if (idx === 1) placementEl.textContent = 'Điểm trái: dịch iPhone sang trái khoảng 30–50 cm so với điểm giữa.';
    else if (idx === 2) placementEl.textContent = 'Điểm phải: dịch iPhone sang phải khoảng 30–50 cm so với điểm giữa.';
    else placementEl.textContent = `Điểm ${idx + 1}/${total}: chọn vị trí phụ cách điểm giữa ~40–60 cm.`;
  }

  function setVideoButtonLabel(sec) {
    const input = videoLabel.querySelector('input');
    videoLabel.firstChild.nodeValue = `Quay có tiếng (${sec} giây)`;
    if (input && !videoLabel.contains(input)) videoLabel.appendChild(input);
  }

  async function poll() {
    try {
      const res = await fetch('state', { cache: 'no-store' });
      if (!res.ok) throw Error();
      const state = await res.json();
      if (busy) return;

      mode = state.mode === 'v3-room' ? 'v3-room' : 'delay';
      recordSec = Number(state.recordSec) || (mode === 'v3-room' ? 20 : 9);
      posIndex = Number(state.positionIndex) || 0;
      totalPos = Number(state.totalPositions) || 1;
      setVideoButtonLabel(recordSec);
      renderSpeakers(state.speakerA, state.speakerB);
      updatePlacementHint(posIndex, totalPos);

      stepPill.textContent = state.round
        ? (totalPos > 1 ? `Điểm ${posIndex + 1}/${totalPos}` : 'Chế độ nhập bản thu')
        : 'Chế độ nhập bản thu';
      titleEl.textContent = mode === 'v3-room' ? 'Cân phòng · Nhập bản thu' : 'Đo nhanh độ trễ';

      if (round !== state.round) {
        round = state.round;
        setFileInfo(`Chạm “Quay có tiếng” ngay hoặc chọn tệp Ghi âm sau khi thu. LAN không tự bật mic.`);
      }
      fields.disabled = !round || state.done;
      statusText.textContent = state.done
        ? 'Đã gửi số đo. Xem kết quả và bước tiếp theo trên PC.'
        : round
          ? `Lượt ${round} · Thu ngay đến khi hết tiếng, rồi chọn Dùng video`
          : 'Đã nối. Bấm “Phát chuỗi đo gốc” trên PC. Bạn có 7 giây để bấm quay.';
    } catch {
      if (!busy) {
        fields.disabled = true;
        stepPill.textContent = 'Mất kết nối';
        statusText.textContent = 'Phiên đã đóng hoặc mất Wi-Fi. Kiểm tra PC và quét lại QR nếu cần.';
      }
    }
  }

  poll();
  setInterval(poll, 750);

  for (const input of filePanel.querySelectorAll('input[type="file"]')) {
    input.onclick = () => {
      chosenRound = round;
      chosenMode = mode;
      chosenPos = posIndex;
    };
    input.onchange = async () => {
      const file = input.files && input.files[0];
      if (!file || busy) return;
      const id = chosenRound || round;
      const activeMode = chosenMode || mode;
      const activePos = chosenPos;
      busy = true;
      fields.disabled = true;
      setFileInfo('Đang phân tích tín hiệu trên iPhone…');
      try {
        if (file.size > 90 * 1024 * 1024) {
          throw Error('Tệp lớn quá 90 MB. Dùng bản Ghi âm M4A khoảng ' + recordSec + ' giây.');
        }
        let pcm;
        try {
          const ctx = new OfflineAudioContext(1, 1, 44100);
          pcm = await ctx.decodeAudioData(await file.arrayBuffer());
        } catch {
          throw Error('Safari không đọc được tệp này. Hãy dùng ứng dụng Ghi âm (M4A) → Lưu vào Tệp.');
        }
        const channels = [];
        for (let c = 0; c < Math.min(2, pcm.numberOfChannels); c++) {
          channels.push(pcm.getChannelData(c));
        }
        const mono = typeof syncbeatExtractMono === 'function'
          ? syncbeatExtractMono(channels)
          : Float32Array.from(channels[0]);

        const report = await analyzeInWorker(mono, pcm.sampleRate, activeMode, activePos);
        const endpoint = activeMode === 'v3-room' ? `report-v3/${id}` : `report/${id}`;
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(report),
        });
        if (!res.ok) {
          throw Error(res.status === 429
            ? 'Gửi quá nhanh. Chờ vài giây rồi thử lại.'
            : 'Lượt đo đã đổi hoặc hết hạn. Hãy xem PC và thu lại.');
        }
        if (activeMode === 'v3-room') {
          const extra = report.agcWarning ? ' · Cảnh báo AGC' : '';
          setFileInfo(`Đã gửi điểm ${activePos + 1}: lệch ${Math.abs(report.delta)} ms · chênh mức ${report.relativeLevelDb} dB${extra}`, report.agcWarning ? 'warn' : 'ok');
        } else {
          setFileInfo(`Đã gửi: lệch ${Math.abs(report.delta)} ms · ${report.delays.length} cặp tiếng. Xem PC để tiếp tục.`, 'ok');
        }
      } catch (e) {
        setFileInfo(e && e.message ? e.message : 'Có lỗi khi xử lý tệp.', 'err');
      } finally {
        input.value = '';
        busy = false;
        poll();
      }
    };
  }
})();
