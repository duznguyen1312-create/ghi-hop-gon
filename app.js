/* Ghi họp gọn: ghi âm + chụp hình, bỏ khoảng lặng, chép lời ngay trên điện thoại, xuất 1 file PDF cho Claude */
{
'use strict';
const C = window.MTCore, $ = id => document.getElementById(id), RATE = 16000;
const DEF = {
  model: 'pho-small', gap: '2', sens: '14', fsens: '0.04', people: '', m4a: '0',
  glossName: 'Phim VFX', glossSets: { 'Phim VFX': 'shot, frame, cut, plate, roto, comp, compositing, cleanup, paint out, wire removal, key, keying, green screen, matte, track, tracking, matchmove, relight, halo, edge, grain, noise, blur, defocus, motion blur, muzzle flash, spark, smoke, fire, explosion, blood, debris, CG, 3D, VFX, FX, sim, render, BG, background, FG, foreground, sky replacement, set extension, retime, slow-mo, speed ramp, freeze frame, color, grade, LUT, contrast, saturation, highlight, shadow, skin tone, look, reference, version, feedback, timeline, export, master, M16, AK', 'Quảng cáo': 'color, grade, color grading, retouch, cleanup, beauty, comp, compositing, roto, track, key, keying, matte, mask, render, frame, shot, cut, edit, offline, online, transition, motion, motion graphic, CG, 3D, VFX, packshot, super, logo, font, typo, layout, timeline, version, feedback, sound, mix, SFX, voice over, VO, music, export, master, deliverable, aspect ratio, safe area, skin tone, contrast, saturation, highlight, shadow, blur, sharpen, speed ramp, slow motion, freeze frame, fade, dissolve, reference, mood, look' }
};
const MODELS = {
  'pho-small': { name: 'PhoWhisper small', size: 'khoảng 510 MB', model: 'huuquyet/PhoWhisper-small',
    gpuDevice: { encoder_model: 'webgpu', decoder_model_merged: 'wasm' }, gpuDtype: { encoder_model: 'fp32', decoder_model_merged: 'q8' }, cpuDtype: 'q8' },
  'pho-base': { name: 'PhoWhisper base', size: 'khoảng 200 MB', model: 'huuquyet/PhoWhisper-base',
    gpuDevice: { encoder_model: 'webgpu', decoder_model_merged: 'wasm' }, gpuDtype: { encoder_model: 'fp32', decoder_model_merged: 'q8' }, cpuDtype: 'q8' },
  'turbo': { name: 'Whisper large v3 turbo', size: 'khoảng 570 MB, nặng, có thể làm trình duyệt tự tải lại', model: 'onnx-community/whisper-large-v3-turbo',
    gpuDevice: 'webgpu', gpuDtype: { encoder_model: 'fp16', decoder_model_merged: 'q4' }, cpuDtype: 'q8' }
};
let SET = Object.assign({}, DEF);
try { Object.assign(SET, JSON.parse(localStorage.getItem('ghihop.settings') || '{}')); } catch (e) {}
if (!MODELS[SET.model]) SET.model = DEF.model;
SET.glossSets = Object.assign({}, DEF.glossSets, SET.glossSets || {});
if (SET.gloss && SET.gloss !== DEF.glossSets['Quảng cáo'] && !SET.glossSets['Của tôi']) SET.glossSets['Của tôi'] = SET.gloss;
delete SET.gloss;
if (!SET.glossSets[SET.glossName]) SET.glossName = 'Phim VFX';
const glossText = () => SET.glossSets[SET.glossName] || '';
const saveSet = () => { try { localStorage.setItem('ghihop.settings', JSON.stringify(SET)); } catch (e) {} };

// ---------- IndexedDB ----------
let dbp = null;
function idb() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open('ghihop', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('sess', { keyPath: 'id' });
      d.createObjectStore('chunks', { autoIncrement: true }).createIndex('sid', 'sid');
      d.createObjectStore('frames', { autoIncrement: true }).createIndex('sid', 'sid');
    };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function tx(store, mode, fn) {
  const d = await idb();
  return new Promise((res, rej) => { const t = d.transaction(store, mode), s = t.objectStore(store); const r = fn(s); t.oncomplete = () => res(r && r.result); t.onerror = () => rej(t.error); });
}
const put = (store, v) => tx(store, 'readwrite', s => s.put(v));
const getSess = id => tx('sess', 'readonly', s => s.get(id));
const allSess = () => tx('sess', 'readonly', s => s.getAll());
const bySid = (store, sid) => tx(store, 'readonly', s => s.index('sid').getAll(sid));
async function delSess(sid) {
  const d = await idb();
  await new Promise((res, rej) => {
    const t = d.transaction(['sess', 'chunks', 'frames'], 'readwrite');
    t.objectStore('sess').delete(sid);
    for (const st of ['chunks', 'frames']) { const ix = t.objectStore(st).index('sid'); const r = ix.openKeyCursor(IDBKeyRange.only(sid)); r.onsuccess = () => { const c = r.result; if (c) { t.objectStore(st).delete(c.primaryKey); c.continue(); } }; }
    t.oncomplete = res; t.onerror = () => rej(t.error);
  });
}

// ---------- Giao diện chung ----------
const views = ['vStart', 'vRec', 'vWork', 'vDone'];
const show = v => { for (const x of views) $(x).hidden = x !== v; window.scrollTo(0, 0); };
const status = (t, err) => { $('status').textContent = t || ''; $('status').className = err ? 'err' : ''; };
const prog = f => { $('prog').style.width = Math.round(Math.max(0, Math.min(1, f)) * 100) + '%'; };
function keyNote() { const m = MODELS[SET.model]; $('keyNote').textContent = `Chép lời bằng ${m.name} ngay trên điện thoại. Lần đầu app tải mô hình (${m.size}), nên dùng Wi-Fi. Video có sẵn nên quay ở định dạng thường (không phải HEVC) để app lấy được hình.`; }
const sleep = ms => new Promise(r => setTimeout(r, ms));
const dateStr = ms => new Date(ms).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric' });

// Cài đặt
function fillGlossSel() { const sel = $('glossSet'); sel.innerHTML = ''; for (const n of Object.keys(SET.glossSets)) { const o = document.createElement('option'); o.value = n; o.textContent = n; sel.append(o); } sel.value = SET.glossName; $('gloss').value = glossText(); }
function fillSet() { for (const k of ['model', 'people', 'gap', 'sens', 'fsens', 'm4a']) $(k).value = SET[k]; fillGlossSel(); }
$('glossSet').onchange = () => { SET.glossSets[SET.glossName] = $('gloss').value; SET.glossName = $('glossSet').value; $('gloss').value = glossText(); };
$('glossSave').onclick = () => { const n = $('glossNew').value.trim(); if (!n) { $('glossNew').focus(); return; } SET.glossSets[n] = $('gloss').value; SET.glossName = n; $('glossNew').value = ''; fillGlossSel(); };
$('openSet').onclick = () => { fillSet(); $('dlgSet').showModal(); };
$('dlgSet').addEventListener('close', () => {
  SET.model = MODELS[$('model').value] ? $('model').value : DEF.model; SET.glossSets[SET.glossName] = $('gloss').value;
  SET.people = $('people').value; SET.gap = $('gap').value; SET.sens = $('sens').value; SET.fsens = $('fsens').value; SET.m4a = $('m4a').value === '1' ? '1' : '0';
  saveSet(); keyNote(); audioBtn();
});

// ---------- So sánh khung hình ----------
function makeCmp(srcW, srcH) {
  const sw = 64, sh = Math.max(16, Math.round(64 * srcH / srcW)), top = Math.max(2, Math.round(sh * 0.15));
  const sc = document.createElement('canvas'); sc.width = sw; sc.height = sh;
  const sx = sc.getContext('2d', { willReadFrequently: true });
  const scale = Math.min(1, 1280 / Math.max(srcW, srcH));
  const fc = document.createElement('canvas'); fc.width = Math.round(srcW * scale); fc.height = Math.round(srcH * scale);
  const fx = fc.getContext('2d');
  let last = null, lastT = -1e9, prev = null, pendT = -1, pendScore = 0;
  const diff = (a, b, from, to) => { let c = 0; for (let i = from; i < to; i++) if (Math.abs(a[i] - b[i]) > 28) c++; return c / (to - from); };
  return {
    // Trả về điểm thay đổi (>0) nếu nên giữ hình này, 0 nếu không
    changed(src, t, force) {
      sx.drawImage(src, 0, 0, sw, sh);
      const px = sx.getImageData(0, 0, sw, sh).data, g = new Uint8Array(sw * sh);
      for (let i = 0; i < g.length; i++) g[i] = (px[4 * i] * 3 + px[4 * i + 1] * 6 + px[4 * i + 2]) / 10;
      const thr = +SET.fsens;
      let score = 0;
      if (force || !last) score = 1;
      else {
        const dAll = diff(g, last, 0, g.length), dTop = diff(g, last, 0, top * sw);
        const dPrev = prev ? diff(g, prev, 0, g.length) : 1;
        if (dAll > thr || dTop > 0.08) { if (pendT < 0) pendT = t; pendScore = Math.max(pendScore, dAll + (dTop > 0.08 ? 1 : 0)); }
        // Giữ hình khi khung hình đã đứng yên sau thay đổi, hoặc khi thay đổi liên tục quá 15 giây
        if (pendT >= 0 && (dPrev < thr / 2 || t - pendT > 15)) score = pendScore;
        else if (pendT < 0 && t - lastT > 60) score = 0.01;
      }
      prev = g;
      if (score) { last = g; lastT = t; pendT = -1; pendScore = 0; }
      return score;
    },
    async grab(src) { fx.drawImage(src, 0, 0, fc.width, fc.height); return await new Promise(r => fc.toBlob(r, 'image/jpeg', 0.8)); }
  };
}

// ---------- Ghi trực tiếp ----------
let R = null;
$('btnRec').onclick = async () => {
  if (R) return;
  $('btnRec').disabled = true;
  let stream;
  try {
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true }, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } }); }
    catch (e) { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
  } catch (e) {
    $('btnRec').disabled = false;
    $('keyNote').textContent = 'Chưa mở được micro. Kiểm tra quyền micro và camera của Chrome cho trang này rồi thử lại.';
    return;
  }
  const sid = Date.now();
  const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find(m => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || '';
  await put('sess', { id: sid, name: 'Họp ' + dateStr(sid), status: 'rec', mime, src: 'live' });
  const mr = new MediaRecorder(new MediaStream(stream.getAudioTracks()), mime ? { mimeType: mime, audioBitsPerSecond: 32000 } : {});
  let idx = 0, pending = Promise.resolve();
  mr.ondataavailable = e => { if (e.data && e.data.size) { const i = idx++; pending = pending.then(() => put('chunks', { sid, i, blob: e.data })); } };
  const stopped = new Promise(r => mr.onstop = r);
  const ac = new AudioContext(); const an = ac.createAnalyser(); an.fftSize = 1024; ac.createMediaStreamSource(stream).connect(an);
  const buf = new Float32Array(an.fftSize);
  const pv = $('preview'); pv.srcObject = stream.getVideoTracks().length ? stream : null; $('preview').parentElement.hidden = !stream.getVideoTracks().length;
  R = { sid, mr, stream, ac, an, buf, stopped, pending: () => pending, t0: 0, frames: 0, cmp: null, wake: null, timer: 0, snapReq: false };
  try { R.wake = await navigator.wakeLock.request('screen'); } catch (e) {}
  mr.start(10000); R.t0 = performance.now();
  $('recFrames').textContent = '0'; show('vRec');
  let busy = false;
  R.timer = setInterval(async () => {
    const t = (performance.now() - R.t0) / 1000;
    $('recTime').textContent = C.fmt(t);
    an.getFloatTimeDomainData(buf); let s = 0; for (const x of buf) s += x * x;
    $('level').style.width = Math.min(100, Math.sqrt(s / buf.length) * 400) + '%';
    if (busy || !pv.videoWidth) return;
    busy = true;
    try {
      if (!R.cmp) R.cmp = makeCmp(pv.videoWidth, pv.videoHeight);
      const force = R.snapReq; R.snapReq = false;
      const score = R.cmp.changed(pv, t, force);
      if (score) {
        const blob = await R.cmp.grab(pv);
        await put('frames', { sid, t, blob, score: force ? 9 : score });
        $('recFrames').textContent = String(++R.frames);
        $('flash').classList.add('on'); setTimeout(() => $('flash').classList.remove('on'), 60);
      }
    } catch (e) {}
    busy = false;
  }, 1000);
};
$('btnSnap').onclick = () => { if (R) R.snapReq = true; };
document.addEventListener('visibilitychange', async () => { if (R && document.visibilityState === 'visible' && !R.wake) { try { R.wake = await navigator.wakeLock.request('screen'); } catch (e) {} } });
$('btnStop').onclick = async () => {
  if (!R) return;
  const r = R; R = null;
  clearInterval(r.timer);
  r.mr.stop(); await r.stopped; await r.pending();
  for (const tr of r.stream.getTracks()) tr.stop();
  try { r.ac.close(); } catch (e) {}
  try { r.wake && r.wake.release(); } catch (e) {}
  $('preview').srcObject = null; $('btnRec').disabled = false;
  const s = await getSess(r.sid); s.status = 'recorded'; s.dur = (performance.now() - r.t0) / 1000; await put('sess', s);
  processLive(r.sid);
};

