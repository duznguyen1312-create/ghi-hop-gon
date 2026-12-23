/* Ghi họp gọn: tạo 1 file PDF có chữ thật (tìm và chép được) xen kẽ hình theo giờ */
(function (G) {
  'use strict';
  // data: { title, info: [string], sections: [{h, p}], items: [{t, text} | {t, n, jpeg, w, h}] }, fmt: s -> 'HH:MM:SS'
  async function makePdf(PDFLib, fontkit, fonts, data, fmt, onPage) {
    const { PDFDocument, rgb } = PDFLib;
    const doc = await PDFDocument.create();
    doc.registerFontkit(fontkit);
    doc.setTitle(data.title); doc.setCreator('Ghi họp gọn'); doc.setLanguage('vi');
    const F = await doc.embedFont(fonts.regular, { subset: true });
    const B = await doc.embedFont(fonts.bold, { subset: true });
    const PW = 595.28, PH = 841.89, M = 44, W = PW - 2 * M;
    const ink = rgb(0.04, 0.05, 0.05), mute = rgb(0.29, 0.32, 0.35), red = rgb(0.91, 0.15, 0.1);
    let page, y, row = null;
    const newPage = () => { page = doc.addPage([PW, PH]); y = PH - M; row = null; if (onPage) onPage(doc.getPageCount()); };
    const wrap = (text, font, size, width) => {
      const out = [];
      for (const para of String(text).replace(/\t/g, ' ').split('\n')) {
        let line = '';
        for (const word of para.split(' ')) {
          const t = line ? line + ' ' + word : word;
          if (font.widthOfTextAtSize(t, size) > width && line) { out.push(line); line = word; }
          else line = t;
        }
        out.push(line);
      }
      return out;
    };
    const text = (str, font, size, color, after, indent = 0) => {
      const lh = size * 1.4;
      for (const l of wrap(str, font, size, W - indent)) {
        if (y - lh < M) newPage();
        y -= lh; page.drawText(l, { x: M + indent, y: y + size * 0.28, size, font, color });
      }
      y -= after || 0;
    };
    newPage();
    page.drawRectangle({ x: M, y: y - 6, width: 40, height: 5, color: red }); y -= 20;
    text(data.title, B, 22, ink, 8);
    for (const l of data.info) text(l, F, 10.5, mute, 2);
    y -= 10;
    for (const s of data.sections) { text(s.h, B, 13, ink, 3); text(s.p, F, 10.5, ink, 10); }
    text('Lời nói và hình theo thời gian', B, 13, ink, 6);
    for (const it of data.items) {
      if (it.jpeg) {
        // Hình xếp 2 cột cho PDF gọn
        const img = await doc.embedJpg(it.jpeg), colW = (W - 10) / 2;
        const sc = Math.min(colW / it.w, 170 / it.h), w = it.w * sc, h = it.h * sc;
        let x = M, top;
        if (row && row.n === 1 && h <= row.h + 1) { x = M + colW + 10; top = row.top; row = null; }
        else {
          if (y - h - 18 < M) newPage();
          top = y; row = { n: 1, top, h }; y = top - h - 22;
        }
        page.drawText(`Hình ${it.n} · ${fmt(it.t)}`, { x, y: top - 11, size: 9, font: B, color: mute });
        page.drawImage(img, { x, y: top - 14 - h, width: w, height: h });
      } else {
        row = null;
        const stamp = '[' + fmt(it.t) + ']';
        const sw = B.widthOfTextAtSize(stamp + ' ', 10.5);
        const lines = wrap(it.text, F, 10.5, W - sw);
        const lh = 10.5 * 1.4;
        lines.forEach((l, i) => {
          if (y - lh < M) newPage();
          y -= lh;
          if (i === 0) page.drawText(stamp, { x: M, y: y + 3, size: 10.5, font: B, color: mute });
          page.drawText(l, { x: M + sw, y: y + 3, size: 10.5, font: F, color: ink });
        });
        y -= 5;
      }
    }
    return await doc.save();
  }
  G.MTPdf = { makePdf };
})(typeof window !== 'undefined' ? window : globalThis);
