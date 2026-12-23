// Silero VAD chạy trên điện thoại: tính xác suất có giọng người cho từng khung 32 ms
const ORT = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/';
self.onmessage = async e => {
  try {
    const ort = await import(ORT + 'ort.wasm.min.mjs');
    ort.env.wasm.wasmPaths = ORT;
    ort.env.wasm.numThreads = 1;
    const model = await (await fetch('vendor/silero_vad_v5.onnx')).arrayBuffer();
    const s = await ort.InferenceSession.create(model, { executionProviders: ['wasm'] });
    const pcm = e.data.pcm, n = Math.floor(pcm.length / 512), probs = new Float32Array(n);
    let state = new ort.Tensor('float32', new Float32Array(256), [2, 1, 128]);
    const sr = new ort.Tensor('int64', BigInt64Array.from([16000n]), []);
    const x = new Float32Array(576);
    for (let f = 0; f < n; f++) {
      x.copyWithin(0, 512, 576);
      for (let i = 0; i < 512; i++) x[64 + i] = pcm[f * 512 + i] / 32768;
      const r = await s.run({ input: new ort.Tensor('float32', x.slice(), [1, 576]), state, sr });
      state = r.stateN; probs[f] = r.output.data[0];
      if (f % 3000 === 0) self.postMessage({ type: 'progress', done: f, total: n });
    }
    self.postMessage({ type: 'done', probs }, [probs.buffer]);
  } catch (err) {
    self.postMessage({ type: 'error', message: String((err && err.message) || err) });
  }
};
