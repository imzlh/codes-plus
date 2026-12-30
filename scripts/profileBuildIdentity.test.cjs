const test = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { basename, dirname, join, resolve } = require('node:path')
const { captureProfileIdentity, frozenManifestPath } = require('./profileBuildIdentity.cjs')

const digest = value => createHash('sha256').update(value).digest('hex')
function fixture(t, name = 'stage') {
  const root = mkdtempSync(join(tmpdir(), 'codes-profile-identity-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repositoryRoot = join(root, 'repo')
  const dist = join(root, name)
  mkdirSync(join(repositoryRoot, 'src'), { recursive: true })
  mkdirSync(join(repositoryRoot, 'scripts'), { recursive: true })
  mkdirSync(join(dist, 'assets'), { recursive: true })
  writeFileSync(join(repositoryRoot, 'src', 'helper.ts'), 'projection-v1')
  writeFileSync(join(repositoryRoot, 'scripts', 'profiler.cjs'), 'runner-v1', { flag: 'w' })
  writeFileSync(join(dist, 'index.html'), '<script src="/assets/app.js"></script>')
  writeFileSync(join(dist, 'assets', 'app.js'), 'built-app-v1')
  const manifestPath = join(root, 'ready.json')
  const makeManifest = () => {
    const expected = captureProfileIdentity({ dist, repositoryRoot, sourcePaths: ['scripts/profiler.cjs'] })
    writeFileSync(manifestPath, JSON.stringify({ stage: dist, htmlSha256: expected.build.htmlSha256,
      candidateFiles: expected.build.candidateFiles, sourceManifest: 'source.json' }))
    writeFileSync(join(root, 'source.json'), JSON.stringify({ files: Object.fromEntries(
      Object.entries(expected.source.files).filter(([path]) => path.startsWith('src/')),
    ) }))
  }
  makeManifest()
  return { root, repositoryRoot, dist, manifestPath, makeManifest }
}

test('accepts an exact frozen build and runtime-source map', t => {
  const value = fixture(t)
  const identity = captureProfileIdentity({ ...value, sourcePaths: ['scripts/profiler.cjs'] })
  assert.equal(identity.build.fileCount, 2)
  assert.equal(identity.sourceManifestMatchesCurrent, true)
  assert.equal(identity.build.manifest.path, value.manifestPath)
})

test('rejects an added, deleted, or changed build asset', t => {
  const value = fixture(t)
  for (const change of [
    () => writeFileSync(join(value.dist, 'extra.js'), 'extra'),
    () => rmSync(join(value.dist, 'assets', 'app.js')),
    () => writeFileSync(join(value.dist, 'assets', 'app.js'), 'changed'),
  ]) {
    change()
    assert.throws(() => captureProfileIdentity({ ...value, sourcePaths: ['scripts/profiler.cjs'] }), /does not exactly match/u)
    value.makeManifest()
  }
})

test('rejects manifest stage and HTML digest mismatch', t => {
  const value = fixture(t)
  let manifest = JSON.parse(require('node:fs').readFileSync(value.manifestPath, 'utf8'))
  manifest.stage = join(value.root, 'other')
  writeFileSync(value.manifestPath, JSON.stringify(manifest))
  assert.throws(() => captureProfileIdentity({ ...value, sourcePaths: ['scripts/profiler.cjs'] }), /stage does not match/u)
  value.makeManifest()
  manifest = JSON.parse(require('node:fs').readFileSync(value.manifestPath, 'utf8'))
  manifest.htmlSha256 = digest('incorrect')
  writeFileSync(value.manifestPath, JSON.stringify(manifest))
  assert.throws(() => captureProfileIdentity({ ...value, sourcePaths: ['scripts/profiler.cjs'] }), /does not exactly match/u)
})

test('rejects a current runtime source map with additions, deletions, or content changes', t => {
  const value = fixture(t)
  const helper = join(value.repositoryRoot, 'src', 'helper.ts')
  for (const change of [
    () => writeFileSync(helper, 'projection-v2'),
    () => rmSync(helper),
    () => writeFileSync(join(value.repositoryRoot, 'src', 'new-helper.ts'), 'projection-new'),
  ]) {
    change()
    assert.throws(() => captureProfileIdentity({ ...value, sourcePaths: ['scripts/profiler.cjs'] }), /source.*map/u)
    value.makeManifest()
  }
})

test('rejects symlinked build entries, candidate manifests, and source manifests', t => {
  const value = fixture(t)
  const external = join(value.root, 'external.js')
  writeFileSync(external, 'external')
  const asset = join(value.dist, 'assets', 'external.js')
  symlinkSync(external, asset)
  assert.throws(() => captureProfileIdentity({ ...value, manifestPath: null, sourcePaths: ['scripts/profiler.cjs'] }), /symlink/u)
  rmSync(asset)
  const candidateLink = join(value.root, 'ready-link.json')
  symlinkSync(value.manifestPath, candidateLink)
  assert.throws(() => captureProfileIdentity({ ...value, manifestPath: candidateLink, sourcePaths: ['scripts/profiler.cjs'] }), /regular file/u)
  const sourcePath = join(value.root, 'source.json')
  const sourceLink = join(value.root, 'source-link.json')
  symlinkSync(sourcePath, sourceLink)
  const manifest = JSON.parse(require('node:fs').readFileSync(value.manifestPath, 'utf8'))
  manifest.sourceManifest = basename(sourceLink)
  writeFileSync(value.manifestPath, JSON.stringify(manifest))
  assert.throws(() => captureProfileIdentity({ ...value, sourcePaths: ['scripts/profiler.cjs'] }), /regular file/u)
})

test('infers a sibling ready manifest only for candidate directories', t => {
  const candidate = fixture(t, 'codes-next4-final-candidate')
  assert.equal(frozenManifestPath(candidate.dist, undefined), join(dirname(candidate.dist), 'codes-next4-final-ready.json'))
  assert.equal(frozenManifestPath(join(candidate.root, 'dist'), undefined), null)
  assert.throws(() => frozenManifestPath(candidate.dist, '  '), /must name/u)
})
