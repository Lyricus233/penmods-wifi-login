// Adapted from xiroic-x/wifi-login. See NOTICE.md.

export function qs(params) {
    var parts = []
    for (var k in params) {
        if (params[k] === undefined || params[k] === null) continue
        parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(params[k]))
    }
    return parts.join('&')
}

export function sanitize(text) {
    return String(text || '').replace(/[^\x20-\x7e]/g, '')
}
