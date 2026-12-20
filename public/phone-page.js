const statusText = document.querySelector('#state');
const info = document.querySelector('#info');
const fields = document.querySelector('fieldset');
const stepPill = document.querySelector('#step');
const titleEl = document.querySelector('#title');
const placementEl = document.querySelector('#placement');
const speakersEl = document.querySelector('#speakers');
const videoLabel = document.querySelector('#btn-video');

let round = 0;
let mode = 'delay';
let recordSec = 9;
let posIndex = 0;
let totalPos = 1;
let busy = false;
let chosenRound = 0;
let chosenMode = 'delay';
let chosenPos = 0;

function setInfo(msg, kind = '') {
  info.textContent = msg;
  info.className = kind;
}

function updatePlacementHint(idx, total) {
  if (total <= 1) {
    placementEl.textContent = 'Đặt iPhone ngang tai ở chỗ ngồi chính giữa hai loa. Giữ yên máy, không che micro và không nói trong lúc đo.';
    return;
  }
  if (idx === 0) {
    placementEl.textContent = 'Điểm chính (giữa): đặt iPhone ngang tai tại chỗ bạn hay ngồi nghe nhất, giữ yên và hướng micro về phía loa.';
  } else if (idx === 1) {
    placementEl.textContent = 'Điểm trái: dịch iPhone sang trái khoảng 30–50 cm so với điểm giữa, giữ cùng độ cao và hướng micro.';
  } else if (idx === 2) {
    placementEl.textContent = 'Điểm phải: dịch iPhone sang phải khoảng 30–50 cm so với điểm giữa, giữ cùng độ cao và hướng micro.';
  } else {
    placementEl.textContent = `Điểm ${idx + 1}/${total}: chọn vị trí ngồi phụ khác cách điểm giữa ~40–60 cm, giữ cùng hướng micro.`;
  }
}

function renderSpeakers(a, b) {
  if (!a && !b) return;
  speakersEl.innerHTML = '';
  for (const [tag, name] of [['A', a], ['B', b]]) {
    if (!name) continue;
    const chip = document.createElement('span');
    chip.className = 'spk-chip';
    chip.textContent = `${tag}: ${name}`;
    speakersEl.appendChild(chip);
  }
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
      ? (totalPos > 1 ? `Điểm ${posIndex + 1}/${totalPos}` : (mode === 'v3-room' ? 'Đo phòng v3' : 'Đo trễ nhanh'))
      : 'Đã kết nối';
    titleEl.textContent = mode === 'v3-room' ? 'Cân phòng bằng iPhone' : 'Đo nhanh độ trễ';

    if (round !== state.round) {
      round = state.round;
      setInfo(`Sẵn sàng thu ${recordSec} giây khi hai loa bắt đầu phát nhịp thử.`);
    }
    fields.disabled = !round || state.done;
    statusText.textContent = state.done
      ? 'Đã gửi số đo. Xem kết quả và bước tiếp theo trên PC.'
      : round
        ? `Lượt ${round} · Thu ${recordSec} giây ngay khi nghe tiếng thử`
        : 'Đã nối với PC. Hãy bấm “Phát nhịp đo” trên PC.';
  } catch {
    if (!busy) {
      fields.disabled = true;
      stepPill.textContent = 'Mất kết nối';
      statusText.textContent = 'Phiên đã đóng hoặc mất Wi-Fi. Kiểm tra PC và quét lại QR nếu cần.';
    }
  }
}

function analyzeWithWorker(samples, rate, targetMode, targetPos) {
  return new Promise((resolve, reject) => {
    if (typeof Worker !== 'function') {
      try {
        resolve(targetMode === 'v3-room'
          ? syncbeatAnalyzeRoomV3(samples, rate, { positionIndex: targetPos })
          : syncbeatMeasure(samples, rate));
      } catch (e) {
        reject(e);
      }
      return;
    }
    let worker;
    try {
      worker = new Worker('phone-worker.js');
    } catch {
      try {
        resolve(targetMode === 'v3-room'
          ? syncbeatAnalyzeRoomV3(samples, rate, { positionIndex: targetPos })
          : syncbeatMeasure(samples, rate));
      } catch (e) {
        reject(e);
      }
      return;
    }
    const timer = setTimeout(() => {
      worker.terminate();
      reject(Error('Phân tích quá thời gian. Hãy chọn tệp ngắn hơn (~20 giây).'));
    }, 25000);
    worker.onmessage = (ev) => {
      clearTimeout(timer);
      worker.terminate();
      const data = ev.data || {};
      if (data.ok) resolve(data.report);
      else reject(Error(data.error || 'Không phân tích được bản thu.'));
    };
    worker.onerror = () => {
      clearTimeout(timer);
      worker.terminate();
      // Fallback cleanly to main thread if Safari blocks Worker script unexpectedly
      try {
        resolve(targetMode === 'v3-room'
          ? syncbeatAnalyzeRoomV3(samples, rate, { positionIndex: targetPos })
          : syncbeatMeasure(samples, rate));
      } catch (e) {
        reject(e);
      }
    };
    // Structured clone (instead of transfer) keeps `samples` intact if Safari falls back to main thread.
    worker.postMessage({ samples, rate, mode: targetMode, positionIndex: targetPos });
  });
}

poll();
setInterval(poll, 1500);

for (const input of document.querySelectorAll('input[type="file"]')) {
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
    setInfo('Đang phân tích tín hiệu trên iPhone…');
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

      const report = await analyzeWithWorker(mono, pcm.sampleRate, activeMode, activePos);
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
        const extra = report.agcWarning ? ' · Cảnh báo AGC (kiểm tra trên PC)' : '';
        setInfo(`Đã gửi điểm ${activePos + 1}: lệch ${Math.abs(report.delta)} ms · chênh mức ${report.relativeLevelDb} dB${extra}`, report.agcWarning ? 'warn' : 'ok');
      } else {
        setInfo(`Đã gửi: lệch ${Math.abs(report.delta)} ms · ${report.delays.length} cặp tiếng. Xem PC để tiếp tục.`, 'ok');
      }
    } catch (e) {
      setInfo(e && e.message ? e.message : 'Có lỗi khi xử lý tệp.', 'err');
    } finally {
      input.value = '';
      busy = false;
      poll();
    }
  };
}