// ---------- Giải mã âm thanh ----------
async function decodeBlob(blob) {
  const ctx = new OfflineAudioContext(1, 1, RATE);
  const b = await ctx.decodeAudioData(await blob.arrayBuffer());
  const chs = []; for (let c = 0; c < b.numberOfChannels; c++) chs.push(b.getChannelData(c));
  const pcm = new Int16Array(b.length);
  for (let k = 0; k < b.length; k++) { let v = 0; for (const ch of chs) v += ch[k]; pcm[k] = Math.max(-32768, Math.min(32767, Math.round(v / chs.length * 32767))); }
  return pcm;
}
const fileReader = file => async (o, l) => new Uint8Array(await file.slice(o, o + l).arrayBuffer());
async function decodeFile(file) {
  const reader = fileReader(file);
  let meta = null; try { meta = await C.parseMp4(reader, file.size); } catch (e) {}
  if (meta && meta.audio && meta.audio.asc && meta.audio.n) {
    const a = meta.audio, total = a.dts[a.n], pcm = new Int16Array(Math.ceil(total * RATE));
    const step = 1200, lead = 2;
    for (let i0 = 0; i0 < a.n; i0 += step) {
      const i1 = Math.min(a.n, i0 + step), s0 = Math.max(0, i0 - lead);
      const frames = await C.readSamples(reader, a, s0, i1);
      const b = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(C.toAdts(a.info, frames).buffer);
      const chs = []; for (let c = 0; c < b.numberOfChannels; c++) chs.push(b.getChannelData(c));
      const skip = Math.round((a.dts[i0] - a.dts[s0]) * RATE), want = Math.round((a.dts[i1] - a.dts[i0]) * RATE), at = Math.round(a.dts[i0] * RATE);
      for (let k = 0; k < want && skip + k < b.length && at + k < pcm.length; k++) { let v = 0; for (const ch of chs) v += ch[skip + k]; pcm[at + k] = Math.max(-32768, Math.min(32767, Math.round(v / chs.length * 32767))); }
      prog(0.3 * i1 / a.n); status('Đang đọc âm thanh… ' + C.fmt(a.dts[i1]) + ' / ' + C.fmt(total));
    }
    return { pcm, meta };
  }
  if (file.size > 600 * 1048576) throw new Error('File này lớn và không phải MP4 có âm thanh AAC nên app chưa đọc được.');
  status('Đang đọc âm thanh…');
  return { pcm: await decodeBlob(file), meta };
}

