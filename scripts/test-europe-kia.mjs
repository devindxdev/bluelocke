import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { test } from 'node:test'
import { runtime } from './auth-harness.mjs'

const deviceId = 'remembered-device'
const callback = 'https://oneapp.kia.com/redirect?code=abc%2B%2F%3D&state=hmgoneapp'
const cciTokens = {
  accessToken: 'cci-access',
  refreshToken: 'cci-refresh',
  exchangeableAccessToken: 'exchange-access',
  exchangeableRefreshToken: 'exchange-refresh',
  nonCcsToken: 'non-ccs',
  nonCcsRefreshToken: 'non-ccs-refresh',
  idToken: 'id-token',
}
const plain = (value) => JSON.parse(JSON.stringify(value))
const success = (resMsg) => ({ retCode: 'S', resCode: '0000', resMsg })

function signature(headers, body = '') {
  const identity = ['client-id', 'client-name', 'client-version', 'client-os-code'].map((key) => headers[key]).join('')
  return createHmac('sha256', identity + 'yb4Z1n2nlKeukNilE7QEdbKB34nStPVa')
    .update(identity + headers['client-os-version'] + headers['X-Timestamp'] + body.replace(/[ \t\n\v\f\r]/g, ''))
    .digest('hex')
}

function assertSigned(request) {
  assert.equal(request.headers['client-id'], 'com.kia.oneapp.eu')
  assert.equal(request.headers['client-name'], 'KiaEU')
  assert.equal(request.headers['X-Brand'], 'Kia')
  assert.equal(request.headers['client-os-code'], 'android')
  assert.equal(request.headers['client-device-id'], deviceId)
  assert.equal(request.headers['X-Fingerprint'], signature(request.headers, request.body))
  assert.equal(request.headers['ccsp-service-id'], undefined)
  assert.equal(request.headers['ccsp-device-id'], undefined)
}

function client() {
  const h = runtime()
  const Regional = h.load('src/lib/bluelink-regions/europe.ts').BluelinkEurope
  const bl = new Regional({ ...h.account, manufacturer: 'kia', auth: { ...h.account.auth, region: 'europe' } })
  bl.loginWithWebview = async (url, redirect) => {
    assert.equal(redirect, 'https://oneapp.kia.com/redirect')
    const authorize = new URL(url)
    assert.equal(authorize.hostname, 'idpconnect-eu.kia.com')
    assert.equal(authorize.searchParams.get('client_id'), '01b36c86-79e8-486c-8009-15f2ad88d670')
    assert.equal(authorize.searchParams.get('redirect_uri'), redirect)
    return callback
  }
  return { h, bl }
}

test('Kia EU first login completes signed exchanges, loads an EV3 and saves the session', async () => {
  const { h, bl } = client()
  h.transport = async (req) => {
    if (req.url.endsWith('/notifications/register')) return success({ deviceId })
    if (req.url.startsWith('https://cci-api-eu.kia.com/')) {
      assertSigned(req)
      assert.equal(req.method, 'POST')
      if (req.url === 'https://cci-api-eu.kia.com/auth/v1/token?code=abc%2B%2F%3D') return cciTokens
      assert.equal(req.url, 'https://cci-api-eu.kia.com/auth/v1/token-exchange?serviceType=CCS')
      assert.equal(req.headers.authorization, 'Bearer cci-access')
      assert.equal(req.headers.Authentication, 'non-ccs')
      assert.equal(req.headers['exchangeable-token'], 'exchange-access')
      return { accessToken: 'vehicle-token', expiresTime: 86400 }
    }
    assert.equal(req.headers.Authorization, 'Bearer vehicle-token')
    assert.equal(req.headers['ccsp-device-id'], deviceId)
    if (req.url.endsWith('/spa/vehicles')) {
      return success({
        vehicles: [
          {
            vehicleId: 'ev3',
            vin: 'test-vin',
            vehicleName: 'EV3',
            year: '2025',
            ccuCCS2ProtocolSupport: 1,
            detailInfo: {},
          },
        ],
      })
    }
    assert.ok(req.url.endsWith('/vehicles/ev3/ccs2/carstatus/latest'), req.url)
    return success({
      state: {
        Vehicle: {
          Green: { BatteryManagement: { BatteryRemain: { Ratio: 80 } } },
          Drivetrain: { Odometer: 5000 },
          Electronics: { Battery: { Level: 90 } },
        },
      },
      lastUpdateTime: Date.now(),
    })
  }
  const before = Math.floor(Date.now() / 1000)
  await bl.loadCache()
  assert.equal(bl.cache.car.modelName, 'EV3')
  assert.equal(bl.cache.token.accessToken, 'Bearer vehicle-token')
  assert.equal(bl.cache.token.authId, deviceId)
  assert.ok(bl.cache.token.expiry >= before + 86400)
  assert.equal(bl.needRestart(), true)
  assert.equal(h.requests.length, 5)
  const saved = JSON.parse(h.keys.get('egmp-scriptable-bl-cache-Bluelocke'))
  assert.equal(saved.token.additionalTokens.refreshToken, 'cci-refresh')
  assert.equal(saved.car.id, 'ev3')
})

