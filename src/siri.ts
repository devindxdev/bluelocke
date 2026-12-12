import { getUserErrorMessage } from './lib/user-error'
import { Config, CustomClimateConfig, ChargeLimitConfig, buildStandardClimateRequest, ClimateSeatSetting } from 'config'
import { Bluelink, ClimateRequest, ChargeLimit, Status } from 'lib/bluelink-regions/base'
import { getChargeCompletionString, getSiriLogger, sleep } from 'lib/util'
import type { DoorLockState } from './lib/door-lock-state'

const SHORTCUT_STATUS_TIMEOUT_MS = 4500
const SHORTCUT_CACHE_FALLBACK_MAX_AGE_MS = 15 * 60 * 1000
const DOOR_LOCK_REPORT_MAX_AGE_MS = 2 * 60 * 1000
let debugSiriLogging = false

function getErrorMessage(error: unknown, includeStack = false): string {
  if (error instanceof Error) {
    if (includeStack && error.stack) return `${error.message}\n${error.stack}`
    return error.message
  }
  if (typeof error === 'string') return error
  try {
    return JSON.stringify(error)
  } catch (_serializationError) {
    return String(error)
  }
}

export async function processSiriRequest(config: Config, bl: Bluelink, shortcutParameter: any): Promise<string> {
  const shortcutParameterAsString = shortcutParameter as string
  const logger = getSiriLogger()
  debugSiriLogging = config.debugLogging
  if (config.debugLogging) logger.log(`Siri request: ${shortcutParameterAsString}`)

  const commands = commandMap
  for (const value of config.customClimates) {
    commands.push({
      words: value.name.split(' ').concat(['climate']),
      function: customClimate,
      data: value,
    })
  }

  for (const value of config.chargeLimits) {
    commands.push({
      words: value.name.split(' ').concat(['charge', 'limit']),
      function: setChargeLimit,
      data: value,
    })
  }

  for (const commandDetection of commands) {
    let found = true
    for (const word of commandDetection.words) {
      if (!shortcutParameterAsString.toLocaleLowerCase().includes(word.toLocaleLowerCase())) {
        if (config.debugLogging)
          logger.log(`could not find ${word.toLocaleLowerCase()} in ${shortcutParameterAsString.toLocaleLowerCase()}`)
        found = false
        break
      }
    }

    if (found) {
      try {
        if (config.debugLogging) logger.log(`Matched siri command: ${commandDetection.words.join(' ')}`)
        const response = await commandDetection.function(bl, commandDetection.data)
        if (config.debugLogging) logger.log(`Siri response: ${response}`)
        return response
      } catch (error) {
        const errorMessage = getErrorMessage(error, config.debugLogging)
        logger.log(`Siri command failed for "${shortcutParameterAsString}": ${errorMessage}`)
        return getUserErrorMessage(error)
      }
    }
  }
  if (config.debugLogging) logger.log(`Unsupported siri command: ${shortcutParameterAsString}`)
  return `You asked me ${shortcutParameter} and i dont support that command`
}

async function getStatus(bl: Bluelink): Promise<string> {
  const status = await bl.getStatus(false, true)
  const lastSeen = new Date(status.status.lastRemoteStatusCheck)

  const carName = status.car.nickName || `${status.car.modelYear}`

  let response = `${carName}'s battery is at ${status.status.soc}% and ${status.status.locked ? 'locked' : 'un-locked'}`
  if (status.status.climate) response += ', and your climate is currently on'

  if (status.status.isCharging) {
    const chargeCompleteTime = getChargeCompletionString(lastSeen, status.status.remainingChargeTimeMins, 'long')
    response += `. Also your car is charging at ${status.status.chargingPower}kw and will be finished charging at ${chargeCompleteTime}`
  } else if (status.status.isPluggedIn) {
    response += '. Also your car is currently plugged into a charger.'
  }
  const lastSeenShort = lastSeen.toLocaleString(undefined, {
    weekday: 'long',
    hour: 'numeric',
    minute: 'numeric',
  })
  response += `. This was the status from ${carName} on ${lastSeenShort}.`
  return response
}

