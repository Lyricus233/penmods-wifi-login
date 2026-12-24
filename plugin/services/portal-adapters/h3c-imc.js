// Adapted from xiroic-x/wifi-login. See NOTICE.md.

import { request, describeErr, networkScope } from '../net.js'
import { portalElements } from '../portal-html.js'
import { randomBytes } from 'node:crypto'
import { log } from '../logger.js'
import { recordDiagnostic, recordPortalPage, responseKinds } from '../../diagnostics.mjs'

var DEFAULT_PROXY_PORT = '50200'
var DEFAULT_APP_ROOT_PATH = '/portal/'

function diag(msg) {
    try {
        if (typeof log === 'function') log('H3C', String(msg).replace(/[\r\n]+/g, ' ').slice(0, 500))
    } catch (e) { }
}

function sleep(ms) {
    return new Promise(function (resolve) {
        setTimeout(resolve, ms)
    })
}

var B64_TBL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
var B64_IDX = null

function b64Index() {
    if (!B64_IDX) {
        B64_IDX = new Int16Array(256)
        for (var i = 0; i < 256; i++) B64_IDX[i] = -1
        for (var j = 0; j < B64_TBL.length; j++) B64_IDX[B64_TBL.charCodeAt(j)] = j
        B64_IDX['-'.charCodeAt(0)] = 62
        B64_IDX['_'.charCodeAt(0)] = 63
    }
    return B64_IDX
}

function utf8Bytes(str) {
    var s = String(str == null ? '' : str)
    var out = []
    for (var i = 0; i < s.length; i++) {
        var c = s.charCodeAt(i)
        if (c < 0x80) out.push(c)
        else if (c < 0x800) {
            out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f))
        } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
            var d = s.charCodeAt(i + 1)
            if (d >= 0xdc00 && d <= 0xdfff) {
                var cp = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00)
                out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f))
                i++
                continue
            }
            out.push(0xef, 0xbf, 0xbd)
        } else if (c >= 0xdc00 && c <= 0xdfff) {
            out.push(0xef, 0xbf, 0xbd)
        } else {
            out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f))
        }
    }
    var arr = new Uint8Array(out.length)
    for (var k = 0; k < out.length; k++) arr[k] = out[k]
    return arr
}

export function b64Encode(str) {
    var bytes = utf8Bytes(str)
    var out = ''
    var i = 0
    while (i + 2 < bytes.length) {
        var v = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2]
        out += B64_TBL[(v >> 18) & 0x3f] + B64_TBL[(v >> 12) & 0x3f] + B64_TBL[(v >> 6) & 0x3f] + B64_TBL[v & 0x3f]
        i += 3
    }
    if (i + 1 === bytes.length) {
        var v1 = bytes[i] << 16
        out += B64_TBL[(v1 >> 18) & 0x3f] + B64_TBL[(v1 >> 12) & 0x3f] + '=='
    } else if (i + 2 === bytes.length) {
        var v2 = (bytes[i] << 16) | (bytes[i + 1] << 8)
        out += B64_TBL[(v2 >> 18) & 0x3f] + B64_TBL[(v2 >> 12) & 0x3f] + B64_TBL[(v2 >> 6) & 0x3f] + '='
    }
    return out
}

export function b64Decode(text) {
    var idx = b64Index()
    var s = String(text == null ? '' : text).replace(/\s+/g, '')
    var bytes = []
    var buf = 0
    var bits = 0
    for (var i = 0; i < s.length; i++) {
        var c = s.charCodeAt(i)
        if (c === 61 /* = */) continue
        var v = c < 256 ? idx[c] : -1
        if (v < 0) continue
        buf = (buf << 6) | v
        bits += 6
        if (bits >= 8) {
            bits -= 8
            bytes.push((buf >> bits) & 0xff)
        }
    }
    return bytes
}

