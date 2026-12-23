/**
 * NO NATIVE TOOLTIPS. The Mac draws a title attribute as its own rounded box in
 * its own font. Installed once, before React draws anything, this takes every
 * title an element is given and keeps it as `data-tip` instead, which Tips
 * draws. So the places that write `title=` stay as they are, a new one gets the
 * right look by itself, and the native box has nothing to show.
 *
 * A screen reader still has the words: as the name of a thing with no text or
 * name of its own, and as its description otherwise.
 */

export const TIP = 'data-tip'

/** The names this gave, so taking a title away never takes one somebody wrote. */
const named = new WeakMap<Element, string>()

export function takeOverTitles(proto: Pick<Element, 'setAttribute' | 'removeAttribute'>, html: abstract new () => object): void {
  const set = proto.setAttribute
  const remove = proto.removeAttribute
  const drop = (el: Element): void => {
    remove.call(el, TIP)
    remove.call(el, 'aria-description')
    if (named.has(el) && el.getAttribute('aria-label') === named.get(el)) remove.call(el, 'aria-label')
    named.delete(el)
  }
  proto.setAttribute = function (this: Element, name: string, value: string): void {
    if (name.toLowerCase() !== 'title' || !(this instanceof html)) return set.call(this, name, value)
    const text = String(value).trim()
    drop(this)
    if (!text) return
    set.call(this, TIP, text)
    if (!this.textContent?.trim() && !this.hasAttribute('aria-label')) {
      const name1 = text.split('\n')[0]!
      set.call(this, 'aria-label', name1)
      named.set(this, name1)
      if (name1 === text) return
    }
    set.call(this, 'aria-description', text)
  }
  proto.removeAttribute = function (this: Element, name: string): void {
    if (name.toLowerCase() === 'title' && this instanceof html) drop(this)
    else remove.call(this, name)
  }
}
