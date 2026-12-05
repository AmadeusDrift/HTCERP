import { expect, it, vi } from 'vitest'
// @ts-expect-error The extension uses a native JavaScript module without a build step.
import { closeAfter, pairFromPanel } from '../../extensions/tk-orders/pairing.mjs'

const token = 'b'.repeat(64)
const code = 'a'.repeat(64)

it('pairs through the open ERP tab and saves only a valid token', async () => {
  const relay = vi.fn().mockResolvedValue({ status: 201, token })
  const direct = vi.fn()
  const save = vi.fn()
  await pairFromPanel(code, { relay, direct, save })
  expect(relay).toHaveBeenCalledWith(code)
  expect(direct).not.toHaveBeenCalled()
  expect(save).toHaveBeenCalledWith(token)

  relay.mockResolvedValue({ status: 201, token: 'malformed' })
  await expect(pairFromPanel(code, { relay, direct, save })).rejects.toThrow('erp-rejected')
  expect(save).toHaveBeenCalledTimes(1)
})

it('uses the panel request if the ERP tab is unavailable, without resubmitting after a failed attempt', async () => {
  const relay = vi.fn().mockResolvedValue(null)
  const direct = vi.fn().mockResolvedValue({ status: 201, token })
  const save = vi.fn()
  await pairFromPanel(code, { relay, direct, save })
  expect(direct).toHaveBeenCalledWith(code)

  relay.mockResolvedValue({ status: 401 })
  await expect(pairFromPanel(code, { relay, direct, save })).rejects.toThrow('pair-expired')
  expect(direct).toHaveBeenCalledTimes(1)
})

it('ends even when an extension API never replies', async () => {
  vi.useFakeTimers()
  try {
    const never = new Promise(() => {})
    const pending = expect(closeAfter(never, 8000, 'pair-timeout')).rejects.toThrow('pair-timeout')
    await vi.advanceTimersByTimeAsync(8000)
    await pending
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})
