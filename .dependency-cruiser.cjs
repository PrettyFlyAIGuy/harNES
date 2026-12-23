/**
 * THE ARCHITECTURE, AS A CHECK. See CONTRIBUTING.md, "How the code is laid out".
 *
 * `npm run lint:boundaries` fails on any import that breaks these rules.
 * Violations that already existed are listed in .dependency-cruiser-known.json
 * and tolerated, so the rule can be on today; that list is the migration
 * checklist and it only ever shrinks. Never add to it by hand: fix the import.
 */
module.exports = {
  forbidden: [
    {
      name: 'core-is-pure',
      comment: 'core holds tested logic: no Electron, no React, no main or renderer code.',
      severity: 'error',
      from: { path: '^src/core/' },
      to: { path: '^src/(main|renderer|agents|features)/|^node_modules/(electron|react|react-dom)/' },
    },
    {
      name: 'shared-is-types',
      comment: 'shared crosses the process boundary, so it may only depend on core types.',
      severity: 'error',
      from: { path: '^src/shared/' },
      to: { path: '^src/(main|renderer|agents|features)/' },
    },
    {
      name: 'agents-stay-below-the-host',
      comment: 'An adapter describes an agent. It never reaches into the app.',
      severity: 'error',
      from: { path: '^src/agents/' },
      to: { path: '^src/(main|renderer|features)/' },
    },
    {
      name: 'renderer-never-imports-main',
      comment: 'The two processes talk through the preload bridge, nothing else.',
      severity: 'error',
      from: { path: '^src/renderer/' },
      to: { path: '^src/main/|^node_modules/(electron|node-pty)/' },
    },
    {
      name: 'main-never-imports-renderer',
      severity: 'error',
      from: { path: '^src/main/' },
      to: { path: '^src/renderer/' },
    },
    {
      name: 'features-do-not-know-each-other',
      comment: 'Deleting one feature must never break another.',
      severity: 'error',
      from: { path: '^src/features/([^/]+)/' },
      to: { path: '^src/features/', pathNot: '^src/features/$1/|^src/features/types' },
    },
    {
      name: 'features-use-the-host-contract',
      comment: 'A feature reaches main through main/host only.',
      severity: 'error',
      from: { path: '^src/features/' },
      to: { path: '^src/main/index\\.ts$' },
    },
    {
      name: 'host-goes-through-the-feature-lists',
      comment: 'The host may name a feature only in src/features/{main,renderer,preload}.ts.',
      severity: 'error',
      from: { path: '^src/', pathNot: '^src/features/' },
      to: { path: '^src/features/[^/]+/' },
    },
    {
      name: 'feature-core-is-pure',
      comment: 'A feature\'s core.ts holds logic both processes read, so it obeys the rule core does.',
      severity: 'error',
      from: { path: '^src/features/[^/]+/core\\.ts$' },
      to: { path: '^src/(main|renderer)/|^src/features/[^/]+/(ui/|main|manager|renderer|preload)|^node_modules/(electron|react|react-dom)/' },
    },
    {
      name: 'feature-data-is-pure',
      comment: 'features/data.ts is read by both processes.',
      severity: 'error',
      from: { path: '^src/features/data\\.ts$' },
      to: { path: '^src/(main|renderer)/|^src/features/[^/]+/(ui/|main|manager|renderer|preload)' },
    },
    {
      name: 'feature-ui-stays-in-the-window',
      comment: 'A feature\'s window code reaches main over its bridge, like the host\'s does.',
      severity: 'error',
      from: { path: '^src/features/[^/]+/(ui/|renderer)' },
      to: { path: '^src/main/|^src/features/[^/]+/(main|manager)|^node_modules/(electron|node-pty)/' },
    },
    {
      name: 'feature-main-stays-in-main',
      severity: 'error',
      from: { path: '^src/features/[^/]+/(main|manager)' },
      to: { path: '^src/renderer/|^src/features/[^/]+/(ui/|renderer)' },
    },
    {
      name: 'no-circular',
      severity: 'error',
      from: { path: '^src/' },
      to: { circular: true, viaOnly: { dependencyTypesNot: ['type-only'] } },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.base.json' },
    enhancedResolveOptions: { extensions: ['.ts', '.tsx', '.js', '.mjs', '.json'] },
  },
}
