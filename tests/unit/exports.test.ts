import { describe, expect, it } from 'vitest';
import { csvCell } from '../../src/server/lib/exports';
import { PdfDoc } from '../../src/server/lib/pdf';

describe('CSV export cells', () => {
  it('neutralises spreadsheet formulas in text cells', () => {
    expect(csvCell('=HYPERLINK("http://x")')).toBe(`"'=HYPERLINK(""http://x"")"`);
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('-5 refund')).toBe("'-5 refund");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell('Groceries')).toBe('Groceries');
  });
  it('leaves numbers alone and quotes separators', () => {
    expect(csvCell('-12.50', false)).toBe('-12.50');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('line\nbreak')).toBe('"line\nbreak"');
    expect(csvCell(null)).toBe('');
  });
});

describe('PDF writer', () => {
  it('writes a structurally valid file with a correct cross-reference table', () => {
    const pdf = new PdfDoc();
    pdf.addPage();
    pdf.text(50, 700, 'Hello (world) \\ test', { bold: true });
    pdf.addPage();
    pdf.text(50, 700, 'Page two');
    const buf = pdf.toBuffer();
    const s = buf.toString('latin1');
    expect(s.startsWith('%PDF-1.4')).toBe(true);
    expect(s).toContain('/Count 2');
    expect(s).toContain('(Hello \\(world\\) \\\\ test) Tj');
    const xref = Number(/startxref\n(\d+)/.exec(s)![1]);
    expect(s.slice(xref, xref + 4)).toBe('xref');
    const table = s.slice(xref).split('\n').slice(3).filter((l) => / n $/.test(l));
    table.forEach((line, i) => {
      const off = Number(line.slice(0, 10));
      expect(s.slice(off, off + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`);
    });
    for (const m of s.matchAll(/<< \/Length (\d+) >>\nstream\n/g)) {
      const start = m.index! + m[0].length;
      expect(s.slice(start + Number(m[1]), start + Number(m[1]) + 10)).toBe('\nendstream');
    }
  });

  it('replaces characters outside the font encoding', () => {
    expect(PdfDoc.escape('café — €5 \u{1F600}')).toBe('café - ?5 ?');
  });
});
