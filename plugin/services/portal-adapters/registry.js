// Adapted from xiroic-x/wifi-login. See NOTICE.md.

import { panabit } from './panabit.js'
import { h3cImc } from './h3c-imc.js'

var ADAPTERS = [panabit, h3cImc]

export function all() {
    return ADAPTERS
}

export function byId(id) {
    if (!id) return null
    for (var i = 0; i < ADAPTERS.length; i++) {
        if (ADAPTERS[i].id === id) return ADAPTERS[i]
    }
    return null
}

export function detectAdapter(ctx) {
    var best = null
    for (var i = 0; i < ADAPTERS.length; i++) {
        var a = ADAPTERS[i]
        var s = 0
        try {
            s = a.match(ctx) || 0
        } catch (e) {
            s = 0
        }
        if (!best || s > best.score) best = { adapter: a, score: s }
    }
    return best && best.score > 0 ? best : null
}
