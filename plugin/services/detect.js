// Adapted from xiroic-x/wifi-login. See NOTICE.md.

import { request } from './net.js'

var PROBES = [
  { name: '小米', url: 'http://connect.rom.miui.com/generate_204' },
  { name: 'vivo', url: 'http://wifi.vivo.com.cn/generate_204' },
  { name: '华为', url: 'http://connectivitycheck.platform.hicloud.com/generate_204' },
]
var CONFIRMS = [
  { name: '百度', url: 'https://www.baidu.com/robots.txt' },
  { name: '腾讯', url: 'https://www.qq.com/robots.txt' },
]

var FREE_QUORUM = 2

var TIMEOUT = 3.5
var GUARD_EXTRA_MS = 1200
var ABORT_POLL_MS = 250

export async function checkPortal(opts) {
  var o = opts || {}
  var signal = o.signal || null
  var timeoutSec = o.timeout || TIMEOUT
  var maxBytes = o.maxBytes || 4096
  var aborted = function () {
    return !!(signal && signal.aborted)
  }

  var errors = []
  var freeProbes = []
  var portal = null
  var settled = false
  var confPromise = null
  var confOk = false
  var startConfirm = null

  await new Promise(function (resolve) {
    var pending = PROBES.length
    var guard = null
    var abortWatch = null
    var finish = function () {
      if (settled) return
      settled = true
      if (guard) clearTimeout(guard)
      if (abortWatch) clearInterval(abortWatch)
      resolve()
    }
    var settleOne = function () {
      pending--
      if (pending <= 0) finish()
    }
    guard = setTimeout(finish, timeoutSec * 1000 + GUARD_EXTRA_MS)
    abortWatch = setInterval(function () {
      if (aborted()) finish()
    }, ABORT_POLL_MS)

    startConfirm = function () {
      if (!confPromise) {
        confPromise = withTimeout(confirmConnectivity(timeoutSec), timeoutSec * 1000 + 800, {
          probe: CONFIRMS[0].name,
          ok: false,
          error: '复核超时',
        })
        confPromise.then(function (c0) {
          confOk = !!(c0 && c0.ok)
          if (confOk && freeProbes.length >= FREE_QUORUM) finish()
        })
      }
      return confPromise
    }

    for (var i = 0; i < PROBES.length; i++) {
      ; (function (probe) {
        request({ url: probe.url, timeout: timeoutSec, maxBytes: maxBytes }).then(
          function (r) {
            if (settled) return
            var c = classify(r)
            if (c.kind === 'portal') {
              if (!portal) portal = { probe: probe.name, url: c.url, resp: r }
              return finish()
            }
            if (c.kind === 'free') {
              freeProbes.push(probe.name)
              startConfirm()
              if (confOk && freeProbes.length >= FREE_QUORUM) return finish()
            } else {
              errors.push(probe.name + ': ' + (c.reason || '无响应'))
            }
            settleOne()
          },
          function (e) {
            if (settled) return
            errors.push(probe.name + ': ' + describe(e))
            settleOne()
          }
        )
      })(PROBES[i])
    }
  })

  if (aborted()) return { status: 'aborted' }
  if (portal) return portalResult(portal.probe, portal.url, portal.resp)

  if (freeProbes.length === 0) {
    var off = offlineResult()
    off.error = errors.length ? errors.join('; ') : '探测超时无响应'
    return off
  }

  var conf = await startConfirm()
  if (aborted()) return { status: 'aborted' }
  if (conf.portal) return portalResult(conf.probe, conf.url, conf.resp)
  if (conf.ok && freeProbes.length >= FREE_QUORUM) {
    var fr = freeResult(freeProbes.join('/'))
    fr.freeCount = freeProbes.length
    fr.confirm = conf.probe
    return fr
  }

  var off2 = offlineResult()
  off2.freeCount = freeProbes.length
  off2.confirm = conf.probe
  off2.error = '连通性复核未通过 (' + conf.probe + ': ' + (conf.error || '无响应') + ')'
  return off2
}

function classify(r) {
  if (!r || !r.ok) return { kind: 'error', reason: (r && r.error) || '请求失败' }
  var code = typeof r.statusCode === 'number' ? r.statusCode : 0
  if (code <= 0) return { kind: 'error', reason: '响应无有效状态码' }
  var hasBody = !!(r.body && r.body.length > 0)
  if (code >= 300 && code < 400) {
    var loc = r.headers && r.headers.location ? trimUrl(r.headers.location) : ''
    return { kind: 'portal', url: loc }
  }
  if (code === 204) {
    return hasBody ? { kind: 'portal', url: extractRedirect(r.text) } : { kind: 'free' }
  }
  if (!hasBody) return { kind: 'portal', url: '' }
  return { kind: 'portal', url: extractRedirect(r.text) }
}

async function confirmConnectivity(timeoutSec) {
  var last = { probe: CONFIRMS[0].name, ok: false, error: '' }
  for (var i = 0; i < CONFIRMS.length; i++) {
    var host = CONFIRMS[i]
    var r = await request({ url: host.url, timeout: timeoutSec })
    if (!r.ok) {
      last = { probe: host.name, ok: false, error: r.error || '无响应' }
      continue
    }
    if (r.statusCode >= 300 && r.statusCode < 400) {
      var loc = r.headers && r.headers.location ? trimUrl(r.headers.location) : ''
      return { probe: host.name, ok: false, portal: true, url: loc, resp: r }
    }
    if (isPortalText(r.text)) {
      return { probe: host.name, ok: false, portal: true, url: extractRedirect(r.text), resp: r }
    }
    if (r.statusCode >= 200 && r.statusCode < 300) return { probe: host.name, ok: true }
    last = { probe: host.name, ok: false, error: '响应无有效状态码' }
  }
  return last
}

