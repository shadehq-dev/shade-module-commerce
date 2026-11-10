/*
 * A small PDF writer (Dimitri, 31 October 2026: our own rather than a library), enough for an invoice: A4 pages, text
 * in the standard Helvetica and Helvetica-Bold (every PDF reader has them, so nothing is embedded), left or right
 * aligned and wrapped to a width, lines and filled boxes. Text is WinAnsi: Western European letters, € and the usual
 * punctuation; anything else is written as `?`. Coordinates are in points from the page's top-left corner. Grow it the
 * pdfkit way as invoices need more (images, embedded fonts).
 *
 * The file is PDF 1.4, all ASCII (strings escaped), uncompressed: small for an invoice, and readable in a test.
 */

export type PdfFont = 'regular' | 'bold'
/** A colour as red, green and blue from 0 to 1. */
export type PdfColor = readonly [number, number, number]

export interface PdfTextOptions {
  font?: PdfFont
  /** In points; 10 by default. */
  size?: number
  /** `right`: `x` is where the text ends. */
  align?: 'left' | 'right'
  color?: PdfColor
}

/** A4 in points. */
export const PAGE_WIDTH = 595.28
export const PAGE_HEIGHT = 841.89

const BLACK: PdfColor = [0, 0, 0]

/** WinAnsi's codes from 128 to 159 that differ from Latin-1, by the character they stand for. */
const WIN_ANSI_EXTRA: Record<string, number> = {
  '€': 128, '‚': 130, 'ƒ': 131, '„': 132, '…': 133, '†': 134, '‡': 135, 'ˆ': 136, '‰': 137, 'Š': 138, '‹': 139, 'Œ': 140,
  'Ž': 142, '‘': 145, '’': 146, '“': 147, '”': 148, '•': 149, '–': 150, '—': 151, '˜': 152, '™': 153, 'š': 154, '›': 155,
  'œ': 156, 'ž': 158, 'Ÿ': 159
}

/** A character's WinAnsi code, or `?`'s. A narrow no-break space (as `Intl` puts before €) becomes a space. */
function winAnsi(char: string): number {
  const code = char.codePointAt(0)!
  if (char === ' ' || char === ' ') return 32
  if ((code >= 32 && code <= 126) || (code >= 160 && code <= 255)) return code
  return WIN_ANSI_EXTRA[char] ?? 63
}

/** Widths in thousandths of the font size, for WinAnsi codes 32 to 255 (the fonts' AFM metrics). */
const WIDTHS: Record<PdfFont, number[]> = {
  regular: widths(
    '278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556 '
    + '1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 '
    + '333 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 260 334 584 556 '
    + '556 556 222 556 333 1000 556 556 333 1000 667 333 1000 556 611 556 556 222 222 333 333 350 556 1000 333 1000 500 333 944 556 500 667 '
    + '278 333 556 556 556 556 260 556 333 737 370 556 584 333 737 333 400 584 333 333 333 556 537 278 333 333 365 556 834 834 834 611 '
    + '667 667 667 667 667 667 1000 722 667 667 667 667 278 278 278 278 722 722 778 778 778 778 778 584 778 722 722 722 722 667 667 611 '
    + '556 556 556 556 556 556 889 500 556 556 556 556 278 278 278 278 556 556 556 556 556 556 556 584 611 556 556 556 556 500 556 500'
  ),
  bold: widths(
    '278 333 474 556 556 889 722 238 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 333 333 584 584 584 611 '
    + '975 722 722 722 722 667 611 778 722 278 556 722 611 833 722 778 667 778 722 667 611 722 667 944 667 667 611 333 278 333 584 556 '
    + '333 556 611 556 611 556 333 611 611 278 278 556 278 889 611 611 611 611 389 556 333 611 556 778 556 556 500 389 280 389 584 556 '
    + '556 556 278 556 500 1000 556 556 333 1000 667 333 1000 556 611 556 556 278 278 500 500 350 556 1000 333 1000 556 333 944 556 500 667 '
    + '278 333 556 556 556 556 280 556 333 737 370 556 584 333 737 333 400 584 333 333 333 611 556 278 333 333 365 556 834 834 834 611 '
    + '722 722 722 722 722 722 1000 722 667 667 667 667 278 278 278 278 722 722 778 778 778 778 778 584 778 722 722 722 722 667 667 611 '
    + '556 556 556 556 556 556 889 556 556 556 556 556 278 278 278 278 611 611 611 611 611 611 611 584 611 611 611 611 611 556 611 556'
  )
}

function widths(list: string): number[] {
  const values = list.trim().split(/\s+/).map(Number)
  if (values.length !== 224) throw new Error(`A width table has 224 entries, not ${values.length}`)
  return values
}

/** How wide `text` is in points. */
export function textWidth(text: string, font: PdfFont = 'regular', size = 10): number {
  let units = 0
  for (const char of text) units += WIDTHS[font][winAnsi(char) - 32] ?? 556
  return units * size / 1000
}

