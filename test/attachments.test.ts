import { describe, it, expect } from 'vitest'
import {
  escapePath,
  pathsToInput,
  attachmentName,
  isImageAttachment,
} from '@core/attachments'

describe('escapePath - Terminal.app style', () => {
  it('leaves a plain path alone', () => {
    expect(escapePath('/Users/me/shot.png')).toBe('/Users/me/shot.png')
  })

  it('backslash-escapes spaces and shell metacharacters', () => {
    expect(escapePath('/Users/me/My Shot (1).png')).toBe('/Users/me/My\\ Shot\\ \\(1\\).png')
    expect(escapePath("/tmp/it's.txt")).toBe("/tmp/it\\'s.txt")
    expect(escapePath('/tmp/a&b$c')).toBe('/tmp/a\\&b\\$c')
  })

  it('leaves letters of any script whole: an emoji was cut in two', () => {
    expect(escapePath('/a/über 日本 😀.png')).toBe('/a/über\\ 日本\\ 😀.png')
    // The space macOS writes before AM and PM in a screenshot's name.
    expect(escapePath('/a/2.05\u202fPM.png')).toBe('/a/2.05\u202fPM.png')
  })

  it('keeps ~ and : unescaped so paths still read as paths', () => {
    expect(escapePath('~/x:y')).toBe('~/x:y')
  })
})

describe('pathsToInput', () => {
  it('joins with spaces and ends with one, so typing can continue', () => {
    expect(pathsToInput(['/a/b.png', '/c d/e.png'])).toBe('/a/b.png /c\\ d/e.png ')
  })

  it('is empty for nothing', () => {
    expect(pathsToInput([])).toBe('')
    expect(pathsToInput(['', null as unknown as string])).toBe('')
  })
})

describe('attachmentName', () => {
  const at = new Date(2026, 8, 3, 14, 5, 9)

  it('stamps the time and picks the extension from the mime type', () => {
    expect(attachmentName('image/png', at, 0)).toBe('paste-20260903-140509.png')
    expect(attachmentName('image/jpeg', at, 0)).toBe('paste-20260903-140509.jpg')
  })

  it('numbers a second paste in the same second', () => {
    expect(attachmentName('image/png', at, 1)).toBe('paste-20260903-140509-1.png')
  })

  it('falls back to .bin for an unknown type', () => {
    expect(attachmentName('application/x-thing', at, 0)).toBe('paste-20260903-140509.bin')
  })
})

describe('isImageAttachment', () => {
  it('goes by the type, then by the name when a drop has none', () => {
    expect(isImageAttachment('image/png', '/tmp/x')).toBe(true)
    expect(isImageAttachment('', '/tmp/CleanShot 2026-09-03 at 16.20.13.PNG')).toBe(true)
    expect(isImageAttachment('application/pdf', '/tmp/spec.pdf')).toBe(false)
    // An SVG is a document the agent can read; rasterising it loses the markup.
    expect(isImageAttachment('image/svg+xml', '/tmp/logo.svg')).toBe(false)
  })
  it('does not treat a name that merely contains a dot as an extension', () => {
    expect(isImageAttachment(null, '/tmp/archive.tar.gz')).toBe(false)
    expect(isImageAttachment(null, '/tmp/no-extension')).toBe(false)
  })
})
