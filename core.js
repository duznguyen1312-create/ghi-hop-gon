/* Ghi họp gọn: phần xử lý thuần (đọc MP4, AAC, tìm tiếng nói, ghi M4A, ghi PDF).
   Chạy được cả trong trình duyệt lẫn Node để thử. */
(function (G) {
  'use strict';
  const td = new TextDecoder('latin1');
  const u32 = (b, o) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
  const u16 = (b, o) => (b[o] << 8) | b[o + 1];
  const u64 = (b, o) => u32(b, o) * 4294967296 + u32(b, o + 4);
  const type4 = (b, o) => td.decode(b.subarray(o, o + 4));

  // Duyệt các box con trong một vùng byte của moov
  function children(b, start, end) {
    const out = [];
    let o = start;
    while (o + 8 <= end) {
      let size = u32(b, o), t = type4(b, o + 4), h = 8;
      if (size === 1) { size = u64(b, o + 8); h = 16; } else if (size === 0) size = end - o;
      if (size < h || o + size > end) break;
      out.push({ t, s: o + h, e: o + size });
      o += size;
    }
    return out;
  }
  const find = (b, box, t) => children(b, box.s, box.e).find(c => c.t === t);
  const path = (b, box, ...ts) => { let x = box; for (const t of ts) { if (!x) return null; x = find(b, x, t); } return x; };

  // Tìm moov ở cấp ngoài cùng; reader(offset, len) -> Promise<Uint8Array>
  async function readMoov(reader, fileSize) {
    let o = 0;
    while (o + 8 <= fileSize) {
      const h = await reader(o, Math.min(16, fileSize - o));
      let size = u32(h, 0), t = type4(h, 4);
      if (size === 1) size = u64(h, 8); else if (size === 0) size = fileSize - o;
      if (size < 8) break;
      if (t === 'moov') return await reader(o, size);
      o += size;
    }
    return null;
  }

  function parseEsds(b, box) {
    let o = box.s + 4;
    const len = () => { let n = 0, c, i = 0; do { c = b[o++]; n = (n << 7) | (c & 0x7f); } while (c & 0x80 && ++i < 4); return n; };
    while (o < box.e) {
      const tag = b[o++], l = len();
      if (tag === 3) { o += 2; const f = b[o++]; if (f & 0x80) o += 2; if (f & 0x40) o += 1 + b[o]; if (f & 0x20) o += 2; }
      else if (tag === 4) { o += 13; }
      else if (tag === 5) return b.slice(o, o + l);
      else o += l;
    }
    return null;
  }

  const RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
  function ascInfo(asc) {
    let aot = asc[0] >> 3, fi = ((asc[0] & 7) << 1) | (asc[1] >> 7), ch, rate;
    if (fi === 15) { rate = ((asc[1] & 0x7f) << 17) | (asc[2] << 9) | (asc[3] << 1) | (asc[4] >> 7); ch = (asc[4] >> 3) & 15; fi = RATES.indexOf(rate); if (fi < 0) fi = 4; }
    else { rate = RATES[fi]; ch = (asc[1] >> 3) & 15; }
    return { aot, freqIdx: fi, rate, channels: ch || 2 };
  }

  function parseTrack(b, trak) {
    const mdia = find(b, trak, 'mdia'); if (!mdia) return null;
    const hdlr = find(b, mdia, 'hdlr'), mdhd = find(b, mdia, 'mdhd');
    const kind = hdlr ? type4(b, hdlr.s + 8) : '';
    const v = b[mdhd.s];
    const timescale = v === 1 ? u32(b, mdhd.s + 20) : u32(b, mdhd.s + 12);
    const duration = v === 1 ? u64(b, mdhd.s + 24) : u32(b, mdhd.s + 16);
    const tr = { kind, timescale, duration: duration / timescale };
    if (kind !== 'soun') return tr;
    const stbl = path(b, mdia, 'minf', 'stbl'); if (!stbl) return tr;
    const stsd = find(b, stbl, 'stsd');
    const entry = children(b, stsd.s + 8, stsd.e)[0];
    tr.codec = entry && entry.t;
    if (!entry || entry.t !== 'mp4a') return tr;
    const ver = u16(b, entry.s + 8);
    const kidsAt = entry.s + 28 + (ver === 1 ? 16 : ver === 2 ? 36 : 0);
    let esds = children(b, kidsAt, entry.e).find(c => c.t === 'esds');
    if (!esds) { const wave = children(b, kidsAt, entry.e).find(c => c.t === 'wave'); if (wave) esds = find(b, wave, 'esds'); }
    if (!esds) return tr;
    tr.asc = parseEsds(b, esds);
    if (!tr.asc) return tr;
    tr.info = ascInfo(tr.asc);
    tr.stsdBytes = b.slice(stsd.s - 8, stsd.e);
    // Bảng mẫu
    const stsz = find(b, stbl, 'stsz'), stts = find(b, stbl, 'stts'), stsc = find(b, stbl, 'stsc');
    const stco = find(b, stbl, 'stco'), co64 = find(b, stbl, 'co64');
    const n = u32(b, stsz.s + 8), fixed = u32(b, stsz.s + 4);
    const sizes = new Uint32Array(n);
    for (let i = 0; i < n; i++) sizes[i] = fixed || u32(b, stsz.s + 12 + 4 * i);
    const dts = new Float64Array(n + 1);
    { let k = 0, t = 0; const ne = u32(b, stts.s + 4);
      for (let e = 0; e < ne; e++) { const c = u32(b, stts.s + 8 + 8 * e), d = u32(b, stts.s + 12 + 8 * e); for (let j = 0; j < c && k < n; j++) { dts[k++] = t / timescale; t += d; } }
      while (k <= n) dts[k++] = t / timescale; }
    const co = stco || co64, nc = u32(b, co.s + 4), chunks = new Float64Array(nc);
    for (let i = 0; i < nc; i++) chunks[i] = co64 ? u64(b, co.s + 8 + 8 * i) : u32(b, co.s + 8 + 4 * i);
    const offsets = new Float64Array(n);
    { const ne = u32(b, stsc.s + 4); let k = 0;
      for (let e = 0; e < ne; e++) {
        const first = u32(b, stsc.s + 8 + 12 * e) - 1, per = u32(b, stsc.s + 12 + 12 * e);
        const last = e + 1 < ne ? u32(b, stsc.s + 20 + 12 * e) - 1 : nc;
        for (let c = first; c < last && k < n; c++) { let off = chunks[c]; for (let j = 0; j < per && k < n; j++) { offsets[k] = off; off += sizes[k]; k++; } }
      } }
    Object.assign(tr, { n, sizes, offsets, dts });
    return tr;
  }

  async function parseMp4(reader, fileSize) {
    const b = await readMoov(reader, fileSize);
    if (!b) return null;
    const root = { s: 8, e: b.length };
    const tracks = children(b, root.s, root.e).filter(c => c.t === 'trak').map(t => parseTrack(b, t)).filter(Boolean);
    const audio = tracks.find(t => t.kind === 'soun');
    const video = tracks.find(t => t.kind === 'vide');
    return { audio, video, duration: Math.max(...tracks.map(t => t.duration), 0) };
  }

  function adtsHeader(info, len) {
    const L = len + 7, p = Math.max(0, Math.min(3, (info.aot === 5 || info.aot === 29 ? 2 : info.aot) - 1));
    const c = info.channels & 7, f = info.freqIdx;
    return [0xff, 0xf1, (p << 6) | (f << 2) | (c >> 2), ((c & 3) << 6) | (L >> 11), (L >> 3) & 0xff, ((L & 7) << 5) | 0x1f, 0xfc];
  }

  // Đọc các mẫu [i0, i1) thành mảng Uint8Array, gộp lượt đọc gần nhau
  async function readSamples(reader, tr, i0, i1, win = 4 << 20) {
    const out = new Array(i1 - i0);
    let i = i0;
    while (i < i1) {
      const s = tr.offsets[i]; let j = i, e = s + tr.sizes[i];
      while (j + 1 < i1 && tr.offsets[j + 1] >= s && tr.offsets[j + 1] + tr.sizes[j + 1] - s <= win) { j++; e = Math.max(e, tr.offsets[j] + tr.sizes[j]); }
      const buf = await reader(s, e - s);
      for (let k = i; k <= j; k++) out[k - i0] = buf.subarray(tr.offsets[k] - s, tr.offsets[k] - s + tr.sizes[k]);
      i = j + 1;
    }
    return out;
  }

  function toAdts(info, frames) {
    let total = 0; for (const f of frames) total += f.length + 7;
    const out = new Uint8Array(total); let o = 0;
    for (const f of frames) { out.set(adtsHeader(info, f.length), o); out.set(f, o + 7); o += f.length + 7; }
    return out;
  }

  // ---- Tìm tiếng nói ----
  const FR = 0.02; // 20 ms mỗi khung
  function frameDb(pcm, rate) {
    const n = Math.round(rate * FR), m = Math.floor(pcm.length / n), db = new Float32Array(m);
    let prev = 0;
    for (let f = 0; f < m; f++) {
      let s = 0;
      for (let i = f * n, e = i + n; i < e; i++) { const x = pcm[i], y = x - 0.95 * prev; prev = x; s += y * y; }
      db[f] = 10 * Math.log10(s / n + 1);
    }
    return db;
  }
  function percentile(arr, p) {
    const a = Float32Array.from(arr).sort(); return a.length ? a[Math.min(a.length - 1, Math.floor(p * a.length))] : 0;
  }
  // opts: margin (dB trên nền ồn), minGap (giây im lặng mới cắt), pad (giây giữ thêm), minLen
  function findSpeech(db, opts) {
    const { margin = 10, minGap = 2, pad = 0.35, minLen = 0.3 } = opts || {};
    const floor = percentile(db, 0.05), thr = floor + margin;
    const segs = []; let s = -1;
    for (let f = 0; f <= db.length; f++) {
      const on = f < db.length && db[f] > thr;
      if (on && s < 0) s = f; else if (!on && s >= 0) { segs.push([s * FR, f * FR]); s = -1; }
    }
    const merged = [];
    for (const g of segs) { const l = merged[merged.length - 1]; if (l && g[0] - l[1] < minGap) l[1] = g[1]; else merged.push(g.slice()); }
    const dur = db.length * FR, out = [];
    for (const g of merged) {
      if (g[1] - g[0] < minLen) continue;
      const a = Math.max(0, g[0] - pad), b = Math.min(dur, g[1] + pad), l = out[out.length - 1];
      if (l && a <= l[1]) l[1] = b; else out.push([a, b]);
    }
    return { segs: out, floor, thr };
  }
  // Bản đồ thời gian gốc -> thời gian trong file đã cắt
  function trimMap(segs) {
    let t = 0; return segs.map(([a, b]) => { const m = { a, b, ta: t }; t += b - a; return m; });
  }
  function toTrim(map, t) {
    for (const m of map) { if (t < m.a) return m.ta; if (t <= m.b) return m.ta + (t - m.a); }
    const l = map[map.length - 1]; return l ? l.ta + (l.b - l.a) : 0;
  }

  // ---- Ghi M4A chỉ gồm các đoạn có tiếng nói (chép nguyên AAC, không nén lại) ----
  function box(t, ...parts) {
    let len = 8; for (const p of parts) len += p.length;
    const o = new Uint8Array(len), dv = new DataView(o.buffer);
    dv.setUint32(0, len); for (let i = 0; i < 4; i++) o[4 + i] = t.charCodeAt(i);
    let k = 8; for (const p of parts) { o.set(p, k); k += p.length; }
    return o;
  }
  const be = (bytes, ...vals) => { const o = new Uint8Array(bytes.reduce((a, b) => a + b, 0)), dv = new DataView(o.buffer); let k = 0; bytes.forEach((n, i) => { if (n === 4) dv.setUint32(k, vals[i]); else if (n === 2) dv.setUint16(k, vals[i]); else if (n === 1) dv.setUint8(k, vals[i]); else if (n === 8) { dv.setUint32(k, Math.floor(vals[i] / 4294967296)); dv.setUint32(k + 4, vals[i] >>> 0); } k += n; }); return o; };
  const str = s => Uint8Array.from(s, c => c.charCodeAt(0));
  // Chọn chỉ số mẫu nằm trong các đoạn
  function pickSamples(tr, segs) {
    const idx = []; let g = 0;
    for (let i = 0; i < tr.n && g < segs.length; i++) {
      const t = tr.dts[i];
      while (g < segs.length && t >= segs[g][1]) g++;
      if (g < segs.length && t >= segs[g][0]) idx.push(i);
    }
    return idx;
  }
  // frames: Uint8Array[], durs: số đơn vị timescale cho từng mẫu
  function buildM4a(tr, frames, durs) {
    const n = frames.length, ts = tr.timescale;
    let total = 0; for (const f of frames) total += f.length;
    let dur = 0; for (const d of durs) dur += d;
    const ftyp = box('ftyp', str('M4A '), be([4], 0), str('M4A mp42isom'));
    const mdatHead = new Uint8Array(8); new DataView(mdatHead.buffer).setUint32(0, total + 8); mdatHead.set(str('mdat'), 4);
    const dataStart = ftyp.length + 8;
    // stts gộp
    const sttsE = []; for (const d of durs) { const l = sttsE[sttsE.length - 1]; if (l && l[1] === d) l[0]++; else sttsE.push([1, d]); }
    const stts = box('stts', be([4, 4], 0, sttsE.length), ...sttsE.map(e => be([4, 4], e[0], e[1])));
    const sz = new Uint8Array(12 + 4 * n), sdv = new DataView(sz.buffer); sdv.setUint32(8, n); frames.forEach((f, i) => sdv.setUint32(12 + 4 * i, f.length));
    const stsz = box('stsz', sz);
    const stsc = box('stsc', be([4, 4, 4, 4, 4], 0, 1, 1, n, 1));
    const big = dataStart + total > 4294967295;
    const co = big ? box('co64', be([4, 4, 8], 0, 1, dataStart)) : box('stco', be([4, 4, 4], 0, 1, dataStart));
    const stbl = box('stbl', tr.stsdBytes, stts, stsc, stsz, co);
    const dinf = box('dinf', box('dref', be([4, 4], 0, 1), box('url ', be([4], 1))));
    const minf = box('minf', box('smhd', be([4, 4], 0, 0)), dinf, stbl);
    const hdlr = box('hdlr', be([4, 4], 0, 0), str('soun'), new Uint8Array(12), str('Sound\0'));
    const mdhd = box('mdhd', be([4, 4, 4, 4, 4, 2, 2], 0, 0, 0, ts, dur, 0x55c4, 0));
    const mdia = box('mdia', mdhd, hdlr, minf);
    const mvdur = Math.round(dur / ts * 1000);
    const matrix = be([4, 4, 4, 4, 4, 4, 4, 4, 4], 0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);
    const tkhd = box('tkhd', be([4, 4, 4, 4, 4, 4], 7, 0, 0, 1, 0, mvdur), new Uint8Array(8), be([2, 2, 2, 2], 0, 0, 0x0100, 0), matrix, be([4, 4], 0, 0));
    const trak = box('trak', tkhd, mdia);
    const mvhd = box('mvhd', be([4, 4, 4, 4, 4, 4, 2], 0, 0, 0, 1000, mvdur, 0x10000, 0x0100), new Uint8Array(10), matrix, new Uint8Array(24), be([4], 2));
    const moov = box('moov', mvhd, trak);
    return [ftyp, mdatHead, ...frames, moov];
  }

  // ---- Hộp mô tả AAC (stsd > mp4a > esds) để ghi M4A từ AAC do trình duyệt mã hoá ----
  function mp4aStsd(asc, rate, ch) {
    const desc = (tag, body) => { const o = new Uint8Array(2 + body.length); o[0] = tag; o[1] = body.length; o.set(body, 2); return o; };
    const cat = (...a) => { let n = 0; for (const x of a) n += x.length; const o = new Uint8Array(n); let k = 0; for (const x of a) { o.set(x, k); k += x.length; } return o; };
    const dsi = desc(0x05, asc);
    const dcd = desc(0x04, cat(be([1, 1, 1, 2, 4, 4], 0x40, 0x15, 0, 0, 0, 0), dsi));
    const esd = desc(0x03, cat(be([2, 1], 0, 0), dcd, desc(0x06, new Uint8Array([2]))));
    const esds = box('esds', be([4], 0), esd);
    const mp4a = box('mp4a', new Uint8Array(6), be([2], 1), new Uint8Array(8), be([2, 2, 2, 2, 4], ch, 16, 0, 0, (rate << 16) >>> 0), esds);
    return box('stsd', be([4, 4], 0, 1), mp4a);
  }
  // Ghép các đoạn có tiếng nói thành một đoạn âm thanh liền
  function trimPcm(pcm, segs, rate) {
    let n = 0; const r = segs.map(([a, b]) => { const i = Math.max(0, Math.round(a * rate)), j = Math.min(pcm.length, Math.round(b * rate)); n += Math.max(0, j - i); return [i, j]; });
    const o = new Int16Array(n); let k = 0;
    for (const [i, j] of r) if (j > i) { o.set(pcm.subarray(i, j), k); k += j - i; }
    return o;
  }
  // Bảng đổi giờ: giờ trong file âm thanh đã cắt -> giờ họp gốc
  function timeMapText(segs, fmtA, fmtB) {
    return trimMap(segs).map(m => fmtA(m.ta) + '=' + fmtB(m.a)).join(' · ');
  }

  // ---- Ghi PDF từ các trang JPEG ----
  function buildPdf(pages, wPt = 595.28, hPt = 841.89) {
    const enc = new TextEncoder(), parts = [], offs = [];
    let len = 0; const push = x => { const u = typeof x === 'string' ? enc.encode(x) : x; parts.push(u); len += u.length; };
    push('%PDF-1.4\n'); push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));
    const obj = (id, body) => { offs[id] = len; push(`${id} 0 obj\n`); for (const b of [].concat(body)) push(b); push('\nendobj\n'); };
    const n = pages.length, kids = [];
    for (let i = 0; i < n; i++) kids.push(`${3 + i * 3} 0 R`);
    obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
    obj(2, `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${n} >>`);
    pages.forEach((p, i) => {
      const pid = 3 + i * 3, cid = pid + 1, iid = pid + 2;
      obj(pid, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${wPt} ${hPt}] /Resources << /XObject << /Im0 ${iid} 0 R >> >> /Contents ${cid} 0 R >>`);
      const cs = `q ${wPt} 0 0 ${hPt} 0 0 cm /Im0 Do Q`;
      obj(cid, `<< /Length ${cs.length} >>\nstream\n${cs}\nendstream`);
      obj(iid, [`<< /Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>\nstream\n`, p.jpeg, '\nendstream']);
    });
    const total = 3 + n * 3, xref = len;
    let x = `xref\n0 ${total}\n0000000000 65535 f \n`;
    for (let i = 1; i < total; i++) x += String(offs[i]).padStart(10, '0') + ' 00000 n \n';
    push(x); push(`trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
    return parts;
  }


  // ---- WAV 16-bit mono ----
  function wavBytes(pcm, rate) {
    const n = pcm.length, o = new Uint8Array(44 + n * 2), dv = new DataView(o.buffer);
    const w = (k, t) => { for (let i = 0; i < 4; i++) o[k + i] = t.charCodeAt(i); };
    w(0, 'RIFF'); dv.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
    dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true); dv.setUint32(24, rate, true);
    dv.setUint32(28, rate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); w(36, 'data'); dv.setUint32(40, n * 2, true);
    new Int16Array(o.buffer, 44, n).set(pcm);
    return o;
  }
  // Chia các đoạn có tiếng nói thành từng phần <= maxLen giây; đoạn quá dài thì cắt ở chỗ nhỏ tiếng nhất
  function planChunks(segs, db, maxLen = 300) {
    const pieces = [];
    for (let [a, b] of segs) {
      while (b - a > maxLen) {
        const lo = Math.floor((a + maxLen * 0.75) / FR), hi = Math.floor((a + maxLen) / FR);
        let best = hi, bv = Infinity;
        for (let f = lo; f < hi && f < db.length; f++) if (db[f] < bv) { bv = db[f]; best = f; }
        const cut = best * FR; pieces.push([a, cut]); a = cut;
      }
      pieces.push([a, b]);
    }
    const chunks = []; let cur = null;
    for (const p of pieces) {
      const len = p[1] - p[0];
      if (!cur || cur.len + len > maxLen) { cur = { segs: [], len: 0 }; chunks.push(cur); }
      cur.segs.push(p); cur.len += len;
    }
    return chunks;
  }
  function chunkPcm(pcm, rate, chunk) {
    const out = new Int16Array(Math.ceil(chunk.len * rate) + 16); let k = 0;
    for (const [a, b] of chunk.segs) { const s = Math.floor(a * rate), e = Math.min(pcm.length, Math.floor(b * rate)); out.set(pcm.subarray(s, e), k); k += e - s; }
    return out.subarray(0, k);
  }
  // thời điểm trong phần -> thời điểm trong buổi họp gốc
  function chunkToOrig(chunk, t) {
    let acc = 0;
    for (const [a, b] of chunk.segs) { if (t <= acc + (b - a)) return a + Math.max(0, t - acc); acc += b - a; }
    const l = chunk.segs[chunk.segs.length - 1]; return l ? l[1] : 0;
  }
  // Tách các dòng "[MM:SS] Người 1: ..." trả về [{t, text}]
  function parseLines(text) {
    const out = [];
    for (const raw of String(text).split(/\r?\n/)) {
      const line = raw.trim(); if (!line) continue;
      const m = line.match(/^\**\[?\(?(\d{1,2}):(\d{2})(?::(\d{2}))?\)?\]?\**\s*[-–:]?\s*(.*)$/);
      if (m) { const t = m[3] != null ? (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) : (+m[1]) * 60 + (+m[2]); out.push({ t, text: m[4] }); }
      else if (out.length) out[out.length - 1].text += ' ' + line; else out.push({ t: null, text: line });
    }
    return out;
  }

  // ---- Silero VAD: xác suất có tiếng nói cho mỗi khung 32 ms -> các đoạn nói ----
  const VF = 512 / 16000;
  function speechFromProbs(probs, opts) {
    const { on = 0.5, off = 0.35, minSpeech = 0.25, minSilence = 0.3, pad = 0.1 } = opts || {};
    const segs = []; let s = -1, lastOn = -1;
    for (let i = 0; i < probs.length; i++) {
      const p = probs[i];
      if (s < 0) { if (p >= on) { s = i; lastOn = i; } }
      else if (p >= off) lastOn = i;
      else if ((i - lastOn) * VF >= minSilence) { segs.push([s, lastOn + 1]); s = -1; }
    }
    if (s >= 0) segs.push([s, lastOn + 1]);
    const dur = probs.length * VF, out = [];
    for (const [a, b] of segs) {
      if ((b - a) * VF < minSpeech) continue;
      let sum = 0; for (let i = a; i < b; i++) sum += probs[i];
      out.push({ a: Math.max(0, a * VF - pad), b: Math.min(dur, b * VF + pad), p: sum / (b - a) });
    }
    return out;
  }
  // Gộp các đoạn nói cách nhau ít hơn minGap giây (để cắt khoảng lặng và lấy hình)
  function mergeSegs(fine, minGap, pad = 0.25, dur = Infinity) {
    const out = [];
    for (const f of fine) {
      const a = Math.max(0, f.a - pad), b = Math.min(dur, f.b + pad), l = out[out.length - 1];
      if (l && a - l[1] < minGap) l[1] = Math.max(l[1], b); else out.push([a, b]);
    }
    return out;
  }
  // Chia lời thành từng đoạn ngắn để chép: tối đa maxLen giây, chỉ nối hai đoạn khi cách nhau dưới maxGap giây
  function planPieces(fine, db, maxLen = 10, maxGap = 0.6) {
    const parts = [];
    for (const f of fine) {
      let a = f.a; const b = f.b;
      while (b - a > maxLen) {
        const lo = Math.floor((a + maxLen * 0.5) / FR), hi = Math.floor((a + maxLen) / FR);
        let best = hi, bv = Infinity;
        for (let k = lo; k < hi && k < db.length; k++) if (db[k] < bv) { bv = db[k]; best = k; }
        const cut = best * FR; parts.push({ a, b: cut, p: f.p }); a = cut;
      }
      parts.push({ a, b, p: f.p });
    }
    const chunks = []; let cur = null;
    for (const q of parts) {
      const last = cur && cur.segs[cur.segs.length - 1];
      if (!cur || q.a - last[1] > maxGap || (q.b - cur.segs[0][0]) > maxLen) { cur = { segs: [], len: 0, pw: 0 }; chunks.push(cur); }
      cur.segs.push([q.a, q.b]); cur.len += q.b - q.a; cur.pw += q.p * (q.b - q.a);
    }
    for (const c of chunks) c.p = c.len ? c.pw / c.len : 0;
    return chunks;
  }
  // Câu hay bị Whisper bịa ra ở chỗ im lặng hoặc ồn
  const HALLU = [/subscribe/i, /đăng ký kênh/i, /ghiền mì gõ/i, /cảm ơn (các bạn )?đã (theo dõi|xem)/i, /hẹn gặp lại (các bạn )?(trong|ở)/i, /like và share/i, /nhấn chuông/i, /vtv|thời sự|bản tin/i];
  // Trả về { text, flag } ; text rỗng nghĩa là bỏ đoạn
  function judge(text, len, p) {
    let t = String(text || '').trim();
    if (!t) return { text: '' };
    if (HALLU.some(r => r.test(t))) return { text: '' };
    const words = t.split(/\s+/), uniq = new Set(words.map(w => w.toLowerCase())).size;
    const rate = t.length / Math.max(0.5, len);
    if (rate > 30 && t.length > 40) return { text: '' };
    let flag = false;
    if (p != null && p < 0.6) flag = true;
    if (words.length > 8 && uniq / words.length < 0.4) flag = true;
    if (rate > 22) flag = true;
    return { text: t, flag };
  }

  const fmtH = s => { s = Math.max(0, Math.round(s)); return [Math.floor(s / 3600), Math.floor(s % 3600 / 60), s % 60].map(x => String(x).padStart(2, '0')).join(':'); };

  const fmt = s => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0'); };

  G.MTCore = { parseMp4, readSamples, toAdts, adtsHeader, ascInfo, frameDb, findSpeech, trimMap, toTrim, pickSamples, buildM4a, buildPdf, fmt, FR, wavBytes, planChunks, chunkPcm, chunkToOrig, parseLines, fmtH, speechFromProbs, mergeSegs, planPieces, judge, VF, mp4aStsd, trimPcm, timeMapText };
})(typeof window !== 'undefined' ? window : globalThis);