// ---------- Giữ app chạy khi chuyển sang app khác ----------
// Phát một âm thanh lặp gần như im lặng để Chrome coi trang là đang phát media và không đóng băng nó.
let KA = null;
function bg(title) {
  try { if ('mediaSession' in navigator) navigator.mediaSession.metadata = new MediaMetadata({ title, artist: 'Ghi họp gọn' }); } catch (e) {}
}
function keepAlive(on, title) {
  try {
    if (on) {
      if (!KA) {
        const n = 16000 * 10, pcm = new Int16Array(n);
        for (let i = 0; i < n; i++) pcm[i] = (Math.random() * 5 | 0) - 2;
        KA = new Audio(URL.createObjectURL(new Blob([C.wavBytes(pcm, 16000)], { type: 'audio/wav' })));
        KA.loop = true;
      }
      const p = KA.play(); if (p && p.catch) p.catch(() => {});
      bg(title || 'Đang xử lý cuộc họp');
      if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing';
    } else if (KA) {
      KA.pause();
      if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'none';
    }
  } catch (e) {}
}
const waitVisible = () => new Promise(r => { if (!document.hidden) return r(); const f = () => { if (!document.hidden) { document.removeEventListener('visibilitychange', f); r(); } }; document.addEventListener('visibilitychange', f); });