function withTimeout(p, ms, fallback) {
  return new Promise(function (resolve) {
    var done = false
    var timer = setTimeout(function () {
      if (done) return
      done = true
      resolve(fallback)
    }, ms)
    p.then(
      function (v) {
        if (done) return
        done = true
        clearTimeout(timer)
        resolve(v)
      },
      function () {
        if (done) return
        done = true
        clearTimeout(timer)
        resolve(fallback)
      }
    )
  })
}

function isPortalText(text) {
  if (!text) return false
  return /wlanuserip=|paip=|clientmac=|clientip=|iarmdst=|[?&]userurl=|[?&]userip=|[?&]basip=|panabit|webauth|portal\/pws|\bpws\?t=/i.test(
    text
  )
}

function describe(e) {
  if (e == null) return '未知错误'
  if (typeof e === 'string') return e
  if (e.message) return e.message
  try {
    return JSON.stringify(e)
  } catch (err) {
    return String(e)
  }
}

function portalResult(probe, redirectUrl, resp) {
  var bodyText = resp ? resp.text : ''
  var url = redirectUrl || extractRedirect(bodyText)
  if (url && resp?.url) {
    try { url = new URL(url.replace(/&amp;/gi, '&'), resp.url).href } catch (_) { url = '' }
  }
  var info = parsePortalUrl(url)
  return {
    status: 'portal',
    probe: probe,
    probeUrl: resp?.url || '',
    portalPage: url,
    serverIp: info.host,
    serverPort: info.port,
    serverBase: info.base,
    params: info.params,
    pageTitle: extractTitle(bodyText),
    snippet: bodyText.slice(0, 400),
    headers: resp ? resp.headers : {},
  }
}

function freeResult(probe) {
  return { status: 'free', probe: probe, portalPage: '', serverIp: '', serverPort: '', serverBase: '', params: {}, pageTitle: '', snippet: '' }
}

function offlineResult() {
  return { status: 'offline', probe: '', portalPage: '', serverIp: '', serverPort: '', serverBase: '', params: {}, pageTitle: '', snippet: '', error: '' }
}

function extractTitle(text) {
  var m = text.match(/<title[^>]*>([^<]*)<\/title>/i)
  return m ? m[1].trim() : ''
}

export function extractRedirect(text) {
  if (!text) return ''
  var navigation = pageRedirect(text)
  if (navigation) return navigation
  var urls = text.match(/https?:\/\/[A-Za-z0-9\-._~:\/?#@!$&*+,;=%\[\]]+/g) || []
  var weak = ''
  for (var i = 0; i < urls.length; i++) {
    var u = urls[i]
    if (/[?&](?:wlanuserip|userip|userurl|basip|clientmac|clientip|paip)=/i.test(u)) return trimUrl(u)
    if (/portal|auth|login/i.test(u) && !weak) weak = u
  }
  var pair = text.match(
    /(?:portalProxyIP|portalIp|portalIP|portalServerIP)\s*[:=]\s*["']([0-9a-fA-F.:\[\]]+)["']/i
  )
  if (pair) {
    var host = pair[1]
    if (host.indexOf(':') > -1 && host.charAt(0) !== '[') host = '[' + host + ']'
    var portMatch = text.match(/(?:portalProxyPort|portalPort)\s*[:=]\s*["']?(\d{2,5})/i)
    var port = portMatch ? portMatch[1] : ''
    if (port === '80') port = ''
    return trimUrl('http://' + host + (port ? ':' + port : '') + '/portal/')
  }
  var m = text.match(/window\.open\(\s*["'](https?:\/\/[^"']+)["']/i)
  if (m) return trimUrl(m[1])
  if (weak) return trimUrl(weak)
  m = text.match(/["'](\/?[\w./-]*portal[^"']*\?[\w=&%.-]*)["']/i)
  return m ? trimUrl(m[1]) : ''
}

// 表单脚本可能在提交后跳转。检测阶段仅解析页面导航。
export function pageRedirect(text) {
  const meta = text.match(/<meta\b(?=[^>]*http-equiv\s*=\s*["']?refresh\b)[^>]*?\burl\s*=\s*["']?([^"'<>\s]+)/i)
  if (meta) return trimUrl(meta[1])
  if (/<(?:form|input)\b/i.test(text)) return ''
  const next = text.match(/\blocation(?:\.href\s*=|\s*=|\.(?:replace|assign)\s*\()\s*["']([^"'\r\n]+)["']/i)
  return next ? trimUrl(next[1]) : ''
}

function trimUrl(u) {
  return u.replace(/["'>\s]+$/, '')
}

export function parsePortalUrl(url) {
  try {
    var parsed = new URL(url)
    if (!/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password) return { host: '', port: '', base: '', params: {} }
    return {
      host: parsed.hostname, port: parsed.port || (parsed.protocol === 'https:' ? '443' : '80'),
      base: parsed.origin, params: Object.fromEntries(parsed.searchParams)
    }
  } catch (error) {
    return { host: '', port: '', base: '', params: {} }
  }
}