function utf8Decode(bytes) {
    var out = ''
    var i = 0
    while (i < bytes.length) {
        var b = bytes[i]
        if (b < 0x80) {
            out += String.fromCharCode(b)
            i++
        } else if (b >= 0xc2 && b <= 0xdf && i + 1 < bytes.length) {
            var c1 = bytes[i + 1]
            if ((c1 & 0xc0) === 0x80) {
                out += String.fromCharCode(((b & 0x1f) << 6) | (c1 & 0x3f))
                i += 2
            } else {
                out += '\ufffd'
                i++
            }
        } else if (b >= 0xe0 && b <= 0xef && i + 2 < bytes.length) {
            var c2 = bytes[i + 1]
            var c3 = bytes[i + 2]
            if ((c2 & 0xc0) === 0x80 && (c3 & 0xc0) === 0x80) {
                out += String.fromCharCode(((b & 0x0f) << 12) | ((c2 & 0x3f) << 6) | (c3 & 0x3f))
                i += 3
            } else {
                out += '\ufffd'
                i++
            }
        } else if (b >= 0xf0 && b <= 0xf4 && i + 3 < bytes.length) {
            var d2 = bytes[i + 1]
            var d3 = bytes[i + 2]
            var d4 = bytes[i + 3]
            if ((d2 & 0xc0) === 0x80 && (d3 & 0xc0) === 0x80 && (d4 & 0xc0) === 0x80) {
                var cp = ((b & 0x07) << 18) | ((d2 & 0x3f) << 12) | ((d3 & 0x3f) << 6) | (d4 & 0x3f)
                if (cp > 0xffff) {
                    cp -= 0x10000
                    out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff))
                } else {
                    out += String.fromCharCode(cp)
                }
                i += 4
            } else {
                out += '\ufffd'
                i++
            }
        } else {
            out += '\ufffd'
            i++
        }
    }
    return out
}

function latin1ToBytes(text) {
    var s = String(text == null ? '' : text)
    var out = []
    for (var i = 0; i < s.length; i++) out.push(s.charCodeAt(i) & 0xff)
    return out
}

function percentDecode(text) {
    var s = String(text == null ? '' : text)
    var out = ''
    for (var i = 0; i < s.length; i++) {
        var ch = s.charAt(i)
        if (ch === '%' && i + 3 <= s.length) {
            var hex = s.substr(i + 1, 2)
            if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
                out += String.fromCharCode(parseInt(hex, 16))
                i += 2
                continue
            }
        }
        out += ch === '+' ? ' ' : ch
    }
    return out
}

export function enc(params) {
    var parts = []
    for (var k in params) {
        if (!Object.prototype.hasOwnProperty.call(params, k)) continue
        var v = params[k]
        if (v === undefined || v === null) continue
        parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(v)))
    }
    return parts.join('&')
}

function baseOf(serverBase) {
    return String(serverBase || '').replace(/\/+$/, '')
}

function portalPath(pathname) {
    var match = pathname.match(/^.*?\/portal(?:\/|$)/i)
    return match ? match[0].replace(/\/?$/, '/') : ''
}

function portalPageAt(address, serverBase, base) {
    try {
        var url = new URL(address, base || serverBase)
        if (url.origin === serverBase && !url.username && !url.password && portalPath(url.pathname)) return url
    } catch (_) { }
    return null
}

function appRootOf(serverBase, state) {
    var page = state && portalPageAt(state.pageUrl || state.portalUrl || '', serverBase)
    if (page) return serverBase + portalPath(page.pathname)
    return baseOf(serverBase) + DEFAULT_APP_ROOT_PATH
}

function portalQuery(p) {
    var out = {}
    var src = p || {}
    for (var k in src) {
        if (!Object.prototype.hasOwnProperty.call(src, k)) continue
        if (src[k] === undefined || src[k] === null) continue
        out[k] = src[k]
    }
    return out
}

function selfIpOf(p) {
    var s = p || {}
    return String(s.userip || s.wlanuserip || s.clientip || s.clientIp || '')
}

function userUrlOf(p) {
    var s = p || {}
    return String(s.userurl || s.userUrl || s.url || '')
}