async function getStatusData(bl: Bluelink): Promise<string> {
  const status = await bl.getStatus(false, true)
  return JSON.stringify(status, null, 2)
}

async function waitForCommandSent(
  bl: Bluelink,
  sleepTime = 200,
  startTime = Date.now(),
  counter = 1,
): Promise<boolean> {
  const lastCommand = bl.getLastCommandSent()
  if (lastCommand && lastCommand > startTime) return true
  if (counter > 10) return false
  await sleep(sleepTime)
  return await waitForCommandSent(bl, sleepTime, startTime, counter + 1)
}

async function getRemoteStatus(bl: Bluelink): Promise<string> {
  // send remote status request but dont wait for response as it takes to long
  // wait 5000ms just to ensure we send the command and allow for re-auth etc to complete
  bl.getStatus(true, true)
  //wait for getCar command to be completed + another 200ms to ensure the remote status command is sent
  const result = await waitForCommandSent(bl, 200)
  if (!result)
    return "I've issued a remote status request but it seems like the command was not sent. Please try again."
  await sleep(200)
  return "I've issued a remote status request. Ask me for the normal status again in 30 seconds and I will have your answer."
}

async function warm(bl: Bluelink): Promise<string> {
  const status = bl.getCachedStatus()
  return await blRequest(
    bl,
    'climate',
    `I've issued a request to pre-warm ${status.car.nickName || `your ${status.car.modelName}`}.`,
    buildStandardClimateRequest(bl.getConfig(), 'warm') as ClimateRequest,
  )
}

async function cool(bl: Bluelink): Promise<string> {
  const status = bl.getCachedStatus()
  return await blRequest(
    bl,
    'climate',
    `I've issued a request to pre-cool ${status.car.nickName || `your ${status.car.modelName}`}.`,
    buildStandardClimateRequest(bl.getConfig(), 'cool') as ClimateRequest,
  )
}

async function climateOff(bl: Bluelink): Promise<string> {
  const status = bl.getCachedStatus()
  const config = bl.getConfig()
  return await blRequest(
    bl,
    'climate',
    `I've issued a request to turn off the climate on ${status.car.nickName || `your ${status.car.modelName}`}.`,
    {
      enable: false,
      frontDefrost: false,
      rearDefrost: false,
      steering: false,
      temp: config.climateTempCold,
      durationMinutes: 15,
    } as ClimateRequest,
  )
}

async function customClimate(bl: Bluelink, data: CustomClimateConfig): Promise<string> {
  const status = bl.getCachedStatus()
  return await blRequest(
    bl,
    'climate',
    `I've issued a request to turn on climate setting ${data.name} on ${status.car.nickName || `your ${status.car.modelName}`}.`,
    {
      ...data,
      enable: true,
      ...(data.seatClimate &&
        data.seatClimate !== 'Off' && {
          seatClimateOption: {
            driver: ClimateSeatSetting[data.seatClimate],
            passenger: ['ALL', 'FRONT'].includes(data.seatClimateSettings) ? ClimateSeatSetting[data.seatClimate] : 0,
            rearLeft: ['ALL'].includes(data.seatClimateSettings) ? ClimateSeatSetting[data.seatClimate] : 0,
            rearRight: ['ALL'].includes(data.seatClimateSettings) ? ClimateSeatSetting[data.seatClimate] : 0,
          },
        }),
    } as ClimateRequest,
  )
}

function shouldIgnoreRunningStateForShortcuts(bl: Bluelink): boolean {
  return bl.getConfig().auth.region === 'australia'
}

