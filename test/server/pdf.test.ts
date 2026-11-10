import { describe, expect, it } from 'vitest'
import { PdfDocument, textWidth, wrapText } from '../../server/pdf.ts'

/** The file as text (it is all ASCII). */
const text = (bytes: Uint8Array) => new TextDecoder('latin1').decode(bytes)

describe('the PDF writer (invoices)', () => {
  it('writes a valid PDF 1.4: each object where the cross-reference table says, and the table where startxref says', () => {
    const doc = new PdfDocument({ title: 'Factuur 2026-0001', author: 'Voorbeeld', createdAt: new Date('2026-10-31T12:00:00Z') })
    doc.text(50, 60, 'Factuur', { font: 'bold', size: 20 })
    doc.addPage().text(50, 60, 'Pagina 2').line(50, 70, 545, 70).rect(50, 80, 100, 20, [0.9, 0.9, 0.9])
    const file = text(doc.toBytes())
    expect(file.startsWith('%PDF-1.4\n')).toBe(true)
    expect(file.endsWith('%%EOF\n')).toBe(true)
    expect(/^[\x09\x0A\x0D\x20-\x7E]*$/.test(file)).toBe(true)
    const xref = Number(/startxref\n(\d+)\n/.exec(file)![1])
    expect(file.slice(xref, xref + 4)).toBe('xref')
    const table = file.slice(xref).split('\n')
    const count = Number(table[1]!.split(' ')[1])
    expect(count).toBe(10)
    for (let id = 1; id < count; id++) {
      const offset = Number(table[2 + id]!.slice(0, 10))
      expect(file.slice(offset, offset + `${id} 0 obj`.length)).toBe(`${id} 0 obj`)
    }
    // Each stream's length is its content's.
    for (const match of file.matchAll(/<< \/Length (\d+) >>\nstream\n([\s\S]*?)\nendstream/g)) expect(match[2]!.length).toBe(Number(match[1]))
    expect(file).toContain('/Count 2')
    expect(file).toContain('/Title (Factuur 2026-0001) /Author (Voorbeeld) /Producer (SHADE) /CreationDate (D:20261031120000Z)')
  })

  it('writes € and Dutch letters in WinAnsi, escapes what a string can\'t hold, and puts the rest as ?', () => {
    const doc = new PdfDocument({ title: 'x' })
    doc.text(10, 10, 'Café (€ 12,50) \\ ë 日')
    expect(text(doc.toBytes())).toContain('(Caf\\351 \\(\\200 12,50\\) \\\\ \\353 ?) Tj')
  })

  it('measures text in the fonts\' own widths, aligns right, and wraps at spaces', () => {
    // Helvetica: 0 is 556 thousandths, a space 278; bold m is 889.
    expect(textWidth('00', 'regular', 10)).toBeCloseTo(11.12)
    expect(textWidth('m', 'bold', 10)).toBeCloseTo(8.89)
    const doc = new PdfDocument({ title: 'x' })
    doc.text(100, 10, '00', { size: 10, align: 'right' })
    expect(text(doc.toBytes())).toContain('88.88 831.89 Td (00) Tj')
    expect(wrapText('een twee drie vier', textWidth('een twee', 'regular', 10), 'regular', 10)).toEqual(['een twee', 'drie vier'])
    expect(wrapText('regel een\nregel twee', 500)).toEqual(['regel een', 'regel twee'])
  })
})
