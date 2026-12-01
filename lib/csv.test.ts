import { describe, expect, it } from 'vitest'
import { csvHeaders, csvSafe, toCsv } from './csv'

describe('toCsv', () => {
  it('starts with a byte-order mark, uses ; and ends each line with CRLF', () => {
    expect(toCsv(['Име', 'Брой'], [['Иван Петров', 3]])).toBe('﻿"Име";"Брой"\r\n"Иван Петров";3\r\n')
  })

  it('keeps a formula-looking name as text', () => {
    const out = toCsv(['Name'], [['=HYPERLINK("x")'], ['+1'], ['-2'], ['@a'], ['\tb']])
    expect(out).toContain(`"'=HYPERLINK(""x"")"`)
    for (const v of [`"'+1"`, `"'-2"`, `"'@a"`, `"'\tb"`]) expect(out).toContain(v)
  })

  it('quotes separators, quotes and line breaks inside a value', () => {
    expect(toCsv(['a'], [['x; "y"\nz']])).toBe('﻿"a"\r\n"x; ""y""\nz"\r\n')
  })

  it('writes numbers as numbers, negative ones too, and empties as nothing', () => {
    expect(toCsv(['n', 'm', 'e', 'u'], [[-5, 0, null, undefined]])).toBe('﻿"n";"m";"e";"u"\r\n-5;0;;\r\n')
  })

  it('can use a comma', () => {
    expect(toCsv(['a', 'b'], [['1', 2]], { separator: ',' })).toBe('﻿"a","b"\r\n"1",2\r\n')
  })
})

describe('csvSafe', () => {
  it('leaves ordinary text alone', () => {
    expect(csvSafe('Ann Lee')).toBe('Ann Lee')
  })
})

describe('csvHeaders', () => {
  it('names the file and strips characters that would break the header', () => {
    expect(csvHeaders('a"b\r\n.csv')).toMatchObject({ 'Content-Disposition': 'attachment; filename="ab.csv"' })
  })
})