// ---------- Lấy hình từ video có sẵn ----------
function videoEl(file) {
  return new Promise((res, rej) => {
    const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.preload = 'auto';
    v.onloadeddata = () => res(v);
    v.onerror = () => rej(new Error('Không mở được hình của video này. Thử quay lại với định dạng video thường (tắt HEVC).'));
    v.src = URL.createObjectURL(file); setTimeout(() => rej(new Error('Video mở quá lâu.')), 30000);
  });
}
const seek = (v, t) => new Promise(res => { let d = false; const f = () => { if (!d) { d = true; v.removeEventListener('seeked', f); res(); } }; v.addEventListener('seeked', f); v.currentTime = t; setTimeout(f, 5000); });
async function framesFromVideo(file, sid, segs, dur) {
  const v = await videoEl(file);
  const cmp = makeCmp(v.videoWidth, v.videoHeight);
  let iv = 2, c = [];
  const mk = () => { c = []; for (const [a, b] of segs) for (let t = a + 0.3; t < b; t += iv) c.push(t); };
  mk(); while (c.length > 3000) { iv *= 1.5; mk(); }
  let n = 0;
  for (let k = 0; k < c.length; k++) {
    if (document.hidden) {
      status('Bước lấy hình cần app trên màn hình. Mở lại app để làm tiếp; sau bước này bạn chuyển app thoải mái.');
      bg('Mở lại app để lấy hình'); await waitVisible(); bg('Đang lấy hình');
    }
    await seek(v, c[k]);
    const score = cmp.changed(v, c[k], false);
    if (score) { await put('frames', { sid, t: c[k], blob: await cmp.grab(v), score }); n++; }
    prog(0.3 + 0.2 * (k + 1) / c.length); status('Đang chụp hình… ' + C.fmt(c[k]) + ' / ' + C.fmt(dur) + ' · ' + n + ' hình');
  }
  URL.revokeObjectURL(v.src);
}

// ---------- Quy trình xử lý ----------
let CUR = null; // { sess, pcm, db, segs }
async function processLive(sid) {
  CUR = null; keepAlive(true); show('vWork'); $('workTitle').textContent = 'Đang xử lý cuộc họp'; $('workBtns').hidden = true; prog(0.02);
  try {
    status('Đang ghép âm thanh…');
    const s = await getSess(sid);
    const ch = (await bySid('chunks', sid)).sort((a, b) => a.i - b.i);
    if (!ch.length) throw new Error('Không có âm thanh nào được ghi.');
    const pcm = await decodeBlob(new Blob(ch.map(c => c.blob), { type: s.mime || 'audio/webm' }));
    prog(0.3);
    await analyze(s, pcm, null);
  } catch (e) { fail(e); }
}
$('fileIn').onchange = async e => {
  const file = e.target.files[0]; e.target.value = ''; if (!file) return;
  CUR = null; keepAlive(true, 'Đang đọc video');
  show('vWork'); $('workTitle').textContent = 'Đang xử lý ' + file.name; $('workBtns').hidden = true; prog(0.02);
  try {
    const sid = Date.now();
    const s = { id: sid, name: file.name.replace(/\.[^.]+$/, ''), status: 'recorded', src: 'file' };
    await put('sess', s);
    const { pcm, meta } = await decodeFile(file);
    await analyze(s, pcm, meta && meta.video ? file : null);
  } catch (e) { fail(e); }
};
function sileroVad(pcm) {
  return new Promise((res, rej) => {
    const w = new Worker('vad-worker.js?v=7', { type: 'module' });
    w.onmessage = e => {
      const m = e.data;
      if (m.type === 'progress') { status(`Đang tìm chỗ có người nói… ${Math.round(100 * m.done / m.total)}%`); prog(0.05 + 0.2 * m.done / m.total); }
      else if (m.type === 'done') { w.terminate(); res(m.probs); }
      else { w.terminate(); rej(new Error(m.message)); }
    };
    w.onerror = e => { w.terminate(); rej(new Error(e.message || 'lỗi VAD')); };
    const copy = pcm.slice(); w.postMessage({ pcm: copy }, [copy.buffer]);
  });
}
async function analyze(s, pcm, videoFile) {
  const db = C.frameDb(pcm, RATE);
  s.dur = pcm.length / RATE;
  if (!(s.next && s.segs && s.fine)) {
    let fine = null;
    try {
      const probs = await sileroVad(pcm);
      const on = Math.max(0.3, Math.min(0.8, 0.75 - (+SET.sens - 4) * 0.025));
      fine = C.speechFromProbs(probs, { on, off: on - 0.15 });
      s.vad = 'silero';
    } catch (e) {
      // Không chạy được Silero VAD thì dùng cách cũ theo độ to
      fine = C.findSpeech(db, { margin: 24 - +SET.sens, minGap: 0.4, pad: 0.1 }).segs.map(([a, b]) => ({ a, b, p: null }));
      s.vad = 'energy';
    }
    s.fine = fine; s.next = 0; s.lines = [];
    s.segs = C.mergeSegs(fine, +SET.gap, 0.25, s.dur);
  }
  await put('sess', s);
  const r = { segs: s.segs };
  if (s.src === 'file' && !s.pcmSaved) {
    // Lưu âm thanh đã giải mã trên máy, để nếu trình duyệt tải lại trang thì Xử lý tiếp không cần chọn lại video
    try { await put('chunks', { sid: s.id, i: 0, kind: 'pcm', blob: new Blob([pcm]) }); s.pcmSaved = true; await put('sess', s); } catch (e) {}
  }
  if (videoFile && !s.framesDone) { await framesFromVideo(videoFile, s.id, r.segs, s.dur); s.framesDone = true; await put('sess', s); }
  CUR = { sess: s, pcm, db };
  await transcribe();
}
let failedHidden = false;
function fail(e) {
  status((e && e.message) || 'Có lỗi khi xử lý.', true);
  keepAlive(false); bg('Có lỗi, mở app để xem');
  failedHidden = document.hidden && !!CUR;
  try { wakeT && wakeT.release(); } catch (x) {} wakeT = null;
  $('workBtns').hidden = !CUR; $('btnRetry').textContent = 'Chép lời tiếp';
}

