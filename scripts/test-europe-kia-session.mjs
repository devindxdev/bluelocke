import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runtime } from './auth-harness.mjs'

const key = 'egmp-scriptable-bl-cache-bluelocke'
const initial = () => ({
  token: {
    accessToken: 'Bearer original-vehicle',
    authId: 'remembered-device',
    expiry: 0,
    refreshToken: 'original-refresh',
    additionalTokens: {
      accessToken: 'original-cci',
      refreshToken: 'original-refresh',
      nonCcsToken: 'non-ccs',
      exchangeableAccessToken: 'original-exchange',
      idToken: 'original-id',
    },
  },
  car: { id: 'ev3', vin: 'test-vin', modelName: 'EV3' },
  status: { locked: true, range: 400 },
})
const rotated = { accessToken: 'renewed-cci', refreshToken: 'renewed-refresh' }
const vehicle = { accessToken: 'renewed-vehicle', expiresTime: 3600 }

function session(keys, mode = 'shortcut') {
  const h = runtime({ keys, name: 'bluelocke', siri: mode === 'shortcut', background: mode === 'widget' })
  const Regional = h.load('src/lib/bluelink-regions/europe.ts').BluelinkEurope
  const config = { ...h.account, manufacturer: 'kia', auth: { ...h.account.auth, region: 'europe' } }
  const bl = new Regional(config)
  let webviews = 0
  bl.loginWithWebview = async () => {
    webviews++
    throw Error('Manual login required')
  }
  return { h, bl, initialize: () => bl.superInit(config, true), webviews: () => webviews }
}

for (const mode of ['shortcut', 'widget']) {
  test(`Kia ${mode}: a failed vehicle exchange preserves rotated tokens and the next run resumes silently`, async () => {
    const cache = initial()
    const keys = new Map([[key, JSON.stringify(cache)]])
    const first = session(keys, mode)
    first.h.transport = async (req) => {
      if (req.url.endsWith('/token-refresh')) {
        req.response.cookies = [{ name: 't', value: 'renewed-cookie==' }]
        return rotated
      }
      assert.equal(JSON.parse(keys.get(key)).token.refreshToken, 'renewed-refresh', 'Save before vehicle exchange')
      req.response.statusCode = 503
      return { code: 503 }
    }
    await assert.rejects(first.initialize(), /vehicle token exchange failed \(HTTP 503/)
    assert.equal(first.webviews(), 0)
    const pending = JSON.parse(keys.get(key))
    assert.equal(pending.token.refreshToken, 'renewed-refresh')
    assert.equal(pending.token.additionalTokens.accessToken, 'renewed-cci')
    assert.equal(pending.token.additionalTokens.exchangeableAccessToken, 'renewed-cookie==')
    assert.equal(pending.token.additionalTokens.pendingCcsExchange, 'true')
    assert.equal(pending.token.expiry, 0)
    assert.deepEqual(pending.car, cache.car)
    assert.deepEqual(pending.status, cache.status)

    const next = session(keys, mode)
    next.h.transport = async (req) => {
      assert.ok(req.url.endsWith('/token-exchange?serviceType=CCS'))
      assert.equal(req.headers.authorization, 'Bearer renewed-cci')
      assert.equal(req.headers['exchangeable-token'], 'renewed-cookie==')
      return vehicle
    }
    await next.initialize()
    assert.equal(next.h.requests.length, 1)
    assert.equal(next.webviews(), 0)
    const completed = JSON.parse(keys.get(key))
    assert.equal(completed.token.accessToken, 'Bearer renewed-vehicle')
    assert.equal(completed.token.additionalTokens.pendingCcsExchange, undefined)

    const third = session(keys, mode)
    await third.initialize()
    assert.equal(third.h.requests.length, 0)
    assert.equal(third.webviews(), 0)
  })
}

for (const failure of ['network', 408, 429, 503]) {
  test(`Kia refresh failure ${failure} retains the session without opening the login page`, async () => {
    const cache = initial()
    const keys = new Map([[key, JSON.stringify(cache)]])
    const first = session(keys)
    first.h.transport = async (req) => {
      if (failure === 'network') throw Error('private-transport-details')
      req.response.statusCode = failure
      return { code: failure }
    }
    await assert.rejects(first.initialize(), (error) => {
      assert.doesNotMatch(error.message, /private-transport-details/)
      return true
    })
    assert.equal(first.webviews(), 0)
    assert.equal(first.h.requests.length, 1)
    assert.deepEqual(JSON.parse(keys.get(key)), cache)
    const next = session(keys)
    next.h.transport = async (req) => (req.url.endsWith('/token-refresh') ? rotated : vehicle)
    await next.initialize()
    assert.equal(next.webviews(), 0)
    assert.equal(JSON.parse(keys.get(key)).token.accessToken, 'Bearer renewed-vehicle')
  })
}

test('Kia interrupted refresh is recoverable from storage before the first run finishes', async () => {
  const keys = new Map([[key, JSON.stringify(initial())]])
  const first = session(keys)
  let exchangeStarted, endRequest
  const started = new Promise((resolve) => {
    exchangeStarted = resolve
  })
  first.h.transport = async (req) => {
    if (req.url.endsWith('/token-refresh')) return rotated
    exchangeStarted()
    return new Promise((_resolve, reject) => {
      endRequest = reject
    })
  }
  const pending = first.initialize()
  await started
  assert.equal(JSON.parse(keys.get(key)).token.refreshToken, 'renewed-refresh')
  const next = session(keys)
  next.h.transport = async () => vehicle
  await next.initialize()
  const recovered = keys.get(key)
  endRequest(Error('Interrupted request'))
  await assert.rejects(pending, /Could not connect to Kia authentication/)
  assert.equal(keys.get(key), recovered, 'A late failed request must not overwrite the recovered session')
  assert.equal(first.webviews() + next.webviews(), 0)
})

test('Kia resumes a pending exchange or refreshes it once if Kia rejects the saved access token', async () => {
  const cache = initial()
  cache.token.additionalTokens.pendingCcsExchange = 'true'
  const keys = new Map([[key, JSON.stringify(cache)]])
  const current = session(keys)
  current.h.transport = async (req) => {
    if (current.h.requests.length === 1) {
      assert.ok(req.url.endsWith('/token-exchange?serviceType=CCS'))
      req.response.statusCode = 401
      return { code: 9013 }
    }
    if (req.url.endsWith('/token-refresh')) {
      const body = JSON.parse(req.body)
      assert.equal(body.pendingCcsExchange, undefined)
      assert.equal(body.refreshToken, 'original-refresh')
      return rotated
    }
    return vehicle
  }
  await current.initialize()
  assert.equal(current.h.requests.length, 3)
  assert.equal(current.webviews(), 0)
})

test('Kia still requests a new login when Kia explicitly rejects the refresh credentials', async () => {
  const keys = new Map([[key, JSON.stringify(initial())]])
  const current = session(keys)
  current.h.transport = async (req) => {
    req.response.statusCode = 400
    return { code: 9013 }
  }
  await assert.rejects(current.initialize(), /Manual login required/)
  assert.equal(current.webviews(), 1)
  assert.equal(JSON.parse(keys.get(key)).token.refreshToken, 'original-refresh')
})
