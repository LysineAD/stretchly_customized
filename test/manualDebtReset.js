import { describe, it, expect } from 'vitest'
import { breakDebtRate } from '../app/utils/breakDebt.js'
import BreakStatistics from '../app/utils/breakStatistics.js'
import DebtSession from '../app/utils/debtSession.js'

const minute = 60000
const config = { longInterval: 40 * minute, cycleInterval: 120 * minute, longDuration: 4 * minute, extendedDuration: 12 * minute }
const values = { break: true, extendedBreak: true, extendedBreakInterval: 3, microbreakInterval: 20 * minute, breakInterval: 1, breakDuration: 4 * minute, extendedBreakDuration: 12 * minute }
const rate = breakDebtRate({ get: key => values[key] })
const durations = [4, 4, 12].map(value => value * minute)

function fixture (data = {}) {
  let now = new Date(2026, 10, 13, 9).getTime()
  const stats = new BreakStatistics({ data, now: () => now, debtRate: () => rate, debtSettings: () => config })
  return { stats, advance: ms => { now += ms }, now: () => now }
}

describe('manual Reset time debt', () => {
  it('keeps a zero ledger through serialization and restore', () => {
    const session = new DebtSession({ amount: 5 * minute, work: 20 * minute, cycleWork: 20 * minute, extendedCharged: minute })
    session.debt.shares(durations)
    session.clearTimeDebt()
    const restored = DebtSession.restore(JSON.parse(JSON.stringify(session.serialize())))
    expect(restored.debt.amount).toBe(0)
    expect(restored.debt.shares(durations)).toEqual([0, 0, 0])
    expect(restored.work).toBe(0)
    expect(restored.cycleWork).toBe(0)
    expect(restored.extendedCharged).toBe(0)
  })

  it('preserves daily statistics while clearing debt', () => {
    const { stats, advance } = fixture()
    advance(10 * minute)
    stats.offer({ type: 'long', baseDuration: 4 * minute })
    stats.start('long', 4 * minute)
    advance(4 * minute)
    stats.finish(true)
    const before = JSON.parse(stats.serialize())
    stats.session.debt.add(3 * minute)
    stats.clearTimeDebt()
    const after = JSON.parse(stats.serialize())
    expect(after.debt.amount).toBe(0)
    expect(after.days).toEqual(before.days)
  })

  it('prevents pre-reset idle correction from erasing later debt', () => {
    const { stats, advance, now } = fixture()
    stats.offer({ type: 'long', baseDuration: 4 * minute })
    stats.postpone()
    advance(12 * minute)
    stats.advance()
    expect(stats.debt.amount).toBeCloseTo(2 * minute)
    const afterOldWork = now()
    stats.clearTimeDebt()
    stats.debt.add(minute)
    stats.observeIdle(12 * minute, 4 * minute, afterOldWork)
    expect(stats.debt.amount).toBe(minute)
  })

  it('does not charge cleared prior work on skip or schedule reset', () => {
    const skip = fixture()
    skip.advance(40 * minute)
    skip.stats.advance()
    expect(skip.stats.session.work).toBe(40 * minute)
    skip.stats.clearTimeDebt()
    skip.stats.skipLarger('long', 4 * minute, 0, 0)
    expect(skip.stats.debt.amount).toBe(0)

    const reset = fixture()
    reset.advance(40 * minute)
    reset.stats.advance()
    reset.stats.clearTimeDebt()
    reset.stats.resetDebt()
    expect(reset.stats.debt.amount).toBe(0)
  })

  it('stays at zero across repeated resets', () => {
    const { stats, advance } = fixture({ debt: { modelVersion: 4, amount: 2 * minute } })
    stats.clearTimeDebt()
    stats.clearTimeDebt()
    advance(5 * minute)
    stats.clearTimeDebt()
    expect(stats.debt.amount).toBe(0)
    expect(stats.debt.shares(durations)).toEqual([0, 0, 0])
  })

  it('keeps postponing so later delay still accrues debt', () => {
    const { stats, advance } = fixture({ debt: { modelVersion: 4, amount: 4 * minute } })
    stats.offer({ type: 'long', baseDuration: 4 * minute })
    stats.postpone()
    expect(stats.session.postponing).toBe(true)
    stats.clearTimeDebt()
    expect(stats.debt.amount).toBe(0)
    expect(stats.session.postponing).toBe(true)
    advance(12 * minute)
    stats.advance()
    expect(stats.debt.amount).toBeCloseTo(2 * minute)
  })

  it('clears assigned payment on an active episode without changing its duration', () => {
    const { stats, advance } = fixture({ debt: { modelVersion: 4, amount: 5 * minute } })
    advance(40 * minute)
    stats.offer({ type: 'long', baseDuration: 4 * minute })
    const assigned = stats.debt.shares(durations)[0]
    stats.episode.debtPayment = assigned
    const duration = 4 * minute + assigned
    stats.start('long', duration)
    advance(minute)
    stats.clearTimeDebt()
    expect(stats.episode.debtPayment).toBe(0)
    expect(stats.episode.duration).toBe(duration)
    expect(stats.episode.hasStarted).toBe(true)
    expect(stats.debt.amount).toBe(0)
    expect(stats.mode).toBe('break')
  })
})