async function lock(bl: Bluelink): Promise<string> {
  const status = await getShortcutStatus(bl, true)
  if (!status) return 'Unable to validate vehicle state.'
  if (status.status.locked) return ''

  // Across regions, climate/air control on is our most reliable running signal.
  if (!shouldIgnoreRunningStateForShortcuts(bl) && status.status.climate) {
    return `Vehicle running.`
  }

  return await blRequest(
    bl,
    'lock',
    `I've issued a request to lock ${status.car.nickName || `your ${status.car.modelName}`}.`,
  )
}

async function autoLock(bl: Bluelink): Promise<string> {
  const status = await bl.getStatus(false, true)
  const carName = status.car.nickName || `your ${status.car.modelName}`

  if (status.status.locked) {
    return `Vehicle is already locked.`
  }

  // Across regions, climate/air control on is our most reliable running signal.
  if (!shouldIgnoreRunningStateForShortcuts(bl) && status.status.climate) {
    return `Vehicle running.`
  }

  return await blRequest(bl, 'lock', `I've issued a request to lock ${carName}.`)
}

async function getShortcutStatus(bl: Bluelink, allowCachedFallback = false): Promise<Status | undefined> {
  const logger = debugSiriLogging ? getSiriLogger() : undefined
  try {
    if (debugSiriLogging) logger?.log(`Shortcut status lookup: requesting live status`)
    const status = await Promise.race<Status | undefined>([
      bl.getStatus(false, true),
      new Promise<undefined>((resolve) => {
        Timer.schedule(SHORTCUT_STATUS_TIMEOUT_MS, false, () => resolve(undefined))
      }),
    ])
    if (status) {
      if (debugSiriLogging) logger?.log(`Shortcut status lookup: live status success`)
      return status
    }
    if (debugSiriLogging)
      logger?.log(`Shortcut status lookup: live status timed out after ${SHORTCUT_STATUS_TIMEOUT_MS}ms`)
  } catch (_error) {
    if (debugSiriLogging) logger?.log(`Shortcut status lookup failed: ${getErrorMessage(_error, true)}`)
  }

  if (!allowCachedFallback) {
    if (debugSiriLogging) logger?.log(`Shortcut status lookup: cached fallback disabled`)
    return undefined
  }

  const cachedStatus = bl.getCachedStatus()
  if (!cachedStatus || !cachedStatus.status) {
    if (debugSiriLogging) logger?.log(`Shortcut status lookup: no cached status available`)
    return undefined
  }
  const cacheAgeMs = Date.now() - cachedStatus.status.lastStatusCheck
  if (cacheAgeMs > SHORTCUT_CACHE_FALLBACK_MAX_AGE_MS) {
    if (debugSiriLogging)
      logger?.log(
        `Shortcut status lookup: cached status too old (${cacheAgeMs}ms > ${SHORTCUT_CACHE_FALLBACK_MAX_AGE_MS}ms)`,
      )
    return undefined
  }
  if (debugSiriLogging) logger?.log(`Shortcut status lookup: using cached status (${cacheAgeMs}ms old)`)
  return cachedStatus
}

async function autoLockChecker(bl: Bluelink): Promise<string> {
  const status = await getShortcutStatus(bl, true)
  if (!status) return 'false'
  const isUnlocked = !status.status.locked
  if (shouldIgnoreRunningStateForShortcuts(bl)) return isUnlocked ? 'true' : 'false'
  // Across regions, climate/air control on is our most reliable running signal.
  const isNotRunning = !status.status.climate
  return isUnlocked && isNotRunning ? 'true' : 'false'
}

async function checkDoorLocks(bl: Bluelink): Promise<DoorLockState> {
  // A confirmation must come from a service lookup, never a local cache fallback.
  const result = await getShortcutStatus(bl)
  if (!result?.status) return 'unknown'
  const { doorLockState, lastRemoteStatusCheck } = result.status
  const age = Date.now() - lastRemoteStatusCheck
  if (!Number.isFinite(age) || age < -30_000 || age > DOOR_LOCK_REPORT_MAX_AGE_MS) return 'unknown'
  return doorLockState === 'locked' || doorLockState === 'unlocked' ? doorLockState : 'unknown'
}

