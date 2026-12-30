const { createHash } = require('node:crypto')
const { lstatSync, readdirSync, readFileSync } = require('node:fs')
const { basename, dirname, join, relative, resolve, sep } = require('node:path')

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const comparePaths = (left, right) => left < right ? -1 : left > right ? 1 : 0

function regularFile(path, label) {
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`${label} must be a regular file: ${path}`)
  return readFileSync(path)
}

function fileMap(root, { ignoredSymlinks = [] } = {}) {
  const stat = lstatSync(root)
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`Identity root must be a real directory: ${root}`)
  const files = []
  function walk(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isSymbolicLink()) {
        const pathFromRoot = relative(root, path).split(sep).join('/')
        if (ignoredSymlinks.includes(pathFromRoot)) continue
        throw new Error(`Identity tree contains a symlink: ${path}`)
      }
      if (entry.isDirectory()) walk(path)
      else if (entry.isFile()) files.push([relative(root, path).split(sep).join('/'), sha256(regularFile(path, 'Identity entry'))])
      else throw new Error(`Identity tree contains a non-regular file: ${path}`)
    }
  }
  walk(root)
  return Object.fromEntries(files.sort(([left], [right]) => comparePaths(left, right)))
}

function treeSha256(files) {
  const hash = createHash('sha256')
  for (const [path, digest] of Object.entries(files).sort(([left], [right]) => comparePaths(left, right))) {
    hash.update(path).update('\0').update(digest).update('\n')
  }
  return hash.digest('hex')
}

function manifestMap(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be a file map`)
  for (const [path, digest] of Object.entries(value)) {
    if (!path || path.includes('\\') || path.includes('\0') || /^[a-z]:/iu.test(path)
      || path.split('/').some(part => !part || part === '.' || part === '..')
      || typeof digest !== 'string' || !/^[a-f0-9]{64}$/u.test(digest)) {
      throw new Error(`${label} contains an invalid path or SHA-256: ${path}`)
    }
  }
  return Object.fromEntries(Object.entries(value).sort(([left], [right]) => comparePaths(left, right)))
}

function frozenManifestPath(dist, explicit) {
  if (explicit !== undefined) {
    if (!explicit.trim()) throw new Error('CODES_LOW_BANDWIDTH_MANIFEST must name a file')
    return resolve(explicit)
  }
  const name = basename(dist)
  return name.endsWith('-candidate') ? join(dirname(dist), name.slice(0, -'-candidate'.length) + '-ready.json') : null
}

/** Capture outside the measurement window; no browser or service is started here. */
function captureProfileIdentity({ dist, repositoryRoot, manifestPath = null, sourcePaths = [] }) {
  const candidateFiles = fileMap(dist)
  if (!candidateFiles['index.html']) throw new Error(`Built frontend is missing index.html: ${dist}`)
  // Vite aliases ignored src/dist -> ../dist as a convenience link. It is not
  // product source and is never followed into the built frontend twice.
  const srcFiles = Object.fromEntries(Object.entries(fileMap(join(repositoryRoot, 'src'), { ignoredSymlinks: ['dist'] }))
    .map(([path, digest]) => ['src/' + path, digest]))
  const procedureFiles = Object.fromEntries(sourcePaths.map(path => [path, sha256(regularFile(join(repositoryRoot, path), 'Profile source'))]))
  const sourceFiles = Object.fromEntries(Object.entries({
    ...srcFiles,
    ...procedureFiles,
  }).sort(([left], [right]) => comparePaths(left, right)))
  let manifest = null
  if (manifestPath) {
    const bytes = regularFile(manifestPath, 'Frozen candidate manifest')
    const expected = JSON.parse(bytes.toString('utf8'))
    if (!expected || typeof expected !== 'object' || typeof expected.stage !== 'string' || !expected.stage
      || resolve(expected.stage) !== dist) throw new Error('Manifest stage does not match the profiled frontend')
    const expectedFiles = manifestMap(expected.candidateFiles, 'Manifest candidateFiles')
    if (JSON.stringify(expectedFiles) !== JSON.stringify(candidateFiles)
      || expected.htmlSha256 !== candidateFiles['index.html'] || expectedFiles['index.html'] !== expected.htmlSha256) {
      throw new Error('Built frontend does not exactly match the frozen candidate manifest')
    }
    if (expected.sourceStable === false) throw new Error('Frozen candidate manifest records unstable source')
    let sourceManifest = null
    if (expected.sourceManifest !== undefined) {
      if (typeof expected.sourceManifest !== 'string' || !expected.sourceManifest) throw new Error('Manifest sourceManifest must name a file')
      const path = resolve(dirname(manifestPath), expected.sourceManifest)
      const sourceBytes = regularFile(path, 'Frozen source manifest')
      const expectedSources = manifestMap(JSON.parse(sourceBytes.toString('utf8')).files, 'Source manifest files')
      if (!Object.keys(srcFiles).length) throw new Error('Current product source map is empty')
      const expectedProductSources = Object.fromEntries(Object.entries(expectedSources).filter(([path]) => path.startsWith('src/')))
      if (JSON.stringify(expectedProductSources) !== JSON.stringify(srcFiles)) {
        throw new Error('Current product source file map does not exactly match the frozen source manifest')
      }
      sourceManifest = { path, sha256: sha256(sourceBytes), verifiedProductFiles: Object.keys(srcFiles).length }
    }
    manifest = { path: manifestPath, sha256: sha256(bytes), sourceManifest }
  }
  return {
    build: { directory: dist, htmlSha256: candidateFiles['index.html'], candidateFiles,
      treeSha256: treeSha256(candidateFiles), fileCount: Object.keys(candidateFiles).length, manifest },
    source: { repositoryRoot, files: sourceFiles, treeSha256: treeSha256(sourceFiles), fileCount: Object.keys(sourceFiles).length, procedureFiles },
    // A stable checkout alone cannot establish which sources produced a build.
    sourceManifestMatchesCurrent: manifest?.sourceManifest ? true : null,
  }
}

module.exports = { captureProfileIdentity, frozenManifestPath }
