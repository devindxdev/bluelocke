export type DoorLockState = 'locked' | 'unlocked' | 'unknown'

function binary(value: unknown): number | undefined {
  if (value === true || value === 1 || value === '1' || value === 'true') return 1
  if (value === false || value === 0 || value === '0' || value === 'false') return 0
  return undefined
}

// Unlike the display's cached `locked` flag, this describes only the current
// response. Missing sensors must never confirm that every door is locked.
export function reportedDoorLockState(status: any): DoorLockState {
  const door = status?.Cabin?.Door
  if (door) {
    const doors = [
      door.Row1?.Driver,
      door.Row1?.Passenger,
      door.Row2?.Left ?? door.Row2?.Driver,
      door.Row2?.Right ?? door.Row2?.Passenger,
    ]
    if (doors.some((value) => binary(value?.Open) === 1 || binary(value?.Lock) === 1)) return 'unlocked'
    return doors.every((value) => binary(value?.Lock) === 0) ? 'locked' : 'unknown'
  }

  if (status?.doorOpen && typeof status.doorOpen === 'object') {
    if (Object.values(status.doorOpen).some((value) => binary(value) === 1)) return 'unlocked'
  }
  // The older APIs expose a single all-door lock flag: 1/true means locked.
  const locked = binary(status?.doorLock)
  return locked === 1 ? 'locked' : locked === 0 ? 'unlocked' : 'unknown'
}