for (const legacy of [false, true]) {
  test(`Kia EU refresh ${legacy ? 'migrates old cache fields' : 'uses current cache fields'} and preserves the device`, async () => {
    const { h, bl } = client()
    bl.cache = {
      token: {
        accessToken: 'Bearer old-vehicle',
        authId: deviceId,
        expiry: 0,
        refreshToken: legacy ? '' : cciTokens.refreshToken,
        additionalTokens: legacy
          ? {
              access: cciTokens.accessToken,
              refresh: cciTokens.refreshToken,
              exchangeableAccess: cciTokens.exchangeableAccessToken,
              exchangeableRefresh: cciTokens.exchangeableRefreshToken,
              nonCcsToken: cciTokens.nonCcsToken,
              nonCcsRefreshToken: cciTokens.nonCcsRefreshToken,
              idToken: cciTokens.idToken,
            }
          : { ...cciTokens },
      },
      car: { id: 'ev3', vin: 'test-vin', modelName: 'EV3' },
      status: { range: 400 },
    }
    const original = plain(bl.cache)
    bl.loginWithWebview = async () => assert.fail('Refreshing must not open the browser')
    h.transport = async (req) => {
      assertSigned(req)
      if (h.requests.length === 1) {
        assert.equal(req.url, 'https://cci-api-eu.kia.com/auth/v2/token-refresh')
        assert.equal(req.method, 'POST')
        assert.equal(req.headers['Content-Type'], 'application/json')
        assert.deepEqual(JSON.parse(req.body), cciTokens)
        req.response.cookies = [
          { name: 'other', value: 'unrelated' },
          { name: 't', value: 'cookie-exchange==' },
        ]
        return { accessToken: 'rotated-access', refreshToken: 'rotated-refresh' }
      }
      assert.equal(req.url, 'https://cci-api-eu.kia.com/auth/v1/token-exchange?serviceType=CCS')
      assert.equal(req.headers.authorization, 'Bearer rotated-access')
      assert.equal(req.headers.Authentication, 'non-ccs')
      assert.equal(req.headers['exchangeable-token'], 'cookie-exchange==')
      return { ccsAccessToken: 'Bearer next-vehicle', expiresTime: 3600 }
    }
    await bl.refreshLogin(true)
    assert.equal(h.requests.length, 2)
    assert.equal(bl.cache.token.authId, deviceId)
    assert.equal(bl.cache.token.accessToken, 'Bearer next-vehicle')
    assert.equal(bl.cache.token.additionalTokens.nonCcsRefreshToken, 'non-ccs-refresh')
    assert.equal(bl.cache.token.additionalTokens.idToken, 'id-token')
    assert.equal(bl.cache.token.refreshToken, 'rotated-refresh')
    assert.deepEqual(plain(bl.cache.car), original.car)
    assert.deepEqual(plain(bl.cache.status), original.status)
  })
}

