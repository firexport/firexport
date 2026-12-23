// The posix half of Node's `path`, for pasted scripts (`path.join(__dirname, 'key.json')`). The SDK does not use it.
function normalize(path) {
  const parts = []
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..' && parts.length > 0 && parts.at(-1) !== '..') parts.pop()
    else if (part !== '..' || !isAbsolute(path)) parts.push(part)
  }
  const end = path.endsWith('/') && parts.length > 0 ? '/' : ''
  return (isAbsolute(path) ? '/' : '') + parts.join('/') + end || '.'
}
const isAbsolute = (path) => path.startsWith('/')
const join = (...paths) => normalize(paths.filter(Boolean).join('/') || '.')
function resolve(...paths) {
  let full = ''
  for (const path of ['/', ...paths]) full = isAbsolute(path) ? path : `${full}/${path}`
  const out = normalize(full)
  return out.length > 1 && out.endsWith('/') ? out.slice(0, -1) : out
}
function basename(path, suffix = '') {
  const base = path.replace(/\/+$/, '').split('/').pop()
  return suffix && base !== suffix && base.endsWith(suffix) ? base.slice(0, -suffix.length) : base
}
function dirname(path) {
  const trimmed = path.replace(/\/+$/, '')
  const at = trimmed.lastIndexOf('/')
  return at === -1 ? (isAbsolute(path) ? '/' : '.') : trimmed.slice(0, at) || '/'
}
const extname = (path) => /[^/](\.[^./]*)$/.exec(basename(path))?.[1] ?? ''
function relative(from, to) {
  const a = resolve(from).split('/').filter(Boolean), b = resolve(to).split('/').filter(Boolean)
  let same = 0
  while (same < a.length && a[same] === b[same]) same += 1
  return [...a.slice(same).map(() => '..'), ...b.slice(same)].join('/')
}
function parse(path) {
  const base = basename(path), ext = extname(path)
  const dir = dirname(path)
  return { root: isAbsolute(path) ? '/' : '', dir: dir === '.' ? '' : dir, base, ext, name: base.slice(0, base.length - ext.length) }
}
const format = ({ dir, root = '', base, name = '', ext = '' }) => {
  const file = base ?? name + ext
  return dir ? (dir === root ? dir + file : `${dir}/${file}`) : root + file
}
const path = { sep: '/', delimiter: ':', normalize, isAbsolute, join, resolve, basename, dirname, extname, relative, parse, format }
module.exports = Object.assign(path, { posix: path })
