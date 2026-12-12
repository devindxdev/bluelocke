import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { test } from 'node:test'
import ts from 'typescript'
import { runtime } from './auth-harness.mjs'

const transpile = (file) =>
  ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText
const siriSource = transpile('src/siri.ts')
const errorSource = transpile('src/lib/user-error.ts')
const now = Date.now()

function shortcut() {
  const h = { calls: [], commands: [], logs: [], timers: [], cacheReads: 0 }
  const config = { debugLogging: false, customClimates: [], chargeLimits: [], auth: { region: 'europe' } }
  h.status = {
    car: { modelName: 'EV3' },
    status: { locked: true, doorLockState: 'locked', climate: false, lastRemoteStatusCheck: now },
  }
  const bl = {
    getStatus: async (...args) => {
      h.calls.push(args)
      return h.fetch ? h.fetch() : h.status
    },
    getCachedStatus: () => {
      h.cacheReads++
      return h.status
    },
    getConfig: () => config,
    processRequest: (...args) => {
      h.commands.push(args)
      throw Error('A check must never send a lock command')
    },
  }
  const context = vm.createContext({
    Error,
    Date: class extends Date {
      static now() {
        return now
      }
    },
    Timer: {
      schedule: (interval, repeats, callback) => {
        h.timers.push({ interval, repeats, callback })
        return { invalidate() {} }
      },
    },
  })
  const errors = { exports: {} }
  vm.runInContext(`(function(require,module,exports){${errorSource}})`, context)(() => ({}), errors, errors.exports)
  const module = { exports: {} }
  vm.runInContext(`(function(require,module,exports){${siriSource}})`, context)(
    (name) => {
      if (name.endsWith('/user-error')) return errors.exports
      if (name === 'lib/util') return { getSiriLogger: () => ({ log: (value) => h.logs.push(value) }) }
      return {}
    },
    module,
    module.exports,
  )
  h.config = config
  h.run = (parameter) => module.exports.processSiriRequest(config, bl, parameter)
  return h
}

for (const [state, expected, message] of [
  ['locked', 'true', 'Locked all doors of your vehicle'],
  ['unlocked', 'false', 'One or more doors are reported unlocked or open.'],
  ['unknown', 'unknown', 'Unable to confirm the door locks. Refresh the vehicle status and check again.'],
]) {
  test(`Shortcuts returns ${expected} and notification text for ${state} doors`, async () => {
    const h = shortcut()
    h.status.status.doorLockState = state
    assert.equal(await h.run('lockchecker'), expected)
    assert.equal(await h.run('lockstatus'), message)
    assert.deepEqual(h.calls, [
      [false, true],
      [false, true],
    ])
    assert.equal(h.cacheReads, 0)
    assert.equal(h.commands.length, 0)
  })
}

test('lockchecker runs before the original checker and ignores the climate running signal', async () => {
  const h = shortcut()
  h.status.status.climate = true
  assert.equal(await h.run('LOCKCHECKER'), 'true')
  assert.equal(await h.run('LoCkStAtUs'), 'Locked all doors of your vehicle')
  h.status.status.locked = false
  assert.equal(await h.run('checker'), 'false')
  h.status.status.climate = false
  assert.equal(await h.run('checker'), 'true')
  assert.equal(await h.run('auto check'), 'true')
  assert.equal(h.commands.length, 0)
})

for (const timestamp of [now - 120_001, now + 30_001, undefined, null, NaN, 'invalid']) {
  test(`an invalid or stale vehicle report is unknown (${timestamp})`, async () => {
    const h = shortcut()
    h.status.status.lastRemoteStatusCheck = timestamp
    assert.equal(await h.run('lockchecker'), 'unknown')
    assert.match(await h.run('lockstatus'), /^Unable to confirm/)
  })
}

test('a report at the freshness boundary can still confirm the locks', async () => {
  const h = shortcut()
  h.status.status.lastRemoteStatusCheck = now - 120_000
  assert.equal(await h.run('lockchecker'), 'true')
})

