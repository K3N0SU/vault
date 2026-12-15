
type Op = string;

export class PdfDoc {
  private pages: Op[][] = [];
  readonly width = 612;
  readonly height = 792;

  addPage() {
    this.pages.push([]);
    return this.pages.length - 1;
  }

  private get ops() {
    if (this.pages.length === 0) this.addPage();
    return this.pages[this.pages.length - 1];
  }

  static escape(s: string) {
    return s
      .replace(/[–—]/g, '-')
      .replace(/[‘’]/g, "'")
      .replace(/[“”]/g, '"')
      .replace(/•/g, '*')
      .replace(/[^\x20-\x7e\xa0-\xff]/gu, '?')
      .replace(/([\\()])/g, '\\$1');
  }

  text(x: number, y: number, s: string, opts: { size?: number; bold?: boolean; color?: [number, number, number]; align?: 'left' | 'right' } = {}) {
    const size = opts.size ?? 10;
    const font = opts.bold ? 'F2' : 'F1';
    const width = opts.align === 'right' ? PdfDoc.measure(s, size, !!opts.bold) : 0;
    const [r, g, b] = opts.color ?? [0.1, 0.13, 0.17];
    this.ops.push(`${r} ${g} ${b} rg BT /${font} ${size} Tf ${(x - width).toFixed(2)} ${y.toFixed(2)} Td (${PdfDoc.escape(s)}) Tj ET`);
  }

  static measure(s: string, size: number, bold: boolean) {
    let w = 0;
    for (const ch of s) {
      if ('0123456789$.,-+'.includes(ch)) w += ch === '.' || ch === ',' ? 0.278 : 0.556;
      else if (ch === ' ') w += 0.278;
      else w += bold ? 0.6 : 0.55;
    }
    return w * size;
  }

  line(x1: number, y1: number, x2: number, y2: number, gray = 0.85, width = 0.6) {
    this.ops.push(`${gray} G ${width} w ${x1} ${y1} m ${x2} ${y2} l S`);
  }

  rect(x: number, y: number, w: number, h: number, rgb: [number, number, number]) {
    this.ops.push(`${rgb.join(' ')} rg ${x} ${y} ${w} ${h} re f`);
  }

  toBuffer(): Buffer {
    if (this.pages.length === 0) this.addPage();
    const objects: string[] = [];
    const add = (body: string) => {
      objects.push(body);
      return objects.length;
    };
    const catalog = add('');
    const pagesObj = add('');
    const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    const kids: number[] = [];
    for (const ops of this.pages) {
      const stream = ops.join('\n');
      const content = add(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`);
      kids.push(
        add(
          `<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${this.width} ${this.height}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${content} 0 R >>`,
        ),
      );
    }
    objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
    objects[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;

    let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
    const offsets: number[] = [];
    objects.forEach((body, i) => {
      offsets.push(Buffer.byteLength(out, 'latin1'));
      out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    });
    const xref = Buffer.byteLength(out, 'latin1');
    out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
    out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(out, 'latin1');
  }
}