// ---------- Chép lời trên máy (Web Worker) ----------
let W = null, loadedKey = '', loadWait = null, runWait = new Map(), runId = 0, files = {}, curDevice = '';
const noGpu = () => { try { return localStorage.getItem('ghihop.nogpu') === '1'; } catch (e) { return false; } };
const setNoGpu = () => { try { localStorage.setItem('ghihop.nogpu', '1'); } catch (e) {} };
function resetWorker() { try { W && W.terminate(); } catch (e) {} W = null; loadedKey = ''; curDevice = ''; }
function worker() {
  if (!W) {
    W = new Worker('asr-worker.js?v=7', { type: 'module' });
    W.onmessage = e => {
      const m = e.data;
      if (m.type === 'progress') { files[m.file] = m; if (loadWait && loadWait.onProg) { let l = 0, t = 0; for (const f of Object.values(files)) { l += f.loaded || 0; t += f.total || 0; } loadWait.onProg(l, t); } }
      else if (m.type === 'note') status(m.message);
      else if (m.type === 'ready') { loadedKey = loadWait ? loadWait.key : loadedKey; curDevice = m.device; if (m.device !== 'webgpu') setNoGpu(); if (loadWait) { loadWait.res(m.device); loadWait = null; } }
      else if (m.type === 'result') { const w = runWait.get(m.id); if (w) { runWait.delete(m.id); w.res(m.text); } }
      else if (m.type === 'error') {
        if (m.id != null && runWait.has(m.id)) { runWait.get(m.id).rej(new Error(m.message)); runWait.delete(m.id); }
        else if (loadWait) { loadWait.rej(new Error(m.message)); loadWait = null; }
      }
    };
    W.onerror = e => {
      const err = new Error('Không chạy được phần chép lời: ' + (e.message || 'lỗi trình duyệt') + (e.filename ? ' (' + e.filename.split('/').pop() + ':' + e.lineno + ')' : ''));
      const lw = loadWait, wasGpu = (lw && lw.gpu) || curDevice === 'webgpu';
      loadWait = null; resetWorker();
      for (const w of runWait.values()) w.rej(Object.assign(err, { gpu: wasGpu })); runWait.clear();
      if (lw) {
        if (lw.gpu) { setNoGpu(); status('GPU của trình duyệt không chạy được mô hình, chuyển sang CPU (chậm hơn)…'); sendLoad(lw); }
        else lw.rej(err);
      }
    };
  }
  return W;
}
function sendLoad(lw) {
  const c = MODELS[lw.key]; files = {};
  lw.gpu = !!navigator.gpu && !noGpu();
  loadWait = lw;
  worker().postMessage({ type: 'load', key: lw.key, model: c.model, gpu: lw.gpu, gpuDevice: c.gpuDevice, gpuDtype: c.gpuDtype, cpuDtype: c.cpuDtype });
}
function loadModel(onProg) {
  if (loadedKey === SET.model && W) return Promise.resolve(curDevice);
  return new Promise((res, rej) => sendLoad({ res, rej, onProg, key: SET.model }));
}
function runAsr(f32) {
  const id = ++runId, gpu = curDevice === 'webgpu';
  return new Promise((res, rej) => {
    runWait.set(id, { res, rej });
    worker().postMessage({ type: 'run', id, audio: f32 }, [f32.buffer]);
    // GPU có thể bị treo khi app chạy nền: quá 3 phút cho một đoạn thì coi như lỗi để chuyển sang CPU
    if (gpu) setTimeout(() => { const w = runWait.get(id); if (w) { runWait.delete(id); w.rej(Object.assign(new Error('GPU không phản hồi'), { gpu: true })); } }, 180000);
  });
}
// Bỏ các cụm lặp lại liên tục (lỗi hay gặp của Whisper)
const clean = t => String(t || '').replace(/\s+/g, ' ').replace(/((?:\S+\s+){0,5}?\S+)(?:[\s,.]+\1){2,}/gi, '$1').trim();
const mb = n => (n / 1048576).toFixed(0);
let wakeT = null;
async function transcribe() {
  const s = CUR.sess;
  show('vWork'); $('workBtns').hidden = true;
  try { wakeT = await navigator.wakeLock.request('screen'); } catch (e) {}
  keepAlive(true, 'Đang chép lời');
  try {
    const chunks = C.planPieces(s.fine, CUR.db, 10, 0.6);
    if (!chunks.length) throw new Error('Không nghe thấy tiếng nói nào. Thử tăng độ nhạy trong Cài đặt.');
    status('Đang chuẩn bị mô hình chép lời…');
    await loadModel((l, t) => { status(`Đang tải mô hình… ${mb(l)} / ${mb(t)} MB (chỉ tải lần đầu)`); prog(0.5 * l / (t || 1)); });
    s.lines = s.lines && s.next ? s.lines : []; s.next = s.next || 0;
    const t0 = performance.now(), first = s.next;
    for (let i = s.next; i < chunks.length; i++) {
      const done = i - first, per = done ? (performance.now() - t0) / done : 0;
      const left = per ? Math.ceil(per * (chunks.length - i) / 60000) : 0;
      prog(0.5 + 0.5 * i / chunks.length);
      status(`Đang chép lời ${i + 1}/${chunks.length}` + (left ? ` · còn khoảng ${left} phút` : '') + '. Bạn có thể chuyển sang app khác, app vẫn chạy tiếp.');
      bg(`Đang chép lời ${i + 1}/${chunks.length}` + (left ? ` · còn khoảng ${left} phút` : ''));
      const pcm = C.chunkPcm(CUR.pcm, RATE, chunks[i]), f32 = new Float32Array(pcm.length);
      // Tăng âm lượng đoạn nói nhỏ (người ngồi xa máy) để mô hình nghe rõ hơn
      let pk = 1; for (let k = 0; k < pcm.length; k++) { const a = Math.abs(pcm[k]); if (a > pk) pk = a; }
      const gain = Math.min(8, 29000 / pk);
      for (let k = 0; k < pcm.length; k++) f32[k] = pcm[k] * gain / 32768;
      let raw;
      try { raw = await runAsr(f32.slice()); }
      catch (err) {
        if (curDevice === 'webgpu' || err.gpu) { setNoGpu(); resetWorker(); status('Chuyển sang chép lời bằng CPU (chậm hơn)…'); await loadModel(); raw = await runAsr(f32); }
        else throw err;
      }
      const j = C.judge(clean(raw), chunks[i].len, chunks[i].p);
      if (j.text) s.lines.push({ t: chunks[i].segs[0][0], text: j.text, flag: j.flag });
      s.next = i + 1; if (i % 4 === 3 || i === chunks.length - 1) await put('sess', s);
    }
    s.status = 'done'; s.next = 0; s.model = MODELS[SET.model].name; await put('sess', s);
    prog(1);
    keepAlive(false); bg('Xong. Mở app để tải PDF');
    await openDone(s);
  } catch (e) { fail(e); }
  try { wakeT && wakeT.release(); } catch (e) {} wakeT = null;
}
$('btnRetry').onclick = () => { if (CUR) { failedHidden = false; transcribe(); } };
// Nếu lỗi xảy ra lúc app chạy nền, tự chép lời tiếp khi bạn mở lại app
document.addEventListener('visibilitychange', () => { if (!document.hidden && failedHidden && CUR && !$('vWork').hidden) { failedHidden = false; transcribe(); } });

