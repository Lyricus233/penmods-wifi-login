// Adapted from xiroic-x/wifi-login. See NOTICE.md.

import { request, describeErr } from '../net.js'
import { paAesEncode } from '../aes.js'
import { qs, sanitize } from './adapter-api.js'

function serverMsg(code, msg) {
    var m = sanitize(msg)
    switch (code) {
        case 2:
            return '账号密码须更新。请在认证门户网页中修改密码。'
        case 255:
            if (/INV_NAMEORPWD/i.test(m)) return '账号或密码错误'
            break
    }
    return m || '认证服务器返回错误码 ' + code
}

async function apiCall(serverBase, params) {
    if (!serverBase) {
        return { ok: false, code: -1, msg: '无法获取认证门户地址。', data: null }
    }
    var url = serverBase + '/api?' + qs(params)
    var r = await request({ url: url, timeout: 8 })
    if (!r.ok) {
        return { ok: false, code: -1, msg: r.error || '无法连接认证服务器', data: null }
    }
    if (r.statusCode === 404) return { ok: false, code: -1, msg: 'Panabit 接口不存在。请重新检测认证类型。' }
    if (r.statusCode < 200 || r.statusCode >= 300)
        return { ok: false, code: -1, msg: 'Panabit 接口返回 HTTP ' + r.statusCode }
    var text = sanitize(r.text)
    if (!text) {
        return { ok: false, code: -1, msg: '服务器返回空响应', data: null }
    }
    try {
        var json = JSON.parse(text)
        return {
            ok: json.code === 0 || json.code === 200,
            code: typeof json.code === 'number' ? json.code : -1,
            msg: serverMsg(json.code, json.msg),
            rawMsg: json.msg,
            data: json.data === undefined ? null : json.data,
        }
    } catch (e) {
        return { ok: false, code: -1, msg: '无法解析认证响应。' + describeErr(e), data: null }
    }
}

async function loadConf(serverBase, p, state) {
    var res = await apiCall(serverBase, {
        route: 'portal',
        action: 'load_portal_conf',
        ip: (p && p.wlanuserip) || '',
        vlan: (p && p.vlan) || '',
        mac: (p && p.clientmac) || '',
        device: 'mobile',
    })
    if (res.ok && res.code === 200) {
        return { status: 'free', code: 200 }
    }
    if (res.ok && res.code === 0 && res.data && res.data.policy) {
        var policy = res.data.policy
        if (state) {
            state.authType = policy.auth1 || 'panabit'
            state.sceneStr = policy.scene_str || ''
        }
        if ((policy.auth1 || 'panabit') !== 'panabit') {
            return { status: 'other', msg: '请在认证门户网页中完成验证。' }
        }
        return { status: 'ready', code: 0 }
    }
    if (res.code === -1) {
        return { status: 'manual', msg: res.msg }
    }
    return { status: 'error', msg: res.msg, code: res.code }
}

async function login(serverBase, o) {
    var p = o.params || {}
    var state = o.state || {}
    var buildOpts = function () {
        return {
            authType: state.authType || 'panabit',
            ip: p.wlanuserip || '',
            mac: p.clientmac || '',
            code: '',
            username: o.username || '',
            password: o.password || '',
            remember: o.remember === true,
        }
    }
    var sync = await loadConf(serverBase, p, state)
    if (sync.status === 'free') {
        return { ok: true, code: 200, msg: '该设备已通过认证。' }
    }
    if (sync.status !== 'ready')
        return { ok: false, code: -1, msg: sync.msg || '无法确认 Panabit 认证门户。请重新检测。' }
    await o.ensureNetwork?.()

    var res = await apiCall(serverBase, {
        route: 'webauth',
        action: 'user_login',
        auth_type: buildOpts().authType,
        ip: buildOpts().ip,
        mac: buildOpts().mac,
        code: '',
        username: buildOpts().username,
        password: paAesEncode(buildOpts().password),
        remember_me: buildOpts().remember ? 1 : 0,
    })

    // 可能已过期的会话刷新后重试一次。
    if (!res.ok && res.code >= 0 && res.code !== 2 && res.code !== 3 && res.code !== 255) {
        const refreshed = await loadConf(serverBase, p, state)
        if (refreshed.status === 'free') return { ok: true, code: 200 }
        if (refreshed.status !== 'ready') return { ok: false, code: -1, msg: refreshed.msg }
        await o.ensureNetwork?.()
        res = await apiCall(serverBase, {
            route: 'webauth',
            action: 'user_login',
            auth_type: buildOpts().authType,
            ip: buildOpts().ip,
            mac: buildOpts().mac,
            code: '',
            username: buildOpts().username,
            password: paAesEncode(buildOpts().password),
            remember_me: buildOpts().remember ? 1 : 0,
        })
    }

    if (!res.ok) {
        var msg = res.msg || '认证失败'
        if (res.code === 3 && res.data && res.data.left) {
            msg = '认证尝试次数超限。账号已锁定 ' + res.data.left + ' 秒'
        }
        return { ok: false, code: res.code, msg: msg }
    }
    return { ok: true, code: res.code }
}