export function parsePageConf(text) {
    var t = String(text == null ? '' : text)
    var conf = {}
    var m

    m = t.match(/["']?portalProxyIP["']?\s*[:=]\s*["']?([0-9]{1,3}(?:\.[0-9]{1,3}){3})/i)
    if (!m) m = t.match(/["']?byodserverip["']?\s*[:=]\s*["']?([0-9]{1,3}(?:\.[0-9]{1,3}){3})/i)
    if (!m) m = t.match(/imc_portal_function_readByodServerAddress\s*\(\s*\)[^0-9]{0,40}([0-9]{1,3}(?:\.[0-9]{1,3}){3})/i)
    if (m) conf.portalProxyIP = m[1]

    m = t.match(/["']?portalProxyPort["']?\s*[:=]\s*["']?(\d{2,5})/i)
    if (!m) m = t.match(/["']?byodserverhttpport["']?\s*[:=]\s*["']?(\d{2,5})/i)
    if (m) conf.portalProxyPort = m[1]

    m = t.match(/["']?customPageId["']?\s*[:=]\s*["']?([\w.-]+)/i)
    if (m) conf.customPageId = m[1]

    m = t.match(/["']?pwdMode["']?\s*[:=]\s*["']?(\d+)/i)
    if (m) conf.pwdMode = m[1]

    m = t.match(/["']?dcPwdNeedEncrypt["']?\s*[:=]\s*["']?(\d+)/i)
    if (m) conf.dcPwdNeedEncrypt = m[1]

    m = t.match(/["']?assignIpType["']?\s*[:=]\s*["']?(\d+)/i)
    if (m) conf.assignIpType = m[1]

    m = t.match(/["']?appRootUrl["']?\s*[:=]\s*["'](https?:\/\/[^"']+)["']/i)
    if (m) conf.appRootUrl = m[1]

    m = t.match(/["']?language["']?\s*[:=]\s*["']?(Chinese|English)/i)
    if (m) conf.language = m[1]
    return conf
}

const formFields = new Map([
    'userip', 'userurl', 'basip', 'usermac', 'wlannasid', 'wlanssid', 'language',
    'serviceType', 'entrance', 'customPageId', 'pwdMode', 'portalProxyIP', 'portalProxyPort',
    'dcPwdNeedEncrypt', 'assignIpType', 'appRootUrl', 'manualUrl', 'manualUrlEncryptKey',
    'csrf', '_csrf', 'csrfToken',
].map(key => [key.toLowerCase(), key]))

function readLoginForm(html, pageUrl) {
    const values = Object.create(null)
    let captchaInput = false
    let required = false
    let imageUrl = ''
    let csrfName = ''
    const ajax = /\.ajax\s*\(|\bXMLHttpRequest\b|\bfetch\s*\(|\.post\s*\(/i.test(html)
    for (const { name, attrs } of portalElements(html)) {
        if ('disabled' in attrs) continue
        const field = (attrs.name || attrs.id || '').toLowerCase()
        const visible = !('hidden' in attrs) && !/display\s*:\s*none|visibility\s*:\s*hidden/i.test(attrs.style || '')
        if (name === 'input') {
            const type = (attrs.type || 'text').toLowerCase()
            if (field === 'loginverifycode' && visible && type !== 'hidden') {
                captchaInput = true
                required = 'required' in attrs || attrs['aria-required'] === 'true'
            }
            const known = formFields.get(field)
            if (!known || type !== 'hidden' || !attrs.value || attrs.value.length > 2048) continue
            if (/csrf/i.test(known)) csrfName = attrs.name || known
            values[known] = attrs.value
        }
        if (name === 'img' && visible && attrs.src &&
            /captcha|verify[_.-]?(?:code|img)|checkcode|验证码/i.test([attrs.id, attrs.alt, attrs.src].join(' '))) {
            try {
                const url = new URL(attrs.src, pageUrl)
                if (url.origin === new URL(pageUrl).origin && !url.username && !url.password) imageUrl = url.href
            } catch (_) { }
        }
    }
    const captchaRequired = captchaInput && (required || !!imageUrl)
    recordDiagnostic('imc_form', {
        stage: 'portal-page', ajax, captchaRequired,
        captchaAvailable: !!imageUrl, hasFormIp: !!values.userip, hasCsrf: !!csrfName,
        populatedFields: Object.keys(values)
    })
    return { values, csrfName, captchaRequired, imageUrl, ajax }
}

async function requestChallenge(state) {
    const url = state.form.imageUrl
    const unavailable = { ok: false, code: -1, msg: '请在认证门户网页中完成验证。' }
    if (!url) return unavailable
    const response = await request({
        url, diagnosticStage: 'captcha', timeout: 5, maxBytes: 98304,
        headers: { Referer: state.referer, Accept: 'image/png,image/jpeg,image/gif' }
    })
    const type = (response.headers['content-type'] || '').split(';')[0].trim().toLowerCase()
    if (response.statusCode !== 200 || !/^image\/(?:png|jpeg|gif)$/.test(type) ||
        !response.body.length || response.body.length >= 98304) return unavailable
    const id = randomBytes(16).toString('hex')
    state.challenge = { id, expires: Date.now() + 120000 }
    return { challenge: { id, image: 'data:' + type + ';base64,' + response.body.toString('base64') } }
}

function isCookieAttr(name) {
    return /^(path|domain|expires|max-age|httponly|secure|samesite|version|comment|commenturl|discard|port|qop)$/i.test(name)
}

function cookiesFrom(res) {
    var pairs = []
    var lines = (res && res.headerLines) || []
    for (var i = 0; i < lines.length; i++) {
        var m = String(lines[i]).match(/^set-cookie:\s*([^;]+)/i)
        if (m) pairs.push(m[1].replace(/^\s+|\s+$/g, ''))
    }
    if (!pairs.length) {
        var mapCookie = res && res.headers && res.headers['set-cookie']
        if (mapCookie) pairs.push(String(mapCookie))
    }
    return pairs.join('; ')
}

function mergeCookie(oldCookie, newCookie) {
    var jar = {}
    var order = []
    function eat(text) {
        var s = String(text || '')
        var pairs = s.split(';')
        for (var i = 0; i < pairs.length; i++) {
            var kv = pairs[i].replace(/^\s+|\s+$/g, '')
            if (!kv || kv.indexOf('=') < 0) continue
            var name = kv.slice(0, kv.indexOf('='))
            if (!name || isCookieAttr(name)) continue
            if (!Object.prototype.hasOwnProperty.call(jar, name)) order.push(name)
            jar[name] = kv
        }
    }
    eat(oldCookie)
    eat(newCookie)
    var out = []
    for (var j = 0; j < order.length; j++) out.push(jar[order[j]])
    return out.join('; ')
}

function tryJson(text) {
    var s = String(text == null ? '' : text).replace(/^\s+|\s+$/g, '')
    if (!s) return null
    try {
        var v = JSON.parse(s)
        return typeof v === 'string' || (v && typeof v === 'object' && !Array.isArray(v)) ? v : null
    } catch (e) {
        return null
    }
}

export function decodePayload(text) {
    var raw = String(text == null ? '' : text).trim()
    for (var depth = 0; raw && depth < 5; depth++) {
        var json = tryJson(raw)
        if (json && typeof json === 'object') return json
        if (typeof json === 'string') {
            raw = json.trim()
            continue
        }
        if (/%[0-9a-f]{2}/i.test(raw)) {
            raw = utf8Decode(latin1ToBytes(percentDecode(raw))).trim()
            continue
        }
        var compact = raw.replace(/\s+/g, '')
        if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(compact) || compact.length % 4 === 1) break
        raw = utf8Decode(b64Decode(compact)).trim()
    }
    return null
}

function unexpectedLoginResponse(response, json) {
    var status = response.statusCode
    var label = '（HTTP ' + status + '）'
    if (status >= 300 && status < 400) return 'H3C 登录请求发生重定向' + label + '。请重新检测认证门户。'
    if (status < 200 || status >= 300) return 'H3C 登录接口返回 HTTP ' + status + '。请核对认证门户地址。'
    if (!response.text.trim()) return 'H3C 登录接口返回空响应' + label
    if (json) return 'H3C 认证响应缺少登录结果' + label
    if (/^\s*</.test(response.text) || /text\/html/i.test(response.headers['content-type'] || ''))
        return 'H3C 登录接口返回网页' + label + '。请核对认证类型和门户地址。'
    return '无法识别 H3C 登录响应格式' + label
}

export function failMsg(json) {
    var j = json || {}
    var includeCode = j.portServIncludeFailedCode != null ? String(j.portServIncludeFailedCode) : ''
    var errCode = j.portServErrorCode != null ? String(j.portServErrorCode) : ''
    var reason =
        (j.portServIncludeFailedReason && String(j.portServIncludeFailedReason)) ||
        (j.portServErrorCodeDesc && String(j.portServErrorCodeDesc)) ||
        (j.e_d && j[j.e_d] ? String(j[j.e_d]) : '') ||
        (j.errorDescription && String(j.errorDescription)) ||
        (j.msg && String(j.msg)) ||
        ''

    var map = {
        63013: '账号已列入黑名单',
        63015: '账号已失效',
        63018: '账号不存在或未开通该服务',
        63024: '端口绑定检查失败',
        63025: 'MAC 地址绑定检查失败',
        63026: '静态 IP 地址绑定检查失败',
        63027: '当前时段不允许上网',
        63031: '密码错误，账号已列入黑名单',
        63032: '账号或密码错误',
        63048: '设备 IP 绑定检查失败',
        63073: '该设备不符合当前接入策略',
        63100: '无效认证客户端版本',
        63634: '已达到设备绑定上限',
    }
    if (includeCode && map[includeCode]) {
        if (includeCode === '63032' && /次/.test(reason)) return '账号或密码错误（' + reason + '）'
        return map[includeCode]
    }
    if (errCode === '2') return '认证服务器返回错误码 2。请稍后重试。'
    if (errCode === '3') return '认证会话已失效。请重试。'
    if (reason) return reason
    if (includeCode) return '认证失败（错误码 ' + includeCode + '）'
    if (errCode) return '认证失败（服务器错误码 ' + errCode + '）'
    return '认证失败'
}

function isAlreadyOnline(json) {
    if (!json) return false
    var en = String(json.errorNumber)
    if (en === '1') return false
    var code = json.portServErrorCode != null ? String(json.portServErrorCode) : ''
    var desc = String(json.portServErrorCodeDesc || json.portServIncludeFailedReason || json.errorDescription || '')
    if (code === '1') return true
    if (/设备拒绝请求|already|online|已在线|已经在线|已认证/i.test(desc)) return true
    return false
}

async function send(opts) {
    var o = opts || {}
    var r
    try {
        r = await request({
            url: o.url,
            method: o.method || 'GET',
            timeout: o.timeout || 8,
            headers: o.headers,
            body: o.body,
            diagnosticStage: o.diagnosticStage,
        })
    } catch (e) {
        return { ok: false, statusCode: 0, headers: {}, text: '', headerLines: [], error: describeErr(e) }
    }
    if (!r || !r.ok) {
        return {
            ok: false,
            statusCode: (r && r.statusCode) || 0,
            headers: (r && r.headers) || {},
            text: '',
            headerLines: [],
            error: (r && r.error) || '无法连接认证服务器',
        }
    }
    return {
        ok: true,
        statusCode: r.statusCode || 0,
        headers: r.headers || {},
        text: r.text || '',
        headerLines: r.headerLines || [],
        error: '',
    }
}

async function fetchPortalPage(serverBase, p, state) {
    var pageUrl = portalPageAt(state && (state.pageUrl || state.portalUrl) || '', serverBase) ||
        new URL(appRootOf(serverBase, state))
    for (var key of Object.keys(p || {})) {
        if (p[key] != null) pageUrl.searchParams.set(key, p[key])
    }
    var previousCookies = state && state.cookie
    var res
    for (var i = 0; i < 4; i++) {
        pageUrl.hash = ''
        res = await send({
            url: pageUrl.href, timeout: 8, diagnosticStage: 'portal-page', headers: {
                'Accept': 'text/html,application/xhtml+xml,*/*;q=0.8',
                'Accept-Language': 'zh-CN,zh;q=0.9'
            }
        })
        if (!networkScope.getStore()?.cookies) previousCookies = mergeCookie(previousCookies, cookiesFrom(res))
        if (res.statusCode < 300 || res.statusCode >= 400) break
        var location = res.headers.location
        var next = location && portalPageAt(location, serverBase, pageUrl)
        if (!next || i === 3) break
        pageUrl = next
    }
    var url = pageUrl.href
    if (!res.ok) {
        diag('取门户页失败 url=' + url + ' err=' + (res.error || '-'))
        return { ok: false, msg: res.error || '无法连接认证服务器', res: res }
    }
    if (res.statusCode < 200 || res.statusCode >= 300)
        return { ok: false, msg: '无法打开 H3C 认证门户（HTTP ' + res.statusCode + '）', res: res }
    var page = res.text || ''
    if (!page.trim()) return { ok: false, msg: 'H3C 认证门户返回空白页面。请重新检测。', res }
    recordPortalPage(url, page)
    var cookie = previousCookies
    var pageIp = ''
    var m = page.match(/userip\s*[:=]\s*["']?([0-9]{1,3}(?:\.[0-9]{1,3}){3})/i)
    if (m) pageIp = m[1]
    if (state) {
        state.cookie = cookie
        state.pageUrl = url
        state.referer = url
        state.form = readLoginForm(page, url)
        state.conf = { ...parsePageConf(page), ...state.form.values }
        if (pageIp) state.pageUserip = pageIp
    }
    diag(
        '取门户页 status=' + (res.statusCode || 0) + ' len=' + page.length +
        ' cookie=' + (cookie ? '有' : '无') +
        ' proxy=' + ((state && state.conf && state.conf.portalProxyIP) || '-') +
        ' ip=' + (pageIp || '-')
    )
    return { ok: true, page: page, res: res, cookie: cookie }
}

function pageLooksOnline(page) {
    return /portalLink=|online_heartBeat/i.test(String(page || ''))
}

function headersFor(state, serverBase, username) {
    var h = {}
    var appRoot = appRootOf(serverBase, state)
    h['Referer'] = (state && state.referer) || appRoot + 'index_default.jsp'
    h['Origin'] = baseOf(serverBase)
    var cookie = mergeCookie((state && state.cookie) || '', '')
    if (username) {
        var account = encodeURIComponent(username)
        cookie = mergeCookie(cookie, 'hello1=' + account + '; hello2=false; i_p_c_op=false; i_p_c_un=' + account)
    }
    if (cookie) h['Cookie'] = cookie
    return h
}

function loginParams(serverBase, o, state) {
    var p = (o && o.params) || {}
    var conf = (state && state.conf) || {}
    var configuredRoot = conf.appRootUrl && portalPageAt(conf.appRootUrl, serverBase)
    var appRoot = configuredRoot ? configuredRoot.origin + portalPath(configuredRoot.pathname) :
        appRootOf(serverBase, state)
    var host = ''
    var m = baseOf(serverBase).match(/^https?:\/\/([^\/:]+)/i)
    if (m) host = m[1]
    var ip = selfIpOf(p) || (state && state.pageUserip) || ''
    var q = portalQuery(p)
    var params = {
        userName: (o && o.username) || '',
        userPwd: b64Encode((o && o.password) || ''),
        userDynamicPwd: '',
        userDynamicPwdd: '',
        serviceType: conf.serviceType || '',
        isSavePwd: o && o.remember ? 'on' : '',
        // 部分 iMC 门户要求表单中的 userip 留空。
        userurl: conf.userurl || userUrlOf(p) || (state.ipFallback && state.probeUrl) || '',
        userip: state.ipFallback || conf.userip ? ip : '',
        basip: conf.basip || q.basip || '',
        language: conf.language || 'Chinese',
        usermac: conf.usermac || q.usermac || q.clientmac || '',
        wlannasid: conf.wlannasid || q.wlannasid || q.wlanacname || '',
        wlanssid: conf.wlanssid || q.wlanssid || '',
        entrance: conf.entrance || '',
        loginVerifyCode: o.verificationCode || '',
        userDynamicPwddd: '',
        customPageId: conf.customPageId || '1',
        pwdMode: conf.pwdMode || '0',
        portalProxyIP: conf.portalProxyIP || host || ip,
        portalProxyPort: conf.portalProxyPort || DEFAULT_PROXY_PORT,
        dcPwdNeedEncrypt: conf.dcPwdNeedEncrypt || '1',
        assignIpType: conf.assignIpType || '0',
        appRootUrl: appRoot,
        manualUrl: conf.manualUrl || '',
        manualUrlEncryptKey: conf.manualUrlEncryptKey || '',
    }
    const csrfName = state.form?.csrfName
    if (csrfName) params[csrfName] = conf[formFields.get(csrfName.toLowerCase())]
    return params
}

async function loadConf(serverBase, p, state) {
    var r = await fetchPortalPage(serverBase, p, state)
    if (!r.ok) {
        return { status: 'manual', msg: r.msg || '无法连接认证服务器' }
    }
    var page = r.page || ''
    if (r.res && r.res.statusCode >= 400) {
        return { status: 'manual', msg: '认证服务器返回 HTTP ' + r.res.statusCode }
    }
    if (page.length < 32) {
        return { status: 'manual', msg: '无法识别认证门户的响应内容。' }
    }
    if (pageLooksOnline(page)) diag('门户页含在线标识, 仍提供登录表单 (避免误藏表单)')
    return { status: 'ready', code: 0 }
}

async function login(serverBase, o) {
    var state = (o && o.state) || {}
    var p = (o && o.params) || {}
    if (state) state.username = (o && o.username) || ''

    const challenge = state.challenge
    state.challenge = null
    if (o.challengeId || o.verificationCode) {
        if (!challenge || challenge.id !== o.challengeId || challenge.expires <= Date.now() ||
            !/^[^\s]{1,24}$/.test(o.verificationCode || ''))
            return { ok: false, code: -1, msg: '验证码无效或已过期。请重新登录。' }
    } else {
        var pre = await fetchPortalPage(serverBase, p, state)
        if (!pre.ok) return { ok: false, code: -1, msg: pre.msg || '无法连接认证服务器' }
        if (state.form.captchaRequired) return requestChallenge(state)
    }

    var post = async function () {
        await o.ensureNetwork?.()
        var params = loginParams(serverBase, o, state)
        var query = enc(params)
        var url = appRootOf(serverBase, state) + 'pws?t=li'
        var headers = headersFor(state, serverBase, (o && o.username) || '')
        headers.Accept = 'text/plain, application/json, */*'
        headers['Accept-Language'] = 'zh-CN,zh;q=0.9'
        if (state.form.ajax) {
            headers['X-Requested-With'] = 'XMLHttpRequest'
            headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8'
        }
        recordDiagnostic('imc_submit', {
            stage: 'login', method: 'POST', url,
            fieldNames: Object.keys(params), populatedFields: Object.keys(params).filter(key => !!params[key])
        })
        var res = await send({
            url: url,
            method: 'POST',
            timeout: 10,
            headers: headers,
            body: query,
        })
        if (!res.ok) {
            diag('登录请求失败 status=' + (res.statusCode || 0) + ' err=' + (res.error || '-'))
            return { netFail: true, res: res }
        }
        var json = res.statusCode >= 200 && res.statusCode < 300 ? decodePayload(res.text) : null
        var valid = json && /^-?\d{1,5}$/.test(String(json.errorNumber))
        var businessCode = json && /^63\d{3}$/.test(String(json.portServIncludeFailedCode)) ?
            Number(json.portServIncludeFailedCode) : undefined
        recordDiagnostic('imc_reply', {
            stage: 'login', status: res.statusCode,
            outcome: valid ? 'decoded' : 'unexpected', code: valid ? Number(json.errorNumber) : undefined,
            businessCode, ...responseKinds(res.text, res.headers)
        })
        if (!valid)
            return { netFail: false, res: res, error: unexpectedLoginResponse(res, json) }
        return { netFail: false, res: res, json: json }
    }

    var out = await post()
    var json = out.json

    if (!o.challengeId && json && String(json.portServErrorCode) === '3' &&
        String(json.errorNumber) !== '1' && !failPermanent(json)) {
        recordDiagnostic('imc_reply', { stage: 'login', retry: true, code: 3 })
        var again = await fetchPortalPage(serverBase, p, state)
        if (again.ok) {
            if (state.form.captchaRequired) return requestChallenge(state)
            out = await post()
            json = out.json
        }
    }

    if (out.netFail) {
        return { ok: false, code: -1, msg: out.res.error || '认证服务器无响应' }
    }
    if (!json) {
        const emptySuccess = out.res.statusCode >= 200 && out.res.statusCode < 300 && !out.res.text.trim()
        return { ok: false, code: -1, msg: out.error, verifyConnectivity: emptySuccess }
    }
    if (String(json.errorNumber) === '1') {
        if (state) state.hb = heartbeatInfo(json)
        await sleep(800)
        return { ok: true, code: 1, msg: '认证成功' }
    }
    if (isAlreadyOnline(json)) {
        if (state) state.hb = heartbeatInfo(json)
        return { ok: true, code: 200, msg: '该设备已通过认证。' }
    }
    var msg = failMsg(json)
    diag('登录失败 msg=' + msg)
    return { ok: false, code: json.portServIncludeFailedCode || json.portServErrorCode || -1, msg: msg }
}

function failPermanent(json) {
    var j = json || {}
    return j.portServIncludeFailedCode != null
}

function heartbeatInfo(json) {
    var j = json || {}
    var info = {
        userDevPort: j.userDevPort || '',
        userStatus: j.userStatus == null ? '' : String(j.userStatus),
        serialNo: j.serialNo == null ? '' : String(j.serialNo),
        heartBeatCyc: numOrZero(j.heartBeatCyc),
        heartBeatTimeoutMaxTime: numOrZero(j.heartBeatTimeoutMaxTime),
        clientLanguage: j.clientLanguage || 'Chinese',
        ifNeedModifyPwd: j.ifNeedModifyPwd === true,
        portalLink: j.portalLink || '',
    }
    if (info.portalLink) {
        var linkJson = decodePayload(String(info.portalLink))
        if (linkJson) {
            for (var k in linkJson) {
                if (!Object.prototype.hasOwnProperty.call(linkJson, k)) continue
                if (info[k] === '' || info[k] === 0 || info[k] === null) info[k] = linkJson[k]
            }
            if (linkJson.heartBeatCyc != null) info.heartBeatCyc = numOrZero(linkJson.heartBeatCyc)
            if (linkJson.serialNo != null) info.serialNo = String(linkJson.serialNo)
            if (linkJson.userStatus != null) info.userStatus = String(linkJson.userStatus)
            if (linkJson.userDevPort != null) info.userDevPort = String(linkJson.userDevPort)
        }
    }
    if (!info.userStatus) info.userStatus = '99'
    return info
}

function numOrZero(v) {
    var n = Number(v)
    return isFinite(n) && n > 0 ? n : 0
}

async function queryStat(serverBase, o) {
    var state = (o && o.state) || {}
    var hb = state && state.hb
    if (!hb || !hb.userDevPort) return { ok: false }
    var now = Date.now()
    if (hb.heartBeatCyc > 0 && hb.lastAt && now - hb.lastAt < hb.heartBeatCyc * 0.6) {
        return { ok: true, stat: 0 }
    }
    if (hb.heartBeatCyc > 0 && hb.heartBeatCyc < 30000) {
        diag('注意: 服务器要求心跳周期 ' + hb.heartBeatCyc + 'ms, 框架最小 30s, 可能不足以保活')
    }
    var p = (o && o.params) || {}
    var params = {
        userip: '',
        basip: (p && p.basip) || '',
        userStatus: hb.userStatus || '99',
        userDevPort: hb.userDevPort,
        serialNo: hb.serialNo || '',
        language: hb.clientLanguage || 'Chinese',
        e_d: '',
        t: 'hb',
    }
    hb.lastAt = now
    var hbHeaders = headersFor(state, serverBase, state.username || '')
    hbHeaders['Referer'] =
        appRootOf(serverBase, state) +
        'page/online_heartBeat.jsp?pl=' +
        encodeURIComponent(hb.portalLink || '') +
        '&custompath=&uamInitCustom=0&uamInitLogo=H3C'
    var hbQuery = enc(params)
    var res = await send({
        url: appRootOf(serverBase, state) + 'page/doHeartBeat.jsp' + (hbQuery ? '?' + hbQuery : ''),
        method: 'POST',
        timeout: 8,
        headers: hbHeaders,
        body: hbQuery,
    })
    if (!res.ok) {
        diag('心跳失败 status=' + (res.statusCode || 0) + ' err=' + (res.error || '-'))
        return heartbeatFail(state, hb, '网络失败')
    }
    var json = decodePayload(res.text)
    if (json && String(json.errorNumber) !== '1' && !isAlreadyOnline(json)) {
        diag('心跳返回异常 errorNumber=' + json.errorNumber + ' code=' + (json.portServErrorCode || json.portServIncludeFailedCode || ''))
        return heartbeatFail(state, hb, '返回异常')
    }
    hb.failCount = 0
    return { ok: true, stat: 0 }
}

function heartbeatFail(state, hb, why) {
    hb.failCount = (hb.failCount || 0) + 1
    if (hb.failCount >= 3) {
        diag('心跳连续失败 ' + hb.failCount + ' 次(' + why + '), 停止保活, 需重新认证')
        if (state) state.hb = null
    }
    return { ok: false }
}

async function logout(serverBase, o) {
    var state = (o && o.state) || {}
    var p = (o && o.params) || {}
    var params = {
        userip: '',
        userurl: userUrlOf(p),
        basip: (p && p.basip) || '',
        language: 'Chinese',
        appRootUrl: appRootOf(serverBase, state),
    }
    var query = enc(params)
    var res = await send({
        url: appRootOf(serverBase, state) + 'pws?t=lo' + (query ? '&' + query : ''),
        method: 'POST',
        timeout: 8,
        headers: headersFor(state, serverBase, ''),
        body: query,
    })
    if (!res.ok) {
        diag('下线请求失败 status=' + (res.statusCode || 0) + ' err=' + (res.error || '-'))
        return { ok: false, code: -1, msg: res.error || '下线请求失败' }
    }
    var json = decodePayload(res.text)
    diag('下线返回 status=' + (res.statusCode || 0) + (json ? ' errorNumber=' + json.errorNumber : ' 无法解码'))
    if (state) state.hb = null
    if (json && String(json.errorNumber) === '1') return { ok: true, code: 1 }
    if (json && String(json.errorNumber) === '7') return { ok: true, code: 7, msg: '本机可能已下线' }
    if (json) return { ok: false, code: -1, msg: failMsg(json) }
    return { ok: true, code: res.statusCode || 0 }
}

async function sync(serverBase, p, state) {
    var r = await fetchPortalPage(serverBase, p && p.ip ? { userip: p.ip } : {}, state)
    if (!r.ok) return { ok: false, code: -1, msg: r.msg || '' }
    return { ok: true, code: 0 }
}

function match(ctx) {
    var score = 0
    var p = (ctx && ctx.params) || {}
    var u = String((ctx && ctx.portalPage) || '')
    var text = String((ctx && ctx.snippet) || '') + ' ' + String((ctx && ctx.pageTitle) || '')
    var headers = (ctx && ctx.headers) || {}
    var server = String((headers && (headers.server || headers['x-powered-by'])) || '')
    var knownPath = !!portalPageAt(u, (ctx && ctx.serverBase) || '')
    var knownBrand = /\bh3c\b|\bimc\b|portalProxyIP|imc_portal_/i.test(text + ' ' + server)
    var knownPage = knownPath && /\/index_default\.jsp(?:[?#]|$)/i.test(u)

    var hasIp = !!(p.userip || p.userIp)
    var hasUrl = !!(p.userurl || p.userUrl)
    if (!knownBrand && !knownPage) return 0
    if (hasIp && hasUrl) score += 70
    else if (hasIp || hasUrl) score += 25

    if (knownPath) score += 10

    var extra = 0
    if (p.basip) extra += 5
    if (p.usermac) extra += 5
    if (p.wlannasid || p.wlanacname) extra += 5
    if (p.wlanssid) extra += 5
    score += Math.min(extra, 15)

    if (knownBrand) score += 15
    if (/imc|h3c/i.test(server)) score += 10

    return Math.min(score, 100)
}

export const h3cImc = {
    id: 'h3c-imc',
    name: 'H3C iMC 认证',
    keepAlive: true,
    match: match,
    loadConf: loadConf,
    login: login,
    queryStat: queryStat,
    logout: logout,
    sync: sync,
}