// ---------- Kết quả ----------
let OUT = null;
async function openDone(s) {
  const all = (await bySid('frames', s.id)).sort((a, b) => a.t - b.t);
  const near = t => s.segs.some(([a, b]) => t >= a - 10 && t <= b + 10);
  let pick = all.filter(f => near(f.t));
  // Giữ tối đa 150 hình có thay đổi rõ nhất để PDF dưới 100 trang
  const MAXF = 150;
  if (pick.length > MAXF) { const keep = new Set(pick.slice().sort((x, y) => (y.score || 0) - (x.score || 0)).slice(0, MAXF)); pick = pick.filter(f => keep.has(f)); }
  const frames = pick.map((f, i) => ({ t: f.t, blob: f.blob, n: i + 1, url: URL.createObjectURL(f.blob) }));
  if (OUT) for (const f of OUT.frames) URL.revokeObjectURL(f.url);
  OUT = { s, frames, audio: null };
  audioBtn();
  const speech = s.segs.reduce((t, [a, b]) => t + b - a, 0);
  $('roMain').textContent = C.fmt(speech) + ' '; const sm = document.createElement('small'); sm.textContent = '/ ' + C.fmt(s.dur); $('roMain').append(sm);
  $('roCut').textContent = C.fmt(s.dur - speech); $('roFrames').textContent = String(frames.length);
  const bar = $('bar'); bar.innerHTML = '';
  for (const [a, b] of s.segs) { const i = document.createElement('i'); i.style.left = a / s.dur * 100 + '%'; i.style.width = Math.max(0.15, (b - a) / s.dur * 100) + '%'; bar.append(i); }
  for (const f of frames) { const u = document.createElement('u'); u.style.left = f.t / s.dur * 100 + '%'; bar.append(u); }
  const box = $('tx'); box.innerHTML = '';
  for (const it of items()) {
    if (it.f) { const fg = document.createElement('figure'), im = document.createElement('img'), cap = document.createElement('figcaption'); im.src = it.f.url; im.alt = 'Hình ' + it.f.n; im.loading = 'lazy'; cap.textContent = `Hình ${it.f.n} · ${C.fmtH(it.f.t)}`; fg.append(im, cap); box.append(fg); }
    else { const p = document.createElement('p'), tm = document.createElement('time'); tm.textContent = C.fmtH(it.l.t); p.append(tm, (it.l.flag ? '(?) ' : '') + it.l.text); if (it.l.flag) p.className = 'unsure'; box.append(p); }
  }
  show('vDone');
}
function items() {
  const a = OUT.s.lines.map(l => ({ t: l.t, l })), b = OUT.frames.map(f => ({ t: f.t, f }));
  return a.concat(b).sort((x, y) => x.t - y.t || (x.f ? 1 : -1));
}
const baseName = () => (OUT.s.name || 'hop').replace(/[\\/:*?"<>|]+/g, '-');
function txtOut() {
  return items().map(it => it.f ? `[Hình ${it.f.n} · ${C.fmtH(it.f.t)}]` : `[${C.fmtH(it.l.t)}] ${it.l.flag ? '(?) ' : ''}${it.l.text}`).join('\n') + '\n';
}
let fontsP = null;
const fonts = () => fontsP || (fontsP = Promise.all(['vendor/BeVietnamPro_400Regular.ttf', 'vendor/BeVietnamPro_700Bold.ttf'].map(u => fetch(u).then(r => { if (!r.ok) throw new Error('Không tải được phông chữ.'); return r.arrayBuffer(); }))).then(([regular, bold]) => ({ regular, bold })).catch(e => { fontsP = null; throw e; }));
// ---------- Âm thanh đã cắt (M4A) cho Claude Code ----------
const audioOn = () => SET.m4a === '1';
function audioBtn() { const b = $('btnAudio'); if (b) b.hidden = !audioOn(); }
async function sessPcm(s) {
  if (CUR && CUR.sess && CUR.sess.id === s.id && CUR.pcm) return CUR.pcm;
  const ch = (await bySid('chunks', s.id)).sort((a, b) => a.i - b.i);
  const rec = ch.find(c => c.kind === 'pcm');
  if (rec) return new Int16Array(await new Response(rec.blob).arrayBuffer());
  const live = ch.filter(c => c.kind !== 'pcm');
  if (!live.length) throw new Error('Không còn âm thanh của buổi này trên máy.');
  return decodeBlob(new Blob(live.map(c => c.blob), { type: s.mime || 'audio/webm' }));
}
// Nén AAC bằng bộ mã hoá có sẵn của trình duyệt (WebCodecs); máy không hỗ trợ thì trả về null
async function aacEncode(pcm, onProg) {
  if (typeof AudioEncoder === 'undefined' || typeof AudioData === 'undefined') return null;
  let cfg = null;
  for (const r of [16000, 48000, 44100]) {
    const c = { codec: 'mp4a.40.2', sampleRate: r, numberOfChannels: 1, bitrate: r === 16000 ? 32000 : 48000, aac: { format: 'aac' } };
    try { const q = await AudioEncoder.isConfigSupported(c); if (q && q.supported) { cfg = c; break; } } catch (e) {}
  }
  if (!cfg) return null;
  const rate = cfg.sampleRate, ratio = rate / RATE, frames = []; let asc = null, err = null;
  const enc = new AudioEncoder({
    output: (chunk, md) => {
      const d = md && md.decoderConfig && md.decoderConfig.description;
      if (d && !asc) asc = new Uint8Array(ArrayBuffer.isView(d) ? d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) : d.slice(0));
      let b = new Uint8Array(chunk.byteLength); chunk.copyTo(b);
      if (b.length > 7 && b[0] === 0xff && (b[1] & 0xf0) === 0xf0) b = b.subarray(b[1] & 1 ? 7 : 9); // bỏ phần đầu ADTS nếu có
      frames.push(b);
    },
    error: e => { err = e; }
  });
  enc.configure(cfg);
  const block = RATE; let out = 0;
  for (let i = 0; i < pcm.length && !err; i += block) {
    const len = Math.min(block, pcm.length - i), n = Math.max(1, Math.round(len * ratio)), f = new Float32Array(n);
    for (let j = 0; j < n; j++) { const x = i + j / ratio, a = Math.floor(x), t = x - a, v0 = pcm[a] || 0, v1 = a + 1 < pcm.length ? pcm[a + 1] : v0; f[j] = (v0 + (v1 - v0) * t) / 32768; }
    enc.encode(new AudioData({ format: 'f32', sampleRate: rate, numberOfFrames: n, numberOfChannels: 1, timestamp: Math.round(out * 1e6 / rate), data: f }));
    out += n;
    while (enc.encodeQueueSize > 6 && !err) await sleep(5);
    if (onProg && (i / block) % 30 === 0) { onProg(i / pcm.length); await sleep(0); }
  }
  if (!err) await enc.flush();
  try { enc.close(); } catch (e) {}
  if (err) throw err;
  if (!frames.length) return null;
  if (!asc) { const fi = { 16000: 8, 44100: 4, 48000: 3 }[rate]; asc = new Uint8Array([(2 << 3) | (fi >> 1), ((fi & 1) << 7) | (1 << 3)]); }
  return { frames, rate, asc };
}
async function audioFile() {
  if (OUT.audio) return OUT.audio;
  const s = OUT.s, note = $('doneNote');
  note.textContent = 'Đang lấy âm thanh…';
  const cut = C.trimPcm(await sessPcm(s), s.segs, RATE);
  let r = null;
  try { r = await aacEncode(cut, p => { note.textContent = 'Đang nén âm thanh… ' + Math.round(100 * p) + '%'; }); } catch (e) { r = null; }
  let f;
  if (r) {
    const parts = C.buildM4a({ timescale: r.rate, stsdBytes: C.mp4aStsd(r.asc, r.rate, 1) }, r.frames, r.frames.map(() => 1024));
    f = new File(parts, baseName() + '_am-thanh.m4a', { type: 'audio/mp4' });
    note.textContent = 'File âm thanh chỉ gồm phần có tiếng nói. Bảng đổi giờ nằm trong PDF.';
  } else {
    f = new File([C.wavBytes(cut, RATE)], baseName() + '_am-thanh.wav', { type: 'audio/wav' });
    note.textContent = 'Máy này không nén được M4A nên app xuất file WAV (nặng hơn). Bảng đổi giờ nằm trong PDF.';
  }
  OUT.audio = f;
  return f;
}
async function pdfFile() {
  const s = OUT.s, speech = s.segs.reduce((t, [a, b]) => t + b - a, 0);
  const its = [];
  for (const it of items()) {
    if (it.f) { const bmp = await createImageBitmap(it.f.blob); its.push({ t: it.f.t, n: it.f.n, jpeg: new Uint8Array(await it.f.blob.arrayBuffer()), w: bmp.width, h: bmp.height }); bmp.close && bmp.close(); }
    else its.push({ t: it.l.t, text: (it.l.flag ? '(?) ' : '') + it.l.text });
  }
  const info = [`Thời lượng họp ${C.fmtH(s.dur)} · có tiếng nói ${C.fmtH(speech)} · ${OUT.frames.length} hình · ${s.lines.length} đoạn lời`,
    `Chép lời trên điện thoại bằng ${s.model || MODELS[SET.model].name}`];
  if (SET.people) info.push('Người tham gia: ' + SET.people);
  const unsure = s.lines.filter(l => l.flag).length;
  const sections = [
    { h: 'Cách đọc', p: 'Lời nói và hình xếp theo giờ của buổi họp gốc. Mỗi dòng là một đoạn nói ngắn (tối đa khoảng 10 giây), mốc giờ là lúc đoạn đó bắt đầu. Các khoảng im lặng đã được bỏ. Hình được chụp khi khung hình trước camera đổi rõ rồi đứng yên (đổi shot trên màn hình, có tay chỉ vào), hoặc khi tên shot ở phần trên màn hình đổi.' },
    { h: 'Gợi ý cho Claude', p: 'Lời được chép tự động trên điện thoại nên có thể sai, nhất là thuật ngữ VFX tiếng Anh bị chép theo cách đọc tiếng Việt (ví dụ "phem" là frame, "sót" là shot, "sô mô" là slow-mo) và số bị viết thành chữ; hãy sửa theo ngữ cảnh. ' + (unsure ? `Có ${unsure} dòng đánh dấu (?) là đoạn app không chắc: có thể chép sai hoặc là câu bịa khi có tiếng ồn, đừng dựa vào nếu không có ý khác xác nhận. ` : '') + 'Bản chép không ghi người nói; đừng tự gán câu nào là của khách. Khi người nói nhắc "chỗ này", "góc này" hay chỉ lên màn hình, xem hình gần mốc giờ đó để biết shot và vùng nào trên khung hình đang được nói tới.' },
    { h: 'Thuật ngữ hay gặp (' + SET.glossName + ')', p: glossText() }
  ];
  if (audioOn()) sections.push(
    { h: 'File âm thanh kèm theo', p: 'Đi kèm PDF này có file âm thanh ' + baseName() + '_am-thanh (M4A, hoặc WAV nếu máy không nén được). File chỉ gồm các phần có tiếng nói, nối liền nhau, khoảng lặng đã bỏ. Khi cần chính xác hơn, Claude Code có thể chép lại file này bằng Whisper trên máy (ví dụ mlx-whisper large-v3-turbo, tiếng Việt), đổi giờ trong file âm thanh sang giờ họp gốc theo bảng dưới, rồi dùng lời mới để sửa các dòng ở trên. Giữ giờ họp gốc để khớp với hình.' },
    { h: 'Bảng đổi giờ (mỗi mục: giờ trong file âm thanh=giờ họp gốc, tại chỗ bắt đầu một đoạn nói)', p: C.timeMapText(s.segs, C.fmtH, C.fmtH) });
  const bytes = await MTPdf.makePdf(PDFLib, fontkit, await fonts(), { title: 'Gói cuộc họp: ' + s.name, info, sections, items: its }, C.fmtH, n => { $('doneNote').textContent = 'Đang tạo PDF… trang ' + n; });
  $('doneNote').textContent = 'PDF gồm hướng dẫn cho Claude, lời nói dạng chữ và hình xếp theo giờ.';
  return new File([bytes], baseName() + '_goi-hop.pdf', { type: 'application/pdf' });
}
function download(file) { const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); }
async function withBusy(btn, label, fn) { const old = btn.textContent; btn.disabled = true; btn.textContent = label; try { await fn(); } catch (e) { $('doneNote').textContent = 'Chưa làm được: ' + (e.message || e); } btn.disabled = false; btn.textContent = old; }
$('btnPdf').onclick = () => withBusy($('btnPdf'), 'Đang tạo PDF…', async () => download(await pdfFile()));
$('btnCopy').onclick = async () => { try { await navigator.clipboard.writeText(txtOut()); $('btnCopy').textContent = 'Đã sao chép'; setTimeout(() => $('btnCopy').textContent = 'Sao chép lời', 2000); } catch (e) { $('doneNote').textContent = 'Không sao chép được, hãy dùng Tải PDF.'; } };
$('btnAudio').onclick = () => withBusy($('btnAudio'), 'Đang tạo âm thanh…', async () => download(await audioFile()));
$('btnShare').onclick = () => withBusy($('btnShare'), 'Đang chuẩn bị…', async () => {
  const files = [await pdfFile()];
  if (audioOn()) files.push(await audioFile());
  if (navigator.canShare && navigator.canShare({ files })) {
    try { await navigator.share({ files, title: 'Gói cuộc họp ' + OUT.s.name }); } catch (e) { if (e.name !== 'AbortError') throw e; }
  } else { for (const f of files) download(f); $('doneNote').textContent = 'Máy không mở được bảng chia sẻ, nên app đã tải ' + (files.length > 1 ? 'file PDF và file âm thanh' : 'file PDF') + ' về. Gửi cho Claude.'; }
});
$('btnNew').onclick = () => { show('vStart'); renderSaved(); };