async function queryStat(serverBase, o) {
    var p = (o && o.params) || {}
    var state = (o && o.state) || {}
    var res = await apiCall(serverBase, {
        route: 'webauth',
        action: 'query_auth_stat',
        scene_str: state.sceneStr || '',
        ip: p.wlanuserip || p.ip || '',
        type: state.authType || 'panabit',
    })
    if (!res.ok) return { ok: false }
    return { ok: true, stat: res.data && res.data.stat ? res.data.stat : 0 }
}

async function logout(serverBase, o) {
    var p = (o && o.params) || {}
    var res = await apiCall(serverBase, {
        route: 'ucenter',
        action: 'user_offall',
        ip: p.wlanuserip || p.ip || (o && o.ip) || '',
    })
    return { ok: res.ok, code: res.code, msg: res.msg }
}

async function sync(serverBase, p, state) {
    var res = await apiCall(serverBase, {
        route: 'portal',
        action: 'load_portal_conf',
        ip: (p && p.ip) || '',
        vlan: '',
        mac: '',
        device: 'mobile',
    })
    if (res.ok && res.code === 0 && res.data && res.data.policy && state) {
        state.authType = res.data.policy.auth1 || 'panabit'
        state.sceneStr = res.data.policy.scene_str || ''
    }
    return res
}

async function listDevices(serverBase, o) {
    var p = (o && o.params) || {}
    var res = await apiCall(serverBase, {
        route: 'ucenter',
        action: 'load_user_list',
        ip: p.ip || p.wlanuserip || '',
    })
    if (!res.ok) return { ok: false, code: res.code, msg: res.msg }
    return { ok: true, list: Array.isArray(res.data) ? res.data : [] }
}

async function offOne(serverBase, o) {
    var res = await apiCall(serverBase, {
        route: 'ucenter',
        action: 'user_offone',
        addr: (o && o.addr) || '',
    })
    return { ok: res.ok, code: res.code, msg: res.msg }
}

async function offAll(serverBase, o) {
    var p = (o && o.params) || {}
    var res = await apiCall(serverBase, {
        route: 'ucenter',
        action: 'user_offall',
        ip: p.ip || p.wlanuserip || '',
    })
    return { ok: res.ok, code: res.code, msg: res.msg }
}

function match(ctx) {
    var score = 0
    var u = String((ctx && ctx.portalPage) || '')
    var text = String((ctx && ctx.snippet) || '') + ' ' + String((ctx && ctx.pageTitle) || '')
    if (/wlanuserip=|paip=|iarmdst=/i.test(u)) score += 60
    if (/clientmac=|clientip=/i.test(u)) score += 10
    if (/panabit/i.test(text)) score += 30
    if (/webauth|portal\.html/i.test(u)) score += 10
    return Math.min(score, 100)
}

export const panabit = {
    id: 'panabit',
    name: 'Panabit 认证',
    match: match,
    loadConf: loadConf,
    login: login,
    queryStat: queryStat,
    logout: logout,
    sync: sync,
    listDevices: listDevices,
    offOne: offOne,
    offAll: offAll,
}
