/** What the intro is made of, before anything moves. */

import { BUTTONS, HEADINGS, WORDS, kept } from '../words'

export const WORDMARK = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAHCAYAAABOfc6SAAAAp0lEQVR42r1UMQ7DIAw8V9kZmMPAO3h+3pEhzBnyAndyhdBR3CrtSUgIG+TznZHrPBQAQkyCH6GWrACwbruwM9sz2B2Ws267LPgjasnakhgV621ALVlfBEwJQ6tIHxvFQ0zS5jJVZyS8sDeEWWhmqz7uKXpkl3cWYpb7ykJMAQbPHHkLnsXMQg9v8SEmsXWX/J/Mzoj04unqdR7qVeGO36ona6ox+z0B9IqGlom9OVMAAAAASUVORK5CYII='

const pill = `<div class="ihud"><div class="ibrand"><div class="ipill"><img src="${WORDMARK}" alt="harNES"></div><p>AGENT CONSOLE</p></div></div>`

export const MARKUP = `
<canvas data-i="canvas" aria-hidden="true"></canvas>
<div class="layer" data-i="titles"><p class="story" data-i="story" role="status"></p>
 <div class="logo" data-i="logo" hidden><h1><img src="${WORDMARK}" alt=""><span class="sr">harNES</span></h1><p>AGENT CONSOLE</p></div>
 <button type="button" class="b gold press" data-i="start" hidden><span>PRESS START</span></button><p class="version" data-i="version" hidden></p></div>
<div class="layer" data-i="gates" hidden><button type="button" class="hit" data-i="gate0" data-gate="claude"></button><button type="button" class="hit" data-i="gate1" data-gate="codex"></button><div class="hit" data-i="mac" data-point></div></div>
<section class="say" data-i="say" hidden><canvas data-i="face" aria-hidden="true"></canvas><div class="said" data-i="said" role="status"></div></section>
<section class="screen" data-i="shelf" hidden>${pill}
 <div class="pick" data-i="pick"><div class="phead"><h2>${WORDS['shelf.title']}</h2><p data-i="count"></p></div>
  <div class="idrawer"><div class="carts" data-i="carts" role="group" aria-label="Cartridges"></div></div><div class="detail" data-i="detail"></div></div>
 <div class="first" data-i="first" hidden><h2>${WORDS['shelf.first.title']}</h2><p class="replay" data-i="replay" hidden>${WORDS['shelf.replay']}</p><div class="two">
  <div class="opt" data-i="o0" data-o="0"><div class="big" data-i="big"></div><h3>${HEADINGS[0]}</h3><p>${kept(WORDS['shelf.first.project']).replace('. ', '. <br>')}</p><div class="opens" data-i="agents0"></div><button type="button" class="b" data-i="choose">${BUTTONS.folder}</button></div>
  <div class="opt" data-i="o1" data-o="1"><div class="big" data-i="big1"></div><h3>${HEADINGS[1]}</h3><p>${kept(WORDS['shelf.terminal'])}</p><button type="button" class="b" data-i="openterm">${BUTTONS.terminal}</button></div></div></div>
</section>
<div class="tty" data-i="tty" hidden role="group" aria-label="A terminal"></div>
<div class="nav" data-i="nav" hidden><button type="button" class="b quiet" data-i="back">BACK</button><div class="marks" data-i="marks" role="img"></div><button type="button" class="b quiet" data-i="esc">ESC SKIP</button></div>
<div class="line" data-i="line" hidden></div>`