// ---------- Buổi đã lưu / khôi phục ----------
async function renderSaved() {
  const box = $('recover'); box.innerHTML = ''; box.hidden = true;
  let list = []; try { list = (await allSess()).sort((a, b) => b.id - a.id); } catch (e) { return; }
  // giữ 5 buổi gần nhất
  for (const s of list.slice(5)) if (s.status === 'done') await delSess(s.id);
  list = list.slice(0, 5); if (!list.length) return;
  const h = document.createElement('h2'); h.textContent = 'Các buổi đã ghi'; box.append(h); box.hidden = false;
  for (const s of list) {
    const row = document.createElement('div'); row.className = 'row';
    const t = document.createElement('span'); t.style.flex = '1 1 200px';
    t.textContent = s.name + (s.status === 'done' ? ' · đã chép lời' : s.status === 'rec' ? ' · bị ngắt khi đang ghi' : ' · chưa chép lời xong');
    const open = document.createElement('button'); open.type = 'button';
    open.textContent = s.status === 'done' ? 'Mở' : 'Xử lý tiếp';
    open.onclick = () => s.status === 'done' ? openDone(s) : resume(s);
    const del = document.createElement('button'); del.type = 'button'; del.className = 'ghost'; del.textContent = 'Xoá';
    del.onclick = async () => { await delSess(s.id); renderSaved(); };
    row.append(t, open, del); box.append(row);
  }
}
async function resume(s) {
  if (s.src === 'file' && s.pcmSaved) {
    CUR = null; keepAlive(true, 'Đang chép lời'); show('vWork'); $('workTitle').textContent = 'Đang xử lý ' + s.name; $('workBtns').hidden = true; prog(0.5);
    try {
      const rec = (await bySid('chunks', s.id)).find(c => c.kind === 'pcm');
      if (!rec) throw new Error('Không còn âm thanh đã lưu. Hãy chọn lại video.');
      const pcm = new Int16Array(await new Response(rec.blob).arrayBuffer());
      return await analyze(s, pcm, null);
    } catch (e) { return fail(e); }
  }
  if (s.src === 'live' || (await bySid('chunks', s.id)).length) { if (s.status === 'rec') { s.status = 'recorded'; await put('sess', s); } return processLive(s.id); }
  show('vWork'); status('Buổi này làm từ video có sẵn. Hãy chọn lại video đó để xử lý.', true); $('workBtns').hidden = true;
  setTimeout(() => show('vStart'), 4000);
}

keyNote(); renderSaved();
}
