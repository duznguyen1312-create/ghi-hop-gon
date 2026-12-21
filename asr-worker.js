// Chạy mô hình nhận giọng ngay trên điện thoại (Transformers.js), tách khỏi giao diện
const LIB = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.0/dist/transformers.min.js';
let libP = null;
const lib = () => libP || (libP = import(LIB).then(m => { m.env.allowLocalModels = false; m.env.useBrowserCache = true; return m; }).catch(err => { libP = null; throw new Error('Không tải được thư viện chép lời (' + ((err && err.message) || err) + ')'); }));
self.addEventListener('unhandledrejection', e => self.postMessage({ type: 'error', message: 'Lỗi trong phần chép lời: ' + ((e.reason && e.reason.message) || e.reason) }));

let asr = null, key = '', withLang = true;
self.onmessage = async e => {
  const m = e.data;
  try {
    if (m.type === 'load') {
      if (asr && key === m.key) { self.postMessage({ type: 'ready', device: m.device }); return; }
      asr = null;
      const { pipeline } = await lib();
      const tryLoad = (device, dtype) => pipeline('automatic-speech-recognition', m.model, {
        device, dtype,
        progress_callback: p => { if (p.status === 'progress') self.postMessage({ type: 'progress', file: p.file, loaded: p.loaded, total: p.total }); }
      });
      let used = 'webgpu';
      if (m.gpu) {
        try { asr = await tryLoad(m.gpuDevice, m.gpuDtype); }
        catch (err) { self.postMessage({ type: 'note', message: 'GPU không chạy được mô hình này, chuyển sang CPU (chậm hơn).' }); asr = null; }
      }
      if (!asr) { used = 'wasm'; asr = await tryLoad('wasm', m.cpuDtype); }
      key = m.key; withLang = true;
      self.postMessage({ type: 'ready', device: used });
    } else if (m.type === 'run') {
      let out;
      if (withLang) {
        try { out = await asr(m.audio, { language: 'vietnamese', task: 'transcribe' }); }
        catch (err) { withLang = false; }
      }
      if (!out) out = await asr(m.audio);
      self.postMessage({ type: 'result', id: m.id, text: (out && out.text) || '' });
    }
  } catch (err) {
    self.postMessage({ type: 'error', id: m.id, message: String((err && err.message) || err) });
  }
};
