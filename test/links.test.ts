import { describe, it, expect } from 'vitest'
import { externalUrl } from '@core/links'

describe('externalUrl - what goes to the browser', () => {
  it('passes http and https, normalised', () => {
    expect(externalUrl('https://docs.google.com/document/d/1/edit')).toBe('https://docs.google.com/document/d/1/edit')
    expect(externalUrl(' http://localhost:4321/x ')).toBe('http://localhost:4321/x')
    expect(externalUrl('HTTPS://Example.com')).toBe('https://example.com/')
  })

  it('refuses every other scheme, which is a way to run things', () => {
    for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'vscode://file/x', 'data:text/html,hi', 'about:blank']) {
      expect(externalUrl(url)).toBeNull()
    }
  })

  it('refuses what is not a URL at all', () => {
    for (const url of ['', '   ', 'not a url', null, undefined, 42, {}]) expect(externalUrl(url)).toBeNull()
  })
})