for (const code of [9035, 9036, 9037]) {
  test(`Kia token rejection ${code} reports the stage safely and does not replay the auth code`, async () => {
    const { h, bl } = client()
    bl.getDeviceId = async () => deviceId
    h.transport = async (req) => {
      req.response.statusCode = 400
      return { code, message: 'do-not-show-secret' }
    }
    const { getUserErrorMessage } = h.load('src/lib/user-error.ts')
    await assert.rejects(bl.login(), (error) => {
      assert.match(getUserErrorMessage(error), new RegExp(`Kia token exchange failed \\(HTTP 400, code ${code}\\)`))
      assert.doesNotMatch(error.message, /do-not-show|abc|cci-access/)
      return true
    })
    assert.equal(h.requests.length, 1)
    assert.equal(bl.needRestart(), false)
  })
}

for (const url of [
  'https://oneapp.kia.com/redirect?error=invalid_grant',
  'https://oneapp.kia.com/redirect?code=secret&error=invalid_grant',
  'https://oneapp.kia.com/redirect?code=one&code=two',
  'https://other.example.invalid/redirect?code=secret',
  'https://oneapp.kia.com/redirect.evil?code=secret',
  'http://oneapp.kia.com/redirect?code=secret',
]) {
  test(`Kia rejects an incomplete or invalid callback: ${url}`, async () => {
    const { h, bl } = client()
    bl.getDeviceId = async () => deviceId
    bl.loginWithWebview = async () => url
    await assert.rejects(bl.login(), /Kia sign-in did not complete/)
    assert.equal(h.requests.length, 0)
  })
}

for (const payload of [{}, { accessToken: 'cci-access' }, { accessToken: 123 }, 'not JSON', null]) {
  test(`Kia rejects an incomplete token response ${JSON.stringify(payload)}`, async () => {
    const { h, bl } = client()
    bl.getDeviceId = async () => deviceId
    h.transport = async () => payload
    await assert.rejects(bl.login(), /incomplete session|invalid token exchange/)
    assert.equal(h.requests.length, 1)
  })
}

test('Kia refresh rejection uses the existing full-login fallback', async () => {
  const { h, bl } = client()
  bl.cache = { token: { accessToken: 'old', authId: deviceId, additionalTokens: cciTokens } }
  h.transport = async (req) => {
    req.response.statusCode = 400
    return { code: 9036 }
  }
  const next = { accessToken: 'new', expiry: Date.now() / 1000 + 3600 }
  let logins = 0
  bl.login = async () => {
    logins++
    return next
  }
  bl.saveCache = () => {}
  await bl.refreshLogin(true)
  assert.equal(logins, 1)
  assert.equal(h.requests.length, 1)
  assert.equal(bl.cache.token, next)
})

for (const vehicleReply of [
  null,
  {},
  { accessToken: 'vehicle-token' },
  { ccsAccessToken: 'vehicle-token', expiresTime: -1 },
]) {
  test(`Kia validates the vehicle token and expiry: ${JSON.stringify(vehicleReply)}`, async () => {
    const { h, bl } = client()
    bl.getDeviceId = async () => deviceId
    h.transport = async () => (h.requests.length === 1 ? cciTokens : vehicleReply)
    const before = Math.floor(Date.now() / 1000)
    if (!vehicleReply?.accessToken && !vehicleReply?.ccsAccessToken) {
      await assert.rejects(bl.login(), /invalid vehicle token exchange|no vehicle access token/)
      assert.equal(bl.needRestart(), false)
    } else {
      const result = await bl.login()
      assert.equal(result.accessToken, 'Bearer vehicle-token')
      assert.ok(result.expiry >= before + 3600 && result.expiry <= Math.floor(Date.now() / 1000) + 3600)
    }
    assert.equal(h.requests.length, 2)
  })
}

test('Kia network errors keep credentials out of the user-facing message', async () => {
  const { h, bl } = client()
  bl.getDeviceId = async () => deviceId
  h.transport = async () => {
    throw Error('password=secret&accessToken=secret')
  }
  await assert.rejects(bl.login(), (error) => {
    assert.match(error.message, /Could not connect to Kia authentication/)
    assert.doesNotMatch(error.message, /secret/)
    return true
  })
  assert.equal(h.requests.length, 1)
})

test('Kia device registration must succeed before opening sign-in', async () => {
  const { h, bl } = client()
  bl.getDeviceId = async () => undefined
  bl.loginWithWebview = async () => assert.fail('The browser needs a registered device first')
  await assert.rejects(bl.login(), /Could not register a Kia device/)
  assert.equal(h.requests.length, 0)
})