/** `text` broken into lines no wider than `maxWidth`, at spaces (a word longer than a line stands alone). */
export function wrapText(text: string, maxWidth: number, font: PdfFont = 'regular', size = 10): string[] {
  const lines: string[] = []
  for (const paragraph of text.split('\n')) {
    let line = ''
    for (const word of paragraph.split(/ +/)) {
      const next = line ? `${line} ${word}` : word
      if (line && textWidth(next, font, size) > maxWidth) {
        lines.push(line)
        line = word
      } else line = next
    }
    lines.push(line)
  }
  return lines
}

/** A PDF literal string: WinAnsi bytes, with `\`, `(`, `)` and everything outside printable ASCII escaped. */
function pdfString(text: string): string {
  let out = '('
  for (const char of text) {
    const code = winAnsi(char)
    if (code === 92 || code === 40 || code === 41) out += `\\${String.fromCharCode(code)}`
    else if (code < 32 || code > 126) out += `\\${code.toString(8).padStart(3, '0')}`
    else out += String.fromCharCode(code)
  }
  return `${out})`
}

const num = (value: number) => (Math.round(value * 100) / 100).toString()
const rgb = (color: PdfColor) => color.map(num).join(' ')

/** A PDF document being written: add pages, draw on the last one, then `toBytes()`. */
export class PdfDocument {
  private readonly pages: string[][] = []

  private readonly info: { title: string, author?: string, createdAt?: Date }

  constructor(info: { title: string, author?: string, createdAt?: Date }) {
    this.info = info
  }

  /** A new A4 page; drawing goes on it from now on. */
  addPage(): this {
    this.pages.push([])
    return this
  }

  get pageCount(): number {
    return this.pages.length
  }

  private get page(): string[] {
    if (!this.pages.length) this.addPage()
    return this.pages.at(-1)!
  }

  /** Writes one line of text with its baseline at `y`. */
  text(x: number, y: number, text: string, options: PdfTextOptions = {}): this {
    const font = options.font ?? 'regular'
    const size = options.size ?? 10
    const left = options.align === 'right' ? x - textWidth(text, font, size) : x
    this.page.push(`BT ${rgb(options.color ?? BLACK)} rg /${font === 'bold' ? 'F2' : 'F1'} ${num(size)} Tf ${num(left)} ${num(PAGE_HEIGHT - y)} Td ${pdfString(text)} Tj ET`)
    return this
  }

  /** Writes `text` wrapped to `maxWidth`, one line every `lineHeight` (1.3 × size); gives the y below the last line. */
  paragraph(x: number, y: number, text: string, maxWidth: number, options: PdfTextOptions & { lineHeight?: number } = {}): number {
    const size = options.size ?? 10
    const step = options.lineHeight ?? size * 1.3
    let at = y
    for (const line of wrapText(text, maxWidth, options.font, size)) {
      this.text(x, at, line, options)
      at += step
    }
    return at
  }

  line(x1: number, y1: number, x2: number, y2: number, options: { width?: number, color?: PdfColor } = {}): this {
    this.page.push(`${rgb(options.color ?? BLACK)} RG ${num(options.width ?? 0.5)} w ${num(x1)} ${num(PAGE_HEIGHT - y1)} m ${num(x2)} ${num(PAGE_HEIGHT - y2)} l S`)
    return this
  }

  /** A filled box with its top-left corner at `x`, `y`. */
  rect(x: number, y: number, width: number, height: number, color: PdfColor): this {
    this.page.push(`${rgb(color)} rg ${num(x)} ${num(PAGE_HEIGHT - y - height)} ${num(width)} ${num(height)} re f`)
    return this
  }

  /** The finished file. */
  toBytes(): Uint8Array {
    if (!this.pages.length) this.addPage()
    const objects: string[] = []
    const add = (body: string) => objects.push(body)
    // 1 catalog, 2 pages, 3 and 4 the fonts, 5 the info; then each page and its content.
    const pageIds = this.pages.map((_, i) => 6 + i * 2)
    add('<< /Type /Catalog /Pages 2 0 R >>')
    add(`<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`)
    add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>')
    add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>')
    const created = this.info.createdAt ?? new Date()
    const date = `D:${created.toISOString().replace(/[-:T]/g, '').slice(0, 14)}Z`
    add(`<< /Title ${pdfString(this.info.title)}${this.info.author ? ` /Author ${pdfString(this.info.author)}` : ''} /Producer (SHADE) /CreationDate (${date}) >>`)
    for (const [i, page] of this.pages.entries()) {
      const content = page.join('\n')
      add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(PAGE_WIDTH)} ${num(PAGE_HEIGHT)}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${pageIds[i]! + 1} 0 R >>`)
      add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`)
    }
    // All ASCII: a character is a byte, so lengths are offsets.
    let file = '%PDF-1.4\n'
    const offsets: number[] = []
    for (const [i, body] of objects.entries()) {
      offsets.push(file.length)
      file += `${i + 1} 0 obj\n${body}\nendobj\n`
    }
    const xref = file.length
    file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`
    file += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`
    return new TextEncoder().encode(file)
  }
}
