/**
 * IS THIS FEATURE'S FOLDER THERE? A test about several features leaves out what is said of one whose WHOLE folder was
 * deleted (scripts/check-removal.mjs), and of nothing else: with the folder there, everything in it has to hold.
 */
import fs from 'node:fs'
import path from 'node:path'

const FEATURES = path.join(__dirname, '..', '..', 'src', 'features')
export const featureHere = (name: string): boolean => fs.existsSync(path.join(FEATURES, name))
/** These, without those of a feature that is not there. */
export const ofFeatures = <T>(...of: Array<readonly [feature: string, value: T]>): T[] => of.filter(([f]) => featureHere(f)).map(([, v]) => v)
