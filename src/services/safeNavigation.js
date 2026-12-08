export function getSafeNextPath(rawNext) {
  if (!rawNext) return '/dashboard'
  try {
    const decoded = decodeURIComponent(rawNext)
    if (!decoded.startsWith('/') || /[\\\x00-\x20\x7f]/.test(decoded)) return '/dashboard'
    const base = new URL('https://docmatrix.invalid')
    const target = new URL(decoded, base)
    if (target.origin === base.origin && !target.pathname.startsWith('//')) {
      return `${target.pathname}${target.search}${target.hash}`
    }
  } catch { }
  return '/dashboard'
}