async function lockChecker(bl: Bluelink): Promise<string> {
  const state = await checkDoorLocks(bl)
  return state === 'locked' ? 'true' : state === 'unlocked' ? 'false' : 'unknown'
}

async function lockStatus(bl: Bluelink): Promise<string> {
  switch (await checkDoorLocks(bl)) {
    case 'locked':
      return 'Locked all doors of your vehicle'
    case 'unlocked':
      return 'One or more doors are reported unlocked or open.'
    default:
      return 'Unable to confirm the door locks. Refresh the vehicle status and check again.'
  }
}

async function unlock(bl: Bluelink): Promise<string> {
  const status = bl.getCachedStatus()
  return await blRequest(
    bl,
    'unlock',
    `I've issued a request to unlock ${status.car.nickName || `your ${status.car.modelName}`}.`,
  )
}

async function startCharge(bl: Bluelink): Promise<string> {
  const status = bl.getCachedStatus()
  return await blRequest(
    bl,
    'startCharge',
    `I've issued a request to start charging ${status.car.nickName || `your ${status.car.modelName}`}.`,
  )
}

async function setChargeLimit(bl: Bluelink, data: ChargeLimitConfig): Promise<string> {
  const status = bl.getCachedStatus()
  return await blRequest(
    bl,
    'chargeLimit',
    `I've issued a request to set charge limit ${data.name} for ${status.car.nickName || `your ${status.car.modelName}`}.`,
    {
      acPercent: data.acPercent,
      dcPercent: data.dcPercent,
    } as ChargeLimit,
  )
}

async function stopCharge(bl: Bluelink): Promise<string> {
  const status = bl.getCachedStatus()
  return await blRequest(
    bl,
    'stopCharge',
    `I've issued a request to stop charging ${status.car.nickName || `your ${status.car.modelName}`}.`,
  )
}

async function blRequest(bl: Bluelink, type: string, message: string, payload?: any): Promise<string> {
  const startTime = Date.now()
  let commandSent = false
  let counter = 1
  bl.processRequest(type, payload, async (_isComplete, _didSucceed, _data) => {
    const lastCommand = bl.getLastCommandSent()
    if (lastCommand && lastCommand > startTime) commandSent = true
  })
  while (!commandSent && counter < 10) {
    await sleep(500)
    counter += 1
  }
  return message
}

interface commandDetection {
  words: string[]
  function: (bl: Bluelink, data?: any) => Promise<string>
  data?: any
}

// Note order matters in this list, as we check a sentence for presence of words
// and certain words contain sub-words. Hence "unlock" needs to be before "lock" etc
const commandMap: commandDetection[] = [
  {
    words: ['lockchecker'],
    function: lockChecker,
  },
  {
    words: ['lockstatus'],
    function: lockStatus,
  },
  {
    words: ['status', 'remote'],
    function: getRemoteStatus,
  },
  {
    words: ['data'],
    function: getStatusData,
  },
  {
    words: ['status'],
    function: getStatus,
  },
  {
    words: ['warm'],
    function: warm,
  },
  {
    words: ['cool'],
    function: cool,
  },
  {
    words: ['climate', 'off'],
    function: climateOff,
  },
  {
    words: ['unlock'],
    function: unlock,
  },
  {
    words: ['auto', 'check'],
    function: autoLockChecker,
  },
  {
    words: ['checker'],
    function: autoLockChecker,
  },
  {
    words: ['auto'],
    function: autoLock,
  },
  {
    words: ['lock'],
    function: lock,
  },
  {
    words: ['start', 'charging'],
    function: startCharge,
  },
  {
    words: ['stop', 'charging'],
    function: stopCharge,
  },
]