test('a legacy cached locked flag cannot substitute for current door sensors', async () => {
  const h = shortcut()
  delete h.status.status.doorLockState
  assert.equal(await h.run('lockchecker'), 'unknown')
  assert.equal(h.cacheReads, 0)
})

test('a failed status fetch never confirms a cached locked car or exposes request details', async () => {
  const h = shortcut()
  h.fetch = () => {
    throw Error('Cookie=private; token=private')
  }
  assert.equal(await h.run('lockchecker'), 'unknown')
  assert.match(await h.run('lockstatus'), /^Unable to confirm/)
  assert.equal(h.cacheReads, 0)
  assert.equal(h.commands.length, 0)
})

test('a stalled status fetch returns unknown within the Shortcut timeout', async () => {
  const h = shortcut()
  h.fetch = () => new Promise(() => {})
  const result = h.run('lockchecker')
  assert.equal(h.timers.length, 1)
  assert.equal(h.timers[0].interval, 4500)
  h.timers[0].callback()
  assert.equal(await result, 'unknown')
  assert.equal(h.cacheReads, 0)
})

const regional = runtime()
const { reportedDoorLockState } = regional.load('src/lib/door-lock-state.ts')
const doors = () => ({
  Cabin: {
    Door: {
      Row1: { Driver: { Lock: 0, Open: 0 }, Passenger: { Lock: 0, Open: 0 } },
      Row2: { Left: { Lock: 0, Open: 0 }, Right: { Lock: 0, Open: 0 } },
    },
  },
})

test('all four CCS2 door locks must be present; any unlocked or open door fails the check', () => {
  assert.equal(reportedDoorLockState(doors()), 'locked')
  for (const [row, side] of [
    ['Row1', 'Driver'],
    ['Row1', 'Passenger'],
    ['Row2', 'Left'],
    ['Row2', 'Right'],
  ]) {
    for (const [field, value, expected] of [
      ['Lock', 1, 'unlocked'],
      ['Open', 1, 'unlocked'],
      ['Lock', null, 'unknown'],
      ['Lock', 2, 'unknown'],
    ]) {
      const report = doors()
      report.Cabin.Door[row][side][field] = value
      assert.equal(reportedDoorLockState(report), expected, `${row} ${side} ${field}=${value}`)
    }
  }
})

test('CCS2 rear-door aliases and binary strings/booleans are read correctly', () => {
  const report = doors()
  report.Cabin.Door.Row1.Driver.Lock = '0'
  report.Cabin.Door.Row1.Passenger.Lock = false
  report.Cabin.Door.Row2 = { Driver: { Lock: '0' }, Passenger: { Lock: false } }
  assert.equal(reportedDoorLockState(report), 'locked')
  report.Cabin.Door.Row2.Passenger.Lock = true
  assert.equal(reportedDoorLockState(report), 'unlocked')
})

for (const [flag, state] of [
  [true, 'locked'],
  [1, 'locked'],
  ['1', 'locked'],
  ['true', 'locked'],
  [false, 'unlocked'],
  [0, 'unlocked'],
  ['0', 'unlocked'],
  ['false', 'unlocked'],
  [undefined, 'unknown'],
  [null, 'unknown'],
  ['missing', 'unknown'],
]) {
  test(`legacy all-door lock value ${flag} maps to ${state}`, () => {
    assert.equal(reportedDoorLockState({ doorLock: flag }), state)
  })
}

test('a reported open legacy door overrides a central lock flag', () => {
  assert.equal(reportedDoorLockState({ doorLock: true, doorOpen: { frontLeft: 0, rearRight: 1 } }), 'unlocked')
})

test('Australia status supplies the strict all-door result independently of its cached display', () => {
  const Regional = regional.load('src/lib/bluelink-regions/australia.ts').BluelinkAustralia
  const bl = new Regional({ ...regional.account, auth: { ...regional.account.auth, region: 'australia' } })
  bl.cache = { status: { locked: true, doorLockState: 'locked' } }
  assert.equal(bl.returnCarStatus(doors(), now).doorLockState, 'locked')
  assert.equal(bl.returnCarStatus({}, now).doorLockState, 'unknown')
})
