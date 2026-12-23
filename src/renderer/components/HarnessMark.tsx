/**
 * Which harness a pane runs, as a mark you can tell apart at rail size.
 *
 * Two agents can share a project name, a class and a status, and until this
 * existed nothing on a party card said which was which. The mark is DRAWN,
 * like the mercenary icon, because the label face has no logos in it and a
 * word would cost the card a column it does not have.
 *
 * Nineteen by nineteen, traced from each maker's shipping app icon, in the
 * brand's own colour: Claude's terracotta burst, OpenAI's white knot. A harness
 * with no drawing gets its initial in a box, so a fork's agent still reads.
 */

import { PixelGrid } from './Sprites'
import { getAdapter } from '../../agents'

interface Mark {
  grid: string[]
  palette: Record<string, string>
  /**
   * A MONOCHROME mark: drawn in the interface's own text ink rather than a
   * fixed colour. OpenAI's knot is black on light and white on dark by its
   * maker's rule, and a fixed white one all but vanished on light mode's pale
   * ground. `palette` is then only the colour before the stylesheet applies.
   */
  ink?: boolean
}

/**
 * Claude: the burst - eleven tapered rays radiating from a solid hub.
 *
 * TRACED, NOT DRAWN. The first version was an eight-ray asterisk with a hollow
 * centre, invented from memory, and it was not the mark: the real one has
 * eleven rays, they are not evenly spaced, and they converge on solid ink
 * rather than a hole. This grid is the shipping app icon downsampled - the
 * cream separated from the coral by colour, then thresholded.
 */
const CLAUDE_MARK: Mark = {
  palette: { '#': '#d97757' },
  grid: [
    '.....#.............',
    '.....##...##.......',
    '.....##...##...#...',
    '......##..##..##...',
    '..##..##..#..###...',
    '..###..##.#.###....',
    '....##.#######.....',
    '.....########......',
    '.......############',
    '###############....',
    '.......##########..',
    '......#######..####',
    '....##..######.....',
    '..###..#.#.####....',
    '..#...##.#..#..#...',
    '.....##..#..##..#..',
    '....##...#...##....',
    '........##.........',
    '.........#.........',
  ],
}

/**
 * OpenAI: the knot - a hexagonal interlace, not a ring.
 *
 * Same correction, same method. The invented version was an outer ring with
 * ties to an inner one, which is a description of the knot rather than the
 * knot; the real mark's strands pass over and under each other, and that
 * interlacing is the only thing that makes it recognisable at all.
 */
const OPENAI_MARK: Mark = {
  palette: { '#': '#f8f8f8' },
  ink: true,
  grid: [
    '......####.........',
    '.....#....####.....',
    '....#.....##..##...',
    '...##...##......#..',
    '..##..##....#...#..',
    '.#.##.#...#####..#.',
    '##.##.#.###...####.',
    '#..##.###.###...##.',
    '#..##.#.....##...#.',
    '#...#.#.....#.#...#',
    '.#...##.....#.##..#',
    '.##...###.###.##..#',
    '.####...###.#.##.##',
    '.#..#####...#.##.#.',
    '..#...#....##..##..',
    '..#......##...##...',
    '...##..##.....#....',
    '.....####...##.....',
    '.........####......',
  ],
}

const MARKS: Record<string, Mark> = {
  claude: CLAUDE_MARK,
  codex: OPENAI_MARK,
}

/**
 * NINETEEN PIXELS, not thirteen. The grid is nineteen cells across, so at
 * thirteen every cell would be two thirds of a pixel and the interlace that
 * makes the knot a knot would smear into a blob. Eleven cells was the whole
 * reason the old marks were invented rather than traced: a burst of eleven
 * rays cannot resolve in an eleven-wide grid, so any 11x11 version is a guess
 * at the shape rather than a reduction of it.
 */
export function HarnessMark({ agentId, size = 19 }: { agentId: string; size?: number }) {
  const adapter = getAdapter(agentId)
  const mark = MARKS[adapter.id]
  return (
    <span className={`hmark${mark?.ink ? ' hmark-ink' : ''}`} title={adapter.label} aria-label={adapter.label} role="img">
      {mark ? (
        <PixelGrid grid={mark.grid} palette={mark.palette} width={size} height={size} />
      ) : (
        <span className="hmark-letter" style={{ width: size, height: size, fontSize: Math.round(size * 0.7) }}>
          {adapter.label.charAt(0)}
        </span>
      )}
    </span>
  )
}
